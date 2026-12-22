// Testy synchronizacji (db.js: collectChanges/applyRemote/nasłuch/nagrobki, sync.js). Uruchamiane z tests.html.
// Tylko liczby syntetyczne. Żadnej sieci: atrapa serwera odtwarza semantykę SQL (LWW po u, server_at, cursor/more).
// Dwa „urządzenia” = dwie tymczasowe bazy IDB (nigdy 'koszyki': ta sama origin co prawdziwa appka).
import * as D from './db.js';
import * as S from './sync.js';
import * as C from './calc.js';

const EPOCH = '1970-01-01T00:00:00.000Z';
const SECRET = 'test-secret-aaa-111';
const SECRET_KEY = 'koszyki.test.syncSecret';
const RE_CURSOR = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

let total = 0;
let passed = 0;
const list = document.getElementById('results');

function record(ok, label, detail) {
  total++;
  if (ok) passed++;
  const li = document.createElement('li');
  li.className = ok ? 'pass' : 'fail';
  const b = document.createElement('b');
  b.textContent = ok ? 'PASS' : 'FAIL';
  li.appendChild(b);
  li.appendChild(document.createTextNode(' ' + label + (ok ? '' : ' | ' + detail)));
  list.appendChild(li);
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  record(a === e, label, 'dostalem ' + a + ', oczekiwano ' + e);
}

async function group(name, fn) {
  const h = document.createElement('h3');
  h.textContent = name;
  list.appendChild(h);
  try {
    await fn();
  } catch (err) {
    record(false, name + ': wyjatek', String(err && err.stack ? err.stack : err));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, timeoutMs) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !cond()) await sleep(20);
};
const iso = (ms) => new Date(ms).toISOString();
const tm = (s) => Date.parse(s);

// ---------- atrapa serwera (semantyka SQL z koszyki-sync-schema.sql) ----------
const KINDS = ['basket', 'entry', 'schedule', 'occ', 'setting'];

function makeServer(secret, maxPage) {
  const rows = new Map(); // 'k|id' -> { k, id, u (ms), d, at (mikrosekundy) }
  let clock = Date.now() * 1000;
  const calls = [];
  const pullLog = [];
  const tick = () => (clock += 13);
  const fmt = (us) => {
    const ms = Math.floor(us / 1000);
    const sub = String(us - ms * 1000).padStart(3, '0');
    return new Date(ms).toISOString().replace('Z', sub + 'Z'); // 6 cyfr ułamka jak to_char(... US)
  };
  const toMicro = (s) => {
    const str = String(s);
    const ms = Date.parse(str.replace(/(\.\d{3})\d+/, '$1'));
    if (Number.isNaN(ms)) throw new Error('mock: zly p_since ' + str);
    const m = /\.\d{3}(\d+)/.exec(str);
    const sub = m ? Number(m[1].padEnd(3, '0').slice(0, 3)) : 0;
    return ms * 1000 + sub;
  };
  const srv = {
    rows, calls, pullLog, fmt, toMicro,
    get clock() { return clock; },
    size: () => rows.size,
    get: (k, id) => rows.get(k + '|' + id),
    inject(k, id, d, u, atMicro) {
      rows.set(k + '|' + id, { k, id, u: tm(u), d: JSON.parse(JSON.stringify(d)), at: atMicro === undefined ? tick() : atMicro });
    },
    pushCalls: () => calls.filter((c) => c.rpc === 'koszyki_push').length,
    pullCalls: () => calls.filter((c) => c.rpc === 'koszyki_pull').length,
    handle(rpcName, body) {
      calls.push({ rpc: rpcName, since: body.p_since, limit: body.p_limit, n: Array.isArray(body.p_recs) ? body.p_recs.length : null });
      if (body.p_secret !== secret) return { status: 403, json: { code: '28000', message: 'unauthorized' } };
      if (rpcName === 'koszyki_push') {
        const recs = body.p_recs;
        if (!Array.isArray(recs)) return { status: 400, json: { message: 'bad payload' } };
        if (recs.length > 1000) return { status: 400, json: { message: 'payload too large' } };
        let n = 0;
        for (const r of recs) {
          if (!KINDS.includes(r.k) || typeof r.id !== 'string' || !r.id || !r.d || typeof r.d !== 'object') continue;
          const u = Date.parse(r.u);
          if (Number.isNaN(u)) continue;
          const key = r.k + '|' + r.id;
          const cur = rows.get(key);
          if (!cur || cur.u < u) {
            rows.set(key, { k: r.k, id: r.id, u, d: JSON.parse(JSON.stringify(r.d)), at: tick() });
            n += 1;
          }
        }
        return { status: 200, json: n };
      }
      if (rpcName === 'koszyki_pull') {
        const since = body.p_since === null || body.p_since === undefined ? -Infinity : toMicro(body.p_since);
        const lim = Math.min(Math.max(body.p_limit || 500, 1), maxPage || 1000);
        const all = [...rows.values()].filter((r) => r.at > since)
          .sort((a, b) => (a.at - b.at) || (a.k < b.k ? -1 : 1) || (a.id < b.id ? -1 : 1));
        const page = all.slice(0, lim);
        const cursor = page.length ? fmt(page[page.length - 1].at) : null;
        pullLog.push({ since: body.p_since, cursor, n: page.length });
        return {
          status: 200,
          json: JSON.parse(JSON.stringify({ recs: page.map((r) => ({ k: r.k, id: r.id, d: r.d })), cursor, more: all.length > lim, owner: 1 })),
        };
      }
      return { status: 404, json: null };
    },
  };
  return srv;
}

let srv = makeServer(SECRET);
let netHook = null; // (rpc, body) -> undefined | odpowiedź; może rzucić (błąd sieci)
const transport = async (rpcName, body) => {
  if (netHook) {
    const r = netHook(rpcName, body);
    if (r) return r;
  }
  return srv.handle(rpcName, body);
};
const netFail = () => { throw new TypeError('Failed to fetch'); };

