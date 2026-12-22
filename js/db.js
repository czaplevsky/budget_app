// db.js: IndexedDB (baza "koszyki" v1), kopia zapasowa, import, eksport CSV, udostępnianie plików.
// Kwoty w groszach (int), daty 'YYYY-MM-DD', znaczniki czasu ISO. Szczegóły: CONTRACT.md.

const DEFAULT_DB_NAME = 'koszyki';
let DB_NAME = DEFAULT_DB_NAME; // zmieniany tylko hakiem testowym __useDbName
const DB_VERSION = 1;
const STORE_NAMES = ['baskets', 'entries', 'schedules', 'occStates', 'settings'];

const SOURCES = ['konto', 'kredyt', 'revolut', 'gotowka'];
const SOURCE_LABELS = {
  konto: 'Konto / BLIK',
  kredyt: 'Karta kredytowa',
  revolut: 'Revolut',
  gotowka: 'Gotówka',
};
const ORIGINS = ['manual', 'schedule', 'import'];
const ORIGIN_LABELS = {
  manual: 'ręcznie',
  schedule: 'płatność planowana',
  import: 'import',
};

// Rodzaje wpisów (F5): brak pola kind = 'expense' (wszystkie dotychczasowe wpisy).
const ENTRY_KINDS = ['expense', 'cardRepay', 'income', 'transfer'];
const KIND_LABELS = {
  expense: 'wydatek',
  cardRepay: 'spłata karty',
  income: 'wpływ',
  transfer: 'przelew własny',
};

const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

// Neutralny start nowej bazy. Id muszą zostać: odtworzenie z chmury trafia w te same rekordy zamiast je dublować.
const DEFAULT_BASKETS = [
  { id: 'stale', name: 'Stałe', kind: 'fixed', order: 1 },
  { id: 'spozywcze', name: 'Spożywcze', kind: 'daily', order: 3 },
  { id: 'miasto', name: 'Jedzenie na mieście', kind: 'daily', order: 4 },
  { id: 'transport', name: 'Transport', kind: 'daily', order: 7 },
  { id: 'reszta', name: 'Reszta', kind: 'daily', order: 8 },
].map((b) => ({ ...b, limit: 0, updatedAt: EPOCH_ISO }));

// ---------------------------------------------------------------------------
// Pomocniki IndexedDB
// ---------------------------------------------------------------------------

/** Zamienia żądanie IDB na obietnicę. */
function req(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Błąd operacji na bazie danych.'));
  });
}

/** Obietnica zakończenia transakcji (complete → resolve, error/abort → reject). */
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Błąd transakcji bazy danych.'));
    tx.onabort = () => reject(tx.error || new Error('Transakcja bazy danych została przerwana.'));
  });
}

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  let thisPromise = null;
  dbPromise = thisPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Ta przeglądarka nie obsługuje lokalnej bazy danych (IndexedDB).'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction;
      if (!db.objectStoreNames.contains('baskets')) {
        const baskets = db.createObjectStore('baskets', { keyPath: 'id' });
        for (const b of DEFAULT_BASKETS) baskets.put(b);
      }
      if (!db.objectStoreNames.contains('entries')) {
        const entries = db.createObjectStore('entries', { keyPath: 'id' });
        entries.createIndex('date', 'date', { unique: false });
      } else {
        const entries = tx.objectStore('entries');
        if (!entries.indexNames.contains('date')) entries.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains('schedules')) {
        db.createObjectStore('schedules', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('occStates')) {
        db.createObjectStore('occStates', { keyPath: 'occId' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Inna karta podniosła wersję bazy albo przeglądarka zamyka połączenie: zwolnij cache.
      // (tylko jeśli to wciąż nasze połączenie: hak testowy mógł już przełączyć bazę)
      db.onversionchange = () => {
        db.close();
        if (dbPromise === thisPromise) dbPromise = null;
      };
      db.onclose = () => {
        if (dbPromise === thisPromise) dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Nie udało się otworzyć bazy danych.'));
    request.onblocked = () => reject(new Error('Baza danych jest zablokowana przez inną kartę aplikacji. Zamknij ją i spróbuj ponownie.'));
  });
  thisPromise.catch(() => {
    if (dbPromise === thisPromise) dbPromise = null;
  });
  return thisPromise;
}

/** Hak testowy: przełącza nazwę bazy i zeruje cache połączenia (null = z powrotem 'koszyki'). */
export function __useDbName(name) {
  const old = dbPromise;
  dbPromise = null;
  DB_NAME = name || DEFAULT_DB_NAME;
  if (old) old.then((db) => db.close()).catch(() => {});
}

/** Hak testowy: usuwa tymczasową bazę. Bazy 'koszyki' nie rusza nigdy. */
export async function __deleteDb(name) {
  if (typeof name !== 'string' || !name || name === DEFAULT_DB_NAME) {
    throw new Error('__deleteDb: odmowa usunięcia bazy produkcyjnej.');
  }
  if (name === DB_NAME) {
    const old = dbPromise;
    dbPromise = null;
    DB_NAME = DEFAULT_DB_NAME;
    if (old) await old.then((db) => db.close()).catch(() => {});
  }
  await new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => resolve();
    r.onblocked = () => resolve();
  });
}

