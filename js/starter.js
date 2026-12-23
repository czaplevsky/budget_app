// starter.js: plik z czatu AI ('koszyki-start') -> rekordy appki. Czysta logika: bez DOM, bazy i sieci.
// parseStarter() sprawdza całość i zbiera wszystkie błędy naraz, planStarter() porównuje z tym, co już jest.
// Format: kwoty w złotych, nazwy zamiast id. Opis: CONTRACT-F6.md, sekcja 6.
import { parseAmount, monthOf, shiftMonth, daysBetween } from './format.js';
import { occurrencesForMonth } from './calc.js';

export const STARTER_APP = 'koszyki-start';
const MAX_GROSZE = 1e9;
const TYPES = { codzienny: 'daily', codzienne: 'daily', stale: 'fixed', staly: 'fixed', planowane: 'planned', planowany: 'planned' };
const SOURCES = {
  konto: 'konto', blik: 'konto', przelew: 'konto', 'karta debetowa': 'konto',
  'karta kredytowa': 'kredyt', kredytowa: 'kredyt', kredyt: 'kredyt',
  revolut: 'revolut', gotowka: 'gotowka',
};
const DUP_DAYS = 3; // ten sam zakup w banku bywa zaksięgowany do 3 dni obok
const OCC_DAYS = 5;

/** Nazwa do porównań: małe litery, bez ogonków i podwójnych spacji. */
export function normName(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim();
}

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

function validYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Złote (liczba albo tekst) -> grosze; null gdy to nie jest poprawna kwota >= 0. */
function grosze(v) {
  let g = null;
  if (typeof v === 'number' && isFinite(v)) g = Math.round(v * 100);
  else if (typeof v === 'string' && v.trim() !== '') g = parseAmount(v.replace(/zł/i, '').trim());
  return g != null && g >= 0 && g <= MAX_GROSZE ? g : null;
}

/** Wycina JSON z odpowiedzi czatu (blok ```json, tekst przed i po). */
function extractJson(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  const body = s.slice(a, b + 1);
  try { return JSON.parse(body); } catch { /* druga próba niżej */ }
  // telefon potrafi zamienić proste cudzysłowy na drukarskie
  try { return JSON.parse(body.replace(/[\u201C\u201D\u201E]/g, '"')); } catch { return null; }
}

