// Okno "Konto i karta": saldo konta, dług karty, limit, dzień spłaty i wypłaty + lista "Czekam na zwrot".
// Stan okna siedzi w ctx.ui.cash (null = zamknięte). Okno przerysowuje się tylko z tego pliku (nie z ctx.render),
// żeby odświeżenie ekranów w tle nie gubiło wpisywanego tekstu.
import { setSetting, saveEntry, settleReimb, unsettleReimb } from '../db.js';
import { parseSignedAmount, parseAmount, fmtMoney, todayYmd } from '../format.js';
import { esc, backTop, dm, groszeToKeypad, srcChip } from './util.js';
import { showToast } from './toast.js';

const RE_YMD = /^\d{4}-\d{2}-\d{2}$/;

function $(id) { return document.getElementById(id); }

function initState(ctx) {
  const s = ctx.data.settings || {};
  const today = todayYmd();
  return {
    // saldo i dług celowo puste: stare zdjęcie nie może wrócić z dzisiejszą datą bez wiedzy użytkownika
    konto: '',
    kontoDate: today,
    karta: '',
    kartaDate: today,
    limit: typeof s.kartaLimit === 'number' ? groszeToKeypad(s.kartaLimit) : '',
    dueDay: typeof s.kartaDueDay === 'number' ? String(s.kartaDueDay) : '',
    payday: typeof s.paydayDay === 'number' ? String(s.paydayDay) : '',
    err: {},
    settle: null, // { id, amt, date, err, busy }
    busy: false,
  };
}

function ferr(msg) {
  return msg ? '<div class="ferr" role="alert">' + esc(msg) + '</div>' : '';
}

function field(label, inner) {
  return '<div class="flab">' + label + '</div>' + inner;
}

function signedInput(k, value, label) {
  return '<div class="irow"><input class="desc num" type="text" inputmode="decimal" data-input="cash-f" data-k="' + k + '" value="' + esc(value) + '" ' +
    'autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="np. 1 234,56" aria-label="' + esc(label) + '">' +
    '<button type="button" class="btn sec2 sgn" data-act="cash-sign" data-k="' + k + '" aria-label="Zmień znak kwoty">+/−</button></div>';
}

function dayInput(k, value, label) {
  return '<input class="desc num" type="text" inputmode="numeric" maxlength="2" data-input="cash-f" data-k="' + k + '" value="' + esc(value) + '" ' +
    'autocomplete="off" placeholder="1–31" aria-label="' + esc(label) + '">';
}

function reimbRow(ctx, e) {
  const st = ctx.ui.cash;
  const bn = ((ctx.data.baskets || []).find((b) => b.id === e.basket) || {}).name || '';
  const sel = st.settle && st.settle.id === e.id ? st.settle : null;
  let h = '<div class="entry nb"><div class="e1"><span class="ds">' + esc(e.note || bn || 'Wydatek') + '</span>' +
    '<span class="a num">' + fmtMoney(e.amount) + '</span></div>' +
    '<div class="e2 num" style="display:flex"><span>' + esc(dm(e.date)) + '</span>' + srcChip(e.source) +
    (e.note && bn ? '<span class="ebk">' + esc(bn) + '</span>' : '') + '</div>';
  if (sel) {
    h += field('Kwota zwrotu (zł)', '<input class="desc num" type="text" inputmode="decimal" data-input="cash-settle" data-k="amt" value="' + esc(sel.amt) +
      '" autocomplete="off" placeholder="0,00" aria-label="Kwota zwrotu">');
    h += field('Data wpływu', '<input class="desc" type="date" data-change="cash-settle" data-k="date" value="' + esc(sel.date) + '" aria-label="Data zwrotu">');
    h += ferr(sel.err);
    h += '<div class="oact"><button type="button" class="btn pri" data-act="cash-settle-save"' + (sel.busy ? ' disabled' : '') + '>Zapisz</button>' +
      '<button type="button" class="btn sec2" data-act="cash-settle-cancel">Anuluj</button></div>';
  } else {
    h += '<div class="oact"><button type="button" class="btn pri" data-act="cash-reimb" data-id="' + esc(e.id) + '">Zwrot przyszedł</button>' +
      '<button type="button" class="btn sec2" data-act="cash-nogo" data-id="' + esc(e.id) + '">Nie wróci</button></div>';
  }
  return h + '</div>';
}