// ---------------------------------------------------------------------------
// Pomocniki ogólne
// ---------------------------------------------------------------------------

// Rosnące co najmniej o 1 ms: dwa zapisy tego samego rekordu w jednej milisekundzie
// dostają różne updatedAt, więc reguła „nowszy wygrywa” (też w synchronizacji) jest jednoznaczna.
let lastNowMs = 0;
function nowIso() {
  let t = Date.now();
  if (t <= lastNowMs) t = lastNowMs + 1;
  lastNowMs = t;
  return new Date(t).toISOString();
}

// Synchronizacja: klucze ustawień tylko lokalne (nie wychodzą do chmury, nie odpalają nasłuchu).
function isLocalSettingKey(key) {
  return key === 'lastBackupAt' || key === 'lastSource' || (typeof key === 'string' && key.startsWith('sync.'));
}

let changeListener = null;

/** Nasłuch zmian lokalnych danych (wywoływany bez argumentów po zakończeniu transakcji). null = wyłącz. */
export function setChangeListener(fn) {
  changeListener = typeof fn === 'function' ? fn : null;
}

function notifyChange() {
  const fn = changeListener;
  if (!fn) return;
  try {
    fn();
  } catch { /* nasłuch nie może zepsuć zapisu */ }
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Lokalna data telefonu jako 'YYYY-MM-DD'. */
function localYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function isValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function timeOf(iso) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

// ---------------------------------------------------------------------------
// Odczyt
// ---------------------------------------------------------------------------

async function readEverything() {
  const db = await openDb();
  const tx = db.transaction(STORE_NAMES, 'readonly');
  const done = txDone(tx);
  const [baskets, entries, schedules, occStates, settingRows] = await Promise.all(
    STORE_NAMES.map((name) => req(tx.objectStore(name).getAll()))
  );
  await done;
  return { baskets, entries, schedules, occStates, settingRows };
}

function settingsToObject(rows) {
  const out = {};
  // metadane synchronizacji (sync.*) nie wychodzą poza db.js: ani do appki, ani do kopii
  for (const row of rows) if (!row.key.startsWith('sync.')) out[row.key] = row.value;
  return out;
}

export async function loadAll() {
  const { baskets, entries, schedules, occStates, settingRows } = await readEverything();
  baskets.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return {
    baskets,
    entries: entries.filter((e) => !e.deleted),
    schedules,
    occStates,
    settings: settingsToObject(settingRows),
  };
}

// ---------------------------------------------------------------------------
// Zapis wpisów
// ---------------------------------------------------------------------------

/** Rodzaj wpisu: brak (undefined/null) = 'expense'. */
function entryKindOf(e) {
  return e.kind === undefined || e.kind === null ? 'expense' : e.kind;
}

function validateEntryShape(e) {
  const kind = entryKindOf(e);
  if (!ENTRY_KINDS.includes(kind)) {
    throw new Error('Nieznany rodzaj wpisu.');
  }
  if (!Number.isInteger(e.amount) || e.amount <= 0) {
    throw new Error('Kwota musi być większa od zera.');
  }
  if (kind === 'expense') {
    if (typeof e.basket !== 'string' || !e.basket) {
      throw new Error('Wybierz koszyk.');
    }
  } else {
    // spłata karty, wpływ, przelew własny: poza koszykami, basket to pusty string (nie null)
    if (e.basket !== '') {
      throw new Error('Ten rodzaj wpisu nie należy do żadnego koszyka.');
    }
    if (e.reimb) {
      throw new Error('Do zwrotu dotyczy tylko wydatku.');
    }
    if ((kind === 'cardRepay' || kind === 'transfer') && e.source !== 'konto') {
      throw new Error('Ten rodzaj wpisu schodzi zawsze z konta.');
    }
  }
  if (!SOURCES.includes(e.source)) {
    throw new Error('Wybierz źródło płatności.');
  }
  if (!isValidYmd(e.date)) {
    throw new Error('Data jest niepoprawna.');
  }
  if (!ORIGINS.includes(e.origin)) {
    throw new Error('Nieznane pochodzenie wpisu.');
  }
  if (e.reimbDone !== undefined && e.reimbDone !== null && !isValidYmd(e.reimbDone)) {
    throw new Error('Data zwrotu jest niepoprawna.');
  }
  if (e.reimbIncomeId !== undefined && e.reimbIncomeId !== null && typeof e.reimbIncomeId !== 'string') {
    throw new Error('Powiązanie ze zwrotem jest niepoprawne.');
  }
}

export async function saveEntry(partial) {
  if (!isPlainObject(partial)) throw new Error('Brak danych wpisu.');
  const db = await openDb();
  const tx = db.transaction(['entries', 'baskets'], 'readwrite');
  const done = txDone(tx);
  done.catch(() => {}); // błąd i tak wyjdzie z await poniżej albo z throw
  const entries = tx.objectStore('entries');
  const baskets = tx.objectStore('baskets');

  const existing = partial.id ? await req(entries.get(partial.id)) : undefined;
  const now = nowIso();

  const merged = {
    isRefund: false,
    note: '',
    origin: 'manual',
    deleted: false,
    ...(existing || {}),
    ...partial,
  };
  merged.id = existing ? existing.id : (partial.id || crypto.randomUUID());
  merged.createdAt = existing ? existing.createdAt : (partial.createdAt || now);
  merged.updatedAt = now;
  merged.isRefund = Boolean(merged.isRefund);
  merged.deleted = Boolean(merged.deleted);
  merged.note = typeof merged.note === 'string' ? merged.note.trim() : '';
  // odłożenie na cel: tylko przelew własny może wskazywać koszyk oszczędności
  if (entryKindOf(merged) !== 'transfer' || typeof merged.saving !== 'string' || !merged.saving) delete merged.saving;
  if (merged.occId === undefined || merged.occId === null || merged.occId === '') delete merged.occId;

  // Rodzaj wpisu (F5). Potwierdzenia płatności (occId) nie da się przerobić na inny rodzaj.
  const kind = entryKindOf(merged);
  if (merged.kind === undefined || merged.kind === null) delete merged.kind;
  if (existing && existing.occId && kind !== entryKindOf(existing)) {
    throw new Error('Potwierdzenia płatności nie da się zmienić na inny rodzaj wpisu.');
  }
  if (kind !== 'expense') {
    // spłata karty / wpływ / przelew własny: poza koszykami, bez zwrotu, bez powiązania z płatnością planowaną
    merged.basket = '';
    merged.isRefund = false;
    delete merged.reimb;
    delete merged.reimbDone;
    delete merged.reimbIncomeId;
    delete merged.occId;
    if (kind === 'cardRepay' || kind === 'transfer') merged.source = 'konto';
    else if (kind === 'income' && !merged.source) merged.source = 'konto';
  } else {
    if (merged.reimb) merged.reimb = true;
    else delete merged.reimb;
    if (merged.reimbDone === null || merged.reimbDone === '') delete merged.reimbDone;
    if (merged.reimbIncomeId === null || merged.reimbIncomeId === '') delete merged.reimbIncomeId;
  }

  validateEntryShape(merged);

  if (kind === 'expense') {
    const basket = await req(baskets.get(merged.basket));
    if (!basket) throw new Error('Taki koszyk nie istnieje.');
  }

  entries.put(merged);
  await done;
  notifyChange();
  return merged;
}

async function setDeleted(id, deleted) {
  const db = await openDb();
  const tx = db.transaction('entries', 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});
  const store = tx.objectStore('entries');
  const existing = await req(store.get(id));
  if (!existing) throw new Error('Nie znaleziono wpisu.');
  const updated = { ...existing, deleted, updatedAt: nowIso() };
  store.put(updated);
  await done;
  notifyChange();
  return updated;
}