export function parseStarter(text) {
  const raw = extractJson(text);
  if (!raw) throw new Error('Nie widzę tu poprawnego pliku. Skopiuj z czatu cały blok, od pierwszego { do ostatniego }.');
  if (raw.app !== STARTER_APP) {
    throw new Error(raw.app === 'koszyki' ? 'To jest kopia zapasowa. Wczytaj ją w Ustawieniach, w części Kopia i eksport.' : 'To nie jest plik dla Koszyków. Poproś czat o wynik dokładnie w formacie z instrukcji.');
  }
  if (raw.schema !== 1) throw new Error('Ten plik ma nieobsługiwaną wersję formatu.');

  const errors = [];
  const out = { baskets: [], payments: [], savings: [], entries: [] };
  const list = (key) => {
    const v = raw[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) { errors.push('Pole „' + key + '” powinno być listą.'); return []; }
    return v;
  };
  const each = (key, label, fn) => list(key).forEach((r, i) => {
    const where = label + ' ' + (i + 1) + (isObj(r) && r.name ? ' (' + String(r.name).slice(0, 40) + ')' : '');
    const bad = (m) => errors.push(where + ': ' + m);
    if (!isObj(r)) bad('zły format.');
    else fn(r, bad);
  });
  const nameOf = (r, bad, seen) => {
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '';
    if (!name) { bad('brak nazwy.'); return ''; }
    if (seen) {
      if (seen.has(normName(name))) bad('ta nazwa jest dwa razy.');
      seen.add(normName(name));
    }
    return name;
  };
  // kwota: undefined gdy pola nie ma, null + błąd gdy zła
  const money = (r, k, bad, what, positive) => {
    if (r[k] === undefined || r[k] === null || r[k] === '') return undefined;
    const g = grosze(r[k]);
    if (g === null || (positive && g === 0)) { bad(what + ' jest niepoprawna.'); return null; }
    return g;
  };
  const source = (r, bad) => {
    if (r.source === undefined || r.source === null || r.source === '') return 'konto';
    const s = SOURCES[normName(r.source)];
    if (!s) bad('nieznane źródło „' + String(r.source).slice(0, 30) + '” (konto, karta kredytowa, revolut, gotowka).');
    return s || 'konto';
  };

  out.income = money(raw, 'income', (m) => errors.push('Dochód: ' + m), 'kwota');
  const names = new Set();
  each('baskets', 'Koszyk', (r, bad) => {
    const name = nameOf(r, bad, names);
    const kind = TYPES[normName(r.type === undefined ? 'codzienny' : r.type)];
    if (!kind) bad('nieznany rodzaj „' + String(r.type).slice(0, 30) + '” (codzienny, stale, planowane).');
    out.baskets.push({
      name, kind,
      limit: money(r, 'limit', bad, 'kwota limitu'),
      weekendLimit: money(r, 'weekendLimit', bad, 'kwota na weekend'),
      hint: typeof r.hint === 'string' ? r.hint.trim().slice(0, 120) : undefined,
    });
  });
  each('savings', 'Cel', (r, bad) => {
    out.savings.push({
      name: nameOf(r, bad, names),
      goal: money(r, 'goal', bad, 'kwota celu'),
      saved: money(r, 'saved', bad, 'odłożona kwota'),
    });
  });
  each('payments', 'Płatność', (r, bad) => {
    const name = nameOf(r, bad);
    const amount = money(r, 'amount', bad, 'kwota', true);
    if (amount === undefined) bad('brak kwoty.');
    if (!r.basket) bad('brak koszyka.');
    let rule = null;
    if (r.date) {
      if (validYmd(r.date)) rule = { type: 'once', date: r.date };
      else bad('data musi mieć postać RRRR-MM-DD.');
    } else {
      const day = Number(r.day);
      const every = r.everyMonths === undefined || r.everyMonths === null ? 1 : Number(r.everyMonths);
      const anchor = r.firstMonth || null;
      if (!Number.isInteger(day) || day < 1 || day > 31) bad('dzień miesiąca musi być od 1 do 31.');
      else if (!Number.isInteger(every) || every < 1 || every > 60) bad('everyMonths musi być liczbą miesięcy (1, 2, 3, 12…).');
      else if (anchor && !/^\d{4}-(0[1-9]|1[0-2])$/.test(anchor)) bad('firstMonth musi mieć postać RRRR-MM.');
      else rule = { type: 'monthly', day, anchor, ...(every > 1 ? { every } : {}) };
    }
    out.payments.push({ name, amount, basket: r.basket, source: source(r, bad), rule });
  });
  each('entries', 'Wydatek', (r, bad) => {
    const amount = money(r, 'amount', bad, 'kwota', true);
    if (amount === undefined) bad('brak kwoty.');
    if (!validYmd(r.date)) bad('data musi mieć postać RRRR-MM-DD.');
    if (!r.basket) bad('brak koszyka.');
    out.entries.push({
      date: r.date, amount, basket: r.basket, source: source(r, bad),
      note: typeof r.note === 'string' ? r.note.trim().slice(0, 120) : '',
      refund: r.refund === true,
    });
  });

  if (!errors.length && !out.baskets.length && !out.payments.length && !out.savings.length && !out.entries.length) {
    errors.push('Plik jest pusty.');
  }
  if (errors.length) {
    throw new Error('Popraw w czacie i wklej jeszcze raz: ' + errors.slice(0, 6).join(' ') + (errors.length > 6 ? ' Razem błędów: ' + errors.length + '.' : ''));
  }
  return out;
}

// średnia miesięczna z płatności powtarzalnych (limit „stałych”, gdy plik go nie podał)
function monthlyAverage(payments, basketName) {
  return payments.filter((p) => normName(p.basket) === normName(basketName) && p.rule.type === 'monthly')
    .reduce((s, p) => s + Math.round(p.amount / (p.rule.every || 1)), 0);
}

