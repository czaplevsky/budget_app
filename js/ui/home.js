// Ekran "Koszyki": hero, do zapłaty, do potwierdzenia, kafelki, oszczędności, baner kopii.
import { fmtMoney, monthName, monthNameGen } from '../format.js';
import { esc, ICON, plural, dm, pct, statusCls, isPlan, ringHtml, SRC_SHORT } from './util.js';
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

function tileHtml(b, ms, data) {
  const lim = b.limit || 0;
  const cls = statusCls(b);
  let nt;
  if (b.kind === 'fixed') {
    nt = 'zapłacone ' + fmtMoney(b.spent) + '<br>zaplanowane ' + fmtMoney(b.planned || 0);
  } else if (b.kind === 'planned') {
    const pend = (b.occurrences || []).filter((o) => o.state === 'due' || o.state === 'pending');
    if (pend.length) {
      nt = (b.hint ? esc(b.hint) + '<br>' : '') + 'zaplanowane ' + fmtMoney(b.planned || 0, { round: 'auto' }) +
        (pend.length === 1 ? ', ok. ' + dm(pend[0].date) : '');
    } else if (lim === 0) {
      nt = 'brak płatności w tym miesiącu';
    } else {
      nt = (b.hint ? esc(b.hint) : 'wszystko zapłacone');
    }
  } else if (b.kind === 'extra') {
    const raw = (data.baskets || []).find((x) => x.id === b.id) || b;
    nt = 'dodatkowy · do ' + esc(monthNameGen(raw.until || b.until || ms.ym));
  } else if (b.weekend) {
    nt = 'ten weekend: ' + fmtMoney(b.weekend.spent, { round: true, noUnit: true }) +
      (b.weekend.limit ? ' / ' + fmtMoney(b.weekend.limit, { round: true, noUnit: true }) : '') + ' zł';
  } else if (lim === 0) {
    nt = 'limit nie ustawiony';
  } else {
    nt = 'do dziś ok. ' + fmtMoney(b.pace || 0, { round: true });
  }
  const left = b.remaining == null ? 0 : b.remaining;
  return '<button type="button" class="tile ' + cls + ' num" data-act="open-basket" data-id="' + esc(b.id) + '">' +
    ringHtml(b) +
    '<div class="nm">' + esc(b.name) + '</div>' +
    '<div class="am">' + fmtMoney(b.spent, { noUnit: true }) + ' <span>/ ' + fmtMoney(lim, { noUnit: true, round: 'auto' }) + ' zł</span></div>' +
    '<div class="nt">' + nt + '</div>' +
    '<div class="rest">zostało <b>' + fmtMoney(left) + '</b></div></button>';
}

// "do wypłaty" / "do końca miesiąca" (calc zwraca etykietę w mianowniku: 'wypłata' | 'koniec miesiąca')
function paydayGen(p) { return p && p.label === 'wypłata' ? 'wypłaty' : 'końca miesiąca'; }