export async function deleteEntry(id) {
  return setDeleted(id, true);
}

export async function restoreEntry(id) {
  return setDeleted(id, false);
}

// ---------------------------------------------------------------------------
// "Do zwrotu" (F5): rozliczenie zwrotu = wpis 'income' + znacznik na wydatku
// ---------------------------------------------------------------------------

/**
 * Zwrot przyszedł. W jednej transakcji: tworzy wpis 'income' (konto, kwota domyślnie jak wydatek)
 * i ustawia na wydatku reimbDone / reimbIncomeId. Zwraca { entry, income }.
 */
export async function settleReimb(id, opts) {
  const { date, amount } = isPlainObject(opts) ? opts : {};
  const db = await openDb();
  const tx = db.transaction('entries', 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});
  const store = tx.objectStore('entries');

  const existing = await req(store.get(id));
  if (!existing || existing.deleted) throw new Error('Nie znaleziono wpisu.');
  if (entryKindOf(existing) !== 'expense' || !existing.reimb) {
    throw new Error('Ten wpis nie jest oznaczony jako „do zwrotu”.');
  }
  if (existing.reimbDone) throw new Error('Zwrot tego wpisu jest już rozliczony.');
  if (!isValidYmd(date)) throw new Error('Data zwrotu jest niepoprawna.');
  const incomeAmount = amount === undefined || amount === null ? existing.amount : amount;
  if (!Number.isInteger(incomeAmount) || incomeAmount <= 0) {
    throw new Error('Kwota zwrotu musi być większa od zera.');
  }

  const createdAt = nowIso();
  const income = {
    id: crypto.randomUUID(),
    kind: 'income',
    date,
    amount: incomeAmount,
    isRefund: false,
    basket: '',
    source: 'konto',
    note: ('Zwrot: ' + (typeof existing.note === 'string' ? existing.note : '')).trim(),
    origin: 'manual',
    deleted: false,
    createdAt,
    updatedAt: createdAt,
  };
  validateEntryShape(income);
  const entry = { ...existing, reimbDone: date, reimbIncomeId: income.id, updatedAt: nowIso() };

  store.put(income);
  store.put(entry);
  await done;
  notifyChange();
  return { entry, income };
}

