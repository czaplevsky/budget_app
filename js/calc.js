// calc.js: czysta matematyka budzetu (kontrakt, sekcje 4-5). Bez DOM, IndexedDB i new Date().
// Kwoty: grosze (int). Daty: 'YYYY-MM-DD'. `today` przychodzi z zewnatrz.
import { monthOf, daysInMonth, addDays, dayOfWeek, shiftMonth, daysBetween } from './format.js';

const pad2 = (n) => (n < 10 ? '0' + n : String(n));

export function signed(entry) {
  return entry.isRefund ? -entry.amount : entry.amount;
}

// rodzaj wpisu (F5): brak pola = zwykly wydatek
export function entryKind(e) {
  return e.kind || 'expense';
}

// wpis budzetowy: tylko takie wchodza do koszykow, sum, weekendu i salda wakacji
export function isBudgetEntry(e) {
  return !e.deleted && entryKind(e) === 'expense' && !e.reimb;
}

// dzien miesiaca `day` (obciety do dni miesiaca) w miesiacu ym -> 'YYYY-MM-DD'
function dayInMonth(ym, day) {
  return ym + '-' + pad2(Math.min(day, daysInMonth(ym)));
}

function normDay(day) {
  if (typeof day !== 'number' || !isFinite(day)) return null;
  const d = Math.floor(day);
  return d >= 1 ? d : null;
}

// najblizsza data o numerze dnia `day`: > today (inclusive=false) albo >= today (inclusive=true)
export function nextDayOccurrence(today, day, inclusive) {
  const d = normDay(day);
  if (d === null) return null;
  const ym = monthOf(today);
  const cand = dayInMonth(ym, d);
  if (inclusive ? cand >= today : cand > today) return cand;
  return dayInMonth(shiftMonth(ym, 1), d);
}

// najpozniejsza data o numerze dnia `day` <= today
export function prevDayOccurrence(today, day) {
  const d = normDay(day);
  if (d === null) return null;
  const ym = monthOf(today);
  const cand = dayInMonth(ym, d);
  if (cand <= today) return cand;
  return dayInMonth(shiftMonth(ym, -1), d);
}

// czy wpis jest PO zdjeciu salda/dlugu (liczy sie do wyniku): data pozniejsza niz asOf,
// albo ta sama data, a wpis dodany po chwili zdjecia (asOfAt)
export function afterSnapshot(e, asOf, asOfAt) {
  if (!asOf || !e.date) return false;
  if (e.date > asOf) return true;
  if (e.date === asOf && asOfAt) {
    const created = Date.parse(e.createdAt);
    const snap = Date.parse(asOfAt);
    return !isNaN(created) && !isNaN(snap) && created > snap;
  }
  return false;
}

function monthsDiff(a, b) { // liczba miesiecy od a do b ('YYYY-MM')
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
}

export function occurrencesForMonth(schedules, ym) {
  const out = [];
  for (const s of schedules || []) {
    if (!s || !s.active || !s.rule) continue;
    const r = s.rule;
    let date = null;
    let occId = null;
    if (r.type === 'monthly') {
      if (!r.anchor || r.anchor > ym) continue;
      if (r.until && ym > r.until) continue;
      const every = r.every >= 1 ? Math.floor(r.every) : 1;
      if (monthsDiff(r.anchor, ym) % every !== 0) continue;
      const day = Math.min(Math.max(Math.floor(r.day) || 1, 1), daysInMonth(ym));
      date = ym + '-' + pad2(day);
      occId = s.id + '@' + ym;
    } else if (r.type === 'once') {
      if (!r.date || monthOf(r.date) !== ym) continue;
      date = r.date;
      occId = s.id + '@once';
    } else {
      continue;
    }
    out.push({
      occId,
      scheduleId: s.id,
      basket: s.basket,
      name: s.name,
      amount: s.amount,
      source: s.source,
      date,
      nextAfterDays: s.nextAfterDays ?? null,
    });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.occId < b.occId ? -1 : a.occId > b.occId ? 1 : 0));
  return out;
}