// Początek płatności. Istniejąca nie przesuwa się do przodu (zniknęłaby z bieżącego i minionych miesięcy):
// bierzemy najwcześniejszy miesiąc od starego początku, który trafia w rytm z pliku.
function startMonth(old, rule, ym) {
  if (!old || !old.rule.anchor) return rule.anchor || ym;
  if (!rule.anchor) return old.rule.anchor;
  const idx = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  const every = rule.every || 1;
  const shift = (((idx(rule.anchor) - idx(old.rule.anchor)) % every) + every) % every;
  return shiftMonth(old.rule.anchor, shift);
}

/**
 * Porównuje plik z danymi appki. opts: { today, nowIso, newId, isPristine }.
 * Zwraca rekordy do zapisu i podsumowanie do podglądu. Niczego nie zapisuje. Rzuca, gdy nazwy koszyka nie da się znaleźć.
 */
export function planStarter(p, data, opts) {
  const { today, nowIso, newId, isPristine } = opts;
  const ym = monthOf(today);
  const live = data.baskets.filter((b) => !b.deleted);
  const used = new Set([...data.entries.map((e) => e.basket), ...data.schedules.filter((s) => s.active).map((s) => s.basket)]);
  // bez historii nie ma czego chronić: koszyki obejmują też wcześniejsze miesiące, które ktoś uzupełni
  const since = data.entries.some((e) => monthOf(e.date) < ym) ? { since: ym } : {};
  const baskets = [];
  const summary = { baskets: [], savings: [], removed: [], payments: [], entries: 0, entriesSum: 0, confirmed: 0, duplicates: 0, future: 0 };
  let order = live.reduce((m, b) => (b.kind === 'extra' || b.kind === 'outside' ? m : Math.max(m, b.order || 0)), 0);
  let goalOrder = live.reduce((m, b) => (b.kind === 'outside' ? Math.max(m, b.order || 0) : m), 500);

  const current = new Map(live.map((b) => [b.id, b])); // stan po wczytaniu, do szukania po nazwie
  const find = (name) => [...current.values()].find((b) => normName(b.name) === normName(name));
  const put = (rec, old, changed) => {
    current.set(rec.id, rec);
    if (!old || changed.some((k) => rec[k] !== old[k])) baskets.push(rec);
  };

  for (const b of p.baskets) {
    const old = find(b.name);
    if (old && old.kind === 'outside') throw new Error('„' + b.name + '” to u Ciebie cel oszczędzania. Zmień nazwę koszyka w pliku.');
    let limit = b.limit;
    if (limit === undefined && b.kind === 'fixed' && !(old && old.limit)) limit = monthlyAverage(p.payments, b.name);
    const rec = old ? { ...old } : { id: 'b-' + newId().replace(/-/g, '').slice(0, 10), name: b.name, kind: b.kind, order: ++order, limit: 0, ...since };
    if (old && isPristine(old) && !used.has(old.id)) rec.kind = b.kind; // nietknięty koszyk startowy przyjmuje rodzaj z pliku
    if (limit !== undefined) rec.limit = limit;
    if (b.hint) rec.hint = b.hint;
    if (b.weekendLimit && rec.kind === 'daily') rec.weekendLimit = b.weekendLimit;
    put(rec, old, ['kind', 'limit', 'hint', 'weekendLimit']);
    summary.baskets.push({ name: rec.name, kind: rec.kind, limit: rec.limit || 0, isNew: !old });
  }

  for (const s of p.savings) {
    const old = find(s.name);
    if (old && old.kind !== 'outside') throw new Error('„' + s.name + '” to u Ciebie zwykły koszyk. Zmień nazwę celu w pliku.');
    const rec = old ? { ...old } : { id: 's-' + newId().replace(/-/g, '').slice(0, 10), name: s.name, kind: 'outside', order: ++goalOrder, limit: 0, ...since, saved: s.saved || 0, savedAsOf: today, savedAsOfAt: nowIso };
    if (s.goal) rec.goal = s.goal;
    put(rec, old, ['goal']); // stanu istniejącego celu plik nie rusza: pilnuje go już appka
    summary.savings.push({ name: rec.name, goal: rec.goal || null, saved: old ? null : rec.saved, isNew: !old });
  }

  // czy plan z pliku się spina: rachunki w przeliczeniu na miesiąc + limity na co dzień wobec dochodu
  if (p.baskets.length) {
    const bills = p.baskets.reduce((s, b) => {
      if (b.kind === 'daily') return s;
      const avg = monthlyAverage(p.payments, b.name);
      return s + (b.kind === 'fixed' ? Math.max(b.limit || 0, avg) : avg);
    }, 0);
    const daily = p.baskets.reduce((s, b) => (b.kind === 'daily' ? s + (b.limit || 0) : s), 0);
    summary.month = { income: p.income || null, bills, daily, left: p.income ? p.income - bills - daily : null };
  }

  // nietknięte koszyki z listy startowej, których plik nie używa, znikają
  if (p.baskets.length) {
    const wanted = new Set([...p.baskets, ...p.savings].map((x) => normName(x.name))
      .concat([...p.payments, ...p.entries].map((x) => normName(x.basket))));
    for (const b of live) {
      if (!isPristine(b) || used.has(b.id) || wanted.has(normName(b.name))) continue;
      const otherPlan = [...current.values()].some((x) => x.id !== b.id && (x.kind === 'fixed' || x.kind === 'planned'));
      if (b.kind === 'fixed' && !otherPlan) continue; // bez niego nie dałoby się dodać płatności stałej
      current.delete(b.id);
      baskets.push({ ...b, deleted: true });
      summary.removed.push(b.name);
    }
  }

  const need = (name, what) => {
    const b = find(name);
    if (!b) throw new Error(what + ': nie ma koszyka „' + String(name).slice(0, 40) + '”. Popraw nazwę w czacie i wklej jeszcze raz.');
    return b;
  };

  const schedules = [];
  const allSched = data.schedules.filter((s) => s.active).slice();
  const free = allSched.slice(); // płatności sprzed wczytania; każda pasuje najwyżej raz, więc dwie o tej samej nazwie się nie zjadają
  for (const pay of p.payments) {
    const b = need(pay.basket, 'Płatność ' + pay.name);
    if (b.kind !== 'fixed' && b.kind !== 'planned') throw new Error('Płatność ' + pay.name + ': koszyk „' + b.name + '” nie jest na rachunki (rodzaj stale albo planowane).');
    const once = pay.rule.type === 'once';
    const score = (s) => (s.rule.day === pay.rule.day ? 2 : 0) + (s.amount === pay.amount ? 1 : 0);
    const old = free.filter((s) => s.basket === b.id && normName(s.name) === normName(pay.name) && s.rule.type === pay.rule.type &&
      (!once || s.rule.date === pay.rule.date)).sort((x, y) => score(y) - score(x))[0];
    if (old) free.splice(free.indexOf(old), 1);
    const rule = once ? pay.rule : { ...(old ? old.rule : {}), ...pay.rule, anchor: startMonth(old, pay.rule, ym) };
    if (!once && !pay.rule.every) delete rule.every;
    const same = old && old.amount === pay.amount && old.source === pay.source &&
      ['day', 'anchor', 'date'].every((k) => old.rule[k] === rule[k]) && (old.rule.every || 1) === (rule.every || 1);
    summary.payments.push({ name: pay.name, amount: pay.amount, isNew: !old });
    if (same) continue;
    const rec = { ...(old || {}), id: old ? old.id : newId(), basket: b.id, name: pay.name, amount: pay.amount, source: pay.source, rule, active: true };
    schedules.push(rec);
    if (old) allSched[allSched.indexOf(old)] = rec; else allSched.push(rec);
  }

  // wydatki: najpierw para o tej samej dacie, potem do 3 dni obok; każdy istniejący wpis zużywa się raz
  const pool = data.entries.filter((e) => (e.kind || 'expense') === 'expense');
  const taken = new Set();
  const dup = new Set();
  const candidates = p.entries.map((e, i) => ({ e, i })).filter(({ e }) => {
    if (e.date > today) { summary.future += 1; return false; }
    return true;
  });
  for (const exact of [true, false]) {
    for (const { e, i } of candidates) {
      if (dup.has(i)) continue;
      const near = pool.filter((x) => !taken.has(x.id) && x.amount === e.amount && !!x.isRefund === e.refund && x.source === e.source &&
        (exact ? x.date === e.date : Math.abs(daysBetween(x.date, e.date)) <= DUP_DAYS))
        .sort((a, b) => Math.abs(daysBetween(a.date, e.date)) - Math.abs(daysBetween(b.date, e.date)))[0];
      if (near) { taken.add(near.id); dup.add(i); }
    }
  }
  summary.duplicates = dup.size;

  const paid = new Set(data.entries.filter((e) => e.occId).map((e) => e.occId));
  const skipped = new Set((data.occStates || []).filter((s) => s.state === 'skipped').map((s) => s.occId));
  const entries = [];
  for (const { e, i } of candidates) {
    const b = need(e.basket, 'Wydatek ' + e.date + (e.note ? ' ' + e.note : ''));
    if (dup.has(i)) continue;
    const rec = {
      id: newId(), date: e.date, amount: e.amount, isRefund: e.refund, basket: b.id, source: e.source, note: e.note,
      origin: 'import', deleted: false,
      // początek dnia: wydatek z wyciągu z dnia, w którym wpisano saldo, jest już w tym saldzie
      createdAt: e.date + 'T00:00:00.000Z',
    };
    if (!e.refund) {
      const em = monthOf(e.date);
      const occ = [shiftMonth(em, -1), em, shiftMonth(em, 1)].flatMap((m) => occurrencesForMonth(allSched, m))
        .filter((o) => o.basket === b.id && o.amount === e.amount && !paid.has(o.occId) && !skipped.has(o.occId) && Math.abs(daysBetween(o.date, e.date)) <= OCC_DAYS)
        .sort((x, y) => Math.abs(daysBetween(x.date, e.date)) - Math.abs(daysBetween(y.date, e.date)))[0];
      if (occ) { rec.occId = occ.occId; paid.add(occ.occId); summary.confirmed += 1; }
    }
    entries.push(rec);
    summary.entries += 1;
    summary.entriesSum += e.refund ? -e.amount : e.amount;
  }

  summary.nothing = !baskets.length && !schedules.length && !entries.length;
  return { baskets, schedules, entries, summary };
}