// ---------- tymczasowe bazy ----------
const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const created = [];
function devName(n) {
  const name = 'koszyki-test-' + stamp + '-' + n;
  if (!created.includes(name)) created.push(name);
  return name;
}
async function on(n, fn) {
  D.__useDbName(devName(n));
  return fn();
}
const makeCtx = () => {
  const ctx = { reloads: [], ui: { tab: 'home' } };
  ctx.reload = async (o) => { ctx.reloads.push(o || null); };
  return ctx;
};
const ent = (extra) => ({ amount: 1234, basket: 'spozywcze', source: 'konto', date: '2026-11-05', origin: 'manual', note: 'n', ...extra });
const raw = async (k, id) => (await D.collectChanges(null)).recs.find((r) => r.k === k && r.id === id);
const mkBackup = (over) => JSON.stringify({ app: 'koszyki', schema: 1, exportedAt: EPOCH, baskets: [], entries: [], schedules: [], occStates: [], settings: {}, ...over });

// Zabezpieczenie: nic w tym pliku nie może trafić na bazę 'koszyki'.
D.__useDbName(devName('init'));
const summaryEl = document.getElementById('summary');
const calcRes = window.__testResult || { passed: 0, total: 0 };
summaryEl.textContent = calcRes.passed + '/' + calcRes.total + ' PASS (sync: trwa...)';

