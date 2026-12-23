// Testy F6: dwie osoby w chmurze, własne koszyki, oszczędności, plik z czatu AI. Uruchamiane z tests.html.
// Tylko liczby syntetyczne, tymczasowe bazy i atrapa serwera (żadnej sieci).
import * as D from './db.js';
import * as S from './sync.js';
import * as C from './calc.js';
import { parseStarter, planStarter, startPrompt, monthPrompt, normName } from './starter.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
while (!(window.__testResult && window.__testResult.f5)) await sleep(30); // poprzednie zestawy dzielą te same moduły

let total = 0;
let passed = 0;
const list = document.getElementById('results');
function record(ok, label, detail) {
  total += 1;
  if (ok) passed += 1;
  const li = document.createElement('li');
  li.className = ok ? 'pass' : 'fail';
  li.innerHTML = '<b>' + (ok ? 'PASS' : 'FAIL') + '</b> ';
  li.appendChild(document.createTextNode(label + (ok ? '' : ' | ' + detail)));
  list.appendChild(li);
}
function eq(a, b, label) {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  record(x === y, label, 'dostalem ' + x + ', oczekiwano ' + y);
}
async function group(name, fn) {
  const h = document.createElement('h3');
  h.textContent = name;
  list.appendChild(h);
  try { await fn(); } catch (err) { record(false, name + ': wyjatek', String(err && err.stack ? err.stack : err)); }
}
async function thrown(fn) {
  try { await fn(); return ''; } catch (err) { return err.message; }
}

const created = [];
const stamp = Date.now().toString(36);
async function on(n, fn) {
  const name = 'koszyki-test-f6-' + stamp + '-' + n;
  if (!created.includes(name)) created.push(name);
  D.__useDbName(name);
  return fn();
}

const TODAY = '2026-12-22';
const NOW = '2026-12-22T12:00:00.000Z';
let seq = 0;
const OPTS = { today: TODAY, nowIso: NOW, newId: () => (seq += 1) + '-0000-0000-0000', isPristine: D.isPristineBasket };
const file = (o) => JSON.stringify({ app: 'koszyki-start', schema: 1, ...o });
const base = (o) => ({ baskets: [], entries: [], schedules: [], occStates: [], settings: {}, ...o });
const bk = (id, kind, limit, o) => ({ id, name: id, kind, limit, order: 1, ...o });
const en = (basket, date, amount, o) => ({ id: basket + date + amount + (seq += 1), basket, date, amount, isRefund: false, source: 'konto', note: '', origin: 'manual', deleted: false, createdAt: date + 'T08:00:00.000Z', ...o });
const getB = (ms, id) => ms.baskets.find((b) => b.id === id);