/**
 * "Cofnij" po settleReimb: wpis 'income' usuwany miękko, z wydatku znikają reimbDone / reimbIncomeId.
 * Wpis bez rozliczonego zwrotu: nic nie robi (idempotentne). Zwraca { entry, income|null }.
 */
export async function unsettleReimb(id) {
  const db = await openDb();
  const tx = db.transaction('entries', 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});
  const store = tx.objectStore('entries');

  const existing = await req(store.get(id));
  if (!existing) throw new Error('Nie znaleziono wpisu.');
  if (!existing.reimbDone && !existing.reimbIncomeId) return { entry: existing, income: null };

  let income = null;
  if (existing.reimbIncomeId) {
    const inc = await req(store.get(existing.reimbIncomeId));
    if (inc) {
      income = { ...inc, deleted: true, updatedAt: nowIso() };
      store.put(income);
    }
  }
  const entry = { ...existing, updatedAt: nowIso() };
  delete entry.reimbDone;
  delete entry.reimbIncomeId;
  store.put(entry);
  await done;
  notifyChange();
  return { entry, income };
}

// ---------------------------------------------------------------------------
// Koszyki, płatności planowane, stany wystąpień, ustawienia
// ---------------------------------------------------------------------------

export async function saveBasket(b) {
  if (!isPlainObject(b) || typeof b.id !== 'string' || !b.id) {
    throw new Error('Koszyk musi mieć identyfikator.');
  }
  if (b.limit !== undefined && (!Number.isInteger(b.limit) || b.limit < 0)) {
    throw new Error('Limit koszyka musi być liczbą całkowitą (w groszach), nie mniejszą od zera.');
  }
  if (b.weekendLimit !== undefined && b.weekendLimit !== null
      && (!Number.isInteger(b.weekendLimit) || b.weekendLimit < 0)) {
    throw new Error('Limit weekendu musi być liczbą całkowitą (w groszach), nie mniejszą od zera.');
  }
  for (const k of ['goal', 'saved']) {
    if (b[k] !== undefined && b[k] !== null && (!Number.isInteger(b[k]) || b[k] < 0)) {
      throw new Error('Kwota oszczędności musi być liczbą całkowitą (w groszach), nie mniejszą od zera.');
    }
  }
  const db = await openDb();
  const tx = db.transaction('baskets', 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});
  const store = tx.objectStore('baskets');
  const existing = await req(store.get(b.id));
  const record = { ...(existing || {}), ...b, updatedAt: nowIso() };
  if (record.weekendLimit === undefined || record.weekendLimit === null) delete record.weekendLimit;
  if (record.goal === undefined || record.goal === null) delete record.goal;
  store.put(record);
  await done;
  notifyChange();
  return record;
}