try {
  S.__setSecretKey(SECRET_KEY);
  try { localStorage.removeItem(SECRET_KEY); } catch { /* brak localStorage */ }
  S.__setTransport(transport);

  // ================= 1. collectChanges =================
  await group('sync 1: collectChanges', async () => {
    await on('c1', async () => {
      const e1 = await D.saveEntry(ent({ note: 'jeden' }));
      const e2 = await D.saveEntry(ent({ note: 'dwa', amount: 500 }));
      await D.deleteEntry(e2.id);
      await D.saveBasket({ id: 'spozywcze', limit: 5000 });
      const sc = await D.saveSchedule({ basket: 'stale', name: 'Czynsz', amount: 10000, source: 'konto', rule: { type: 'monthly', day: 5, anchor: '2026-11' } });
      await D.setOccState(sc.id + '@2026-11', 'skipped');
      await D.setSetting('wakacjeBalance', 7000);
      await D.setSetting('lastSource', 'konto');
      await D.setSetting('lastBackupAt', '2026-11-01T00:00:00.000Z');
      await D.setMeta('cursor', 'X');
      await D.setMeta('watermark', '2026-11-01T00:00:00.000Z');

      const all = await D.collectChanges(null);
      const count = (k) => all.recs.filter((r) => r.k === k).length;
      eq({ b: count('basket'), e: count('entry'), s: count('schedule'), o: count('occ'), t: count('setting') },
        { b: 5, e: 2, s: 1, o: 1, t: 1 }, 'collectChanges(null): wszystkie 5 magazynow (wpis deleted tez)');
      eq(all.recs.every((r) => Object.keys(r).sort().join() === 'd,id,k,u'), true, 'koperta ma dokladnie pola k,id,u,d');
      eq(all.recs.find((r) => r.k === 'entry' && r.id === e1.id).d.note, 'jeden', 'entry: d = caly rekord');
      eq(all.recs.find((r) => r.k === 'entry' && r.id === e2.id).d.deleted, true, 'entry deleted w kopercie');
      eq(all.recs.find((r) => r.k === 'schedule').id, sc.id, 'schedule: id');
      const occ = all.recs.find((r) => r.k === 'occ');
      eq([occ.id, occ.d.occId, occ.d.state], [sc.id + '@2026-11', sc.id + '@2026-11', 'skipped'], 'occ: id = occId');
      const set = all.recs.find((r) => r.k === 'setting');
      eq([set.id, set.d.key, set.d.value, set.d.updatedAt === set.u], ['wakacjeBalance', 'wakacjeBalance', 7000, true], 'setting: {key,value,updatedAt}');
      eq(all.recs.some((r) => r.k === 'setting' && (r.id === 'lastSource' || r.id === 'lastBackupAt' || r.id.startsWith('sync.'))), false, 'klucze lokalne nie wychodza');
      eq(all.recs.filter((r) => r.k === 'basket' && r.u === EPOCH).length, 4, 'domyslne koszyki maja u z epoki (poza zmienionym)');
      const us = all.recs.map((r) => tm(r.u));
      eq(us.every((t, i) => i === 0 || us[i - 1] <= t), true, 'posortowane rosnaco po u');
      eq(all.maxU, all.recs[all.recs.length - 1].u, 'maxU = najwieksze u');

      const since = (await raw('entry', e2.id)).u; // zapisany e2 (po deleteEntry) jest nowszy od e1
      const newer = await D.collectChanges(since);
      eq(newer.recs.every((r) => tm(r.u) >= tm(since)), true, 'collectChanges(since): tylko u >= since');
      eq(newer.recs.some((r) => r.k === 'entry' && r.id === e2.id), true, 'since: rekord rowny since wlaczony (>=)');
      eq(newer.recs.some((r) => r.k === 'entry' && r.id === e1.id), false, 'since: starszy wpis pominiety');
      eq(newer.recs.some((r) => r.k === 'basket' && r.u === EPOCH), false, 'since: koszyki z epoki pominiete');
      const none = await D.collectChanges('2999-01-01T00:00:00.000Z');
      eq([none.recs.length, none.maxU], [0, null], 'since w przyszlosci: pusto, maxU null');
      const atMax = await D.collectChanges(all.maxU);
      eq(atMax.recs.length >= 1 && atMax.recs.every((r) => r.u === all.maxU), true, 'since = maxU zwraca rekord graniczny');
    });
  });

  // ================= 2. applyRemote =================
  await group('sync 2: applyRemote', async () => {
    await on('r1', async () => {
      let hits = 0;
      D.setChangeListener(() => { hits += 1; });
      const L = await D.saveEntry(ent({ note: 'lokalny' }));
      hits = 0;
      const newerU = iso(tm(L.updatedAt) + 60000);
      const olderU = iso(tm(L.updatedAt) - 60000);
      const remoteEntry = (id, extra) => ({ ...L, id, ...extra });
      const env = (k, d, id) => ({ k, id: id === undefined ? (d && (d.id || d.occId || d.key)) : id, d });
      const batch = [
        env('entry', { ...L, note: 'nowa', updatedAt: newerU }),
        env('entry', { ...L, note: 'stara', updatedAt: olderU }),
        env('entry', { ...L, note: 'rowna', updatedAt: newerU }),
        env('entry', remoteEntry('remote-1', { note: 'z chmury', updatedAt: olderU })),
        env('entry', remoteEntry('bad-1', { amount: -5 })),
        env('entry', remoteEntry('bad-2'), 'inne-id'),
        { k: 'zzz', id: 'x', d: { id: 'x' } },
        { k: 'entry', id: 'x', d: [1, 2] },
        env('schedule', { id: 'sch-bad', name: 'bez reguly', amount: 100, updatedAt: newerU }),
        env('occ', { occId: 'o@1', state: 'weird', updatedAt: newerU }),
        env('setting', { key: 'lastSource', value: 'revolut', updatedAt: newerU }),
        env('setting', { key: 'sync.cursor', value: 'EVIL', updatedAt: newerU }),
        env('setting', { key: 'wakacjeBalance', value: 4200, updatedAt: newerU }),
      ];
      const res = await D.applyRemote(batch);
      eq(res, { applied: 3, skipped: 4, invalid: 6 }, 'applyRemote: liczniki (zly rekord nie przerywa reszty)');
      const l = await raw('entry', L.id);
      eq([l.d.note, l.d.updatedAt], ['nowa', newerU], 'nowszy wygrywa, updatedAt zapisany bez zmian');
      eq((await raw('entry', 'remote-1')).d.updatedAt, olderU, 'brak lokalnego: dodany z oryginalnym updatedAt');
      eq(await raw('entry', 'bad-1'), undefined, 'niepoprawny wpis nie zapisany');
      const st = await raw('setting', 'wakacjeBalance');
      eq([st.d.value, st.d.updatedAt], [4200, newerU], 'ustawienie z chmury zastosowane');
      eq(await raw('setting', 'lastSource'), undefined, 'klucz lokalny z chmury zignorowany');
      eq(await D.getMeta('cursor'), null, 'sync.* z chmury zignorowane');
      eq(hits, 0, 'applyRemote nie odpala nasluchu');
      const again = await D.applyRemote(batch.slice(0, 4));
      eq(again, { applied: 0, skipped: 4, invalid: 0 }, 'ponowne zastosowanie: wszystko pominiete (idempotentne)');
      eq(await D.applyRemote([]), { applied: 0, skipped: 0, invalid: 0 }, 'pusta lista');
      D.setChangeListener(null);
    });
  });

  // ================= 3. nasłuch zmian =================
  await group('sync 3: setChangeListener', async () => {
    await on('l1', async () => {
      let hits = 0;
      D.setChangeListener(() => { hits += 1; });
      const probe = async (label, fn, expected) => {
        hits = 0;
        await fn();
        eq(hits, expected, label);
      };
      let e;
      await probe('saveEntry odpala', async () => { e = await D.saveEntry(ent()); }, 1);
      await probe('deleteEntry odpala', () => D.deleteEntry(e.id), 1);
      await probe('restoreEntry odpala', () => D.restoreEntry(e.id), 1);
      await probe('saveBasket odpala', () => D.saveBasket({ id: 'reszta', limit: 100 }), 1);
      await probe('saveSchedule odpala', () => D.saveSchedule({ basket: 'stale', name: 'X', amount: 100, source: 'konto', rule: { type: 'once', date: '2026-11-20' } }), 1);
      await probe('setOccState odpala', () => D.setOccState('abc@once', 'skipped'), 1);
      await probe('setOccState(null) odpala', () => D.setOccState('abc@once', null), 1);
      await probe('setSetting(wakacjeBalance) odpala', () => D.setSetting('wakacjeBalance', 1), 1);
      await probe('setSetting(lastSource) NIE odpala', () => D.setSetting('lastSource', 'kredyt'), 0);
      await probe('setSetting(lastBackupAt) NIE odpala', () => D.setSetting('lastBackupAt', '2026-11-01T00:00:00.000Z'), 0);
      await probe('setSetting(sync.x) NIE odpala', () => D.setSetting('sync.x', 1), 0);
      await probe('setMeta NIE odpala', () => D.setMeta('cursor', 'c'), 0);
      await probe('applyRemote NIE odpala', () => D.applyRemote([{ k: 'setting', id: 'wakacjeAsOf', d: { key: 'wakacjeAsOf', value: '2026-11-01', updatedAt: iso(Date.now() + 5000) } }]), 0);
      await probe('importBackup bez zmian NIE odpala', () => D.importBackup(mkBackup({})), 0);
      await probe('importBackup z nowym rekordem odpala', () => D.importBackup(mkBackup({ entries: [{ ...ent(), id: 'imp-1', isRefund: false, deleted: false, createdAt: EPOCH, updatedAt: EPOCH }] })), 1);
      D.setChangeListener(() => { throw new Error('boom'); });
      let threw = false;
      try { await D.saveEntry(ent()); } catch { threw = true; }
      eq(threw, false, 'wyjatek w nasluchu nie psuje zapisu');
      D.setChangeListener(null);
      await D.saveEntry(ent());
      record(true, 'setChangeListener(null) wylacza nasluch');
    });
  });

  // ================= 4. nagrobek stanu wystąpienia =================
  await group('sync 4: nagrobek occState', async () => {
    await on('o1', async () => {
      const sc = await D.saveSchedule({ basket: 'stale', name: 'Czynsz', amount: 10000, source: 'konto', rule: { type: 'monthly', day: 20, anchor: '2026-11' } });
      const occId = sc.id + '@2026-11';
      const stateOf = async () => {
        const all = await D.loadAll();
        const ms = C.monthState('2026-11', all, '2026-11-07');
        return ms.baskets.find((b) => b.id === 'stale').occurrences[0].state;
      };
      eq(await stateOf(), 'pending', 'bez rekordu: pending');
      await D.setOccState(occId, 'skipped');
      const r1 = await raw('occ', occId);
      eq([r1.d.state, await stateOf()], ['skipped', 'skipped'], 'skipped liczy sie jako pominiete');
      await D.setOccState(occId, null);
      const r2 = await raw('occ', occId);
      eq(r2.d.state, 'cleared', 'null zostawia nagrobek state cleared');
      eq(tm(r2.d.updatedAt) > tm(r1.d.updatedAt), true, 'nagrobek ma nowsze updatedAt');
      eq(await stateOf(), 'pending', 'monthState z nagrobkiem liczy jak bez pominiecia');
      const ms = C.monthState('2026-11', await D.loadAll(), '2026-11-07');
      eq(ms.totals.toPay, 10000, 'nagrobek nie wyklucza platnosci z toPay');
      let err = null;
      try { await D.setOccState(occId, 'cokolwiek'); } catch (e) { err = e; }
      eq(Boolean(err), true, 'nieznany state dalej rzuca blad');
      await D.setOccState(occId, undefined);
      eq((await raw('occ', occId)).d.state, 'cleared', 'undefined tez daje nagrobek');
    });
  });

  // ================= 5. dwa urządzenia =================
  await group('sync 5: dwa urzadzenia', async () => {
    srv = makeServer(SECRET);
    const cA = makeCtx();
    const cB = makeCtx();
    let eA;
    await on('A', async () => {
      eA = await D.saveEntry(ent({ note: 'z A' }));
      const r = await S.connect(cA, SECRET, { allowMix: true });
      eq([r.ok, r.pushed], [true, 6], 'A: connect -> pelny sync wyslal 5 koszykow + wpis');
      eq(S.isConfigured(), true, 'A: sekret zapisany');
    });
    await on('B', async () => {
      const r = await S.connect(cB, SECRET, { allowMix: true });
      eq([r.ok, r.pulled, r.pushed], [true, 1, 0], 'B: pobral wpis z A (koszyki rowne pominiete), nic nowego do wyslania');
      eq((await D.loadAll()).entries.map((x) => x.id), [eA.id], 'B ma wpis z A');
      eq(cB.reloads.length, 1, 'B: ctx.reload po pobraniu');
      eq(cB.reloads[0], { keepSettings: false }, 'B: reload z keepSettings=false poza zakladka Ustawienia');
      await D.deleteEntry(eA.id);
      const r2 = await S.syncNow(cB);
      eq([r2.ok, r2.pushed], [true, 1], 'B: usuniecie (deleted) poszlo w gore');
    });
    await on('A', async () => {
      const r = await S.syncNow(cA);
      eq([r.ok, r.pulled], [true, 1], 'A: pobral usuniecie');
      eq((await raw('entry', eA.id)).d.deleted, true, 'A: wpis ma deleted:true');
      eq((await D.loadAll()).entries.length, 0, 'A: wpis znika z loadAll');
    });
    // konflikt: edycja tego samego wpisu na obu urządzeniach
    let e2;
    await on('A', async () => {
      e2 = await D.saveEntry(ent({ note: 'start' }));
      await S.syncNow(cA);
    });
    await on('B', async () => { await S.syncNow(cB); });
    await on('A', async () => { await D.saveEntry({ id: e2.id, note: 'edycja A' }); });
    await on('B', async () => { await D.saveEntry({ id: e2.id, note: 'edycja B' }); }); // B pozniej = nowsze updatedAt
    await on('A', async () => { await S.syncNow(cA); });
    await on('B', async () => {
      const r = await S.syncNow(cB);
      eq(r.ok, true, 'B: sync po konflikcie ok');
      eq((await raw('entry', e2.id)).d.note, 'edycja B', 'B: nowszy updatedAt wygrywa lokalnie');
    });
    await on('A', async () => {
      await S.syncNow(cA);
      eq((await raw('entry', e2.id)).d.note, 'edycja B', 'A: zbiega do nowszej wersji');
      const r = await S.syncNow(cA);
      eq([r.ok, r.pulled, r.pushed], [true, 0, 0], 'A: trzeci sync nic nie zmienia (idempotencja)');
    });
    await on('B', async () => {
      const r = await S.syncNow(cB);
      eq([r.ok, r.pulled, r.pushed], [true, 0, 0], 'B: trzeci sync nic nie zmienia (pushed 0 po watermarku)');
    });
    eq(srv.get('entry', e2.id).d.note, 'edycja B', 'serwer trzyma nowsza wersje');
    // starsza wersja nie nadpisuje nowszej na serwerze (push z opoznieniem)
    const before = srv.get('entry', e2.id).at;
    const resp = srv.handle('koszyki_push', { p_secret: SECRET, p_recs: [{ k: 'entry', id: e2.id, u: EPOCH, d: { ...(srv.get('entry', e2.id).d), note: 'stary' } }] });
    eq([resp.json, srv.get('entry', e2.id).d.note, srv.get('entry', e2.id).at === before], [0, 'edycja B', true], 'serwer: starszy u nie nadpisuje (push zwraca 0)');
  });

  // ================= 6. sekret, connect =================
  await group('sync 6: sekret i connect', async () => {
    srv = makeServer(SECRET);
    const ctx = makeCtx();
    await on('s1', async () => {
      await S.disconnect(); // sekret zostaje w localStorage po poprzednich grupach
      await D.saveEntry(ent({ note: 'a' }));
      await D.saveEntry(ent({ note: 'b' }));
      eq(S.isConfigured(), false, 'start: brak sekretu');
      const r0 = await S.syncNow(ctx);
      eq([r0, srv.calls.length], [{ ok: true, pulled: 0, pushed: 0 }, 0], 'bez sekretu: syncNow bez sieci');
      const bad = await S.connect(ctx, 'zle-haslo');
      eq([bad.ok, bad.kind], [false, 'auth'], 'zle haslo: kind auth');
      eq([S.getSecret(), S.isConfigured(), srv.pushCalls()], [null, false, 0], 'zle haslo: sekret nie zapisany, nic nie wyslano');
      const empty = await S.connect(ctx, '   ');
      eq([empty.ok, S.isConfigured()], [false, false], 'puste haslo odrzucone');
      netHook = netFail;
      const net = await S.connect(ctx, SECRET, { allowMix: true });
      netHook = null;
      eq([net.ok, net.kind, S.isConfigured()], [false, 'network', false], 'connect bez sieci: kind network, sekret nie zapisany');
      netHook = () => ({ status: 500, json: { message: 'boom' } });
      const srvErr = await S.connect(ctx, SECRET, { allowMix: true });
      netHook = null;
      eq([srvErr.ok, srvErr.kind, S.isConfigured()], [false, 'server', false], 'connect przy bledzie serwera: kind server');
      const good = await S.connect(ctx, SECRET, { allowMix: true });
      const expectedCount = (await D.collectChanges(null)).recs.length;
      eq([good.ok, S.getSecret(), srv.size()], [true, SECRET, expectedCount], 'poprawny connect: sekret zapisany, serwer ma wszystko');
      eq(good.pushed, expectedCount, 'connect: pushed = liczba zapisanych na serwerze');
      eq(S.getStatus().configured, true, 'getStatus.configured');
      // disconnect
      await S.disconnect();
      eq([S.isConfigured(), await D.getMeta('cursor'), await D.getMeta('watermark'), (await D.loadAll()).entries.length], [false, null, null, 2], 'disconnect: sekret i meta usuniete, dane lokalne zostaja');
      const again = await S.connect(ctx, SECRET, { allowMix: true });
      eq([again.ok, again.pushed], [true, 0], 'ponowny connect: wszystko juz na serwerze (pushed 0), ale wyslane od nowa');
      eq(srv.pushCalls() >= 2, true, 'ponowny connect wysyla wszystko od nowa (kolejny push)');
    });
  });

  // ================= 7 + 10. kursor, zakładka, paginacja =================
  await group('sync 7/10: kursor, zakladka, paginacja', async () => {
    srv = makeServer(SECRET);
    const ctxA = makeCtx();
    await on('k1', async () => {
      await D.saveEntry(ent({ note: 'k' }));
      const r = await S.connect(ctxA, SECRET, { allowMix: true });
      eq(r.ok, true, 'k1: connect ok');
      eq(await D.getMeta('cursor'), null, 'k1: pierwszy sync na pustej chmurze nie ma jeszcze kursora');
      eq((await S.syncNow(ctxA)).ok, true, 'k1: drugi sync ok');
      const cur = await D.getMeta('cursor');
      eq(RE_CURSOR.test(cur), true, 'po syncu sync.cursor ustawiony, ISO z mikrosekundami (6 cyfr)');
      eq(srv.pullLog.every((p) => p.cursor === null || RE_CURSOR.test(p.cursor)), true, 'atrapa zwraca kursor w formacie z kontraktu');
      // rekord, ktory pojawil sie na serwerze „wstecz” w oknie 2 min
      const curMicro = srv.toMicro(cur);
      srv.inject('entry', 'ghost-1', { id: 'ghost-1', date: '2026-11-04', amount: 700, isRefund: false, basket: 'spozywcze', source: 'konto', note: 'wstecz', origin: 'manual', deleted: false, createdAt: EPOCH, updatedAt: iso(Date.now() - 1000) }, iso(Date.now() - 1000), curMicro - 60e6);
      srv.inject('entry', 'ghost-old', { id: 'ghost-old', date: '2026-11-04', amount: 800, isRefund: false, basket: 'spozywcze', source: 'konto', note: 'za stary', origin: 'manual', deleted: false, createdAt: EPOCH, updatedAt: iso(Date.now() - 1000) }, iso(Date.now() - 1000), curMicro - 600e6);
      const r2 = await S.syncNow(ctxA);
      eq(r2.ok, true, 'k1: sync po wstecznym rekordzie ok');
      eq(Boolean(await raw('entry', 'ghost-1')), true, 'rekord wstecz w oknie 2 min zostal pobrany');
      eq(Boolean(await raw('entry', 'ghost-old')), false, 'rekord poza oknem zakladki nie (granica okna)');
      const lastPull = srv.calls.filter((c) => c.rpc === 'koszyki_pull').pop();
      eq(tm(lastPull.since), Math.floor(curMicro / 1000) - 120000, 'p_since = kursor - 2 min (arytmetyka na kursorze z 6 cyframi)');
      // arytmetyka na surowym kursorze z 6 cyframi
      await D.setMeta('cursor', '2026-11-17T14:32:01.123456Z');
      await S.syncNow(ctxA);
      const p = srv.calls.filter((c) => c.rpc === 'koszyki_pull').pop();
      eq(p.since, '2026-11-17T14:30:01.123Z', 'kursor 14:32:01.123456Z -> p_since 14:30:01.123Z (bez RangeError)');
    });
    // paginacja: serwer oddaje max 3 rekordy na strone
    srv = makeServer(SECRET, 3);
    const cX = makeCtx();
    const cY = makeCtx();
    await on('px', async () => {
      for (let i = 0; i < 8; i++) await D.saveEntry(ent({ note: 'p' + i, amount: 100 + i }));
      await S.connect(cX, SECRET, { allowMix: true });
    });
    await on('py', async () => {
      srv.calls.length = 0;
      srv.pullLog.length = 0;
      const r = await S.connect(cY, SECRET, { allowMix: true });
      eq(r.ok, true, 'py: connect ok');
      eq((await D.loadAll()).entries.length, 8, 'paginacja: wszystkie 8 wpisow pobrane przy limicie 3 na strone');
      eq(srv.pullLog.length >= 4, true, 'wiele stron (more=true)');
      const pages = srv.pullLog.slice(1); // [0] = probny pull limit 1
      let chained = true;
      for (let i = 1; i < pages.length; i++) if (pages[i].since !== pages[i - 1].cursor) chained = false;
      eq(chained, true, 'kolejne strony wolane z kursorem poprzedniej dosłownie');
      eq(await D.getMeta('cursor'), pages.filter((p) => p.cursor).pop().cursor, 'sync.cursor = kursor ostatniej strony');
    });
  });

  // ================= 8. backup a meta sync =================
  await group('sync 8: backup i klucze sync.*', async () => {
    await on('b1', async () => {
      await D.setMeta('cursor', 'CUR-A');
      await D.setMeta('watermark', '2026-11-01T00:00:00.000Z');
      await D.setMeta('lastOkAt', '2026-11-02T00:00:00.000Z');
      await D.setSetting('wakacjeBalance', 3000);
      const { text } = await D.exportBackup();
      const parsed = JSON.parse(text);
      eq(Object.keys(parsed.settings).filter((k) => k.startsWith('sync.')), [], 'exportBackup nie zawiera sync.*');
      eq(parsed.settings.wakacjeBalance, 3000, 'exportBackup zawiera zwykle ustawienia');
      eq(Object.keys((await D.loadAll()).settings).filter((k) => k.startsWith('sync.')), [], 'loadAll nie zawiera sync.*');
      const evil = mkBackup({ settings: { 'sync.cursor': 'EVIL', 'sync.watermark': '1999-01-01T00:00:00.000Z', wakacjeBalance: 1234, lastBackupAt: '2026-01-01T00:00:00.000Z' } });
      const res = await D.importBackup(evil);
      eq(res, { added: 0, updated: 0, unchanged: 0 }, 'import bez rekordow: liczniki 0');
      eq([await D.getMeta('cursor'), await D.getMeta('watermark')], ['CUR-A', '2026-11-01T00:00:00.000Z'], 'importBackup ignoruje sync.* z pliku (watermark nietkniety bez nowych rekordow)');
      eq((await D.loadAll()).settings.wakacjeBalance, 1234, 'zwykle ustawienie z pliku wchodzi');
      eq((await D.loadAll()).settings.lastBackupAt, undefined, 'lastBackupAt z pliku ignorowane');
      const wb = await raw('setting', 'wakacjeBalance');
      eq(tm(wb.u), 0, 'ustawienie z importu ma updatedAt z epoki (stara kopia nie wygra z nowszym z chmury)');
    });
  });

  // ================= 9. błędy sieci / serwera / auth =================
  await group('sync 9: bledy', async () => {
    srv = makeServer(SECRET);
    const ctx = makeCtx();
    await on('n1', async () => {
      await D.saveEntry(ent({ note: 'pierwszy' }));
      const c = await S.connect(ctx, SECRET, { allowMix: true });
      eq(c.ok, true, 'n1: connect ok');
      const cursor0 = await D.getMeta('cursor');
      const wm0 = await D.getMeta('watermark');
      const second = await D.saveEntry(ent({ note: 'drugi' }));
      netHook = netFail;
      const r = await S.syncNow(ctx);
      netHook = null;
      eq([r.ok, r.kind], [false, 'network'], 'siec pada: kind network');
      eq([await D.getMeta('cursor'), await D.getMeta('watermark')], [cursor0, wm0], 'siec pada: cursor i watermark bez zmian');
      eq((await D.loadAll()).entries.length, 2, 'siec pada: dane lokalne nietkniete');
      eq([S.getStatus().errorKind, Boolean(S.getStatus().lastError), S.getStatus().running], ['network', true, false], 'status: network, komunikat, running=false');
      const r2 = await S.syncNow(ctx);
      eq([r2.ok, r2.pushed, S.getStatus().lastError, S.getStatus().errorKind], [true, 1, null, null], 'po powrocie sieci: sync ok, wpis wyslany, blad wyczyszczony');
      eq(Boolean(srv.get('entry', second.id)), true, 'serwer ma drugi wpis');
      eq(typeof S.getStatus().lastOkAt, 'string', 'status.lastOkAt ustawione');
      eq(await D.getMeta('lastOkAt'), S.getStatus().lastOkAt, 'lastOkAt zapisane w meta');

      netHook = () => ({ status: 500, json: { message: 'internal' } });
      const r3 = await S.syncNow(ctx);
      netHook = null;
      eq([r3.ok, r3.kind, S.getStatus().errorKind], [false, 'server', 'server'], 'HTTP 500: kind server');
      netHook = () => ({ status: 200, json: { cos: 'innego' } });
      const r4 = await S.syncNow(ctx);
      netHook = null;
      eq([r4.ok, r4.kind], [false, 'server'], 'nieoczekiwany ksztalt odpowiedzi: kind server');

      // auth: serwer zmienil haslo
      const oldSrv = srv;
      srv = makeServer('inne-haslo-222');
      const r5 = await S.syncNow(ctx);
      eq([r5.ok, r5.kind, S.getStatus().errorKind], [false, 'auth', 'auth'], 'zle haslo na serwerze: kind auth');
      srv.calls.length = 0;
      S.scheduleSync(ctx, 5);
      await sleep(300);
      eq(srv.calls.length, 0, 'po bledzie auth scheduleSync nie robi automatycznych prob');
      eq(S.getStatus().pending, false, 'auth: pending=false');
      srv = oldSrv;
      const r6 = await S.connect(ctx, SECRET, { allowMix: true }); // zmiana sekretu odblokowuje
      eq([r6.ok, S.getStatus().errorKind], [true, null], 'connect po auth odblokowuje synchronizacje');
    });
  });

  // ================= 11. importBackup a watermark =================
  await group('sync 11: import zdejmuje watermark', async () => {
    srv = makeServer(SECRET);
    const ctx = makeCtx();
    await on('w1', async () => {
      await D.saveEntry(ent({ note: 'swiezy' }));
      await S.connect(ctx, SECRET, { allowMix: true });
      const wm = await D.getMeta('watermark');
      eq(typeof wm, 'string', 'po syncu watermark ustawiony');
      const old = { ...ent(), id: 'imp-old', isRefund: false, deleted: false, createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z' };
      eq(tm(old.updatedAt) < tm(wm), true, 'rekord z importu starszy niz watermark');
      const file = mkBackup({ entries: [old] });
      const res = await D.importBackup(file);
      eq([res.added, await D.getMeta('watermark')], [1, null], 'import z added>0 usuwa sync.watermark');
      const r = await S.syncNow(ctx);
      eq([r.ok, Boolean(srv.get('entry', 'imp-old'))], [true, true], 'nastepny sync wysyla importowany starszy rekord');
      const wm2 = await D.getMeta('watermark');
      const again = await D.importBackup(file);
      eq([again.added + again.updated, await D.getMeta('watermark')], [0, wm2], 'import bez zmian zostawia watermark');
    });
  });

  // ================= 12. granica paczek =================
  await group('sync 12: paczki po 400, rowne u', async () => {
    srv = makeServer(SECRET);
    const ctx = makeCtx();
    await on('big', async () => {
      const bulk = [];
      for (let i = 0; i < 450; i++) {
        const id = 'bulk-' + String(i).padStart(3, '0');
        bulk.push({ k: 'entry', id, d: { id, date: '2026-10-05', amount: 100 + i, isRefund: false, basket: 'spozywcze', source: 'konto', note: '', origin: 'import', deleted: false, createdAt: EPOCH, updatedAt: EPOCH } });
      }
      const ap = await D.applyRemote(bulk);
      eq(ap.applied, 450, 'przygotowanie: 450 wpisow z updatedAt z epoki');
      let pushes = 0;
      netHook = (rpcName) => {
        if (rpcName === 'koszyki_push') {
          pushes += 1;
          if (pushes === 2) throw new TypeError('Failed to fetch');
        }
        return undefined;
      };
      const r1 = await S.connect(ctx, SECRET, { allowMix: true });
      eq([r1.ok, r1.kind, r1.pushed], [false, 'network', 0], 'paczka 2 zawodzi: wynik network');
      eq(srv.size(), 400, 'paczka 1 (400) jest na serwerze');
      eq(await D.getMeta('watermark'), EPOCH, 'watermark po udanej paczce = jej maxU');
      netHook = null;
      const r2 = await S.syncNow(ctx);
      eq([r2.ok, r2.pushed], [true, 55], 'ponowienie: dosyla brakujace 55 (nic nie pominiete)');
      eq(srv.size(), 455, 'serwer ma wszystkie 455 rekordow (5 koszykow + 450 wpisow)');
      eq(srv.pullLog.length >= 1, true, 'atrapa obsluzyla pull');
      eq((srv.calls.filter((c) => c.rpc === 'koszyki_push' && c.n !== null).every((c) => c.n <= 400)), true, 'zadna paczka nie przekracza 400');
    });
  });

  // ================= status, debounce, współbieżność, restore =================
  await group('sync: status, debounce, wspolbieznosc, restoreFromCloud', async () => {
    srv = makeServer(SECRET);
    const ctx = makeCtx();
    await on('d1', async () => {
      await D.saveEntry(ent({ note: 'd' }));
      await S.connect(ctx, SECRET, { allowMix: true });
      // onStatus
      const events = [];
      const off = S.onStatus((s) => events.push(s.running));
      await S.syncNow(ctx);
      eq([events[0], events[events.length - 1], events.includes(true)], [true, false, true], 'onStatus: running true ... false');
      off();
      const n = events.length;
      await S.syncNow(ctx);
      eq(events.length, n, 'odpiecie onStatus dziala');
      // wspolbieznosc: dwa wywolania naraz -> jedna seria, druga zapamietana jako again
      srv.calls.length = 0;
      const [a, b] = await Promise.all([S.syncNow(ctx), S.syncNow(ctx)]);
      eq([a.ok, b.ok, srv.pullCalls()], [true, true, 2], 'wywolanie w trakcie: powtorzenie po zakonczeniu (2 cykle, nie rownolegle)');
      // debounce
      srv.calls.length = 0;
      S.scheduleSync(ctx, 30);
      S.scheduleSync(ctx, 30);
      S.scheduleSync(ctx, 30);
      eq(S.getStatus().pending, true, 'scheduleSync: pending=true');
      await waitFor(() => srv.pullCalls() >= 1 && !S.getStatus().running, 5000); // karta w tle ma przymulone timery
      await sleep(150);
      eq([srv.pullCalls(), S.getStatus().pending], [1, false], 'scheduleSync: trzy wywolania = jeden sync');
      // initSync: nasluch zmian planuje sync
      await S.initSync(ctx);
      await S.syncNow(ctx);
      await D.saveEntry(ent({ note: 'po init' }));
      eq(S.getStatus().pending, true, 'initSync: zapis w db planuje synchronizacje (pending)');
      await S.disconnect();
      eq([S.getStatus().pending, S.getStatus().configured, S.getStatus().lastOkAt], [false, false, null], 'disconnect: czysci pending i status');
      D.setChangeListener(null);
      // disconnect w trakcie trwajacego syncu: meta nie moga zostac nadpisane po wyczyszczeniu
      await S.connect(ctx, SECRET, { allowMix: true });
      await D.saveEntry(ent({ note: 'w locie' }));
      const running = S.syncNow(ctx);
      const dc = S.disconnect();
      await Promise.all([running, dc]);
      eq([await D.getMeta('cursor'), await D.getMeta('watermark'), S.isConfigured()], [null, null, false], 'disconnect w trakcie syncu: cursor i watermark wyczyszczone na koncu');
    });
    // restoreFromCloud: puste urzadzenie, na serwerze dane z poprzedniego urzadzenia
    const ctxR = makeCtx();
    await on('rc', async () => {
      const bad = await S.restoreFromCloud(ctxR, 'zle');
      eq([bad.ok, bad.kind, (await D.loadAll()).settings.onboarded], [false, 'auth', undefined], 'restoreFromCloud: zle haslo');
      const r = await S.restoreFromCloud(ctxR, SECRET, { allowMix: true });
      eq([r.ok, r.pulled >= 1], [true, true], 'restoreFromCloud: pobrano dane');
      eq([(await D.loadAll()).settings.onboarded, (await D.loadAll()).entries.length >= 1], [true, true], 'restoreFromCloud: onboarded=true i wpisy z chmury na miejscu');
      eq(ctxR.reloads.length >= 1, true, 'restoreFromCloud: ctx.reload');
      await S.disconnect();
    });
    srv = makeServer(SECRET);
    const ctxE = makeCtx();
    await on('rc2', async () => {
      const r = await S.restoreFromCloud(ctxE, SECRET, { allowMix: true });
      eq([r.ok, r.pulled, (await D.loadAll()).settings.onboarded], [true, 0, undefined], 'restoreFromCloud z pusta chmura: pulled 0, onboarded nie ustawione');
      await S.disconnect();
    });
  });

  // ================= F5: nowe rodzaje wpisów i ustawienia przez chmurę =================
  await group('sync F5: rodzaje wpisow, reimb i ustawienia konta/karty przez chmure', async () => {
    srv = makeServer(SECRET);
    const cA = makeCtx();
    const cB = makeCtx();
    const settings = { kontoBalance: -12345, kontoAsOf: '2026-11-10', kontoAsOfAt: null, kartaDebt: 50000, kartaAsOf: '2026-11-10', kartaLimit: 300000, kartaDueDay: 20, paydayDay: 5 };
    const sub = (e) => [e.kind, e.basket, e.source, e.isRefund, e.amount, e.reimb, e.note];
    const ids = {};
    let settled = null;
    await on('f5A', async () => {
      const rp = await D.saveEntry(ent({ kind: 'cardRepay', basket: '', amount: 20000, note: 'splata' }));
      const inc = await D.saveEntry(ent({ kind: 'income', basket: '', source: 'gotowka', amount: 3000, note: 'wplyw' }));
      const tr = await D.saveEntry(ent({ kind: 'transfer', basket: '', amount: 5000, note: 'przelew' }));
      const rb = await D.saveEntry(ent({ reimb: true, amount: 4000, note: 'sluzbowy' }));
      Object.assign(ids, { rp: rp.id, inc: inc.id, tr: tr.id, rb: rb.id });
      for (const [k, v] of Object.entries(settings)) await D.setSetting(k, v);
      const r = await S.connect(cA, SECRET, { allowMix: true });
      eq([r.ok, r.pushed], [true, 5 + 4 + Object.keys(settings).length], 'F5 A: pelny sync wyslal koszyki, 4 wpisy nowych rodzajow i ustawienia');
      const sv = srv.get('entry', rp.id).d;
      eq([sv.kind, sv.basket, sv.source, sv.isRefund], ['cardRepay', '', 'konto', false], 'serwer: pelny obiekt cardRepay (kind, pusty basket) bez filtrowania pol');
      eq([srv.get('entry', rb.id).d.reimb, srv.get('entry', inc.id).d.source], [true, 'gotowka'], 'serwer: reimb i zrodlo income');
      eq([srv.get('setting', 'kontoBalance').d.value, srv.get('setting', 'kartaDebt').d.value, srv.get('setting', 'kontoAsOfAt').d.value], [-12345, 50000, null],
        'serwer: ustawienia z wartoscia ujemna i null');
    });
    await on('f5B', async () => {
      const r = await S.connect(cB, SECRET, { allowMix: true });
      eq([r.ok, r.pushed], [true, 0], 'F5 B: connect pobral dane, nic nowego do wyslania');
      const all = await D.loadAll();
      for (const [name, id] of Object.entries(ids)) {
        const got = all.entries.find((e) => e.id === id);
        const want = srv.get('entry', id).d;
        eq([Boolean(got), got && sub(got)], [true, sub(want)], 'B: wpis ' + name + ' zgodny z serwerem (kind, basket, source, kwota, reimb)');
      }
      eq(all.entries.find((e) => e.id === ids.rp).basket, '', 'B: cardRepay z pustym basket przeszedl walidacje applyRemote');
      for (const [k, v] of Object.entries(settings)) {
        eq([k in all.settings, all.settings[k]], [true, v], 'B: ustawienie ' + k + ' = ' + JSON.stringify(v));
      }
      // B rozlicza zwrot -> sync -> A widzi
      settled = await D.settleReimb(ids.rb, { date: '2026-11-12' });
      const r2 = await S.syncNow(cB);
      eq([r2.ok, r2.pushed], [true, 2], 'B: settleReimb: wydatek i nowy income poszly w gore');
    });
    await on('f5A', async () => {
      const r = await S.syncNow(cA);
      eq([r.ok, r.pulled], [true, 2], 'A: pobral rozliczenie zwrotu (wydatek + income)');
      const all = await D.loadAll();
      const rb = all.entries.find((e) => e.id === ids.rb);
      const inc = all.entries.find((e) => e.id === settled.income.id);
      eq([rb.reimbDone, rb.reimbIncomeId === settled.income.id], ['2026-11-12', true], 'A: wydatek ma reimbDone i reimbIncomeId z B');
      eq([inc && inc.kind, inc && inc.amount, inc && inc.basket, inc && inc.note], ['income', 4000, '', 'Zwrot: sluzbowy'], 'A: income ze zwrotu na miejscu');
      // A cofa -> B widzi nagrobek income i czysty wydatek
      await D.unsettleReimb(ids.rb);
      const r2 = await S.syncNow(cA);
      eq([r2.ok, r2.pushed], [true, 2], 'A: unsettleReimb: wydatek i income-nagrobek poszly w gore');
    });
    await on('f5B', async () => {
      const r = await S.syncNow(cB);
      eq([r.ok, r.pulled], [true, 2], 'B: pobral Cofnij');
      const all = await D.loadAll();
      eq(all.entries.some((e) => e.id === settled.income.id), false, 'B: income po Cofnij znika z loadAll');
      eq((await raw('entry', settled.income.id)).d.deleted, true, 'B: income zostaje jako nagrobek');
      eq(['reimbDone' in all.entries.find((e) => e.id === ids.rb), all.entries.find((e) => e.id === ids.rb).reimb], [false, true], 'B: wydatek bez reimbDone, reimb zostaje');
      const r3 = await S.syncNow(cB);
      eq([r3.ok, r3.pulled, r3.pushed], [true, 0, 0], 'B: kolejny sync nic nie zmienia (idempotencja)');
    });
  });
} catch (err) {
  record(false, 'sync: wyjatek poza grupa', String(err && err.stack ? err.stack : err));
} finally {
  // sprzatanie: sekret, transport, nasluch, tymczasowe bazy
  try {
    D.__useDbName(devName('cleanup'));
    await S.disconnect();
  } catch { /* ignoruj */ }
  S.__setTransport(null);
  netHook = null;
  D.setChangeListener(null);
  try { localStorage.removeItem(SECRET_KEY); } catch { /* ignoruj */ }
  S.__setSecretKey(null);
  for (const name of created) {
    try { await D.__deleteDb(name); } catch { /* ignoruj */ }
  }
  D.__useDbName(null);
}

const combinedPassed = calcRes.passed + passed;
const combinedTotal = calcRes.total + total;
summaryEl.textContent = combinedPassed + '/' + combinedTotal + ' PASS (sync: ' + passed + '/' + total + ')';
summaryEl.className = combinedPassed === combinedTotal ? 'ok' : 'bad';
window.__testResult = { passed: combinedPassed, total: combinedTotal, calc: calcRes, sync: { passed, total } };