// Blok "Konto i karta": cały klikalny, otwiera okno z ustawieniami (cash.js).
function cashHtml(ctx) {
  const c = ctx.cash;
  if (!c) return '';
  const k = c.konto, kr = c.karta, p = c.payday, bp = c.beforePayday, rb = c.reimb;
  if (!k.set && !kr.set) {
    return '<button type="button" class="card cash num" data-act="open-cash"><span class="cta"><span>Ustaw saldo konta i dług karty</span>' + ICON.fwd + '</span>' +
      (rb && rb.total > 0 ? '<div class="cs"><div class="cl1"><span>Czekam na zwrot (' + rb.items.length + ')</span><b>' + fmtMoney(rb.total) + '</b></div></div>' : '') + '</button>';
  }
  const neg = (g) => (g < 0 ? ' neg' : '');
  let h = '<button type="button" class="card cash num" data-act="open-cash">';
  if (k.set) {
    h += '<div class="cs"><div class="cl1"><span>Na koncie</span><b class="' + neg(k.balance).trim() + '">' + fmtMoney(k.balance) + '</b></div>' +
      '<div class="cl2">stan z ' + dm(k.asOf) + (k.stale ? ' · <span class="wt">po wypłacie, zaktualizuj saldo</span>' : '') + '</div>';
    if (bp.konto > 0) {
      h += '<div class="cl2">Do ' + paydayGen(p) + ' ' + dm(p.date) + ' zejdzie jeszcze <b>' + fmtMoney(bp.konto) + '</b></div>';
      if (c.kontoAtPayday != null) {
        h += '<div class="cl2">' + (p.label === 'wypłata' ? 'Przed wypłatą' : 'Przed końcem miesiąca') + ' <b class="' + neg(c.kontoAtPayday).trim() + '">' + fmtMoney(c.kontoAtPayday) +
          '</b> (bez wypłaty i codziennych wydatków)</div>';
      }
    }
    h += '</div>';
  }
  if (kr.set) {
    const bits = [];
    if (kr.nextDue) bits.push('spłata do ' + dm(kr.nextDue));
    if (kr.limit != null && kr.available != null) bits.push('dostępne <b class="' + neg(kr.available).trim() + '">' + fmtMoney(kr.available) + '</b>');
    h += '<div class="cs"><div class="cl1"><span>Dług karty</span><b class="' + neg(kr.debt).trim() + '">' + fmtMoney(kr.debt) + '</b></div>';
    if (bits.length) h += '<div class="cl2">' + bits.join(' · ') + '</div>';
    if (bp.karta > 0) h += '<div class="cl2">do ' + paydayGen(p) + ' dojdzie jeszcze <b>' + fmtMoney(bp.karta) + '</b></div>';
    h += '</div>';
  }
  if (rb && rb.total > 0) {
    h += '<div class="cs"><div class="cl1"><span>Czekam na zwrot (' + rb.items.length + ')</span><b>' + fmtMoney(rb.total) + '</b></div></div>';
  }
  return h + '</button>';
}

function dueHtml(ms, data) {
  const due = ms.totals.due || [];
  if (!due.length) return '';
  const names = {};
  data.baskets.forEach((b) => { names[b.id] = b.name; });
  let h = '<div class="sec first">Do potwierdzenia</div><div class="card list" style="margin-bottom:24px">';
  due.forEach((o) => {
    h += '<div class="due num"><div class="d1"><span class="nm">' + esc(o.name) + '</span><span class="am">' + fmtMoney(o.amount) + '</span></div>' +
      '<div class="d2"><b>' + dm(o.date) + '</b> · ' + esc(names[o.basket] || '') + ' · ' + esc(SRC_SHORT[o.source] || o.source) + '</div>' +
      '<div class="dact">' +
      '<button type="button" class="btn pri" data-act="confirm-occ" data-occ="' + esc(o.occId) + '">' + ICON.check + 'Zapłacone</button>' +
      '<button type="button" class="btn sec2" data-act="other-occ" data-occ="' + esc(o.occId) + '">Inna kwota</button>' +
      '<button type="button" class="btn sec2" data-act="skip-occ" data-occ="' + esc(o.occId) + '">Pomiń</button>' +
      '</div></div>';
  });
  return h + '</div>';
}

