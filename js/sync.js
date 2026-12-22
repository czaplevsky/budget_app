// sync.js: dwukierunkowa synchronizacja IndexedDB <-> Supabase (RPC koszyki_push / koszyki_pull).
// Chmura niczego nie kasuje (usunięcia to rekordy-nagrobki), konflikt = nowszy updatedAt (LWW).
// Bez hasła (sekretu) nic nie robi i nie dotyka sieci. Błędy nie wychodzą poza syncNow.
// Szczegóły: CONTRACT-sync.md. Klucz poniżej jest publiczny (publishable), zaprojektowany do trzymania w kodzie strony;
// prawdziwą ochroną jest hasło (sekret) wpisywane na urządzeniu.
import { loadAll, collectChanges, applyRemote, getMeta, setMeta, setChangeListener, setSetting } from './db.js';

export const SYNC_URL = 'https://vuwhnbvegxfxjgxjkdur.supabase.co';
export const SYNC_KEY = 'sb_publishable_KEwK7EO8ntZuV3LRSo1ZDw_yGFIA5_h';

const DEFAULT_SECRET_KEY = 'koszyki.syncSecret';
const PUSH_BATCH = 400;
const PULL_LIMIT = 500;
const REQUEST_TIMEOUT_MS = 20000;
const OVERLAP_MS = 120000; // zakładka: rekordy zatwierdzone na serwerze poza kolejnością
const MIN_RESUME_GAP_MS = 20000;
const MAX_PAGES = 1000; // bezpiecznik przed pętlą bez końca

let secretKeyName = DEFAULT_SECRET_KEY;
let transport = null;

// ---------------------------------------------------------------------------
// Sekret (hasło do chmury): tylko localStorage tego urządzenia
// ---------------------------------------------------------------------------

export function getSecret() {
  try {
    const v = localStorage.getItem(secretKeyName);
    return v ? v : null;
  } catch {
    return null;
  }
}

function storeSecret(value) {
  try {
    if (value) localStorage.setItem(secretKeyName, value);
    else localStorage.removeItem(secretKeyName);
  } catch { /* brak localStorage: sync po prostu nie zadziała */ }
}

