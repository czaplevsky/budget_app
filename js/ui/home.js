// Ekran "Koszyki": baner kopii, hero, do potwierdzenia, kafelki, rachunki i konto (zwijane), oszczędności.
import { fmtMoney, monthName } from '../format.js';
import { usageBar, usageLegend, slip, printSlip } from './steel.js';
import { esc, ICON, plural, dm, statusCls, isPlan, barHtml, SRC_SHORT } from './util.js';
import { backupNow } from './backup.js';
import { getStatus } from '../sync.js';

const WEEK_MS = 7 * 24 * 3600 * 1000;
const CLOUD_FRESH_MS = 3 * 24 * 3600 * 1000;

// Chmura połączona i ostatnia udana synchronizacja młodsza niż 3 dni: baner "zrób kopię" niepotrzebny.
export function cloudFresh() {
  try {
    const st = getStatus();
    if (!st || !st.configured || !st.lastOkAt) return false;
    const t = Date.parse(st.lastOkAt);
    return !isNaN(t) && Date.now() - t < CLOUD_FRESH_MS;
  } catch (err) { return false; }
}

function needsBackup(data) {
  if (!data.entries || data.entries.length === 0) return false;
  if (cloudFresh()) return false;
  const last = data.settings && data.settings.lastBackupAt;
  if (!last) return true;
  const t = Date.parse(last);
  if (isNaN(t)) return true;
  return Date.now() - t > WEEK_MS;
}

// Kafelek: nazwa, jedna duża kwota, podpis co ona znaczy, pasek. Reszta liczb jest w szczegółach koszyka.
function tileFacts(b) {
  const r = (g) => fmtMoney(g, { round: true });
  const lim = b.limit || 0;
  // poniżej złotówki pełna kwota, żeby nie wyszło „0 zł ponad limit”
  const rs = (g) => (g > 0 && g < 100 ? fmtMoney(g) : r(g));
  if (isPlan(b)) {
    const pend = (b.occurrences || []).filter((o) => o.state === 'due' || o.state === 'pending');
    if (pend.length) return { v: r(b.planned || 0), t: 'do zapłaty' + (pend.length === 1 ? ' ' + dm(pend[0].date) : '') };
    if (b.spent > 0) return { v: r(b.spent), t: 'zapłacone' };
    return { v: r(0), t: 'nic do zapłaty', zero: true };
  }
  if (lim === 0) return { v: r(b.spent), t: 'wydane, bez limitu' };
  const left = b.remaining == null ? 0 : b.remaining;
  if (left < 0) return { v: rs(-left), t: 'ponad limit ' + r(lim) };
  return { v: rs(left), t: 'zostało z ' + r(lim) };
}

function tileHtml(b) {
  const f = tileFacts(b);
  return '<button type="button" class="tile ' + statusCls(b) + (f.zero ? ' dim' : '') + ' num" data-act="open-basket" data-id="' + esc(b.id) + '">' +
    '<span class="nm">' + esc(b.name) + '</span><span class="val">' + f.v + '</span><span class="nt">' + f.t + '</span>' + barHtml(b) + '</button>';
}

// "do wypłaty" / "do końca miesiąca" (calc zwraca etykietę w mianowniku: 'wypłata' | 'koniec miesiąca')
function paydayGen(p) { return p && p.label === 'wypłata' ? 'wypłaty' : 'końca miesiąca'; }

const neg = (g) => (g < 0 ? ' class="neg"' : '');

// Zwijany wiersz: nagłówek zawsze widoczny, treść po stuknięciu (stan w ctx.ui, przeżywa przerysowanie).
function fold(ctx, key, cls, head, body) {
  const on = !!ctx.ui[key];
  return '<div class="fold ' + cls + (on ? ' on' : '') + '"><button type="button" class="fh num" data-act="home-fold" data-k="' + key + '" aria-expanded="' + on + '">' +
    '<span class="ft">' + head + '</span>' + ICON.fwd + '</button>' + (on ? '<div class="fb num">' + body + '</div>' : '') + '</div>';
}

const line = (l, v) => '<div class="ln"><span>' + l + '</span>' + v + '</div>';

