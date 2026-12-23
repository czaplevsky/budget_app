// Przesuwanie zakładek palcem w bok: ekran jedzie za palcem, sąsiedni wjeżdża obok.
const LOCK = 10;   // px, po których wiadomo, czy ruch jest w bok, czy w górę
const MS = 260;

/** Zakładka po puszczeniu palca albo null (za krótko, brak sąsiada). dx w px, v w px/ms. */
export function swipeTarget(order, tab, dx, v, width) {
  const to = order[order.indexOf(tab) + (dx < 0 ? 1 : -1)];
  if (!to || !dx) return null;
  const flick = Math.abs(v) > 0.4 && Math.sign(v) === Math.sign(dx) && Math.abs(dx) > 30;
  return flick || Math.abs(dx) > width * 0.3 ? to : null;
}

// gest zaczęty na pasku, który sam przewija się w bok, albo w polu tekstowym, nie zmienia zakładki
function blocked(el, root) {
  for (let e = el; e && e !== root; e = e.parentElement) {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || (e.classList.contains('chips') && e.scrollWidth > e.clientWidth)) return true;
  }
  return false;
}

/**
 * o.order: zakładki od lewej, o.view(tab): element ekranu, o.tab(): bieżąca, o.go(tab): zmiana stanu,
 * o.mark(tab): podświetlenie w pasku, o.back(): funkcja cofająca z podstrony albo null.
 */
export function initSwipe(app, o) {
  let g = null;       // trwający gest
  let finish = null;  // domknięcie trwającej animacji

  const put = (el, x, anim) => {
    el.style.transition = anim ? 'transform ' + MS + 'ms cubic-bezier(.2,.8,.2,1)' : 'none';
    el.style.transform = 'translateX(' + x + 'px)';
    el.style.opacity = '1';
    el.style.visibility = 'visible';
  };
  const clean = (els) => {
    els.forEach((el) => { el.style.transition = 'none'; el.style.transform = el.style.opacity = el.style.visibility = ''; });
    void app.offsetWidth; // bez tego stary ekran mignąłby przy wygaszaniu
    els.forEach((el) => { el.style.transition = ''; });
  };

  function neighbour(dx) {
    if (g.back) return null;
    const to = o.order[o.order.indexOf(g.tab) + (dx < 0 ? 1 : -1)];
    return to ? o.view(to) : null;
  }

  function move(dx) {
    const nb = neighbour(dx);
    if (g.nb && g.nb !== nb) clean([g.nb]);
    g.nb = nb;
    const free = nb || (g.back && dx > 0);
    put(g.cur, free ? dx : dx / 4, false);
    if (nb) { g.side = dx < 0 ? 1 : -1; put(nb, dx + g.side * g.w, false); }
  }

  function end(dx, v) {
    const { cur, nb, w, tab, back, side } = g;
    const to = back ? null : swipeTarget(o.order, tab, dx, v, w);
    const goBack = back && dx > 0 && (dx > w * 0.3 || (v > 0.4 && dx > 30));
    g = null;
    if (goBack) { clean([cur]); back(); return; }
    put(cur, to ? -side * w : 0, true);
    if (nb) put(nb, to ? 0 : side * w, true);
    if (to) o.mark(to);
    const timer = setTimeout(() => finish && finish(), MS + 20);
    finish = () => {
      clearTimeout(timer);
      finish = null;
      if (to) o.go(to);
      clean(nb ? [cur, nb] : [cur]);
    };
  }

  app.addEventListener('pointerdown', (ev) => {
    if (finish) finish();
    if (!ev.isPrimary || ev.button) return;
    const cur = o.view(o.tab());
    if (!cur.contains(ev.target) || blocked(ev.target, cur)) return;
    g = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, lx: ev.clientX, lt: ev.timeStamp, v: 0, on: false, cur, nb: null, tab: o.tab(), back: o.back(), w: app.clientWidth };
  }, true);

  app.addEventListener('pointermove', (ev) => {
    if (!g || ev.pointerId !== g.id) return;
    const dx = ev.clientX - g.x, dy = ev.clientY - g.y;
    if (!g.on) {
      if (Math.abs(dy) > LOCK && Math.abs(dy) >= Math.abs(dx)) { g = null; return; }
      if (Math.abs(dx) < LOCK || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      g.on = true;
      app.classList.add('swiping');
      try { app.setPointerCapture(g.id); } catch (err) { /* palec już puszczony */ }
    }
    const dt = ev.timeStamp - g.lt;
    if (dt > 0) { g.v = 0.6 * (ev.clientX - g.lx) / dt + 0.4 * g.v; g.lx = ev.clientX; g.lt = ev.timeStamp; }
    move(dx);
  });

  const stop = (ev) => {
    if (!g || ev.pointerId !== g.id) return;
    if (!g.on) { g = null; return; }
    app.classList.remove('swiping');
    // przesunięcie to nie kliknięcie w to, co akurat było pod palcem
    const eat = (e) => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, true), 60);
    const held = ev.timeStamp - g.lt > 90; // palec stał w miejscu przed puszczeniem
    const cancel = ev.type === 'pointercancel';
    end(cancel ? 0 : ev.clientX - g.x, cancel || held ? 0 : g.v);
  };
  app.addEventListener('pointerup', stop);
  app.addEventListener('pointercancel', stop);
}