export function isConfigured() {
  return Boolean(getSecret());
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

const state = {
  running: false,
  lastOkAt: null,
  lastError: null,
  errorKind: null,
  pending: false,
  authBlocked: false, // po błędzie auth: brak automatycznych prób do zmiany sekretu
};
const listeners = new Set();

export function getStatus() {
  return {
    configured: isConfigured(),
    running: state.running,
    lastOkAt: state.lastOkAt,
    lastError: state.lastError,
    errorKind: state.errorKind,
    pending: state.pending,
  };
}

export function onStatus(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  const snapshot = getStatus();
  for (const fn of [...listeners]) {
    try { fn(snapshot); } catch { /* słuchacz nie może zepsuć synchronizacji */ }
  }
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

class SyncError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** Transport testowy: fn(rpcName, body) -> Promise<{status, json}>; null = prawdziwy fetch. */
export function __setTransport(fn) {
  transport = typeof fn === 'function' ? fn : null;
}

/** Test: inny klucz localStorage dla sekretu (null = domyślny). */
export function __setSecretKey(name) {
  secretKeyName = name || DEFAULT_SECRET_KEY;
}

async function fetchTransport(rpcName, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${SYNC_URL}/rest/v1/rpc/${rpcName}`, {
      method: 'POST',
      headers: {
        apikey: SYNC_KEY,
        Authorization: `Bearer ${SYNC_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

/** Wywołanie RPC z klasyfikacją błędów: auth | network | server. Nigdy nie zawiera sekretu w komunikacie. */
async function rpc(rpcName, body) {
  let res;
  try {
    res = await (transport || fetchTransport)(rpcName, body);
  } catch (err) {
    throw new SyncError('network', (err && err.name) ? `Brak połączenia (${err.name})` : 'Brak połączenia');
  }
  const status = res && typeof res.status === 'number' ? res.status : 0;
  const json = res ? res.json : null;
  const text = json && typeof json === 'object' ? String(json.message || json.error || json.hint || '') : '';
  if (status === 401 || status === 403 || /unauthorized/i.test(text)) {
    throw new SyncError('auth', 'Złe hasło');
  }
  if (status < 200 || status >= 300) {
    throw new SyncError('server', `Chmura odpowiedziała błędem (HTTP ${status})`);
  }
  return json;
}

function parsePage(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.recs)) {
    throw new SyncError('server', 'Chmura zwróciła nieoczekiwaną odpowiedź');
  }
  const cursor = typeof json.cursor === 'string' && json.cursor ? json.cursor : null;
  // owner: czyje dane oddaje chmura (baza sprzed wersji 2 tego pola nie ma)
  const owner = Number.isInteger(json.owner) ? json.owner : null;
  return { recs: json.recs, cursor, more: json.more === true, owner };
}

// ---------------------------------------------------------------------------
// Cykl synchronizacji
// ---------------------------------------------------------------------------

/** Kursor z serwera (mikrosekundy) -> ISO z milisekundami, cofnięty o zakładkę. null gdy nie da się sparsować. */
function overlapSince(cursor) {
  const t = Date.parse(String(cursor).replace(/(\.\d{3})\d+/, '$1'));
  if (Number.isNaN(t)) return null;
  return new Date(t - OVERLAP_MS).toISOString();
}

const OWNER_MSG = 'To hasło innej osoby niż dane na tym telefonie';

/** Dane na telefonie należą do jednej osoby. Hasło innej = stop, zanim cokolwiek wejdzie albo wyjdzie. */
async function checkOwner(owner) {
  if (owner === null) return;
  const known = await getMeta('owner');
  if (known === null) await setMeta('owner', owner);
  else if (known !== owner) throw new SyncError('owner', OWNER_MSG);
}

/** Czy na telefonie są już czyjeś dane (wpisy, płatności albo ustawione limity). */
async function hasLocalData() {
  const d = await loadAll();
  return d.entries.length > 0 || d.schedules.length > 0 || d.baskets.some((b) => b.limit > 0 || b.saved > 0);
}

async function runCycle(ctx) {
  const secret = getSecret();
  if (!secret) return { ok: true, pulled: 0, pushed: 0 };
  let pulled = 0;
  let pushed = 0;

  // 1) Pull: świeże dane z chmury wygrywają z lokalnie starszymi, zanim cokolwiek pójdzie w górę.
  const cursor = await getMeta('cursor');
  let since = cursor ? overlapSince(cursor) : null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = parsePage(await rpc('koszyki_pull', { p_secret: secret, p_since: since, p_limit: PULL_LIMIT }));
    await checkOwner(res.owner);
    const r = await applyRemote(res.recs);
    pulled += r.applied;
    if (res.cursor) await setMeta('cursor', res.cursor);
    if (!res.more || !res.cursor) break;
    since = res.cursor; // dosłownie, jako tekst
  }

  // 2) Push: wszystko od znaku wodnego, paczkami; znak wodny przesuwa się po każdej udanej paczce.
  const watermark = await getMeta('watermark');
  const { recs } = await collectChanges(watermark);
  for (let i = 0; i < recs.length; i += PUSH_BATCH) {
    const chunk = recs.slice(i, i + PUSH_BATCH);
    const n = await rpc('koszyki_push', {
      p_secret: secret,
      p_recs: chunk.map((x) => ({ k: x.k, id: x.id, u: x.u, d: x.d })),
    });
    if (typeof n !== 'number') throw new SyncError('server', 'Chmura zwróciła nieoczekiwaną odpowiedź');
    pushed += n;
    await setMeta('watermark', chunk[chunk.length - 1].u); // paczka jest posortowana rosnąco po u
  }

  const nowIso = new Date().toISOString();
  await setMeta('lastOkAt', nowIso);
  return { ok: true, pulled, pushed, lastOkAt: nowIso };
}

let inflight = null;
let again = false;
let lastCtx = null;
let lastStartAt = 0;

async function runWithRepeats(ctx) {
  let total = { ok: true, pulled: 0, pushed: 0 };
  for (;;) {
    again = false;
    state.running = true;
    lastStartAt = Date.now();
    emit();
    let result;
    try {
      result = await runCycle(ctx);
      state.lastError = null;
      state.errorKind = null;
      state.authBlocked = false;
      if (result.lastOkAt) state.lastOkAt = result.lastOkAt;
      if (result.pulled > 0 && ctx && typeof ctx.reload === 'function') {
        try {
          await ctx.reload({ keepSettings: Boolean(ctx.ui && ctx.ui.tab === 'set') });
        } catch { /* odświeżenie ekranu nie może wywrócić synchronizacji */ }
      }
    } catch (err) {
      const kind = err instanceof SyncError ? err.kind : 'server';
      const message = err instanceof SyncError ? err.message : 'Błąd synchronizacji';
      state.lastError = message;
      state.errorKind = kind;
      if (kind === 'auth' || kind === 'owner') state.authBlocked = true;
      result = { ok: false, pulled: 0, pushed: 0, error: message, kind };
    }
    total = {
      ok: result.ok,
      pulled: total.pulled + result.pulled,
      pushed: total.pushed + result.pushed,
    };
    if (!result.ok) {
      total.error = result.error;
      total.kind = result.kind;
    }
    state.running = false;
    emit();
    if (!again || !result.ok) break;
  }
  return total;
}

/**
 * Jedna synchronizacja naraz. Wywołanie w trakcie trwającej: zapamiętuje „again” i zwraca wynik tej samej serii.
 * Nigdy nie rzuca.
 */
export function syncNow(ctx) {
  if (ctx) lastCtx = ctx;
  if (!isConfigured()) return Promise.resolve({ ok: true, pulled: 0, pushed: 0 });
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = runWithRepeats(ctx || lastCtx)
    .catch((err) => ({ ok: false, pulled: 0, pushed: 0, error: String(err && err.message ? err.message : err), kind: 'server' }))
    .finally(() => { inflight = null; });
  return inflight;
}

// ---------------------------------------------------------------------------
// Automatyczne wyzwalanie
// ---------------------------------------------------------------------------

let timer = null;

function autoAllowed() {
  return isConfigured() && !state.authBlocked;
}

/** Debounce: zmiany lokalne zbierają się przez delayMs, potem jeden syncNow. */
export function scheduleSync(ctx, delayMs = 4000) {
  if (ctx) lastCtx = ctx;
  if (!autoAllowed()) return;
  if (timer) clearTimeout(timer);
  state.pending = true;
  emit();
  timer = setTimeout(() => {
    timer = null;
    state.pending = false;
    emit();
    if (autoAllowed()) syncNow(lastCtx);
  }, delayMs);
}

function cancelScheduled() {
  if (timer) clearTimeout(timer);
  timer = null;
  state.pending = false;
}

let initialized = false;

export async function initSync(ctx) {
  lastCtx = ctx || lastCtx;
  try {
    const ok = await getMeta('lastOkAt');
    if (typeof ok === 'string') state.lastOkAt = ok;
  } catch { /* brak metadanych: zostaje null */ }
  setChangeListener(() => scheduleSync(lastCtx));
  if (!initialized) {
    initialized = true;
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (autoAllowed()) syncNow(lastCtx);
      });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (!autoAllowed()) return;
        if (Date.now() - lastStartAt < MIN_RESUME_GAP_MS) return;
        syncNow(lastCtx);
      });
    }
  }
  emit();
  // Pierwsza synchronizacja w tle: start appki nie czeka na sieć.
  if (autoAllowed()) syncNow(lastCtx);
}