// weekend = sobota + niedziela tygodnia, w ktorym jest today (pon-pt: nadchodzacy; sob/nd: biezacy)
export function weekendRange(today) {
  const dow = dayOfWeek(today);
  let from;
  if (dow === 6) from = today;
  else if (dow === 0) from = addDays(today, -1);
  else from = addDays(today, 6 - dow);
  return { from, to: addDays(from, 1) };
}

function cmpEntriesDesc(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const ca = a.createdAt || '';
  const cb = b.createdAt || '';
  if (ca !== cb) return ca < cb ? 1 : -1;
  return 0;
}

// koszyki widoczne w miesiacu ym (kontrakt 11.2, F6): 'extra' tylko w zakresie from..until;
// `since` = od ktorego miesiaca koszyk istnieje; usuniety z `deletedYm` zostaje w miesiacach sprzed usuniecia
export function basketsForMonth(baskets, ym) {
  return (baskets || []).filter((b) => {
    if (!b) return false;
    if (b.deleted && !(b.kind !== 'extra' && b.deletedYm && ym < b.deletedYm)) return false;
    if (b.since && ym < b.since) return false;
    if (b.kind === 'extra') return !!b.from && !!b.until && b.from <= ym && ym <= b.until;
    return true;
  });
}

function basketStatus(kind, spent, limit, pace, planned) {
  if (kind === 'outside') return 'none';
  if (kind === 'extra') {
    if (spent > limit) return 'bad';
    if (limit > 0 && spent >= 0.8 * limit) return 'warn';
    return 'ok';
  }
  if (kind === 'daily') {
    if (spent > limit) return 'bad';
    if (spent > pace) return 'warn';
    return 'ok';
  }
  if (spent > limit) return 'bad';
  if (spent + planned > limit) return 'warn';
  return 'ok';
}

// wystapienia platnosci miesiaca ze stanem: confirmed / skipped / due / pending
function buildOccs(schedules, ym, entryByOcc, skipped, today) {
  return occurrencesForMonth(schedules, ym).map((o) => {
    const ent = entryByOcc.get(o.occId);
    const state = ent ? 'confirmed' : skipped.has(o.occId) ? 'skipped' : o.date <= today ? 'due' : 'pending';
    return { ...o, state, entryId: ent ? ent.id : null, paidAmount: ent ? signed(ent) : null };
  });
}

function occIndexes(entries, occStates) {
  const entryByOcc = new Map();
  for (const e of entries) {
    if (!e.deleted && e.occId && !entryByOcc.has(e.occId)) entryByOcc.set(e.occId, e);
  }
  const skipped = new Set();
  for (const s of occStates || []) if (s && s.state === 'skipped') skipped.add(s.occId);
  return { entryByOcc, skipped };
}

// wplata na oszczednosci: przelew wlasny ze wskazanym koszykiem
function isDeposit(e, basketId) {
  return !e.deleted && entryKind(e) === 'transfer' && e.saving === basketId;
}

// stan oszczednosci: zdjecie (saved) + wplaty po zdjeciu - wydatki po zdjeciu. null = stan nieustawiony.
// Koszyk 'wyjazdy' bez wlasnego zdjecia liczy sie ze starych ustawien wakacjeBalance / wakacjeAsOf.
export function savingState(b, entries, settings) {
  let base = null;
  let asOf = null;
  let asOfAt = null;
  if (typeof b.saved === 'number') {
    base = b.saved;
    asOf = b.savedAsOf || null;
    asOfAt = b.savedAsOfAt || null;
  } else if (b.id === 'wyjazdy' && settings && typeof settings.wakacjeBalance === 'number') {
    base = settings.wakacjeBalance;
    asOf = settings.wakacjeAsOf || null;
  }
  const goal = typeof b.goal === 'number' && b.goal > 0 ? b.goal : null;
  if (base === null) return { balance: null, goal, asOf: null };
  let balance = base;
  for (const e of entries || []) {
    if (!afterSnapshot(e, asOf, asOfAt)) continue;
    if (isDeposit(e, b.id)) balance += e.amount;
    else if (e.basket === b.id && isBudgetEntry(e)) balance -= signed(e);
  }
  return { balance, goal, asOf };
}