/** Koszyk z listy startowej, którego nikt jeszcze nie zmienił (sam wygląd rekordu; wpisy i płatności sprawdza wywołujący). */
export function isPristineBasket(b) {
  return DEFAULT_BASKETS.some((d) => d.id === b.id) && b.updatedAt === EPOCH_ISO && !b.limit && !b.deleted;
}

/** Zapis wielu rekordów naraz (plik z AI): wszystko albo nic. Rekordy są już sprawdzone przez starter.js. */
export async function saveMany({ baskets = [], schedules = [], entries = [] }) {
  for (const e of entries) validateEntryShape(e);
  const db = await openDb();
  const tx = db.transaction(['baskets', 'schedules', 'entries'], 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});
  try {
    for (const [name, list] of [['baskets', baskets], ['schedules', schedules], ['entries', entries]]) {
      const store = tx.objectStore(name);
      for (const r of list) store.put({ ...r, updatedAt: nowIso() });
    }
  } catch (err) {
    try { tx.abort(); } catch { /* transakcja mogła już się zakończyć */ }
    throw err;
  }
  await done;
  if (baskets.length + schedules.length + entries.length > 0) notifyChange();
}

export async function saveSchedule(s) {
  if (!isPlainObject(s)) throw new Error('Brak danych płatności planowanej.');
  const record = { ...s, updatedAt: nowIso() };
  if (!record.id) record.id = crypto.randomUUID();
  if (!Number.isInteger(record.amount) || record.amount <= 0) {
    throw new Error('Kwota płatności musi być większa od zera.');
  }
  if (!isPlainObject(record.rule)) throw new Error('Brak reguły płatności planowanej.');
  if (record.active === undefined) record.active = true;
  const db = await openDb();
  const tx = db.transaction('schedules', 'readwrite');
  const done = txDone(tx);
  tx.objectStore('schedules').put(record);
  await done;
  notifyChange();
  return record;
}

/**
 * state 'skipped' = pominięte; null/undefined = „odpomnij”. Nie kasujemy rekordu, tylko zapisujemy
 * nagrobek { state: 'cleared' }, żeby usunięcie dało się zsynchronizować (calc.js liczy tylko 'skipped').
 */
export async function setOccState(occId, state) {
  if (typeof occId !== 'string' || !occId) throw new Error('Brak identyfikatora wystąpienia płatności.');
  const cleared = state === null || state === undefined;
  if (!cleared && state !== 'skipped') throw new Error('Nieznany stan wystąpienia płatności.');
  const db = await openDb();
  const tx = db.transaction('occStates', 'readwrite');
  const done = txDone(tx);
  tx.objectStore('occStates').put({ occId, state: cleared ? 'cleared' : 'skipped', updatedAt: nowIso() });
  await done;
  notifyChange();
}

export async function setSetting(key, value) {
  if (typeof key !== 'string' || !key) throw new Error('Brak klucza ustawienia.');
  const local = isLocalSettingKey(key);
  const db = await openDb();
  const tx = db.transaction('settings', 'readwrite');
  const done = txDone(tx);
  tx.objectStore('settings').put({ key, value, updatedAt: nowIso() });
  await done;
  if (!local) notifyChange();
}

// ---------------------------------------------------------------------------
// Synchronizacja z chmurą: metadane, zbieranie zmian, przyjmowanie rekordów z chmury
// ---------------------------------------------------------------------------

const KIND_STORE = {
  basket: { store: 'baskets', key: 'id' },
  entry: { store: 'entries', key: 'id' },
  schedule: { store: 'schedules', key: 'id' },
  occ: { store: 'occStates', key: 'occId' },
  setting: { store: 'settings', key: 'key' },
};

/** Metadane synchronizacji (cursor, watermark, lastOkAt): magazyn settings, klucz 'sync.<name>', bez updatedAt i bez nasłuchu. */
export async function getMeta(name) {
  const db = await openDb();
  const tx = db.transaction('settings', 'readonly');
  const row = await req(tx.objectStore('settings').get('sync.' + name));
  return row && row.value !== undefined ? row.value : null;
}

