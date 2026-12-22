// Testy F5 (db.js): rodzaje wpisów (expense / cardRepay / income / transfer), pole reimb, settleReimb / unsettleReimb,
// nowe klucze ustawień (konto, karta, wypłata) w sync / kopii, nowe kolumny CSV. Uruchamiane z tests.html.
// Tylko liczby syntetyczne. Wszystko na tymczasowych bazach IDB (nigdy 'koszyki': ta sama origin co prawdziwa appka).
//
// Import poniżej celowo: db.js ma jedną globalną nazwę bazy (__useDbName), więc te testy nie mogą biec równolegle
// z sync.test.js. Moduł z top-level await opóźnia zależne moduły, czyli ten plik startuje dopiero po sync.test.js.
import './sync.test.js';
import * as D from './db.js';

const EPOCH = '1970-01-01T00:00:00.000Z';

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

const iso = (ms) => new Date(ms).toISOString();
const tm = (s) => Date.parse(s);
/** Komunikat błędu rzuconego przez fn albo null, gdy nie rzuciła. */
async function errOf(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e && e.message ? e.message : String(e);
  }
}

// ---------- tymczasowe bazy ----------
const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const created = [];
function devName(n) {
  const name = 'koszyki-test-f5-' + stamp + '-' + n;
  if (!created.includes(name)) created.push(name);
  return name;
}
async function on(n, fn) {
  D.__useDbName(devName(n));
  return fn();
}

const ent = (extra) => ({ amount: 1234, basket: 'spozywcze', source: 'konto', date: '2026-11-05', origin: 'manual', note: 'n', ...extra });
const raw = async (k, id) => (await D.collectChanges(null)).recs.find((r) => r.k === k && r.id === id);
const findEntry = async (id) => (await D.loadAll()).entries.find((e) => e.id === id);
const countEntries = async () => (await D.loadAll()).entries.length;
const mkBackup = (over) => JSON.stringify({ app: 'koszyki', schema: 1, exportedAt: EPOCH, baskets: [], entries: [], schedules: [], occStates: [], settings: {}, ...over });
const FIELDS = ['kind', 'basket', 'source', 'isRefund', 'amount', 'reimb', 'reimbDone', 'reimbIncomeId', 'note', 'occId', 'deleted'];
const pick = (e) => FIELDS.map((f) => (e[f] === undefined ? null : e[f]));

// Zabezpieczenie: nic w tym pliku nie może trafić na bazę 'koszyki'.
D.__useDbName(devName('init'));
const summaryEl = document.getElementById('summary');
const prev = window.__testResult || { passed: 0, total: 0 };
summaryEl.textContent = prev.passed + '/' + prev.total + ' PASS (F5: trwa...)';