export function renderCash(ctx) {
  const st = ctx.ui.cash;
  if (!st) return;
  const c = ctx.cash;
  const el = $('cash');
  const top = el.scrollTop;
  let h = '<div class="grab"></div>' + backTop('cash-close') + '<h2>Konto i karta</h2>' +
    '<p>Wpisz saldo z banku. Wpisy z późniejszą datą appka dolicza sama. Wypłatę dopisz jako Wpływ albo ustaw saldo od nowa.</p>';

  h += '<div class="sec">Konto</div>';
  h += field('Saldo konta (zł)', signedInput('konto', st.konto, 'Saldo konta')) + ferr(st.err.konto);
  if (c && c.konto && c.konto.set) {
    h += '<div class="hl num">Teraz w appce: <b>' + fmtMoney(c.konto.balance) + '</b> (stan z ' + esc(dm(c.konto.asOf)) + ' plus późniejsze wpisy). Puste pole = bez zmiany.</div>';
  }
  h += field('Na dzień', '<input class="desc" type="date" data-change="cash-f" data-k="kontoDate" value="' + esc(st.kontoDate) + '" aria-label="Saldo konta na dzień">') + ferr(st.err.kontoDate);

  h += '<div class="sec">Karta kredytowa</div>';
  h += field('Dług karty (zł)', signedInput('karta', st.karta, 'Dług karty')) + ferr(st.err.karta);
  if (c && c.karta && c.karta.set) {
    h += '<div class="hl num">Teraz w appce: <b>' + fmtMoney(c.karta.debt) + '</b> (stan z ' + esc(dm(c.karta.asOf)) + ' plus późniejsze wpisy). Puste pole = bez zmiany.</div>';
  }
  h += field('Na dzień', '<input class="desc" type="date" data-change="cash-f" data-k="kartaDate" value="' + esc(st.kartaDate) + '" aria-label="Dług karty na dzień">') + ferr(st.err.kartaDate);
  h += field('Limit karty (zł, opcjonalnie)', '<input class="desc num" type="text" inputmode="decimal" data-input="cash-f" data-k="limit" value="' + esc(st.limit) +
    '" autocomplete="off" placeholder="np. 5 000" aria-label="Limit karty">') + ferr(st.err.limit);
  h += field('Dzień spłaty karty (1–31, opcjonalnie)', dayInput('dueDay', st.dueDay, 'Dzień spłaty karty')) + ferr(st.err.dueDay);

  h += '<div class="sec">Wypłata</div>';
  h += field('Dzień wypłaty (1–31, opcjonalnie)', dayInput('payday', st.payday, 'Dzień wypłaty')) + ferr(st.err.payday);

  h += '<div class="eact"><button type="button" class="btn pri block" data-act="cash-save"' + (st.busy ? ' disabled' : '') + '>Zapisz</button>' +
    '<button type="button" class="btn sec2 block" data-act="cash-close">Zamknij</button></div>';

  const items = c && c.reimb ? c.reimb.items : [];
  h += '<div class="sec">Czekam na zwrot' + (items.length ? ' (' + items.length + ')' : '') + '</div>';
  if (!items.length) {
    h += '<div class="hl">Nic nie czeka na zwrot. Wydatek oznaczysz jako „Do zwrotu” w arkuszu dodawania.</div>';
  } else {
    h += '<div class="card list">' + items.map((e) => reimbRow(ctx, e)).join('') + '</div>';
  }

  el.innerHTML = h;
  el.scrollTop = top;
}

export function openCash(ctx) {
  ctx.ui.cash = initState(ctx);
  renderCash(ctx);
  $('cash').scrollTop = 0;
  $('cash').classList.add('on');
  $('cscrim').classList.add('on');
}

export function closeCash(ctx) {
  ctx.ui.cash = null;
  $('cash').classList.remove('on');
  $('cscrim').classList.remove('on');
  const a = document.activeElement;
  if (a && a.blur) a.blur();
}

function refresh(ctx) {
  if (ctx.ui.cash) renderCash(ctx);
}

// Wartości z pól (na wypadek, gdyby zdarzenie input/change nie zdążyło przed kliknięciem Zapisz).
function syncFromDom(st) {
  document.querySelectorAll('#cash [data-input="cash-f"], #cash [data-change="cash-f"]').forEach((e) => { st[e.dataset.k] = e.value; });
  if (st.settle) {
    document.querySelectorAll('#cash [data-input="cash-settle"], #cash [data-change="cash-settle"]').forEach((e) => { st.settle[e.dataset.k] = e.value; });
  }
}

// Zdjęcie salda/długu: puste pole = bez zmiany (null); zły wpis = komunikat w err i null.
function readSnap(st, field, dateField, err, today) {
  const raw = String(st[field] || '').trim();
  if (raw === '') return null;
  const g = parseSignedAmount(raw);
  if (g == null) {
    err[field] = 'Wpisz kwotę, np. 1 234,56 (minus dla salda na minusie).';
    return null;
  }
  const d = st[dateField];
  if (!RE_YMD.test(d || '')) { err[dateField] = 'Wybierz datę.'; return null; }
  if (d > today) { err[dateField] = 'Data nie może być z przyszłości.'; return null; }
  return { g, d };
}

function readDay(st, field, err) {
  const raw = String(st[field] || '').trim();
  if (raw === '') return null;
  const n = /^\d{1,2}$/.test(raw) ? parseInt(raw, 10) : NaN;
  if (!(n >= 1 && n <= 31)) { err[field] = 'Dzień musi być od 1 do 31.'; return null; }
  return n;
}

