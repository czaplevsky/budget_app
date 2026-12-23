// Miesiąc: tabela koszyk/limit/wydane/różnica z paskiem, tabela "Wg źródła".
import { fmtMoney, monthLabel, monthOf } from '../format.js';
import { monthsWithData } from '../calc.js';
import { esc, ICON, SOURCES, SRC_LABEL, pct, monthHead } from './util.js';
import { csvNow } from './backup.js';

const N = { noUnit: true };

function diffCell(g) {
  if (g === 0) return '<td class="num pos">0,00</td>';
  return '<td class="num ' + (g < 0 ? 'neg' : 'pos') + '">' + fmtMoney(g, { sign: true, noUnit: true }) + '</td>';
}

export function renderMonth(ctx) {
  const { data, ui, today } = ctx;
  const ms = ctx.msMonth;
  const ym = ms.ym;
  const months = monthsWithData(data.entries, today);
  const i = months.indexOf(ym);
  const older = i >= 0 ? months[i + 1] : null;
  const newer = i > 0 ? months[i - 1] : null;
  const t = ms.totals;

  let h = monthHead('Miesiąc', monthLabel(ym), 'month-go', older, newer);

  const inLimits = ms.baskets.filter((b) => b.kind !== 'outside');
  const outside = ms.baskets.filter((b) => b.kind === 'outside');

  let rows = '';
  inLimits.forEach((b) => {
    rows += '<tr><td>' + esc(b.name) + '</td><td class="num">' + fmtMoney(b.limit || 0, { noUnit: true, round: 'auto' }) + '</td><td class="num">' +
      fmtMoney(b.spent, N) + '</td>' + diffCell(b.remaining == null ? 0 : b.remaining) + '</tr>' +
      '<tr class="br"><td colspan="4"><div class="bar ' + (b.spent > (b.limit || 0) ? 'bad' : 'neu') + '"><i style="width:' + pct(b.spent, b.limit || 0) + '%"></i></div></td></tr>';
  });
  rows += '<tr class="tot"><td>Razem</td><td class="num">' + fmtMoney(t.limitAll, { noUnit: true, round: 'auto' }) + '</td><td class="num">' +
    fmtMoney(t.spentAll, N) + '</td>' + diffCell(t.limitAll - t.spentAll) + '</tr>';
  outside.forEach((b) => {
    rows += '<tr class="off"><td>' + esc(b.name) + ' (poza limitami)</td><td class="num">–</td><td class="num">' + fmtMoney(b.spent, N) + '</td><td class="num">–</td></tr>';
  });
  h += '<div class="card num" style="padding:0 0 8px;overflow:hidden"><table class="tbl"><thead><tr><th>Koszyk</th><th>Limit</th><th>Wydane</th><th>Różnica</th></tr></thead><tbody>' + rows + '</tbody></table></div>';

  // wg źródła
  let total = 0;
  let srows = '';
  SOURCES.forEach((s) => {
    const v = (t.bySource && t.bySource[s]) || 0;
    total += v;
    srows += '<tr' + (s === 'kredyt' ? ' class="cc"' : '') + '><td>' + esc(SRC_LABEL[s]) + '</td><td class="num">' + fmtMoney(v) + '</td></tr>';
  });
  srows += '<tr class="tot"><td>Razem</td><td class="num">' + fmtMoney(total) + '</td></tr>';
  h += '<div class="sec">Wg źródła</div><div class="card num" style="padding:0 0 8px;overflow:hidden"><table class="tbl"><thead><tr><th>Źródło</th><th>Wydane</th></tr></thead><tbody>' + srows + '</tbody></table></div>';
  h += '<div class="note-s">Razem z wydatkami z oszczędności. Kartę trzeba jeszcze spłacić.</div>';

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