export function monthState(ym, data, today) {
  const basketsIn = data.baskets || [];
  const entries = (data.entries || []).filter((e) => !e.deleted);
  const schedules = data.schedules || [];
  const occStates = data.occStates || [];
  const settings = data.settings || {};

  const todayYm = monthOf(today);
  const isCurrent = ym === todayYm;
  const isPast = ym < todayYm;
  const dim = daysInMonth(ym);
  const dayOfMonth = isCurrent ? Number(today.slice(8, 10)) : isPast ? dim : 0;
  const daysLeft = isCurrent ? dim - dayOfMonth + 1 : isPast ? 0 : dim;

  // potwierdzenia platnosci: ze wszystkich nieusunietych wpisow (occId ma zwykly wydatek)
  const { entryByOcc, skipped } = occIndexes(entries, occStates);
  const occs = buildOccs(schedules, ym, entryByOcc, skipped, today);

  // F5: do koszykow i sum wchodza tylko wpisy budzetowe (bez cardRepay, income, transfer, reimb)
  const budgetEntries = entries.filter(isBudgetEntry);
  const monthEntries = budgetEntries.filter((e) => monthOf(e.date) === ym);
  const allMonthEntries = entries.filter((e) => monthOf(e.date) === ym);
  const weekend = weekendRange(today);

  // extra / deleted: tylko gdy widoczny w miesiacu albo ma w nim wpisy (wydatki nie znikaja z sum)
  const visibleIds = new Set(basketsForMonth(basketsIn, ym).map((b) => b.id));
  const entryBasketIds = new Set(monthEntries.map((e) => e.basket));
  const baskets = basketsIn
    .filter((b) => visibleIds.has(b.id) || entryBasketIds.has(b.id))
    .slice()
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .map((b) => {
      const bEntries = monthEntries.filter((e) => e.basket === b.id).sort(cmpEntriesDesc);
      const spent = bEntries.reduce((s, e) => s + signed(e), 0);
      const bReimb = allMonthEntries
        .filter((e) => e.basket === b.id && entryKind(e) === 'expense' && e.reimb)
        .sort(cmpEntriesDesc);
      const bOccs = occs.filter((o) => o.basket === b.id);
      const planned = bOccs.reduce((s, o) => (o.state === 'due' || o.state === 'pending' ? s + o.amount : s), 0);

      let limit;
      if (b.kind === 'outside') limit = null;
      // potwierdzone wystąpienie liczy się kwotą faktycznie zapłaconą (catering droższy o 3 zł nie robi czerwonego koszyka)
      else if (b.kind === 'planned') limit = bOccs.reduce((s, o) => (o.state === 'skipped' ? s : s + (o.state === 'confirmed' ? o.paidAmount : o.amount)), 0);
      // extra poza zakresem albo koszyk usunięty ma limit 0: wydatki się liczą, kwota z budżetu już nie
      else if ((b.kind === 'extra' || b.deleted) && !visibleIds.has(b.id)) limit = 0;
      else limit = b.limit || 0;

      const remaining = limit === null ? null : limit - spent;
      const pace = b.kind === 'daily' ? Math.round((limit * dayOfMonth) / dim) : null;
      const status = basketStatus(b.kind, spent, limit, pace, planned);

      const out = {
        id: b.id,
        name: b.name,
        kind: b.kind,
        order: b.order,
        hint: b.hint,
        limit,
        spent,
        planned,
        remaining,
        pace,
        status,
        entries: bEntries,
        reimbEntries: bReimb,
        occurrences: bOccs,
      };
      if (b.kind === 'outside') {
        out.saving = savingState(b, entries, settings);
        out.deposits = allMonthEntries.filter((e) => isDeposit(e, b.id)).sort(cmpEntriesDesc);
        out.deposited = out.deposits.reduce((s, e) => s + e.amount, 0);
      }
      if (typeof b.weekendLimit === 'number' && b.weekendLimit > 0) {
        const wSpent = budgetEntries
          .filter((e) => e.basket === b.id && (e.date === weekend.from || e.date === weekend.to))
          .reduce((s, e) => s + signed(e), 0);
        out.weekend = { from: weekend.from, to: weekend.to, spent: wSpent, limit: b.weekendLimit };
      }
      return out;
    });

  // sumy
  let limitAll = 0;
  let spentAll = 0;
  let outsideSpent = 0;
  const daily = { limit: 0, spent: 0, remaining: 0 };
  const extra = { limit: 0, spent: 0 };
  let toPay = 0;
  for (const b of baskets) {
    if (b.kind === 'outside') {
      outsideSpent += b.spent;
      continue;
    }
    limitAll += b.limit;
    spentAll += b.spent;
    if (b.kind === 'extra') {
      extra.limit += b.limit;
      extra.spent += b.spent;
    }
    if (b.kind === 'daily' || b.kind === 'extra') {
      daily.limit += b.limit;
      daily.spent += b.spent;
    } else {
      toPay += b.planned;
    }
  }
  daily.remaining = daily.limit - daily.spent;
  const perDay = daysLeft === 0 ? null : Math.floor(daily.remaining / daysLeft);

  const due = [];
  for (const b of baskets) for (const o of b.occurrences) if (o.state === 'due') due.push(o);
  due.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.occId < b.occId ? -1 : a.occId > b.occId ? 1 : 0));

  const bySource = { konto: 0, kredyt: 0, revolut: 0, gotowka: 0 };
  for (const e of monthEntries) bySource[e.source] = (bySource[e.source] || 0) + signed(e);

  let wakacje = null;
  if (typeof settings.wakacjeBalance === 'number') {
    const asOf = settings.wakacjeAsOf || null;
    let after = 0;
    if (asOf) {
      for (const e of budgetEntries) if (e.basket === 'wyjazdy' && e.date > asOf) after += signed(e);
    }
    wakacje = { balance: settings.wakacjeBalance - after, asOf };
  }

  // poza budzetem: sumy kwot wpisow miesiaca, ktore nie wchodza do koszykow
  const nonBudget = { cardRepay: 0, income: 0, transfer: 0, reimb: 0 };
  for (const e of allMonthEntries) {
    const k = entryKind(e);
    if (k === 'expense') {
      if (e.reimb) nonBudget.reimb += e.amount;
    } else if (k in nonBudget) {
      nonBudget[k] += e.amount;
    }
  }

  return {
    ym,
    today,
    dayOfMonth,
    daysInMonth: dim,
    daysLeft,
    isCurrent,
    isPast,
    baskets,
    totals: { limitAll, spentAll, daily, perDay, toPay, due, bySource, outsideSpent, wakacje, extra, nonBudget },
  };
}

