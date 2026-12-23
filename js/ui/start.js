// Panel "z czatem AI": skopiuj instrukcję, wklej wynik, zobacz podgląd, wczytaj. Wspólny dla powitania i Ustawień.
import { loadAll, saveMany, setSetting, isPristineBasket } from '../db.js';
import { parseStarter, planStarter, startPrompt, monthPrompt } from '../starter.js';
import { basketsForMonth } from '../calc.js';
import { fmtMoney, monthOf } from '../format.js';
import { esc, nowIso } from './util.js';
import { showToast } from './toast.js';

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : 'r' + Date.now() + Math.random().toString(16).slice(2);
}

function st(ctx) {
  if (!ctx.ui.start) ctx.ui.start = { text: '', plan: null, msg: null, prompt: '', busy: false };
  return ctx.ui.start;
}

function row(name, small, val) {
  return '<div class="srow"><span class="nm">' + esc(name) + (small ? '<small>' + esc(small) + '</small>' : '') + '</span><span class="val num">' + val + '</span></div>';
}

function previewHtml(s) {
  const m = s.plan.summary;
  let h = '<div class="flab">Podgląd, jeszcze nic nie zapisane</div>';
  m.baskets.forEach((b) => { h += row(b.name, b.isNew ? 'nowy koszyk' : 'limit', b.kind === 'planned' ? 'z płatności' : fmtMoney(b.limit)); });
  m.payments.forEach((p) => { h += row(p.name, p.isNew ? 'nowa płatność' : 'płatność', fmtMoney(p.amount)); });
  m.savings.forEach((g) => { h += row(g.name, 'oszczędności' + (g.goal ? ', cel ' + fmtMoney(g.goal, { round: 'auto' }) : ''), g.saved == null ? 'bez zmian' : fmtMoney(g.saved)); });
  if (m.entries) h += row('Nowe wydatki: ' + m.entries, m.confirmed ? 'w tym zaplanowane rachunki: ' + m.confirmed : '', fmtMoney(m.entriesSum));
  if (m.month) {
    h += '<div class="flab">Miesiąc razem</div>';
    if (m.month.income) h += row('Dochód', '', fmtMoney(m.month.income));
    h += row('Rachunki', 'średnio na miesiąc', fmtMoney(m.month.bills)) + row('Koszyki na co dzień', '', fmtMoney(m.month.daily));
    if (m.month.left != null && m.month.left >= 0) h += row('Zostaje', '', fmtMoney(m.month.left));
    if (m.month.left != null && m.month.left < 0) {
      h += '<div class="res err" role="status">Ten plan się nie spina: co miesiąc brakuje ' + esc(fmtMoney(-m.month.left)) + '. Wróć do czatu i napisz, z czego schodzicie, albo wczytaj świadomie.</div>';
    }
  }
  const notes = [];
  if (m.duplicates) notes.push('Pominięte, bo już są w appce: ' + m.duplicates + '.');
  if (m.future) notes.push('Pominięte z datą w przyszłości: ' + m.future + '.');
  if (m.removed.length) notes.push('Znikną puste koszyki startowe: ' + m.removed.join(', ') + '.');
  if (m.nothing) notes.push('Wszystko z tego pliku już jest w appce.');
  if (notes.length) h += '<div class="sub">' + esc(notes.join(' ')) + '</div>';
  return h + (m.nothing ? '' : '<button type="button" class="btn pri block" data-act="st-apply" style="margin-top:8px"' + (s.busy ? ' disabled' : '') + '>' + (m.month && m.month.left < 0 ? 'Wczytaj mimo to' : 'Wczytaj do appki') + '</button>') +
    '<button type="button" class="btn sec2 block" data-act="st-cancel" style="margin-top:8px">' + (m.nothing ? 'Zamknij' : 'Anuluj') + '</button>';
}