try {
  await group('F6: neutralny start', () => on('fresh', async () => {
    const d = await D.loadAll();
    eq(d.baskets.map((b) => b.name), ['Stałe', 'Spożywcze', 'Jedzenie na mieście', 'Transport', 'Reszta'], 'nowa baza: 5 neutralnych koszykow');
    eq(d.baskets.every(D.isPristineBasket), true, 'koszyki startowe sa nietkniete');
    const s = await D.saveBasket({ ...d.baskets[1], limit: 100 });
    eq(D.isPristineBasket(s), false, 'po zmianie limitu juz nie');
  }));

  await group('F6: nowe i usuniete koszyki a miesiace', () => {
    const d = base({ baskets: [bk('a', 'daily', 10000), bk('n', 'daily', 5000, { since: '2026-12' }), bk('u', 'daily', 3000, { deleted: true, deletedYm: '2026-12' })] });
    eq(C.monthState('2026-11', d, TODAY).totals.limitAll, 13000, 'listopad: bez nowego koszyka, z koszykiem usunietym dopiero w grudniu');
    eq(C.monthState('2026-12', d, TODAY).totals.limitAll, 15000, 'grudzien: z nowym, bez usunietego');
    const w = { ...d, entries: [en('u', '2026-12-05', 700)] };
    const u = getB(C.monthState('2026-12', w, TODAY), 'u');
    eq([u.limit, u.spent], [0, 700], 'usuniety z wpisem w tym miesiacu: wydatek zostaje w sumach, limit nie');
    const old = getB(C.monthState('2026-11', { ...d, entries: [en('n', '2026-11-05', 700)] }, TODAY), 'n');
    eq([old.limit, old.spent], [0, 700], 'nowy koszyk z wpisem sprzed startu: wydatek widac, limit nie wchodzi');
  });

  await group('F6: oszczednosci', () => {
    const g = bk('g', 'outside', 0, { goal: 300000, saved: 50000, savedAsOf: '2026-12-10', savedAsOfAt: '2026-12-10T12:00:00.000Z' });
    const dep = (date, amount, o) => en('', date, amount, { kind: 'transfer', saving: 'g', ...o });
    const d = base({
      baskets: [bk('a', 'daily', 10000), g],
      entries: [
        dep('2026-12-09', 1111), dep('2026-12-10', 2222), // przed zdjeciem stanu
        dep('2026-12-10', 1000, { createdAt: '2026-12-10T13:00:00.000Z' }), dep('2026-12-15', 20000),
        dep('2026-12-16', 9999, { deleted: true }), dep('2026-12-16', 7777, { saving: 'inny' }),
        en('g', '2026-12-18', 5000), en('g', '2026-12-19', 500, { isRefund: true }), en('g', '2026-12-19', 800, { reimb: true }),
      ],
    });
    const ms = C.monthState('2026-12', d, TODAY);
    const b = getB(ms, 'g');
    eq(b.saving, { balance: 50000 + 1000 + 20000 - 5000 + 500, goal: 300000, asOf: '2026-12-10' }, 'stan = zdjecie + wplaty - wydatki po zdjeciu');
    eq([b.deposited, b.spent], [1111 + 2222 + 1000 + 20000, 4500], 'wplaty i wydatki miesiaca');
    eq([ms.totals.daily.spent, ms.totals.limitAll, ms.totals.daily.remaining], [0, 10000, 10000], 'oszczednosci nie ruszaja Do wydania');
    const w = bk('wyjazdy', 'outside', 0);
    const s = { wakacjeBalance: 400000, wakacjeAsOf: '2026-12-01' };
    eq(C.savingState(w, [en('wyjazdy', '2026-12-01', 1), en('wyjazdy', '2026-12-02', 100)], s).balance, 399900, 'stary cel: liczony ze starych ustawien jak dotad');
    eq(C.savingState({ ...w, saved: 100, savedAsOf: TODAY }, [], s).balance, 100, 'wlasny stan wygrywa ze starym ustawieniem');
    eq(C.savingState(bk('x', 'outside', 0), [], s).balance, null, 'inny cel bez stanu nie dziedziczy cudzego salda');
  });

  await group('F6: pole saving w bazie', () => on('saving', async () => {
    const mk = (o) => ({ date: TODAY, amount: 1000, source: 'konto', origin: 'manual', basket: '', kind: 'transfer', ...o });
    const a = await D.saveEntry(mk({ saving: 'g' }));
    eq(a.saving, 'g', 'przelew zapamietuje cel');
    eq('saving' in (await D.saveEntry({ id: a.id, saving: '' })), false, 'pusty napis czysci cel');
    const b = await D.saveEntry(mk({ saving: 'g' }));
    eq('saving' in (await D.saveEntry({ id: b.id, kind: 'expense', basket: 'spozywcze' })), false, 'zmiana na wydatek zdejmuje cel');
    eq('saving' in (await D.saveEntry(mk({ kind: 'income', saving: 'g' }))), false, 'wplyw nie ma celu');
  }));

  await group('F6: czytanie pliku z czatu', async () => {
    const p = parseStarter('Jasne, oto plik:\n```json\n' + file({ baskets: [{ name: 'Dom', type: 'codzienny', limit: '1 234,50 zł' }], payments: [{ name: 'Prąd', amount: 200.1, basket: 'Stałe', day: 5, everyMonths: 2, firstMonth: '2027-01', source: 'Karta kredytowa' }] }) + '\n```\nPowodzenia!');
    eq([p.baskets[0].limit, p.payments[0].amount, p.payments[0].source, p.payments[0].rule], [123450, 20010, 'kredyt', { type: 'monthly', day: 5, anchor: '2027-01', every: 2 }], 'blok kodu z tekstem dookola, kwoty na grosze');
    eq(parseStarter(file({ savings: [{ name: 'A' }] }).replace(/"/g, '\u201D')).savings[0].name, 'A', 'drukarskie cudzyslowy');
    for (const [t, frag, label] of [
      ['cokolwiek', 'Nie widzę', 'brak JSON'],
      ['{"app":"koszyki","schema":1}', 'kopia zapasowa', 'kopia zamiast pliku'],
      [file({}), 'pusty', 'pusty plik'],
      [file({ baskets: [{ name: 'A', limit: -5 }] }), 'limitu', 'ujemny limit'],
      [file({ baskets: [{ name: 'A' }, { name: 'ą' }] }), 'dwa razy', 'powtorzona nazwa'],
      [file({ entries: [{ date: '2026-02-30', amount: 5, basket: 'A' }] }), 'data', 'nieistniejaca data'],
      [file({ entries: [{ date: TODAY, amount: 0, basket: 'A' }] }), 'kwota', 'kwota zero'],
      [file({ entries: [{ date: TODAY, amount: 5, basket: 'A', source: 'karta' }] }), 'źródło', 'niejednoznaczne zrodlo'],
      [file({ payments: [{ name: 'A', amount: 5, basket: 'S', day: 40 }] }), 'od 1 do 31', 'zly dzien'],
    ]) eq((await thrown(() => parseStarter(t))).includes(frag), true, 'odrzucone: ' + label);
    eq(normName('  Żółć   Łódź '), 'zolc lodz', 'porownanie nazw bez ogonkow');
  });

  const START = file({
    baskets: [{ name: 'Rachunki domowe', type: 'stale' }, { name: 'spozywcze', limit: 800, hint: 'sklepy' }, { name: 'Pies', limit: 150, weekendLimit: 20 }],
    payments: [{ name: 'Czynsz', amount: 1000, basket: 'Rachunki domowe', day: 10 }, { name: 'Prąd', amount: 300, basket: 'Rachunki domowe', day: 20, everyMonths: 2, firstMonth: '2027-01' }],
    savings: [{ name: 'Rower', goal: 4000, saved: 250.5 }],
  });
  await group('F6: plik startowy w bazie', () => on('start', async () => {
    const before = await D.loadAll();
    const plan = planStarter(parseStarter(START), before, OPTS);
    eq((await D.loadAll()).baskets.length, before.baskets.length, 'podglad niczego nie zapisuje');
    eq(plan.summary.removed, ['Stałe', 'Jedzenie na mieście', 'Transport', 'Reszta'], 'nietkniete koszyki spoza pliku znikaja');
    await D.saveMany(plan);
    const d = await D.loadAll();
    const live = d.baskets.filter((b) => !b.deleted);
    eq(live.map((b) => [b.name, b.kind, b.limit]).sort(), [['Pies', 'daily', 15000], ['Rachunki domowe', 'fixed', 115000], ['Rower', 'outside', 0], ['Spożywcze', 'daily', 80000]].sort(), 'koszyki; limit rachunkow = srednia z platnosci');
    eq(live.find((b) => b.name === 'Spożywcze').id, 'spozywcze', 'dopasowanie po nazwie trafia w istniejacy koszyk');
    const ms = C.monthState('2026-12', d, TODAY);
    eq(getB(ms, live.find((b) => b.name === 'Rower').id).saving.balance, 25050, 'odlozona kwota');
    eq(ms.totals.daily.limit, 95000, 'Do wydania liczy tylko koszyki codzienne');
    const again = planStarter(parseStarter(START), d, OPTS);
    eq([again.baskets.length, again.schedules.length, again.entries.length, again.summary.nothing], [0, 0, 0, true], 'ten sam plik drugi raz nic nie zmienia');
    const higher = planStarter(parseStarter(START.replace('1000', '1100')), d, OPTS);
    eq([higher.schedules.length, higher.schedules[0].id === d.schedules.find((s) => s.name === 'Czynsz').id], [1, true], 'nowa kwota poprawia platnosc zamiast ja dublowac');
    // rachunek z pliku z pozniejszym startem nie znika z minionych miesiecy
    const later = planStarter(parseStarter(file({ payments: [{ name: 'Czynsz', amount: 1100, basket: 'Rachunki domowe', day: 10, firstMonth: '2027-03' }] })), d, OPTS);
    eq(later.schedules[0].rule.anchor, '2026-12', 'istniejaca platnosc zachowuje poczatek');
    const phase = planStarter(parseStarter(file({ payments: [{ name: 'Prąd', amount: 300, basket: 'Rachunki domowe', day: 20, everyMonths: 2, firstMonth: '2027-06' }] })), d, OPTS);
    eq(phase.schedules[0].rule.anchor, '2027-02', 'zmiana rytmu: pierwszy pasujacy miesiac od starego poczatku');
    const two = file({ payments: [{ name: 'Ubezpieczenie', amount: 120, basket: 'Rachunki domowe', day: 5 }, { name: 'Ubezpieczenie', amount: 80, basket: 'Rachunki domowe', day: 20 }] });
    const t1 = planStarter(parseStarter(two), d, OPTS);
    eq([t1.schedules.map((s) => s.amount), new Set(t1.schedules.map((s) => s.id)).size], [[12000, 8000], 2], 'dwie platnosci o tej samej nazwie zostaja dwiema');
    eq(planStarter(parseStarter(two), { ...d, schedules: d.schedules.concat(t1.schedules) }, OPTS).summary.nothing, true, 'i drugi raz nic nie dodaja');
    eq((await thrown(() => planStarter(parseStarter(file({ payments: [{ name: 'X', amount: 5, basket: 'Pies', day: 1 }] })), d, OPTS))).includes('nie jest na rachunki'), true, 'rachunek w koszyku codziennym odrzucony');
  }));

  await group('F6: rodzaj z pliku dla koszyka startowego', () => on('kind', async () => {
    const plan = planStarter(parseStarter(file({ baskets: [{ name: 'Transport', type: 'stale' }], payments: [{ name: 'Bilet', amount: 110, basket: 'Transport', day: 1 }] })), await D.loadAll(), OPTS);
    const t = plan.baskets.find((b) => b.id === 'transport');
    eq([t.kind, t.limit, 'since' in t], ['fixed', 11000, false], 'nietkniety Transport przyjmuje rodzaj rachunkow');
  }));

  await group('F6: kopia zapasowa a wlasciciel', async () => {
    let own; let old;
    await on('bk1', async () => {
      await D.saveEntry({ date: TODAY, amount: 100, basket: 'transport', source: 'konto' });
      old = (await D.exportBackup()).text;
      await D.setMeta('owner', 1);
      own = (await D.exportBackup()).text;
      eq([JSON.parse(old).owner, JSON.parse(own).owner], [undefined, 1], 'kopia zapisuje wlasciciela, gdy jest znany');
      eq((await D.importBackup(own, { askMix: true })).added, 0, 'wlasna kopia wchodzi bez pytania');
    });
    await on('bk2', async () => {
      await D.setMeta('owner', 2);
      eq((await thrown(() => D.importBackup(own))).includes('innej osoby'), true, 'kopia innej osoby odrzucona');
      eq((await thrown(() => D.importBackup(old, { askMix: true }))).includes('Twoja'), true, 'kopia bez wlasciciela wymaga potwierdzenia');
      eq((await D.loadAll()).entries.length, 0, 'nic nie weszlo');
    });
    await on('bk3', async () => {
      await D.importBackup(own, { askMix: true });
      eq([(await D.loadAll()).entries.length, await D.getMeta('owner')], [1, 1], 'czysty telefon przyjmuje kopie razem z wlascicielem');
    });
    await on('bk4', async () => {
      eq(await D.hasLocalData(), false, 'swiezy telefon nie ma danych');
      await D.setSetting('onboarded', true);
      eq(await D.hasLocalData(), false, 'samo przejscie powitania to nie dane');
      await D.setSetting('kontoBalance', 100);
      eq(await D.hasLocalData(), true, 'saldo konta to juz dane');
    });
    await on('bk5', async () => {
      await D.saveBasket({ id: 'b-1', kind: 'daily', name: 'Pies', limit: 0, order: 9 });
      eq(await D.hasLocalData(), true, 'wlasny koszyk bez limitu to juz dane');
    });
  });

  await group('F6: plik nie rusza koszykow w uzyciu', () => on('used', async () => {
    await D.saveEntry({ date: TODAY, amount: 100, basket: 'transport', source: 'konto' });
    await D.saveBasket({ ...(await D.loadAll()).baskets.find((b) => b.id === 'reszta'), limit: 5000 });
    const plan = planStarter(parseStarter(file({ baskets: [{ name: 'Pies', limit: 1 }] })), await D.loadAll(), OPTS);
    eq(plan.summary.removed, ['Spożywcze', 'Jedzenie na mieście'], 'zostaja: z wpisem, z limitem i jedyny koszyk na rachunki');
  }));

  await group('F6: wydatki z wyciagu', async () => {
    const sch = { id: 'cz', basket: 'stale', name: 'Czynsz', amount: 100000, source: 'konto', active: true, rule: { type: 'monthly', day: 10, anchor: '2026-01' } };
    const d = base({
      baskets: [bk('stale', 'fixed', 1), bk('jedzenie', 'daily', 1)], schedules: [sch],
      entries: [en('jedzenie', '2026-12-05', 2000), en('jedzenie', '2026-12-06', 2000), en('jedzenie', '2026-12-08', 3000, { source: 'kredyt' })],
    });
    const row = (date, amount, o) => ({ date, amount, basket: 'Jedzenie', source: 'konto', ...o });
    const run = (rows, data) => planStarter(parseStarter(file({ entries: rows })), data || d, OPTS);
    eq(run([row('2026-12-05', 20), row('2026-12-06', 20), row('2026-12-07', 20)]).summary.duplicates, 2, 'dwa wpisy pochlaniaja dwie powtorki, trzeci zakup zostaje');
    eq(run([row('2026-12-08', 20), row('2026-12-10', 20)]).summary.duplicates, 1, 'do 3 dni obok to powtorka, dalej juz nie');
    eq(run([row('2026-12-08', 30)]).summary.duplicates, 0, 'inne zrodlo to inny zakup');
    eq(run([row('2026-12-05', 20, { refund: true })]).summary.duplicates, 0, 'zwrot nie jest powtorka zakupu');
    const r = run([{ date: '2026-12-11', amount: 1000, basket: 'stale', note: 'Czynsz' }, row('2026-12-12', 10.99, { note: 'Sklep' }), row('2026-12-13', 5, { refund: true }), row('2027-01-02', 5)]);
    eq([r.summary.entries, r.summary.entriesSum, r.summary.confirmed, r.summary.future], [3, 100000 + 1099 - 500, 1, 1], 'suma netto, rachunek potwierdzony, przyszlosc pominieta');
    eq(r.entries[0].occId, 'cz@2026-12', 'wydatek z wyciagu potwierdza zaplanowany czynsz');
    const after = { ...d, entries: d.entries.concat(r.entries) };
    const f = getB(C.monthState('2026-12', after, TODAY), 'stale');
    eq([f.spent, f.planned], [100000, 0], 'czynsz nie liczy sie podwojnie');
    eq(run([{ date: '2026-12-11', amount: 1000, basket: 'stale' }, row('2026-12-12', 10.99), row('2026-12-13', 5, { refund: true })], after).summary.entries, 0, 'ten sam wyciag drugi raz: zero nowych');
    eq((await thrown(() => run([row('2026-12-01', 1, { basket: 'Nie ma' })]))).includes('nie ma koszyka'), true, 'nieznany koszyk: blad zamiast zgadywania');
    const cash = C.cashState({ ...after, settings: { kontoBalance: 500000, kontoAsOf: '2026-12-12', kontoAsOfAt: '2026-12-12T09:00:00.000Z' } }, TODAY);
    eq(cash.konto.balance, 500000 + 500, 'wydatek z dnia wpisania salda nie schodzi z konta drugi raz');
  });

  await group('F6: instrukcje dla czatu', () => {
    const p1 = startPrompt(TODAY);
    const p2 = monthPrompt(TODAY, [{ name: 'Dom "nowy"', hint: 'meble' }]);
    const sample = (p) => p.slice(p.indexOf('\n{\n'));
    eq(parseStarter(sample(p1)).baskets.length, 2, 'wzor z instrukcji startowej przechodzi kontrole');
    eq(parseStarter(sample(p2)).entries[0].basket, 'Dom "nowy"', 'wzor z instrukcji miesiecznej tez, z nazwa koszyka uzytkownika');
    eq(planStarter(parseStarter(sample(p1)), base({ baskets: [] }), OPTS).summary.savings[0].saved, 500, 'wzor da sie wczytac');
  });

  await group('F6: czy plan sie spina', () => {
    const plan = (o) => planStarter(parseStarter(file(o)), base({}), OPTS).summary.month;
    const o = { baskets: [{ name: 'Rachunki', type: 'stale', limit: 100 }, { name: 'Jedzenie', limit: 500 }, { name: 'Auto', type: 'planowane' }], payments: [{ name: 'Czynsz', amount: 300, basket: 'Rachunki', day: 1 }, { name: 'OC', amount: 1200, basket: 'Auto', day: 1, everyMonths: 12 }] };
    eq(plan({ ...o, income: 800 }), { income: 80000, bills: 40000, daily: 50000, left: -10000 }, 'rachunki 300 + OC 100 + jedzenie 500 przy dochodzie 800: brakuje 100');
    eq(plan(o).left, null, 'bez dochodu nie udajemy, ze sie spina');
    eq(plan({ savings: [{ name: 'Rower' }] }), undefined, 'sam cel: bez podsumowania miesiaca');
  });

  // ---------- dwie osoby ----------
  await group('F6: dwie osoby w jednej chmurze', async () => {
    const people = { 'haslo-pierwszej-osoby': 1, 'haslo-drugiej-osoby': 2 };
    const rows = new Map();
    let clock = Date.now();
    let pushes = 0;
    let legacy = false; // baza sprzed wersji 2: bez pola owner
    S.__setSecretKey('koszyki.test.f6');
    S.__setTransport(async (rpc, b) => {
      const owner = people[b.p_secret];
      if (!owner) return { status: 403, json: { message: 'unauthorized' } };
      if (rpc === 'koszyki_push') {
        pushes += 1;
        let n = 0;
        for (const r of b.p_recs) {
          const k = owner + '|' + r.k + '|' + r.id;
          const cur = rows.get(k);
          if (!cur || Date.parse(cur.u) < Date.parse(r.u)) { rows.set(k, { owner, u: r.u, at: (clock += 1), rec: { k: r.k, id: r.id, d: JSON.parse(JSON.stringify(r.d)) } }); n += 1; }
        }
        return { status: 200, json: n };
      }
      const since = b.p_since ? Date.parse(b.p_since) : 0;
      const all = [...rows.values()].filter((r) => r.owner === owner && r.at > since).sort((x, y) => x.at - y.at);
      const page = all.slice(0, b.p_limit);
      return { status: 200, json: { recs: page.map((r) => r.rec), cursor: page.length ? new Date(page[page.length - 1].at).toISOString() : null, more: all.length > page.length, ...(legacy ? {} : { owner }) } };
    });
    const ctx = { ui: { tab: 'home' }, reload: async () => {} };
    const T = 'haslo-pierwszej-osoby';
    const K = 'haslo-drugiej-osoby';
    const entry = (note) => D.saveEntry({ date: TODAY, amount: 1000, basket: 'spozywcze', source: 'konto', note });
    const notes = async () => (await D.loadAll()).entries.map((e) => e.note).sort();

    await on('T', async () => { await entry('wpis T'); legacy = true; eq((await S.connect(ctx, T)).kind, 'mix', 'telefon z danymi pyta takze przy starej bazie'); eq((await S.connect(ctx, T, { allowMix: true })).ok, true, 'pierwsza osoba laczy sie jeszcze ze stara baza'); eq(await D.getMeta('owner'), null, 'stara baza nie podaje wlasciciela'); legacy = false; await S.syncNow(ctx); eq(await D.getMeta('owner'), 1, 'po migracji telefon zapamietuje wlasciciela przy zwyklym syncu'); await S.disconnect(); });
    await on('K', async () => {
      eq((await S.connect(ctx, K)).ok, true, 'druga osoba laczy sie z pusta chmura');
      await entry('wpis K');
      await S.syncNow(ctx);
      eq(await notes(), ['wpis K'], 'druga osoba widzi tylko swoje');
      await S.disconnect();
      const n = pushes;
      const size = rows.size;
      const r = await S.connect(ctx, T);
      eq([r.ok, r.kind, S.isConfigured()], [false, 'owner', false], 'haslo pierwszej osoby na telefonie drugiej: odmowa');
      eq([pushes, rows.size, await notes()], [n, size, ['wpis K']], 'nic nie wyslane, nic nie pobrane');
      const forced = await S.connect(ctx, T, { allowMix: true });
      eq(forced.kind, 'owner', 'potwierdzenie laczenia nie omija blokady wlasciciela');
    });
    await on('T', async () => { await S.connect(ctx, T); eq(await notes(), ['wpis T'], 'pierwsza osoba dalej widzi tylko swoje'); await S.disconnect(); });
    await on('mix', async () => {
      await entry('wpis bez chmury');
      const n = pushes;
      const r = await S.connect(ctx, T);
      eq([r.kind, S.isConfigured(), pushes], ['mix', false, n], 'telefon z danymi i pelna chmura: najpierw pytanie');
      eq((await S.connect(ctx, T, { allowMix: true })).ok, true, 'po potwierdzeniu laczy');
      eq(await notes(), ['wpis T', 'wpis bez chmury'], 'polaczone dopiero po zgodzie');
      await S.disconnect();
    });
    await on('pusta', async () => {
      await entry('wpis T bez wlasciciela');
      people['haslo-trzeciej-osoby'] = 3;
      const n = pushes;
      const r = await S.connect(ctx, 'haslo-trzeciej-osoby');
      eq([r.kind, pushes, S.isConfigured()], ['mix', n, false], 'dane na telefonie i pusta chmura innego hasla: najpierw pytanie');
    });
    await on('odtworzenie', async () => {
      const r = await S.restoreFromCloud(ctx, K);
      eq([r.ok, await notes()], [true, ['wpis K']], 'nowy telefon drugiej osoby odtwarza jej dane bez pytania');
      eq((await D.loadAll()).baskets.length, 5, 'koszyki startowe sie nie dubluja');
      await S.disconnect();
    });
    eq([...rows.values()].filter((r) => r.rec.k === 'entry').map((r) => [r.owner, r.rec.d.note]).sort(), [[1, 'wpis T'], [1, 'wpis bez chmury'], [2, 'wpis K']].sort(), 'na serwerze kazdy wpis u swojego wlasciciela');
  });
} catch (err) {
  record(false, 'F6: wyjatek poza grupa', String(err && err.stack ? err.stack : err));
} finally {
  S.__setTransport(null);
  try { localStorage.removeItem('koszyki.test.f6'); } catch { /* ignoruj */ }
  S.__setSecretKey(null);
  D.setChangeListener(null);
  for (const name of created) {
    try { await D.__deleteDb(name); } catch { /* ignoruj */ }
  }
  D.__useDbName(null);
}

const prev = window.__testResult;
const p = prev.passed + passed;
const t = prev.total + total;
const summaryEl = document.getElementById('summary');
summaryEl.textContent = p + '/' + t + ' PASS (F6: ' + passed + '/' + total + ')';
summaryEl.className = p === t ? 'ok' : 'bad';
window.__testResult = { ...prev, passed: p, total: t, f6: { passed, total } };

// F9: brakująca wysokość okna na iPhonie (dolny pasek nad krawędzią ekranu)
{
  const { screenGap } = await import('./ui/screen.js');
  const ios = { standalone: true, iw: 402, ih: 812, sw: 402, sh: 874 };
  const cases = [
    [screenGap(ios), 62, 'brakuje strefy zegara'],
    [screenGap({ ...ios, ih: 874 }, 62), 0, 'pelne okno: bez poprawki'],
    [screenGap({ ...ios, ih: 480 }, 62), 62, 'klawiatura nie zmienia poprawki'],
    [screenGap({ ...ios, iw: 874, ih: 402 }, 62), 0, 'poziomo: bez poprawki'],
    [screenGap({ ...ios, standalone: false }, 62), 0, 'zwykla przegladarka: bez poprawki'],
  ];
  const { swipeTarget } = await import('./ui/swipe.js');
  const T = ['home', 'hist', 'month', 'set'];
  cases.push(
    [swipeTarget(T, 'home', -150, 0, 402), 'hist', 'w lewo: nastepna zakladka'],
    [swipeTarget(T, 'month', 150, 0, 402), 'hist', 'w prawo: poprzednia'],
    [swipeTarget(T, 'home', 200, 1, 402), null, 'przed pierwsza nic nie ma'],
    [swipeTarget(T, 'set', -200, -1, 402), null, 'za ostatnia nic nie ma'],
    [swipeTarget(T, 'hist', -60, 0, 402), null, 'za krotko: zostaje'],
    [swipeTarget(T, 'hist', -60, -0.8, 402), 'month', 'krotkie machniecie wystarczy'],
    [swipeTarget(T, 'hist', -60, 0.8, 402), null, 'cofniecie palca anuluje'],
  );
  const ok = cases.filter(([a, b]) => a === b).length;
  cases.forEach(([a, b, n]) => { if (a !== b) console.error('F9 ' + n + ': ' + a + ' zamiast ' + b); });
  const r = window.__testResult;
  window.__testResult = { ...r, passed: r.passed + ok, total: r.total + cases.length, f9: { passed: ok, total: cases.length } };
  summaryEl.textContent = window.__testResult.passed + '/' + window.__testResult.total + ' PASS (F9: ' + ok + '/' + cases.length + ')';
  summaryEl.className = window.__testResult.passed === window.__testResult.total ? 'ok' : 'bad';
}