export function historyGroups(entries, ym, basketId) {
  const list = (entries || [])
    .filter((e) => !e.deleted && monthOf(e.date) === ym && (basketId == null || e.basket === basketId))
    .sort(cmpEntriesDesc);
  const groups = [];
  for (const e of list) {
    let g = groups[groups.length - 1];
    if (!g || g.date !== e.date) {
      g = { date: e.date, total: 0, entries: [] };
      groups.push(g);
    }
    if (isBudgetEntry(e)) g.total += signed(e); // suma dnia tylko z wpisow budzetowych
    g.entries.push(e);
  }
  return groups;
}

// ---------- F5: saldo konta, dlug karty, do zwrotu ----------

function numSetting(v) {
  return typeof v === 'number' && isFinite(v) ? v : null;
}
function ymdSetting(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}
function dayOfMonthSetting(v) {
  return typeof v === 'number' && isFinite(v) && v >= 1 && v <= 31 ? Math.floor(v) : null;
}

function kontoEffect(e) {
  switch (entryKind(e)) {
    case 'cardRepay':
    case 'transfer':
      return -e.amount;
    case 'income':
      return e.source === 'konto' ? e.amount : 0;
    default: // expense (takze reimb: schodzi z konta)
      return e.source === 'konto' ? -signed(e) : 0;
  }
}

function kartaEffect(e) {
  switch (entryKind(e)) {
    case 'cardRepay':
      return -e.amount;
    case 'income':
    case 'transfer':
      return 0;
    default:
      return e.source === 'kredyt' ? signed(e) : 0;
  }
}