function payHtml(ctx) {
  const { ms } = ctx;
  if (!(ms.totals.toPay > 0)) return '';
  let body = '';
  ms.baskets.filter(isPlan).forEach((b) => {
    (b.occurrences || []).filter((o) => o.state === 'due' || o.state === 'pending').forEach((o) => {
      body += line(esc(o.name) + ' <small>' + dm(o.date) + '</small>', '<b>' + fmtMoney(o.amount) + '</b>');
    });
  });
  return fold(ctx, 'foldPay', '', '<span class="f1"><span>Rachunki do zapłaty</span><b>' + fmtMoney(ms.totals.toPay) + '</b></span>', body);
}

function cashHtml(ctx) {
  const c = ctx.cash;
  if (!c) return '';
  const k = c.konto, kr = c.karta, p = c.payday, bp = c.beforePayday, rb = c.reimb;
  const back = rb && rb.total > 0;
  if (!k.set && !kr.set) {
    return '<div class="fold"><button type="button" class="fh num" data-act="open-cash"><span class="ft"><span class="f1 cta"><span>Ustaw saldo konta i dług karty</span></span>' +
      (back ? '<span class="f2">czekam na zwrot ' + fmtMoney(rb.total) + '</span>' : '') + '</span>' + ICON.fwd + '</button></div>';
  }
  const pre = p.label === 'wypłata' ? 'Przed wypłatą' : 'Przed końcem miesiąca';
  let head = '';
  if (k.set) head += '<span class="f1"><span>Na koncie</span><b' + neg(k.balance) + '>' + fmtMoney(k.balance) + '</b></span>';
  if (kr.set) head += '<span class="f1"><span>Dług karty</span><b' + neg(kr.debt) + '>' + fmtMoney(kr.debt) + '</b></span>';
  if (k.set && k.stale) head += '<span class="f2 wt">po wypłacie, zaktualizuj saldo</span>';
  else if (k.set && bp.konto > 0 && c.kontoAtPayday != null && c.kontoAtPayday < 0) head += '<span class="f2 neg">' + pre.toLowerCase() + ' zabraknie ' + fmtMoney(-c.kontoAtPayday) + '</span>';
  let body = '';
  if (k.set) {
    if (bp.konto > 0) body += line('Zejdzie z konta do ' + paydayGen(p) + ' ' + dm(p.date), '<b>' + fmtMoney(bp.konto) + '</b>');
    if (bp.konto > 0 && c.kontoAtPayday != null) body += line(pre + ' <small>bez wypłaty i codziennych wydatków</small>', '<b' + neg(c.kontoAtPayday) + '>' + fmtMoney(c.kontoAtPayday) + '</b>');
  }
  if (kr.set) {
    if (kr.nextDue) body += line('Spłata karty do', '<b>' + dm(kr.nextDue) + '</b>');
    if (kr.limit != null && kr.available != null) body += line('Dostępne na karcie', '<b' + neg(kr.available) + '>' + fmtMoney(kr.available) + '</b>');
    if (bp.karta > 0) body += line('Dojdzie na kartę do ' + paydayGen(p), '<b>' + fmtMoney(bp.karta) + '</b>');
  }
  if (back) body += line('Czekam na zwrot (' + rb.items.length + ')', '<b>' + fmtMoney(rb.total) + '</b>');
  if (k.set) body += line('Saldo wpisane', '<b>' + dm(k.asOf) + '</b>');
  body += '<button type="button" class="btn sec2 block" data-act="open-cash">Zmień saldo i kartę</button>';
  return fold(ctx, 'foldCash', '', head, body);
}

function dueHtml(ctx) {
  const { ms, data } = ctx;
  const due = ms.totals.due || [];
  if (!due.length) return '';
  const names = {};
  data.baskets.forEach((b) => { names[b.id] = b.name; });
  const sum = due.reduce((n, o) => n + o.amount, 0);
  const head = '<span class="f1"><span>Stałe do potwierdzenia</span><b>' + fmtMoney(sum) + '</b></span><span class="f2 names">' + due.map((o) => esc(o.name)).join(', ') + '</span>';
  let body = '';
  due.forEach((o) => {
    body += '<div class="due"><div class="d1"><span class="nm">' + esc(o.name) + '</span><span class="am">' + fmtMoney(o.amount) + '</span></div>' +
      '<div class="d2"><b>' + dm(o.date) + '</b> · ' + esc(names[o.basket] || '') + ' · ' + esc(SRC_SHORT[o.source] || o.source) + '</div>' +
      '<div class="dact">' +
      '<button type="button" class="btn pri" data-act="confirm-occ" data-occ="' + esc(o.occId) + '">' + ICON.check + 'Zapłacone</button>' +
      '<button type="button" class="btn sec2" data-act="other-occ" data-occ="' + esc(o.occId) + '">Inna kwota</button>' +
      '<button type="button" class="btn sec2" data-act="skip-occ" data-occ="' + esc(o.occId) + '">Pomiń</button>' +
      '</div></div>';
  });
  return fold(ctx, 'foldDue', 'fdue', head, body);
}