// ---------------------------------------------------------------------------
// Instrukcje do wklejenia w czat AI
// ---------------------------------------------------------------------------

const RULES = `ZASADY LICZENIA
- Wydatkiem NIE jest: przelew między własnymi kontami, spłata karty kredytowej, wpłata na oszczędności, wypłata z oszczędności, transakcja anulowana (obciążenie i zwrot tej samej kwoty).
- Zakupy kartą kredytową liczą się w dniu zakupu, z wyciągu karty. Spłaty karty z konta nie licz drugi raz.
- Zwrot ze sklepu zmniejsza wydatki w tym samym koszyku.
- Wypłata z bankomatu: zapytaj, na co poszła gotówka.
- Płatność przez pośrednika (PayU, Przelewy24, PayPo, BLIK bez nazwy sklepu): jeśli nie wiadomo, co to było, zapytaj. Nie zgaduj.
- Ta sama transakcja w dwóch plikach liczy się raz.`;

const FORMAT_HEAD = `Na końcu oddaj JEDEN blok kodu JSON, bez komentarzy w środku. Kwoty w złotych jako liczby z kropką (1234.56). Daty RRRR-MM-DD.
Źródło ("source") to dokładnie jedno z: "konto" (przelew, BLIK, karta debetowa), "karta kredytowa", "revolut", "gotowka".`;