/** value null/undefined usuwa metadaną. */
export async function setMeta(name, value) {
  const db = await openDb();
  const tx = db.transaction('settings', 'readwrite');
  const done = txDone(tx);
  const store = tx.objectStore('settings');
  if (value === null || value === undefined) store.delete('sync.' + name);
  else store.put({ key: 'sync.' + name, value });
  await done;
}

function validTimeOrEpoch(iso) {
  return typeof iso === 'string' && !Number.isNaN(Date.parse(iso)) ? iso : EPOCH_ISO;
}

/**
 * Rekordy zmienione od sinceIso (>=, bo paczki mogą przeciąć rekordy o równym updatedAt).
 * sinceIso null/undefined = wszystko. → { recs: [{k,id,u,d}] rosnąco po u, maxU }
 */
export async function collectChanges(sinceIso) {
  const { baskets, entries, schedules, occStates, settingRows } = await readEverything();
  const all = [];
  const add = (k, id, rec) => all.push({ k, id, u: validTimeOrEpoch(rec.updatedAt), d: rec });
  for (const r of baskets) add('basket', r.id, r);
  for (const r of entries) add('entry', r.id, r);
  for (const r of schedules) add('schedule', r.id, r);
  for (const r of occStates) add('occ', r.occId, r);
  for (const r of settingRows) {
    if (isLocalSettingKey(r.key)) continue;
    const u = validTimeOrEpoch(r.updatedAt);
    all.push({ k: 'setting', id: r.key, u, d: { key: r.key, value: r.value, updatedAt: u } });
  }
  const sinceT = sinceIso === null || sinceIso === undefined ? null : timeOf(sinceIso);
  const recs = (sinceT === null ? all : all.filter((x) => timeOf(x.u) >= sinceT))
    .sort((a, b) => (timeOf(a.u) - timeOf(b.u)) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { recs, maxU: recs.length ? recs[recs.length - 1].u : null };
}

/** Walidacja koperty z chmury bez rzucania. Zwraca true, gdy rekord da się bezpiecznie zapisać. */
function validRemote(env) {
  if (!isPlainObject(env) || typeof env.k !== 'string' || !Object.hasOwn(KIND_STORE, env.k)) return false;
  const d = env.d;
  if (!isPlainObject(d)) return false;
  const keyName = KIND_STORE[env.k].key;
  if (typeof d[keyName] !== 'string' || !d[keyName]) return false;
  if (env.id !== d[keyName]) return false;
  if (env.k === 'entry') {
    try { validateEntryShape(d); } catch { return false; }
  } else if (env.k === 'schedule') {
    if (!Number.isInteger(d.amount) || d.amount <= 0 || !isPlainObject(d.rule)) return false;
  } else if (env.k === 'occ') {
    if (d.state !== 'skipped' && d.state !== 'cleared') return false;
  } else if (env.k === 'setting') {
    if (!('value' in d)) return false;
  }
  return true;
}

/**
 * Przyjmuje rekordy z chmury: nowszy updatedAt wygrywa (równy/starszy pomijany), brakujące dodaje.
 * Zapisuje rekord bez zmiany jego updatedAt. Nie odpala nasłuchu. → { applied, skipped, invalid }
 */
export async function applyRemote(recs) {
  const out = { applied: 0, skipped: 0, invalid: 0 };
  if (!Array.isArray(recs) || recs.length === 0) return out;
  const db = await openDb();
  const tx = db.transaction(STORE_NAMES, 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});
  try {
    for (const env of recs) {
      if (!validRemote(env)) {
        out.invalid += 1;
        continue;
      }
      const { store: storeName, key: keyName } = KIND_STORE[env.k];
      const d = env.d;
      if (env.k === 'setting' && isLocalSettingKey(d.key)) {
        out.skipped += 1;
        continue;
      }
      const store = tx.objectStore(storeName);
      const cur = await req(store.get(d[keyName]));
      if (!cur || timeOf(d.updatedAt) > timeOf(cur.updatedAt)) {
        store.put(d);
        out.applied += 1;
      } else {
        out.skipped += 1;
      }
    }
  } catch (err) {
    try { tx.abort(); } catch { /* transakcja mogła już się zakończyć */ }
    throw err;
  }
  await done;
  return out;
}

/** Czy na telefonie są już czyjeś dane: cokolwiek poza nietkniętą listą startową (także usunięte wpisy i saldo konta). */
export async function hasLocalData() {
  const d = await readEverything();
  return d.entries.length > 0 || d.schedules.length > 0 || d.occStates.length > 0 || d.baskets.some((b) => !isPristineBasket(b)) ||
    d.settingRows.some((r) => !isLocalSettingKey(r.key) && r.key !== 'onboarded');
}