try {
  // ================= 1. saveEntry: rodzaje wpisów =================
  await group('F5 1: saveEntry, rodzaje wpisow', async () => {
    await on('k1', async () => {
      // cardRepay: czyszczenie pól
      const rp = await D.saveEntry(ent({ kind: 'cardRepay', basket: 'spozywcze', source: 'revolut', isRefund: true, occId: 'x@2026-11', amount: 20000, note: 'splata' }));
      eq([rp.kind, rp.basket, rp.source, rp.isRefund, 'occId' in rp, 'reimb' in rp], ['cardRepay', '', 'konto', false, false, false],
        'cardRepay: basket "", source konto, isRefund false, bez occId i reimb');
      const rpStored = await findEntry(rp.id);
      eq([rpStored.kind, rpStored.basket, rpStored.source, rpStored.amount], ['cardRepay', '', 'konto', 20000], 'cardRepay zapisany w bazie');
      const rpEdit = await D.saveEntry({ id: rp.id, amount: 999 });
      eq([rpEdit.kind, rpEdit.basket, rpEdit.source, rpEdit.amount, rpEdit.id === rp.id], ['cardRepay', '', 'konto', 999, true], 'edycja kwoty cardRepay zachowuje rodzaj i czyste pola');
      eq(await errOf(() => D.saveEntry(ent({ kind: 'cardRepay', basket: '', amount: 0 }))), 'Kwota musi być większa od zera.', 'cardRepay: kwota 0 odrzucona');
      eq(await errOf(() => D.saveEntry(ent({ kind: 'cardRepay', basket: '', amount: -5 }))), 'Kwota musi być większa od zera.', 'cardRepay: kwota ujemna odrzucona');
      eq(await errOf(() => D.saveEntry(ent({ kind: 'cardRepay', basket: '', date: '2026-13-40' }))), 'Data jest niepoprawna.', 'cardRepay: zla data odrzucona');
      const rpNoBasket = await D.saveEntry({ kind: 'cardRepay', amount: 100, date: '2026-11-06', origin: 'manual' });
      eq([rpNoBasket.basket, rpNoBasket.source], ['', 'konto'], 'cardRepay bez basket i source: uzupelnione');

      // income
      const i1 = await D.saveEntry({ kind: 'income', amount: 3000, date: '2026-11-06', origin: 'manual', note: 'wyplata testowa' });
      eq([i1.kind, i1.basket, i1.source, i1.isRefund], ['income', '', 'konto', false], 'income: bez basket i source -> basket "", source konto');
      const i2 = await D.saveEntry(ent({ kind: 'income', basket: 'spozywcze', source: 'revolut', isRefund: true }));
      eq([i2.basket, i2.source, i2.isRefund], ['', 'revolut', false], 'income: zrodlo z 4 zachowane, basket i isRefund wyczyszczone');
      eq(await errOf(() => D.saveEntry(ent({ kind: 'income', basket: '', source: 'bitcoin' }))), 'Wybierz źródło płatności.', 'income: nieznane zrodlo odrzucone');
      const i3 = await D.saveEntry(ent({ kind: 'income', basket: '', reimb: true }));
      eq(['reimb' in i3, i3.kind], [false, 'income'], 'income z reimb: pole czyszczone przy zapisie');

      // transfer
      const t1 = await D.saveEntry(ent({ kind: 'transfer', basket: 'reszta', source: 'gotowka', amount: 5000 }));
      eq([t1.kind, t1.basket, t1.source, t1.isRefund], ['transfer', '', 'konto', false], 'transfer: source wymuszone na konto, basket wyczyszczony');
      eq(await errOf(() => D.saveEntry(ent({ kind: 'transfer', basket: '', amount: -1 }))), 'Kwota musi być większa od zera.', 'transfer: kwota ujemna odrzucona');

      // nieznany rodzaj
      eq(await errOf(() => D.saveEntry(ent({ kind: 'bogus' }))), 'Nieznany rodzaj wpisu.', 'nieznany kind odrzucony');

      // expense: bez zmian względem F1
      const x1 = await D.saveEntry(ent({ note: 'zwykly' }));
      eq(['kind' in x1, 'reimb' in x1, x1.basket], [false, false, 'spozywcze'], 'zwykly wydatek: bez kind i reimb (jak dotad)');
      const x2 = await D.saveEntry(ent({ kind: 'expense' }));
      eq([x2.kind, x2.basket], ['expense', 'spozywcze'], 'kind "expense" jawnie: ok');
      eq(await errOf(() => D.saveEntry(ent({ basket: '' }))), 'Wybierz koszyk.', 'expense bez koszyka odrzucony');
      eq(await errOf(() => D.saveEntry(ent({ basket: 'nie-ma-takiego' }))), 'Taki koszyk nie istnieje.', 'expense z nieistniejacym koszykiem odrzucony');
      eq(await errOf(() => D.saveEntry(ent({ kind: 'expense', basket: 'nie-ma-takiego' }))), 'Taki koszyk nie istnieje.', 'expense (jawny kind) z nieistniejacym koszykiem odrzucony');

      // reimb na expense
      const r1 = await D.saveEntry(ent({ reimb: true }));
      eq(r1.reimb, true, 'expense reimb:true zapisany');
      const r2 = await D.saveEntry(ent({ reimb: 1 }));
      eq(r2.reimb, true, 'reimb znormalizowany do true');
      const r3 = await D.saveEntry(ent({ reimb: false }));
      eq('reimb' in r3, false, 'reimb:false: pole usuniete');
      const r4 = await D.saveEntry({ id: r1.id, reimb: false });
      eq(['reimb' in r4, r4.basket, r4.amount], [false, 'spozywcze', 1234], 'saveEntry({id, reimb:false}) zdejmuje flage i nie rusza reszty ("Nie wroci")');
      const r5 = await D.saveEntry({ id: r1.id, reimb: true });
      eq(r5.reimb, true, 'saveEntry({id, reimb:true}) przywraca flage (Cofnij)');

      // zmiana rodzaju istniejącego wpisu (reimb → income i z powrotem)
      const sw = await D.saveEntry({ id: r1.id, kind: 'income' });
      eq([sw.kind, sw.basket, 'reimb' in sw, sw.isRefund, sw.id === r1.id], ['income', '', false, false, true], 'expense z reimb -> income: basket "", reimb wyczyszczone');
      eq(await errOf(() => D.saveEntry({ id: r1.id, kind: 'expense' })), 'Wybierz koszyk.', 'income -> expense bez koszyka: blad');
      const back = await D.saveEntry({ id: r1.id, kind: 'expense', basket: 'reszta' });
      eq([back.kind, back.basket, 'reimb' in back], ['expense', 'reszta', false], 'income -> expense z koszykiem: ok');

      // wpis z occId (potwierdzenie płatności): zmiana rodzaju zabroniona
      const oc = await D.saveEntry(ent({ basket: 'stale', origin: 'schedule', occId: 'sch-1@2026-11', note: 'czynsz' }));
      const MSG = 'Potwierdzenia płatności nie da się zmienić na inny rodzaj wpisu.';
      for (const kind of ['cardRepay', 'income', 'transfer']) {
        eq(await errOf(() => D.saveEntry({ id: oc.id, kind })), MSG, 'wpis z occId -> ' + kind + ': blad');
      }
      const still = await findEntry(oc.id);
      eq([still.kind, still.basket, still.occId, still.amount], [undefined, 'stale', 'sch-1@2026-11', 1234], 'po odrzuconej zmianie rodzaju wpis nietkniety');
      const ocEdit = await D.saveEntry({ id: oc.id, note: 'nowa notka' });
      eq([ocEdit.note, ocEdit.occId, ocEdit.basket], ['nowa notka', 'sch-1@2026-11', 'stale'], 'edycja wpisu z occId bez zmiany rodzaju dziala');
      const ocEdit2 = await D.saveEntry({ id: oc.id, kind: 'expense', note: 'jeszcze raz' });
      eq([ocEdit2.kind, ocEdit2.occId], ['expense', 'sch-1@2026-11'], 'wpis z occId: jawny kind expense (ten sam rodzaj) dozwolony');
      // nowy (bez istniejącego) cardRepay z occId: occId czyszczony, nie błąd
      const ocNew = await D.saveEntry(ent({ kind: 'cardRepay', basket: '', occId: 'sch-2@2026-11' }));
      eq('occId' in ocNew, false, 'nowy cardRepay z occId: occId usuniety');
    });
  });

  // ================= 2. walidacja kształtu przez applyRemote =================
  await group('F5 2: walidacja wpisow z chmury (applyRemote)', async () => {
    await on('v1', async () => {
      const rem = (id, over) => ({ id, date: '2026-11-05', amount: 1000, isRefund: false, basket: '', source: 'konto', note: '', origin: 'manual', deleted: false, createdAt: EPOCH, updatedAt: '2026-11-06T10:00:00.000Z', ...over });
      const cases = [
        ['r-ok-card', { kind: 'cardRepay' }, true],
        ['r-ok-income', { kind: 'income', source: 'revolut' }, true],
        ['r-ok-transfer', { kind: 'transfer' }, true],
        ['r-ok-reimb', { kind: 'expense', basket: 'spozywcze', reimb: true }, true],
        ['r-ok-reimbdone', { basket: 'spozywcze', reimb: true, reimbDone: '2026-11-12', reimbIncomeId: 'r-ok-income' }, true],
        ['r-bad-card-basket', { kind: 'cardRepay', basket: 'spozywcze' }, false],
        ['r-bad-card-nullbasket', { kind: 'cardRepay', basket: null }, false],
        ['r-bad-card-source', { kind: 'cardRepay', source: 'revolut' }, false],
        ['r-bad-transfer-source', { kind: 'transfer', source: 'gotowka' }, false],
        ['r-bad-income-reimb', { kind: 'income', reimb: true }, false],
        ['r-bad-kind', { kind: 'bogus' }, false],
        ['r-bad-amount', { kind: 'income', amount: 0 }, false],
        ['r-bad-reimbdone', { basket: 'spozywcze', reimb: true, reimbDone: 'jutro' }, false],
        ['r-bad-income-source', { kind: 'income', source: 'bitcoin' }, false],
        ['r-bad-expense-nobasket', { kind: 'expense' }, false],
      ];
      const okCount = cases.filter((c) => c[2]).length;
      const res = await D.applyRemote(cases.map((c) => ({ k: 'entry', id: c[0], d: rem(c[0], c[1]) })));
      eq(res, { applied: okCount, skipped: 0, invalid: cases.length - okCount }, 'applyRemote: poprawne wpisy przyjete, niepoprawne liczone jako invalid');
      for (const [id, , ok] of cases) {
        eq(Boolean(await raw('entry', id)), ok, 'applyRemote ' + id + (ok ? ': zapisany' : ': odrzucony'));
      }
      const card = await raw('entry', 'r-ok-card');
      eq([card.d.kind, card.d.basket], ['cardRepay', ''], 'zapisany cardRepay z chmury ma kind i pusty basket');
    });
  });

  // ================= 3. settleReimb / unsettleReimb =================
  await group('F5 3: settleReimb i unsettleReimb', async () => {
    await on('z1', async () => {
      let hits = 0;
      D.setChangeListener(() => { hits += 1; });
      const rb = await D.saveEntry(ent({ reimb: true, amount: 4000, note: 'Test', basket: 'transport' }));
      hits = 0;
      const res = await D.settleReimb(rb.id, { date: '2026-11-12' });
      eq(hits, 1, 'settleReimb odpala nasluch raz');
      const inc = res.income;
      eq([inc.kind, inc.basket, inc.source, inc.amount, inc.date, inc.note, inc.origin, inc.isRefund, inc.deleted],
        ['income', '', 'konto', 4000, '2026-11-12', 'Zwrot: Test', 'manual', false, false], 'settleReimb: wpis income (konto, kwota z wydatku, notka "Zwrot: ...")');
      eq([res.entry.id === rb.id, res.entry.reimbDone, res.entry.reimbIncomeId === inc.id, res.entry.reimb], [true, '2026-11-12', true, true],
        'settleReimb: wydatek ma reimbDone i reimbIncomeId, reimb zostaje');
      eq(tm(res.entry.updatedAt) > tm(rb.updatedAt), true, 'settleReimb: wydatek ma nowsze updatedAt');
      eq(typeof inc.id === 'string' && inc.id.length > 0 && inc.id !== rb.id, true, 'income ma wlasne id');
      const stored = await findEntry(rb.id);
      const storedInc = await findEntry(inc.id);
      eq([stored.reimbDone, stored.reimbIncomeId === inc.id, stored.basket], ['2026-11-12', true, 'transport'], 'wydatek zapisany w bazie z reimbDone');
      eq([storedInc && storedInc.kind, storedInc && storedInc.amount], ['income', 4000], 'income zapisany w bazie (widoczny w loadAll)');

      // błędy: nic nie powstaje
      const n0 = await countEntries();
      eq(await errOf(() => D.settleReimb(rb.id, { date: '2026-11-13' })), 'Zwrot tego wpisu jest już rozliczony.', 'drugie rozliczenie tego samego wpisu: blad');
      const plain = await D.saveEntry(ent({ note: 'bez zwrotu' }));
      const n1 = await countEntries();
      const notReimb = (m) => typeof m === 'string' && m.startsWith('Ten wpis nie jest oznaczony');
      eq(notReimb(await errOf(() => D.settleReimb(plain.id, { date: '2026-11-13' }))), true, 'zwykly wydatek (bez reimb): blad');
      eq(notReimb(await errOf(() => D.settleReimb(inc.id, { date: '2026-11-13' }))), true, 'wpis income: blad');
      eq(await errOf(() => D.settleReimb('nie-ma', { date: '2026-11-13' })), 'Nie znaleziono wpisu.', 'nieznane id: blad');
      const rb2 = await D.saveEntry(ent({ reimb: true, amount: 2000, note: 'Drugi' }));
      const n2 = await countEntries();
      eq(await errOf(() => D.settleReimb(rb2.id, { date: '2026-13-40' })), 'Data zwrotu jest niepoprawna.', 'zla data: blad');
      eq(await errOf(() => D.settleReimb(rb2.id)), 'Data zwrotu jest niepoprawna.', 'brak opcji (bez daty): blad');
      eq(await errOf(() => D.settleReimb(rb2.id, { date: '2026-11-13', amount: 0 })), 'Kwota zwrotu musi być większa od zera.', 'kwota 0: blad');
      eq(await errOf(() => D.settleReimb(rb2.id, { date: '2026-11-13', amount: -1 })), 'Kwota zwrotu musi być większa od zera.', 'kwota ujemna: blad');
      eq(await errOf(() => D.settleReimb(rb2.id, { date: '2026-11-13', amount: 12.5 })), 'Kwota zwrotu musi być większa od zera.', 'kwota niecalkowita: blad');
      eq([await countEntries(), (await findEntry(rb2.id)).reimbDone], [n2, undefined], 'bledy nie tworza wpisow ani nie ruszaja wydatku');
      eq([n1 - n0, n2 - n1], [1, 1], 'kontrola liczenia wpisow w tescie');
      const rb3 = await D.saveEntry(ent({ reimb: true, note: 'Skasowany' }));
      await D.deleteEntry(rb3.id);
      eq(await errOf(() => D.settleReimb(rb3.id, { date: '2026-11-13' })), 'Nie znaleziono wpisu.', 'usuniety wydatek: blad');

      // kwota częściowa, pusta notka
      const part = await D.settleReimb(rb2.id, { date: '2026-11-13', amount: 1500 });
      eq([part.income.amount, part.income.date, part.income.note], [1500, '2026-11-13', 'Zwrot: Drugi'], 'settleReimb z wlasna kwota');
      const rb4 = await D.saveEntry(ent({ reimb: true, note: '' }));
      const noNote = await D.settleReimb(rb4.id, { date: '2026-11-14' });
      eq(noNote.income.note, 'Zwrot:', 'pusta notka wydatku: "Zwrot:"');

      // unsettleReimb ("Cofnij")
      hits = 0;
      const u = await D.unsettleReimb(rb.id);
      eq(hits, 1, 'unsettleReimb odpala nasluch raz');
      eq([u.income.id === inc.id, u.income.deleted, 'reimbDone' in u.entry, 'reimbIncomeId' in u.entry, u.entry.reimb], [true, true, false, false, true],
        'unsettleReimb: income usuniety miekko, reimbDone i reimbIncomeId wyczyszczone, reimb zostaje');
      const afterU = await D.loadAll();
      eq([afterU.entries.some((e) => e.id === inc.id), 'reimbDone' in afterU.entries.find((e) => e.id === rb.id)], [false, false], 'po Cofnij: income znika z loadAll, wydatek bez reimbDone');
      eq((await raw('entry', inc.id)).d.deleted, true, 'income zostaje w bazie jako nagrobek (deleted:true)');
      hits = 0;
      const u2 = await D.unsettleReimb(rb.id);
      eq([u2.income, hits, u2.entry.updatedAt === u.entry.updatedAt], [null, 0, true], 'unsettleReimb bez rozliczenia: no-op (bez zapisu i nasluchu)');
      eq(await errOf(() => D.unsettleReimb('nie-ma')), 'Nie znaleziono wpisu.', 'unsettleReimb: nieznane id: blad');
      const again = await D.settleReimb(rb.id, { date: '2026-11-14' });
      eq([again.income.id !== inc.id, again.entry.reimbDone, again.income.amount], [true, '2026-11-14', 4000], 'po Cofnij mozna rozliczyc ponownie (nowy income)');
      D.setChangeListener(null);
    });
  });

  // ================= 4. ustawienia: konto, karta, wypłata =================
  await group('F5 4: nowe klucze ustawien w sync i kopii', async () => {
    const vals = {
      kontoBalance: -2500,
      kontoAsOf: '2026-11-10',
      kontoAsOfAt: '2026-11-10T12:00:00.000Z',
      kartaDebt: -700,
      kartaAsOf: '2026-11-10',
      kartaAsOfAt: null,
      kartaLimit: 300000,
      kartaDueDay: 20,
      paydayDay: 5,
    };
    let backupText = null;
    let seeded = [];
    await on('s1', async () => {
      let hits = 0;
      D.setChangeListener(() => { hits += 1; });
      for (const [k, v] of Object.entries(vals)) {
        hits = 0;
        await D.setSetting(k, v);
        eq(hits, 1, 'setSetting(' + k + ') odpala nasluch (klucz synchronizowany, nie lokalny)');
      }
      D.setChangeListener(null);
      const all = await D.loadAll();
      for (const [k, v] of Object.entries(vals)) {
        eq([k in all.settings, all.settings[k]], [true, v], 'loadAll: ' + k + ' = ' + JSON.stringify(v) + (v === null ? ' (null zachowany)' : ''));
      }
      const changes = await D.collectChanges(null);
      for (const [k, v] of Object.entries(vals)) {
        const r = changes.recs.find((x) => x.k === 'setting' && x.id === k);
        eq([Boolean(r), r && r.d.key, r && r.d.value, r && r.d.updatedAt === r.u], [true, k, v, true], 'collectChanges: ' + k + ' wychodzi do chmury z wartoscia (ujemna / null tez)');
      }
      // null jest wartością, nie kasowaniem wiersza
      await D.setSetting('kontoBalance', null);
      const nulled = await raw('setting', 'kontoBalance');
      eq([Boolean(nulled), nulled && nulled.d.value], [true, null], 'setSetting(key, null) zapisuje null (wiersz zostaje, idzie do chmury)');
      await D.setSetting('kontoBalance', vals.kontoBalance);
      eq((await D.loadAll()).settings.kontoBalance, -2500, 'wartosc ujemna wraca po null');

      // wpisy nowych rodzajów do kopii
      const rp = await D.saveEntry({ kind: 'cardRepay', amount: 20000, date: '2026-11-11', origin: 'manual', note: 'splata' });
      const inc = await D.saveEntry({ kind: 'income', amount: 3000, date: '2026-11-11', origin: 'manual', source: 'gotowka', note: 'wplyw' });
      const rb = await D.saveEntry(ent({ reimb: true, amount: 4000, note: 'sluzbowy' }));
      const done = await D.settleReimb(rb.id, { date: '2026-11-12' });
      seeded = [rp, inc, done.entry, done.income];
      const bk = await D.exportBackup();
      backupText = bk.text;
      const parsed = JSON.parse(bk.text);
      for (const [k, v] of Object.entries(vals)) {
        eq([k in parsed.settings, parsed.settings[k]], [true, v], 'exportBackup: ' + k);
      }
      const inBackup = parsed.entries.map((e) => e.id).sort();
      eq(inBackup, seeded.map((e) => e.id).sort(), 'exportBackup: wpisy nowych rodzajow w kopii');
    });
    await on('s2', async () => {
      const res = await D.importBackup(backupText);
      eq(res, { added: 4, updated: 0, unchanged: 5 }, 'importBackup do czystej bazy: 4 wpisy dodane, 5 domyslnych koszykow bez zmian');
      const all = await D.loadAll();
      for (const [k, v] of Object.entries(vals)) {
        eq([k in all.settings, all.settings[k]], [true, v], 'po imporcie: ' + k + ' = ' + JSON.stringify(v));
      }
      for (const e of seeded) {
        const got = await findEntry(e.id);
        eq(pick(got || {}), pick(e), 'round-trip wpisu ' + (e.kind || 'expense') + ' ' + e.note);
      }
      const set = await raw('setting', 'kartaDebt');
      eq([tm(set.u), set.d.value], [0, -700], 'ustawienie z importu ma updatedAt z epoki (jak wakacjeBalance), wartosc ujemna');
      // aktualizacja z chmury: null i wartość ujemna z nowszym updatedAt wygrywają
      const newer = iso(Date.now() + 60000);
      const ar = await D.applyRemote([
        { k: 'setting', id: 'kontoBalance', d: { key: 'kontoBalance', value: null, updatedAt: newer } },
        { k: 'setting', id: 'kartaDebt', d: { key: 'kartaDebt', value: -1, updatedAt: newer } },
        { k: 'setting', id: 'paydayDay', d: { key: 'paydayDay', value: 28, updatedAt: newer } },
      ]);
      eq(ar, { applied: 3, skipped: 0, invalid: 0 }, 'applyRemote: ustawienia z null i ujemne przyjete');
      const after = (await D.loadAll()).settings;
      eq([after.kontoBalance, after.kartaDebt, after.paydayDay], [null, -1, 28], 'wartosci z chmury (null, -1, 28) zastosowane');
      // starsza z chmury nie wygrywa
      const old = await D.applyRemote([{ k: 'setting', id: 'kartaDebt', d: { key: 'kartaDebt', value: 999, updatedAt: EPOCH } }]);
      eq([old.applied, old.skipped, (await D.loadAll()).settings.kartaDebt], [0, 1, -1], 'starsze ustawienie z chmury pominiete');
    });
    await on('s3', async () => {
      // import kopii tylko z ustawieniami (bez rekordów)
      const res = await D.importBackup(mkBackup({ settings: { kontoBalance: -100, kartaAsOfAt: null, kartaDueDay: 31 } }));
      eq(res, { added: 0, updated: 0, unchanged: 0 }, 'import samych ustawien: liczniki 0');
      const s = (await D.loadAll()).settings;
      eq([s.kontoBalance, 'kartaAsOfAt' in s, s.kartaAsOfAt, s.kartaDueDay], [-100, true, null, 31], 'import samych ustawien: ujemne i null przechodza');
    });
  });

  // ================= 5. CSV =================
  await group('F5 5: eksport CSV, kolumny typ i do_zwrotu', async () => {
    await on('csv1', async () => {
      await D.saveEntry(ent({ date: '2026-11-01', amount: 1234, note: 'zakup' }));
      await D.saveEntry(ent({ date: '2026-11-02', amount: 500, isRefund: true, note: 'zwrot sklepu' }));
      await D.saveEntry({ kind: 'cardRepay', date: '2026-11-03', amount: 20000, origin: 'manual', note: 'splata karty' });
      await D.saveEntry({ kind: 'income', date: '2026-11-04', amount: 3000, source: 'konto', origin: 'manual', note: 'wplyw' });
      await D.saveEntry({ kind: 'transfer', date: '2026-11-05', amount: 5000, origin: 'manual', note: 'przelew' });
      await D.saveEntry(ent({ date: '2026-11-06', amount: 4000, reimb: true, note: 'sluzbowy' }));
      const done = await D.saveEntry(ent({ date: '2026-11-07', amount: 1500, reimb: true, note: 'drugi' }));
      await D.settleReimb(done.id, { date: '2026-11-09' });
      const del = await D.saveEntry(ent({ date: '2026-11-08', note: 'usuniety' }));
      await D.deleteEntry(del.id);

      const csv = await D.exportCsv();
      eq(csv.text.charCodeAt(0), 0xFEFF, 'CSV: BOM na poczatku');
      const lines = csv.text.replace(/^﻿/, '').split('\r\n').filter((l) => l !== '');
      eq(lines[0], 'data;miesiac;koszyk;kwota;zwrot;zrodlo;opis;pochodzenie;typ;do_zwrotu', 'CSV: naglowek z nowymi kolumnami na koncu');
      eq(lines.length, 9, 'CSV: naglowek + 8 wpisow (usuniety pominiety, income ze zwrotu dodany)');
      const rows = lines.slice(1).map((l) => l.split(';'));
      eq(rows.every((r) => r.length === 10), true, 'CSV: kazdy wiersz ma 10 kolumn');
      // [kwota, koszyk, zwrot, typ, do_zwrotu]
      const expected = [
        ['12,34', 'Spożywcze', 'nie', 'wydatek', 'nie'],
        ['-5,00', 'Spożywcze', 'tak', 'wydatek', 'nie'],
        ['200,00', '', 'nie', 'spłata karty', 'nie'],
        ['-30,00', '', 'nie', 'wpływ', 'nie'],
        ['50,00', '', 'nie', 'przelew własny', 'nie'],
        ['40,00', 'Spożywcze', 'nie', 'wydatek', 'tak'],
        ['15,00', 'Spożywcze', 'nie', 'wydatek', 'zwrócone'],
        ['-15,00', '', 'nie', 'wpływ', 'nie'],
      ];
      const labels = ['wydatek', 'zwrot (isRefund)', 'spłata karty', 'wpływ', 'przelew własny', 'wydatek do zwrotu', 'wydatek zwrócony', 'income ze zwrotu'];
      rows.forEach((r, i) => {
        eq([r[3], r[2], r[4], r[8], r[9]], expected[i], 'CSV: ' + labels[i]);
      });
      eq(rows.map((r) => r[0]), ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-09'], 'CSV: wiersze po dacie rosnaco');
      eq(rows[7][6], 'Zwrot: drugi', 'CSV: opis income ze zwrotu');
    });
  });
} catch (err) {
  record(false, 'F5: wyjatek poza grupa', String(err && err.stack ? err.stack : err));
} finally {
  // sprzatanie: nasluch, tymczasowe bazy
  D.setChangeListener(null);
  for (const name of created) {
    try { await D.__deleteDb(name); } catch { /* ignoruj */ }
  }
  D.__useDbName(null);
}

const base = window.__testResult || prev;
const combinedPassed = base.passed + passed;
const combinedTotal = base.total + total;
summaryEl.textContent = combinedPassed + '/' + combinedTotal + ' PASS (F5: ' + passed + '/' + total + ')';
summaryEl.className = combinedPassed === combinedTotal ? 'ok' : 'bad';
window.__testResult = { ...base, passed: combinedPassed, total: combinedTotal, f5: { passed, total } };