export function startPrompt(today) {
  return `Pomóż mi ułożyć domowy budżet do aplikacji Koszyki. Dziś jest ${today}. Rozmawiaj po polsku, prosto i na „Ty”.

Koszyk to grupa wydatków z miesięcznym limitem. Rachunki, które trzeba zapłacić, są osobno. Oszczędności też są osobno.

NAJWAŻNIEJSZE ZASADY
1. Zadawaj JEDNO pytanie naraz i czekaj na odpowiedź.
2. Niczego nie zgaduj. Każda nazwa koszyka i każda kwota musi pochodzić ode mnie albo z mojego wyciągu. Gdy czegoś nie wiesz, zapytaj. Gdy ja nie wiem, zaproponuj kwotę, powiedz, że to Twoja propozycja, i poczekaj na zgodę.
3. Gdy napiszę dużo naraz, wypisz krótko, co z tego rozumiesz, i dopytaj o pierwszą brakującą rzecz. Długa wiadomość nie zwalnia Cię z reszty pytań.
4. JSON dajesz dopiero po KROKU 5, gdy napiszę „zgadza się”. Nie wcześniej, nawet jeśli wydaje Ci się, że wiesz już wszystko.
5. Nie oceniaj moich wydatków i nie doradzaj inwestycji. Decyzje są moje.

KROK 1. DANE
Zapytaj, czy mam wyciągi z banku z ostatnich 3–6 miesięcy (CSV, Excel albo PDF, ze wszystkich kont i z karty kredytowej). Zanim je wkleję, przypomnij mi o usunięciu nazwiska, adresu i numerów kont. Bez wyciągów pomiń KROK 2 i pytaj o kwoty z pamięci.

KROK 2. LICZENIE (tylko z wyciągami)
Weź pełne miesiące, niepełne pomiń. Przypisz każdą transakcję do grupy i pokaż tabelę: grupa, kwota w każdym miesiącu, średnia. Suma grup w miesiącu musi równać się sumie wydatków z wyciągu w tym miesiącu. Pokaż obie liczby, a gdy się różnią, znajdź błąd. Jednorazowe duże wydatki (wyjazd, sprzęt) pokaż osobno, żeby nie zawyżały średniej.

${RULES}

KROK 3. DOCHÓD I RACHUNKI
Zapytaj po kolei o:
1. dochód na rękę w miesiącu i dzień, w którym przychodzi. Jeśli jest nieregularny, zapytaj o najsłabszy zwykły miesiąc i licz budżet od niego,
2. stałe rachunki: nazwa, kwota, dzień miesiąca, co ile miesięcy i czym płacę (konto, karta kredytowa, gotówka),
3. rzeczy, o których łatwo zapomnieć: ubezpieczenie, telefon, abonamenty, przegląd auta, podatki.

KROK 4. KOSZYKI NA CO DZIEŃ
1. Zapytaj, na co wydaję pieniądze poza rachunkami. Jeśli mam wyciągi, pokaż grupy z KROKU 2 i zapytaj, które zostawić, połączyć albo nazwać inaczej.
2. Potem przejdź koszyk po koszyku, po JEDNEJ wiadomości na koszyk. Zapytaj w niej naraz: jak ma się nazywać, co do niego wrzucam, ile teraz na to idzie i jaki ma mieć limit. Tego, co już wiesz, nie pytaj drugi raz. Limit na weekend dodaj tylko, jeśli sam o niego poproszę.
3. Nie dodawaj koszyków, o których nie mówiłem ani nie mówiłam. Jeśli Twoim zdaniem czegoś brakuje (np. jedzenie, transport, ubrania, zdrowie), zapytaj o to.
4. Na koniec zapytaj o cele oszczędzania: na co, ile potrzeba, ile już odłożone. Brak celu też jest w porządku.

KROK 5. KONTROLA
Pokaż wszystko w jednej tabeli: pozycja, kwota, skąd ją masz (ode mnie, z wyciągu, Twoja propozycja, na którą się zgadzam). Pod spodem policz:
dochód − rachunki w przeliczeniu na miesiąc − limity koszyków = ile zostaje.
Jeśli wychodzi minus, zatrzymaj się. Napisz wprost, ile brakuje, i zapytaj, co z tym robimy: niższe limity, rachunek, który może poczekać, czy zostawiamy tak świadomie. Po każdej zmianie pokaż działanie jeszcze raz.
Zapytaj: „Zgadza się?” i czekaj.

KROK 6. WYNIK
${FORMAT_HEAD}
- "income": mój miesięczny dochód, od którego liczyliśmy.
- "type" koszyka: "codzienny" (limit na zakupy), "stale" (rachunki; limit to średnia miesięczna) albo "planowane" (duża płatność co jakiś czas; limit bierze się z płatności). Rachunki dawaj tylko do koszyków "stale" albo "planowane".
- "hint": co wrzucam do koszyka, moimi słowami. "weekendLimit", "goal" i "saved" są opcjonalne, pomiń je, gdy o nich nie rozmawialiśmy.
- Płatność powtarzalna ma "day", "everyMonths" i "firstMonth" (najbliższy miesiąc płatności). Jednorazowa ma zamiast nich "date".
- Nie wpisuj historii wydatków, tylko plan.
Wzór pokazuje sam kształt. Nie przepisuj z niego nazw ani kwot:

{
  "app": "koszyki-start",
  "schema": 1,
  "income": 100,
  "baskets": [
    { "name": "NAZWA KOSZYKA NA RACHUNKI", "type": "stale", "limit": 10, "hint": "CO TU WPADA" },
    { "name": "NAZWA KOSZYKA ODE MNIE", "type": "codzienny", "limit": 20, "hint": "CO TU WPADA" }
  ],
  "payments": [
    { "name": "NAZWA RACHUNKU", "amount": 10, "basket": "NAZWA KOSZYKA NA RACHUNKI", "source": "konto", "day": 10, "everyMonths": 1, "firstMonth": "${shiftMonth(monthOf(today), 1)}" }
  ],
  "savings": [
    { "name": "NAZWA CELU", "goal": 50, "saved": 5 }
  ]
}`;
}