// ---------------------------------------------------------------------------
// Kopia zapasowa
// ---------------------------------------------------------------------------

export async function exportBackup() {
  const { baskets, entries, schedules, occStates, settingRows } = await readEverything();
  baskets.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const owner = settingRows.find((r) => r.key === 'sync.owner');
  const payload = {
    app: 'koszyki',
    schema: 1,
    ...(owner ? { owner: owner.value } : {}), // czyja to kopia (numer osoby z chmury)
    exportedAt: nowIso(),
    baskets,
    schedules,
    occStates,
    entries, // łącznie z deleted
    settings: settingsToObject(settingRows),
  };
  return {
    filename: `koszyki-kopia-${localYmd()}.json`,
    text: JSON.stringify(payload, null, 2),
  };
}

function requireArray(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`Kopia jest uszkodzona: pole „${label}” powinno być listą.`);
  return value;
}

function requireRecords(list, label, keyName) {
  for (const r of list) {
    if (!isPlainObject(r) || typeof r[keyName] !== 'string' || !r[keyName]) {
      throw new Error(`Kopia jest uszkodzona: rekord w „${label}” nie ma pola „${keyName}”.`);
    }
  }
}

/**
 * opts.askMix: gdy nie wiadomo, że kopia i telefon są tej samej osoby, rzuca błąd z kind = 'mix' (ekran pyta o potwierdzenie).
 * Kopia innej osoby niż dane na telefonie nie wchodzi nigdy.
 */
export async function importBackup(text, opts) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    throw new Error('To nie wygląda na plik kopii: nie da się odczytać JSON.');
  }
  if (!isPlainObject(data) || data.app !== 'koszyki') {
    throw new Error('To nie jest kopia aplikacji Koszyki.');
  }
  if (data.schema !== 1) {
    throw new Error('Ta kopia ma nieobsługiwaną wersję formatu.');
  }

  const incoming = {
    baskets: requireArray(data.baskets, 'baskets'),
    entries: requireArray(data.entries, 'entries'),
    schedules: requireArray(data.schedules, 'schedules'),
    occStates: requireArray(data.occStates, 'occStates'),
  };
  requireRecords(incoming.baskets, 'baskets', 'id');
  requireRecords(incoming.entries, 'entries', 'id');
  requireRecords(incoming.schedules, 'schedules', 'id');
  requireRecords(incoming.occStates, 'occStates', 'occId');
  let incomingSettings = {};
  if (data.settings !== undefined && data.settings !== null) {
    if (!isPlainObject(data.settings)) throw new Error('Kopia jest uszkodzona: pole „settings” ma zły format.');
    incomingSettings = data.settings;
  }

  const fileOwner = Number.isInteger(data.owner) ? data.owner : null;
  const owner = await getMeta('owner');
  if (fileOwner !== null && owner !== null && fileOwner !== owner) {
    throw new Error('To kopia innej osoby niż dane na tym telefonie. Nic nie zostało wczytane.');
  }
  if (opts && opts.askMix && (fileOwner === null || owner === null) && (owner !== null || await hasLocalData())) {
    throw Object.assign(new Error('Na telefonie są już dane. Wczytaj kopię tylko wtedy, gdy jest Twoja.'), { kind: 'mix' });
  }

  const keyNames = { baskets: 'id', entries: 'id', schedules: 'id', occStates: 'occId' };
  const counts = { added: 0, updated: 0, unchanged: 0 };

  const db = await openDb();
  const tx = db.transaction(STORE_NAMES, 'readwrite');
  const done = txDone(tx);
  done.catch(() => {});

  try {
    for (const name of ['baskets', 'entries', 'schedules', 'occStates']) {
      const store = tx.objectStore(name);
      const list = incoming[name];
      const keyName = keyNames[name];
      // Wszystkie get-y naraz; put-y dopiero po ich zakończeniu, nadal w tej samej transakcji.
      const existing = await Promise.all(list.map((r) => req(store.get(r[keyName]))));
      list.forEach((rec, i) => {
        const cur = existing[i];
        if (!cur) {
          store.put(rec);
          counts.added += 1;
        } else if (timeOf(rec.updatedAt) > timeOf(cur.updatedAt)) {
          store.put(rec);
          counts.updated += 1;
        } else {
          counts.unchanged += 1;
        }
      });
    }
    const settingsStore = tx.objectStore('settings');
    for (const [key, value] of Object.entries(incomingSettings)) {
      // lastBackupAt i metadane synchronizacji (kursor z cudzej kopii mógłby ominąć rekordy) nie wchodzą z pliku
      if (key === 'lastBackupAt' || key.startsWith('sync.')) continue;
      if (isLocalSettingKey(key)) {
        settingsStore.put({ key, value });
      } else {
        // ustawienie z pliku nadpisuje lokalne, ale dla synchronizacji jest "z epoki": stara kopia
        // nie wygra z nowszą wartością z chmury (np. saldo Wakacje) i nie wypchnie się jako najnowsza
        settingsStore.put({ key, value, updatedAt: EPOCH_ISO });
      }
    }
    if (fileOwner !== null && owner === null) settingsStore.put({ key: 'sync.owner', value: fileOwner });
    // Zaimportowane rekordy zachowują stare updatedAt, więc bez zdjęcia znaku wodnego nigdy nie poszłyby w górę.
    if (counts.added + counts.updated > 0) settingsStore.delete('sync.watermark');
  } catch (err) {
    try { tx.abort(); } catch { /* transakcja mogła już się zakończyć */ }
    throw err;
  }

  await done;
  if (counts.added + counts.updated > 0) notifyChange();
  return counts;
}