function savingHtml(b) {
  const s = b.saving;
  const has = s.balance != null;
  return '<button type="button" class="sav num" data-act="open-basket" data-id="' + esc(b.id) + '">' +
    '<span class="s1"><span class="nm">' + esc(b.name) + '</span><span class="sv"><b>' + (has ? fmtMoney(s.balance, { round: true }) : 'ustaw stan') + '</b>' +
    (s.goal ? ' z ' + fmtMoney(s.goal, { round: true }) : '') + '</span></span>' +
    (s.goal && has ? usageBar(s.balance, s.goal, null, 'goal') : '') + '</button>';
}

const secAdd = (label, k, aria) => '<div class="sech"><h2>' + label + '</h2><button type="button" data-act="xb-add" data-k="' + k + '" aria-label="' + aria + '">' + ICON.plus + 'Dodaj</button></div>';

export function renderHome(ctx) {
  const { ms, data } = ctx;
  const t = ms.totals;
  const d = t.daily;
  // plan do dziś: suma tempa koszyków codziennych; dodatkowe nie mają tempa, więc nie zawyżają ani nie zaniżają
  const inHero = ms.baskets.filter((b) => b.kind === 'daily' || b.kind === 'extra');
  const pace = inHero.reduce((n, b) => n + (b.pace != null ? b.pace : Math.min(b.spent, b.limit || 0)), 0);
  let h = slip('<div class="pt"><h1>' + esc(monthName(ms.ym)) + '</h1><span>' + (ms.daysLeft === 1 ? 'ostatni dzień' : 'jeszcze ' + ms.daysLeft + ' ' + plural(ms.daysLeft)) + '</span></div>' +
    '<div class="eyebrow">Do wydania</div><div class="big' + (d.remaining < 0 ? ' neg' : '') + '">' + fmtMoney(d.remaining) + '</div>' +
    (t.perDay == null ? '' : '<div class="sub">na dziś ok. <b>' + fmtMoney(t.perDay, { round: true }) + '</b></div>') +
    usageBar(d.spent, d.limit, pace) +
    '<div class="pl"><span>wydane</span><i></i><b>' + fmtMoney(d.spent, { round: true }) + ' z ' + fmtMoney(d.limit, { round: true }) + '</b></div>');

  if (needsBackup(data)) {
    const last = data.settings && data.settings.lastBackupAt;
    h += '<button type="button" class="banner" data-act="backup-now">' + ICON.save +
      '<span>Zrób kopię<small>' + (last ? 'ostatnia ponad tydzień temu, stuknij żeby zapisać' : 'jeszcze nie było kopii, stuknij żeby zapisać') + '</small></span></button>';
  }

  h += dueHtml(ctx);

  h += secAdd('Koszyki', 'daily', 'Dodaj koszyk') + '<div class="tiles">' +
    ms.baskets.filter((b) => b.kind !== 'outside').map(tileHtml).join('') + '</div>' + usageLegend('all');

  const money = payHtml(ctx) + cashHtml(ctx);
  if (money) h += '<div class="sech"><h2>Rachunki i konto</h2></div>' + money;

  const sav = ms.baskets.filter((b) => b.kind === 'outside');
  h += secAdd('Oszczędności', 'outside', 'Dodaj cel oszczędzania') +
    (sav.length ? '<div class="card list">' + sav.map(savingHtml).join('') + '</div>' : '');
  return h;
}

export const actions = {
  'open-basket'(el, ctx) {
    ctx.ui.basket = el.dataset.id;
    ctx.render();
    const d = document.getElementById('detail');
    if (d) { d.scrollTop = 0; printSlip(d); }
  },
  async 'backup-now'(el, ctx) { await backupNow(ctx); },
  'home-fold'(el, ctx) {
    ctx.ui[el.dataset.k] = !ctx.ui[el.dataset.k];
    ctx.render();
  },
  'open-cash'(el, ctx) { ctx.openCash(); },
};
