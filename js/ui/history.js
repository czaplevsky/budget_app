// Historia: wpisy miesiąca po dniach, filtr koszyków.
import { fmtMoney, fmtDayHeader, monthLabel, monthOf } from '../format.js';
import { historyGroups, monthsWithData, isBudgetEntry } from '../calc.js';
import { line } from './steel.js';
import { esc, cap, entryRow, monthHead } from './util.js';

export function renderHistory(ctx) {
  const { data, ui, today } = ctx;
  const cur = monthOf(today);
  const ym = ui.histMonth || cur;
  const months = monthsWithData(data.entries, today);
  const i = months.indexOf(ym);
  const older = i >= 0 ? months[i + 1] : null;
  const newer = i > 0 ? months[i - 1] : null;
  const names = {};
  data.baskets.forEach((b) => { names[b.id] = b.name; });
  const baskets = data.baskets.filter((b) => !b.deleted).sort((a, b) => a.order - b.order);

  let h = '';
  h += '<div class="chips"><button type="button" class="chip' + (ui.histFilter === 'all' ? ' on' : '') + '" data-act="hist-filter" data-f="all">Wszystkie</button>' +
    baskets.map((b) => '<button type="button" class="chip' + (ui.histFilter === b.id ? ' on' : '') + '" data-act="hist-filter" data-f="' + esc(b.id) + '">' + esc(b.name) + '</button>').join('') + '</div>';

  const groups = historyGroups(data.entries, ym, ui.histFilter === 'all' ? null : ui.histFilter);
  const all = groups.reduce((n, g) => n + g.entries.length, 0);
  const out = groups.reduce((n, g) => n + g.total, 0);
  h = monthHead('Historia', monthLabel(ym), 'hist-month', older, newer, line('wpisy', String(all)) + line('wydane', fmtMoney(out))) + h;
  if (!groups.length) {
    h += '<div class="card empty"><b>Brak wpisów</b><br>' + (ui.histFilter === 'all' ? 'W tym miesiącu nic jeszcze nie ma.' : 'Dla tego filtra nic nie ma.') + '</div>';
  }
  groups.forEach((g) => {
    // suma dnia z calc liczy tylko wpisy budżetowe; dzień złożony wyłącznie z wpisów poza budżetem nie ma sumy
    const sum = g.entries.some(isBudgetEntry) ? '<span>suma dnia <em>' + fmtMoney(g.total) + '</em></span>' : '<span>poza budżetem</span>';
    h += '<div class="day num"><b>' + esc(cap(fmtDayHeader(g.date))) + (g.date === today ? ' · dziś' : '') + '</b>' + sum + '</div>' +
      '<div class="card list">' + g.entries.map((e) => entryRow(e, names[e.basket], true, true)).join('') + '</div>';
  });
  return h;
}

export const actions = {
  'hist-filter'(el, ctx) {
    ctx.ui.histFilter = el.dataset.f;
    ctx.render();
  },
  'hist-month'(el, ctx) {
    if (!el.dataset.ym) return;
    ctx.ui.histMonth = el.dataset.ym;
    ctx.render();
  },
};