// ---------------------------------------------------------------------------
// Eksport CSV
// ---------------------------------------------------------------------------

function csvField(value) {
  const s = String(value ?? '');
  if (/[;"\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvAmount(grosze, isRefund) {
  const abs = Math.abs(grosze);
  const body = `${Math.floor(abs / 100)},${pad2(abs % 100)}`;
  return isRefund ? `-${body}` : body;
}

export async function exportCsv() {
  const { baskets, entries } = await readEverything();
  const names = new Map(baskets.map((b) => [b.id, b.name]));
  const rows = entries
    .filter((e) => !e.deleted)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      const ca = a.createdAt || '';
      const cb = b.createdAt || '';
      if (ca !== cb) return ca < cb ? -1 : 1;
      return 0;
    });

  const lines = [['data', 'miesiac', 'koszyk', 'kwota', 'zwrot', 'zrodlo', 'opis', 'pochodzenie', 'typ', 'do_zwrotu'].join(';')];
  for (const e of rows) {
    const kind = entryKindOf(e);
    // kwota ze znakiem: zwrot (isRefund) i wpływ ujemne; wydatek, spłata karty i przelew własny dodatnie
    const negative = kind === 'income' || Boolean(e.isRefund);
    const reimbCell = kind === 'expense' && e.reimb ? (e.reimbDone ? 'zwrócone' : 'tak') : 'nie';
    lines.push([
      e.date,
      String(e.date).slice(0, 7),
      csvField(e.basket || e.saving ? (names.get(e.basket || e.saving) ?? (e.basket || e.saving)) : ''),
      csvAmount(e.amount, negative),
      e.isRefund ? 'tak' : 'nie',
      csvField(SOURCE_LABELS[e.source] ?? e.source),
      csvField(e.note),
      csvField(ORIGIN_LABELS[e.origin] ?? e.origin),
      csvField(KIND_LABELS[kind] ?? kind),
      reimbCell,
    ].join(';'));
  }
  return {
    filename: `koszyki-${localYmd()}.csv`,
    text: '﻿' + lines.join('\r\n') + '\r\n',
  };
}

// ---------------------------------------------------------------------------
// Udostępnianie plików
// ---------------------------------------------------------------------------

function downloadViaLink(filename, mime, text) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function shareFile(filename, mime, text) {
  const file = new File([text], filename, { type: mime });
  let canShare = false;
  try {
    canShare = Boolean(navigator.canShare?.({ files: [file] }));
  } catch {
    canShare = false;
  }
  if (canShare) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      // inny błąd udostępniania (np. NotAllowedError): zapisz jako plik
    }
  }
  downloadViaLink(filename, mime, text);
  return 'downloaded';
}

// ---------------------------------------------------------------------------
// Trwałe przechowywanie
// ---------------------------------------------------------------------------

export async function requestPersist() {
  try {
    if (!navigator.storage?.persist) return false;
    return Boolean(await navigator.storage.persist());
  } catch {
    return false;
  }
}

export async function isPersisted() {
  try {
    if (!navigator.storage?.persisted) return false;
    return Boolean(await navigator.storage.persisted());
  } catch {
    return false;
  }
}