export function monthPrompt(today, basketRows) {
  const rows = basketRows.map((b) => '- ' + b.name + (b.hint ? ' (' + b.hint + ')' : '')).join('\n');
  return `Porównaj mój wyciąg z banku z aplikacją budżetową Koszyki. Dziś jest ${today}. Rozmawiaj po polsku, prosto. Zadawaj JEDNO pytanie naraz.

Poproś o wyciąg (CSV, Excel albo PDF) z miesiąca, który sprawdzamy, z konta i z karty kredytowej. Zanim go wkleję, przypomnij mi, żebym usunęła lub usunął imię, nazwisko, adres i numery kont.

Przypisz każdy wydatek do jednego z moich koszyków. Nazw używaj DOKŁADNIE takich:
${rows}

${RULES}
- Wypisz wszystkie wydatki z tego miesiąca, także te, które mogą już być w aplikacji. Aplikacja sama pominie powtórki.
- Jeśli nie wiesz, do którego koszyka coś należy, zapytaj. Podobne pozycje grupuj w jedno pytanie.

Przed wynikiem pokaż tabelę: koszyk, liczba wydatków, suma. Suma wszystkich razem z pozycjami, które pominęliśmy (przelewy własne, spłata karty), musi się zgadzać z wyciągiem. Pokaż to sprawdzenie i poczekaj, aż napiszę, że się zgadza.

${FORMAT_HEAD}
"date" to data zakupu, nie księgowania. "note" to nazwa sklepu. "refund": true tylko przy zwrocie pieniędzy; kwota zawsze dodatnia. Wzór:

{
  "app": "koszyki-start",
  "schema": 1,
  "entries": [
    { "date": "${today}", "amount": 24.99, "basket": ${JSON.stringify(basketRows.length ? basketRows[0].name : 'Spożywcze')}, "source": "konto", "note": "nazwa sklepu", "refund": false }
  ]
}`;
}
