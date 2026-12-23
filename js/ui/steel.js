// Klocki stylu Stal: pasek zużycia (jak bateria), legenda i paragon wychodzący ze szczeliny.

const share = (a, b) => (b > 0 ? (a / b) * 100 : a > 0 ? 100 : 0);
const cut = (n) => Math.max(0, Math.min(100, n));

/**
 * Jeden pasek, trzy pola: zużyte, plan do dziś, reszta. Procent w środku, jak w baterii iPhone'a.
 * mode: '' koszyk, 'plan' rachunki (drugie pole = zaplanowane), 'goal' cel oszczędzania.
 */
export function usageBar(used, limit, plan, mode) {
  if (!(limit > 0) && !(used > 0)) return '';
  const u = share(used, limit), p = plan == null ? null : cut(share(plan, limit));
  const w = cut(u), over = mode !== 'goal' && used > limit, fast = !over && !mode && p != null && used > plan;
  // 99,6% nie może udawać pełnego paska, a drobny wydatek nie może udawać zera
  const n = !(limit > 0) ? null : u > 99 && u < 100 ? 99 : u > 0 && u < 1 ? 1 : over && u < 101 ? 101 : Math.round(u);
  const txt = n == null ? 'bez limitu' : n + '%';
  const say = mode === 'goal' ? 'uzbierane ' + txt : mode === 'plan' ? 'zapłacone ' + txt : 'zużyte ' + txt;
  const more = p == null || over ? '' : mode === 'plan' ? ', razem z planowanymi ' + Math.round(p) + '%' : ', plan do dziś ' + Math.round(p) + '%';
  return '<div class="ub' + (over ? ' over' : fast ? ' fast' : '') + '" role="img" aria-label="' + say + more + '">' +
    (p != null && !over && p > w ? '<i class="ub-p" style="width:' + p + '%"></i>' : '') +
    '<i class="ub-u" style="width:' + w + '%"></i>' +
    (fast ? '<i class="ub-x" style="left:' + p + '%;width:' + (w - p) + '%"></i>' : '') +
    '<b>' + txt + '</b><b class="in" style="clip-path:inset(0 ' + (100 - w) + '% 0 0)">' + txt + '</b></div>';
}

/** Co znaczą pola paska. kind: '' z tempem, 'all' lista koszyków, 'plan' rachunki, 'extra' bez tempa. */
export function usageLegend(kind) {
  const k = (c, t) => '<span><i class="' + c + '"></i>' + t + '</span>';
  if (kind === 'plan') return '<div class="ubl">' + k('u', 'zapłacone') + k('p', 'czeka na zapłatę') + k('r', 'wolne') + '</div>';
  if (kind === 'extra') return '<div class="ubl">' + k('u', 'wydane') + k('r', 'zostało') + '</div>';
  return '<div class="ubl">' + k('u', 'wydane') + k('p', kind === 'all' ? 'plan do dziś (Stałe: do zapłaty)' : 'plan do dziś') + k('x', 'szybciej niż plan') + k('r', 'na później') + '</div>';
}

/** Linia paragonu: opis, kropki, wartość (wartość ma być już bezpiecznym tekstem). */
export const line = (l, v, cls) => '<div class="pl"><span>' + l + '</span><i></i><b' + (cls ? ' class="' + cls + '"' : '') + '>' + v + '</b></div>';

/** Paragon wystający ze szczeliny drukarki. */
export const slip = (body) => '<div class="slip"><div class="slot"></div><div class="paper hero num">' + body + '</div></div>';

/** Krótkie wysunięcie paragonu przy wejściu na ekran. */
export function printSlip(root) {
  const p = root && root.querySelector('.slip>.paper');
  if (!p || !p.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  p.animate([{ transform: 'translateY(-70%)' }, { transform: 'translateY(-22%)', offset: 0.55 }, { transform: 'translateY(-22%)', offset: 0.68 }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.2,.7,.2,1)' });
}
