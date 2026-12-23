// Miesiąc: podsumowanie na paragonie, każdy koszyk jako osobna karta, skąd zapłacone.
import { fmtMoney, monthLabel, monthOf } from '../format.js';
import { monthsWithData } from '../calc.js';
import { usageBar, usageLegend, line } from './steel.js';
import { esc, ICON, SOURCES, SRC_LABEL, monthHead } from './util.js';
import { csvNow } from './backup.js';

export function renderMonth(ctx) {
  const { data, ui, today } = ctx;
  const ms = ctx.msMonth;
  const ym = ms.ym;
  const months = monthsWithData(data.entries, today);
  const i = months.indexOf(ym);
  const older = i >= 0 ? months[i + 1] : null;
  const newer = i > 0 ? months[i - 1] : null;
  const t = ms.totals;

  const left = t.limitAll - t.spentAll;
  let h = monthHead('Miesiąc', monthLabel(ym), 'month-go', older, newer,
    line('limity', fmtMoney(t.limitAll)) + line('wydane', fmtMoney(t.spentAll)) + line(left < 0 ? 'ponad limity' : 'zostało', fmtMoney(Math.abs(left)), 'sum' + (left < 0 ? ' neg' : '')));

  const now = ym === monthOf(today);
  const inLimits = ms.baskets.filter((b) => b.kind !== 'outside');
  const outside = ms.baskets.filter((b) => b.kind === 'outside');
  const card = (name, right, cls, bar, foot) => '<div class="mc num"><div class="m1"><span class="nm">' + esc(name) + '</span><b class="' + cls + '">' + right + '</b></div>' + bar + '<div class="m2">' + foot + '</div></div>';

  h += '<div class="sec">Koszyki</div><div class="stack">';
  inLimits.forEach((b) => {
    const lim = b.limit || 0;
    const rest = b.remaining == null ? 0 : b.remaining;
    const plan = !now ? null : b.kind === 'fixed' || b.kind === 'planned' ? (b.planned ? b.spent + b.planned : null) : b.pace;
    h += card(b.name, (rest < 0 ? 'ponad limit ' : 'zostało ') + fmtMoney(Math.abs(rest)), rest < 0 ? 'neg' : '',
      usageBar(b.spent, lim, plan, b.kind === 'fixed' || b.kind === 'planned' ? 'plan' : ''),
      'wydane ' + fmtMoney(b.spent) + (lim ? ' z ' + fmtMoney(lim, { round: 'auto' }) : ', bez limitu'));
  });
  h += '</div>' + (now ? usageLegend('all') : usageLegend('extra'));

  if (outside.length) {
    h += '<div class="sec">Wydane z oszczędności</div><div class="stack">' +
      outside.map((b) => '<div class="mc num"><div class="m1"><span class="nm">' + esc(b.name) + '</span><b>' + fmtMoney(b.spent) + '</b></div></div>').join('') + '</div>';
  }

  // wg źródła
  let total = 0;
  h += '<div class="sec">Skąd zapłacone</div><div class="stack two">';
  SOURCES.forEach((s) => {
    const v = (t.bySource && t.bySource[s]) || 0;
    total += v;
    h += '<div class="mc num' + (s === 'kredyt' && v > 0 ? ' cc' : '') + '"><span class="nm">' + esc(SRC_LABEL[s]) + '</span><b>' + fmtMoney(v) + '</b></div>';
  });
  h += '</div><div class="note-s num">Razem ' + fmtMoney(total) + ', także z oszczędności. Kartę trzeba jeszcze spłacić.</div>';

  // poza budżetem: wpisy, które nie wchodzą do żadnej z powyższych sum
  const nb = t.nonBudget;
  if (nb) {
    const parts = [];
    if (nb.cardRepay > 0) parts.push('spłata karty ' + fmtMoney(nb.cardRepay));
    if (nb.income > 0) parts.push('wpływy ' + fmtMoney(nb.income));
    if (nb.transfer > 0) parts.push('przelewy własne ' + fmtMoney(nb.transfer));
    if (nb.reimb > 0) parts.push('do zwrotu ' + fmtMoney(nb.reimb));
    if (parts.length) h += '<div class="note-s num">Poza budżetem w miesiącu: ' + parts.join(', ') + '.</div>';
  }

  h += '<button type="button" class="btn sec2 block" style="margin-top:24px" data-act="csv">' + ICON.down + 'Eksportuj CSV</button>';
  return h;
}

export const actions = {
  'month-go'(el, ctx) {
    if (!el.dataset.ym) return;
    ctx.ui.month = el.dataset.ym;
    ctx.reload();
  },
  async csv(el, ctx) { await csvNow(ctx); },
};