// ---------------------------------------------------------------------------
// Połączenie / rozłączenie
// ---------------------------------------------------------------------------

/**
 * opts.allowMix: użytkownik potwierdził połączenie danych z telefonu z danymi z chmury.
 * Błędy kind: 'owner' = hasło innej osoby niż dane na telefonie, 'mix' = potrzebne potwierdzenie.
 */
export async function connect(ctx, secret, opts) {
  const s = typeof secret === 'string' ? secret.trim() : '';
  if (!s) return { ok: false, pulled: 0, pushed: 0, error: 'Wpisz hasło', kind: 'auth' };
  // 1) próbny pull (limit 1): sprawdza hasło i dostępność, niczego nie zapisuje
  try {
    const probe = parsePage(await rpc('koszyki_pull', { p_secret: s, p_since: null, p_limit: 1 }));
    const known = await getMeta('owner');
    if (known !== null && probe.owner !== null && known !== probe.owner) throw new SyncError('owner', OWNER_MSG);
    if (known === null && probe.recs.length > 0 && !(opts && opts.allowMix) && await hasLocalData()) {
      throw new SyncError('mix', 'Na telefonie i w chmurze są już dane');
    }
  } catch (err) {
    const kind = err instanceof SyncError ? err.kind : 'server';
    const message = err instanceof SyncError ? err.message : 'Błąd synchronizacji';
    return { ok: false, pulled: 0, pushed: 0, error: message, kind };
  }
  // 2) zapis sekretu, 3) pełna synchronizacja
  storeSecret(s);
  state.authBlocked = false;
  state.lastError = null;
  state.errorKind = null;
  emit();
  return syncNow(ctx);
}

/** Usuwa sekret i metadane synchronizacji (ponowne połączenie wyśle wszystko od nowa). Dane lokalne zostają,
 *  dlatego zostaje też 'owner': hasło innej osoby dalej nie przejdzie. */
export function disconnect() {
  storeSecret(null);
  cancelScheduled();
  again = false;
  state.authBlocked = false;
  state.lastError = null;
  state.errorKind = null;
  state.lastOkAt = null;
  emit();
  // Meta czyścimy dopiero po zakończeniu trwającego cyklu (inaczej mógłby je jeszcze nadpisać).
  const running = inflight;
  return (running ? running.catch(() => {}) : Promise.resolve())
    .then(() => Promise.all([setMeta('cursor', null), setMeta('watermark', null), setMeta('lastOkAt', null)]))
    .catch(() => {});
}

export async function restoreFromCloud(ctx, secret, opts) {
  const r = await connect(ctx, secret, opts);
  if (!r.ok) return { ok: false, pulled: r.pulled || 0, error: r.error, kind: r.kind };
  if (r.pulled > 0) {
    try { await setSetting('onboarded', true); } catch { /* ekran powitalny i tak się odświeży */ }
    if (ctx && typeof ctx.reload === 'function') {
      try { await ctx.reload(); } catch { /* j.w. */ }
    }
  }
  return { ok: true, pulled: r.pulled };
}