export function cashState(data, today) {
  const entries = (data.entries || []).filter((e) => !e.deleted);
  const settings = data.settings || {};

  // konto
  const kontoBalance = numSetting(settings.kontoBalance);
  const kontoAsOf = ymdSetting(settings.kontoAsOf);
  const kontoSet = kontoBalance !== null && kontoAsOf !== null;
  let kontoNow = null;
  if (kontoSet) {
    kontoNow = kontoBalance;
    for (const e of entries) if (afterSnapshot(e, kontoAsOf, settings.kontoAsOfAt)) kontoNow += kontoEffect(e);
  }
  const kontoAge = kontoSet ? daysBetween(kontoAsOf, today) : null;
  const paydayDay = dayOfMonthSetting(settings.paydayDay);
  let stale = false;
  if (kontoSet) {
    stale = paydayDay !== null ? kontoAsOf < prevDayOccurrence(today, paydayDay) : kontoAge >= 14;
  }

  // karta
  const kartaDebt = numSetting(settings.kartaDebt);
  const kartaAsOf = ymdSetting(settings.kartaAsOf);
  const kartaSet = kartaDebt !== null && kartaAsOf !== null;
  let kartaNow = null;
  if (kartaSet) {
    kartaNow = kartaDebt;
    for (const e of entries) if (afterSnapshot(e, kartaAsOf, settings.kartaAsOfAt)) kartaNow += kartaEffect(e);
  }
  const kartaLimit = numSetting(settings.kartaLimit);
  const dueDay = dayOfMonthSetting(settings.kartaDueDay);

  // wyplata
  const paydayDate = paydayDay !== null
    ? nextDayOccurrence(today, paydayDay, false)
    : monthOf(today) + '-' + pad2(daysInMonth(monthOf(today)));

  // platnosci planowane przed wyplata
  const { entryByOcc, skipped } = occIndexes(entries, data.occStates);
  const items = [];
  const lastYm = monthOf(paydayDate);
  for (let ym = monthOf(today); ym <= lastYm; ym = shiftMonth(ym, 1)) {
    for (const o of buildOccs(data.schedules || [], ym, entryByOcc, skipped, today)) {
      if (o.state === 'due' || (o.state === 'pending' && o.date < paydayDate)) items.push(o);
    }
  }
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.occId < b.occId ? -1 : a.occId > b.occId ? 1 : 0));
  let bpKonto = 0;
  let bpKarta = 0;
  for (const o of items) {
    if (o.source === 'konto') bpKonto += o.amount;
    else if (o.source === 'kredyt') bpKarta += o.amount;
  }

  // do zwrotu
  const reimbItems = entries
    .filter((e) => entryKind(e) === 'expense' && e.reimb && !e.reimbDone)
    .sort(cmpEntriesDesc);
  const reimbTotal = reimbItems.reduce((s, e) => s + e.amount, 0);

  return {
    konto: { set: kontoSet, balance: kontoNow, asOf: kontoAsOf, ageDays: kontoAge, stale },
    karta: {
      set: kartaSet,
      debt: kartaNow,
      asOf: kartaAsOf,
      ageDays: kartaSet ? daysBetween(kartaAsOf, today) : null,
      limit: kartaLimit,
      available: kartaSet && kartaLimit !== null ? kartaLimit - kartaNow : null,
      dueDay,
      nextDue: dueDay !== null ? nextDayOccurrence(today, dueDay, true) : null,
    },
    payday: { day: paydayDay, date: paydayDate, label: paydayDay !== null ? 'wypłata' : 'koniec miesiąca' },
    beforePayday: { items, konto: bpKonto, karta: bpKarta },
    kontoAtPayday: kontoSet ? kontoNow - bpKonto : null,
    kartaAtPayday: kartaSet ? kartaNow + bpKarta : null,
    reimb: { total: reimbTotal, items: reimbItems },
  };
}

export function monthsWithData(entries, today) {
  const set = new Set([monthOf(today)]);
  for (const e of entries || []) if (!e.deleted) set.add(monthOf(e.date));
  return Array.from(set).sort().reverse();
}