export function renderHome(ctx) {
  const { ms, data } = ctx;
  const t = ms.totals;
  const d = t.daily;
  let h = '<h1 class="large">' + esc(monthName(ms.ym)) + '</h1>';

  if (needsBackup(data)) {
    const last = data.settings && data.settings.lastBackupAt;
    h += '<button type="button" class="banner" data-act="backup-now">' + ICON.save +
      '<span>Zrób kopię<small>' + (last ? 'ostatnia ponad tydzień temu, stuknij żeby zapisać' : 'jeszcze nie było kopii, stuknij żeby zapisać') + '</small></span></button>';
  }

  // hero
  h += '<div class="hero num"><div class="eyebrow">Do wydania</div>' +
    '<div class="big' + (d.remaining < 0 ? ' neg' : '') + '">' + fmtMoney(d.remaining) + '</div>' +
    '<div class="sub">z ' + fmtMoney(d.limit, { round: 'auto' }) + ' w koszykach na co dzień · ' + ms.daysLeft + ' ' + plural(ms.daysLeft) + '</div>' +
    '<div class="meter"><i style="width:' + pct(d.spent, d.limit) + '%"></i></div>' +
    '<div class="sub" style="margin:-4px 0 16px">wydane ' + fmtMoney(d.spent) + '</div>' +
    '<div class="daily"><span>Na dziś ok.</span><b>' + (t.perDay == null ? '–' : fmtMoney(t.perDay, { round: true }) + '/dzień') + '</b></div></div>';

  // do zapłaty
  const parts = [];
  ms.baskets.forEach((b) => {
    if (isPlan(b) && (b.planned || 0) > 0) {
      const pend = (b.occurrences || []).filter((o) => o.state === 'due' || o.state === 'pending');
      parts.push(esc(b.name) + ' ' + fmtMoney(b.planned, { round: 'auto' }) + (pend.length === 1 ? ' (' + dm(pend[0].date) + ')' : ''));
    }
  });
  h += '<div class="pay num">' + (t.toPay > 0
    ? '<div class="pl1"><span>Rachunki do zapłaty</span><b>' + fmtMoney(t.toPay) + '</b></div>' +
      '<div class="pl2">' + parts.join(' · ') + '</div>'
    : '<div class="pl2">' + (ms.baskets.some((b) => isPlan(b) && (b.occurrences || []).length) ? 'Rachunki na ten miesiąc zapłacone.' : 'Brak rachunków zaplanowanych na ten miesiąc.') + '</div>') + '</div>';

  h += cashHtml(ctx);

  h += dueHtml(ms, data);

  // kafelki
  h += '<div class="sec first">Koszyki</div><div class="tiles">' +
    ms.baskets.filter((b) => b.kind !== 'outside').map((b) => tileHtml(b, ms, data)).join('') +
    '<button type="button" class="tile addt" data-act="xb-add" data-k="daily">' + ICON.plus + '<span>Dodaj koszyk</span></button></div>';

  // oszczędności
  h += '<div class="sec">Oszczędności</div>';
  ms.baskets.filter((b) => b.kind === 'outside').forEach((b) => {
    const s = b.saving;
    h += '<button type="button" class="out num" data-act="open-basket" data-id="' + esc(b.id) + '">' +
      '<div class="nm">' + esc(b.name) + '</div>' +
      '<div class="m"><span>odłożone <b>' + (s.balance == null ? 'nie ustawiono' : fmtMoney(s.balance)) + '</b></span>' +
      (s.goal ? '<span>cel <b>' + fmtMoney(s.goal, { round: 'auto' }) + '</b></span>' : '') + '</div>' +
      (s.goal && s.balance != null ? '<div class="meter sv"><i style="width:' + pct(s.balance, s.goal) + '%"></i></div>' : '') +
      '<div class="nt">w tym miesiącu: wpłacone ' + fmtMoney(b.deposited) + ', wydane ' + fmtMoney(b.spent) + '</div></button>';
  });
  h += '<button type="button" class="out addr" data-act="xb-add" data-k="outside">' + ICON.plus + '<span>Dodaj cel oszczędzania</span></button>';

  return h;
}

export const actions = {
  'open-basket'(el, ctx) {
    ctx.ui.basket = el.dataset.id;
    ctx.render();
    const d = document.getElementById('detail');
    if (d) d.scrollTop = 0;
  },
  async 'backup-now'(el, ctx) { await backupNow(ctx); },
  'open-cash'(el, ctx) { ctx.openCash(); },
};