async function saveCash(ctx) {
  const st = ctx.ui.cash;
  if (!st || st.busy) return;
  syncFromDom(st);
  const s = ctx.data.settings || {};
  const today = todayYmd();
  const err = {};
  const konto = readSnap(st, 'konto', 'kontoDate', err, today);
  const karta = readSnap(st, 'karta', 'kartaDate', err, today);
  let limit = null;
  const limRaw = String(st.limit || '').trim();
  if (limRaw !== '') {
    const g = parseAmount(limRaw);
    if (g == null || !(g > 0)) err.limit = 'Limit musi być kwotą większą od zera.';
    else limit = g;
  }
  const dueDay = readDay(st, 'dueDay', err);
  const payday = readDay(st, 'payday', err);
  if (Object.keys(err).length) {
    st.err = err;
    renderCash(ctx);
    return;
  }
  st.err = {};

  const writes = [];
  if (konto) {
    writes.push(['kontoBalance', konto.g], ['kontoAsOf', konto.d], ['kontoAsOfAt', konto.d === today ? new Date().toISOString() : null]);
  }
  if (karta) {
    writes.push(['kartaDebt', karta.g], ['kartaAsOf', karta.d], ['kartaAsOfAt', karta.d === today ? new Date().toISOString() : null]);
  }
  if (limit != null && limit !== s.kartaLimit) writes.push(['kartaLimit', limit]);
  if (dueDay != null && dueDay !== s.kartaDueDay) writes.push(['kartaDueDay', dueDay]);
  if (payday != null && payday !== s.paydayDay) writes.push(['paydayDay', payday]);

  if (!writes.length) {
    closeCash(ctx);
    showToast('Bez zmian');
    return;
  }
  st.busy = true;
  try {
    for (const [k, v] of writes) await setSetting(k, v);
    closeCash(ctx);
    await ctx.reload();
    showToast('Zapisano · konto i karta');
  } catch (e) {
    console.error(e);
    st.busy = false;
    st.err = { payday: 'Nie udało się zapisać. Spróbuj jeszcze raz.' };
    if (ctx.ui.cash === st) renderCash(ctx);
  }
}

async function saveSettle(ctx) {
  const st = ctx.ui.cash;
  const sel = st && st.settle;
  if (!sel || sel.busy) return;
  syncFromDom(st);
  const g = parseAmount(String(sel.amt || '').trim());
  if (g == null || !(g > 0)) { sel.err = 'Wpisz kwotę większą od zera.'; renderCash(ctx); return; }
  if (!RE_YMD.test(sel.date || '')) { sel.err = 'Wybierz datę wpływu.'; renderCash(ctx); return; }
  sel.busy = true;
  sel.err = '';
  const id = sel.id;
  try {
    await settleReimb(id, { date: sel.date, amount: g });
  } catch (e) {
    console.error(e);
    sel.busy = false;
    sel.err = e && e.message ? e.message : 'Nie udało się zapisać zwrotu.';
    refresh(ctx);
    return;
  }
  st.settle = null;
  await ctx.reload();
  refresh(ctx);
  showToast('Zwrot zapisany · ' + fmtMoney(g, { sign: true }), async () => {
    await unsettleReimb(id);
    await ctx.reload();
    refresh(ctx);
  });
}

export const actions = {
  'cash-close'(el, ctx) { if (ctx.ui.cash) closeCash(ctx); },
  'cash-sign'(el, ctx) {
    const st = ctx.ui.cash;
    if (!st) return;
    syncFromDom(st);
    const k = el.dataset.k;
    const v = String(st[k] || '').trim();
    st[k] = /^[-−–]/.test(v) ? v.replace(/^[-−–]\s*/, '') : '-' + v;
    renderCash(ctx);
  },
  async 'cash-save'(el, ctx) { await saveCash(ctx); },
  'cash-reimb'(el, ctx) {
    const st = ctx.ui.cash;
    if (!st) return;
    syncFromDom(st);
    const e = ((ctx.cash && ctx.cash.reimb && ctx.cash.reimb.items) || []).find((x) => x.id === el.dataset.id);
    if (!e) return;
    st.settle = { id: e.id, amt: groszeToKeypad(e.amount), date: todayYmd(), err: '', busy: false };
    renderCash(ctx);
  },
  'cash-settle-cancel'(el, ctx) {
    const st = ctx.ui.cash;
    if (!st) return;
    st.settle = null;
    renderCash(ctx);
  },
  async 'cash-settle-save'(el, ctx) { await saveSettle(ctx); },
  async 'cash-nogo'(el, ctx) {
    const id = el.dataset.id;
    if (!id) return;
    await saveEntry({ id, reimb: false });
    await ctx.reload();
    refresh(ctx);
    showToast('Zdjęto z listy zwrotów', async () => {
      await saveEntry({ id, reimb: true });
      await ctx.reload();
      refresh(ctx);
    });
  },
};

function setField(el, ctx) {
  const st = ctx.ui.cash;
  if (st) st[el.dataset.k] = el.value;
}

function setSettleField(el, ctx) {
  const st = ctx.ui.cash;
  if (st && st.settle) st.settle[el.dataset.k] = el.value;
}

export const changes = { 'cash-f': setField, 'cash-settle': setSettleField };
export const inputs = { 'cash-f': setField, 'cash-settle': setSettleField };
