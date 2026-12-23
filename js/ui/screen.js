// Appka z ekranu początkowego na iOS 26 dostaje okno niższe od ekranu o strefę zegara (iPhone 17 Pro: 812 zamiast 874),
// i niczego poniżej nie rysuje (WebKit 313800; próba wydłużenia .app w F9 ucięła dolny pasek). Mierzymy brak:
// --gap odejmuje zbędny dolny margines, a klasa short stapia pasek z tą strefą.

/** Ile pikseli brakuje oknu do dołu ekranu. prev zostaje, gdy różnica jest za duża na ten błąd (np. otwarta klawiatura). */
export function screenGap({ standalone, iw, ih, sw, sh }, prev = 0) {
  if (!standalone || Math.abs(iw - sw) > 1) return 0; // Safari albo ekran w poziomie
  const gap = Math.round(sh - ih);
  if (gap < 0) return 0;
  return gap <= 100 ? gap : prev;
}

let gap = 0;
const read = () => ({ standalone: navigator.standalone === true, iw: innerWidth, ih: innerHeight, sw: screen.width, sh: screen.height });

function apply() {
  gap = screenGap(read(), gap);
  document.documentElement.style.setProperty('--gap', gap + 'px');
  document.documentElement.classList.toggle('short', gap > 0);
}

export function initScreen() {
  apply();
  ['resize', 'orientationchange', 'pageshow'].forEach((e) => window.addEventListener(e, apply));
  document.addEventListener('visibilitychange', apply);
}

/** Do stopki Ustawień: okno/ekran i poprawka, żeby jeden zrzut z telefonu wystarczył do diagnozy. */
export function screenInfo() {
  return innerHeight + '/' + screen.height + (gap ? ' −' + gap : '');
}