/** withMonth: pokaż też sprawdzanie miesiąca z wyciągiem (w Ustawieniach, na powitaniu nie ma jeszcze czego sprawdzać). */
export function startPanelHtml(ctx, withMonth) {
  const s = st(ctx);
  const step = (n, title, body) => '<div class="card step sbtn"><div class="sh"><i>' + n + '</i><b>' + title + '</b></div>' + body;
  let h = step(1, 'Skopiuj instrukcję',
    '<button type="button" class="btn pri block" data-act="st-copy" data-k="start">' + (withMonth ? 'Kopiuj: ułóż koszyki' : 'Kopiuj instrukcję') + '</button>' +
    (withMonth ? '<button type="button" class="btn sec2 block" data-act="st-copy" data-k="month">Kopiuj: sprawdź miesiąc z wyciągiem</button>' : '') +
    (s.prompt ? '<textarea class="paste" readonly style="margin-top:8px">' + esc(s.prompt) + '</textarea>' : '')) + '</div>';
  h += step(2, 'Porozmawiaj z czatem', '<div class="sub">Wklej instrukcję w ChatGPT, Claude albo Gemini i odpowiadaj na pytania. Jeśli dajesz wyciąg z banku, usuń z niego nazwisko, adres i numery kont.</div>') + '</div>';
  h += step(3, 'Wklej wynik',
    '<textarea class="paste" data-input="st-text" placeholder="Wklej ostatnią odpowiedź czatu" aria-label="Wynik z czatu AI" spellcheck="false" autocapitalize="off" autocomplete="off">' + esc(s.text) + '</textarea>');
  if (s.plan) h += previewHtml(s);
  else h += '<button type="button" class="btn sec2 block" data-act="st-read">Pokaż podgląd</button>';
  if (s.msg) h += '<div class="res ' + (s.msg.ok ? 'okr' : 'err') + '" role="status">' + esc(s.msg.text) + '</div>';
  return h + '</div>';
}

export const actions = {
  async 'st-copy'(el, ctx) {
    const s = st(ctx);
    const text = el.dataset.k === 'month'
      ? monthPrompt(ctx.today, basketsForMonth(ctx.data.baskets.slice().sort((a, b) => a.order - b.order), monthOf(ctx.today)))
      : startPrompt(ctx.today);
    try {
      await navigator.clipboard.writeText(text);
      s.prompt = '';
      showToast('Skopiowane. Wklej w czat AI.');
    } catch (err) {
      s.prompt = text; // schowek zablokowany: pokaż treść do ręcznego skopiowania
      showToast('Zaznacz tekst i skopiuj go ręcznie.');
    }
    ctx.render();
  },
  async 'st-read'(el, ctx) {
    const s = st(ctx);
    // panel bywa na ekranie dwa razy (powitanie nad Ustawieniami), więc pole bierzemy z tego samego panelu
    const box = el.closest('.sbtn').querySelector('[data-input="st-text"]');
    if (box) s.text = box.value;
    s.plan = null;
    s.msg = null;
    try {
      s.plan = planStarter(parseStarter(s.text), await loadAll(), { today: ctx.today, nowIso: nowIso(), newId, isPristine: isPristineBasket });
    } catch (err) {
      s.msg = { ok: false, text: err && err.message ? err.message : 'Nie udało się odczytać pliku.' };
    }
    ctx.render();
  },
  'st-cancel'(el, ctx) {
    const s = st(ctx);
    s.plan = null;
    s.msg = null;
    ctx.render();
  },
  async 'st-apply'(el, ctx) {
    const s = st(ctx);
    if (s.busy) return;
    if (!s.plan) return actions['st-read'](el, ctx); // treść zmieniona po podglądzie: najpierw nowy podgląd
    s.busy = true;
    try {
      // liczone od nowa na świeżych danych: między podglądem a zapisem mogła wejść synchronizacja
      const plan = planStarter(parseStarter(s.text), await loadAll(), { today: ctx.today, nowIso: nowIso(), newId, isPristine: isPristineBasket });
      await saveMany(plan);
      await setSetting('onboarded', true);
      ctx.ui.start = null;
      await ctx.reload();
      showToast('Wczytane');
    } catch (err) {
      console.error(err);
      s.busy = false;
      s.msg = { ok: false, text: err && err.message ? err.message : 'Nie udało się zapisać. Nic nie zostało zmienione.' };
      ctx.render();
    }
  },
};

export const inputs = {
  'st-text'(el, ctx) {
    const s = st(ctx);
    s.text = el.value;
    s.plan = null; // podgląd dotyczył poprzedniej treści
  },
};
