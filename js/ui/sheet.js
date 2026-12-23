// Arkusz dodawania / edycji wpisu z własną klawiaturą kwoty.
// Cztery rodzaje wpisu (kontrakt F5): Wydatek, Spłata karty, Wpływ, Przelew własny. Tylko Wydatek ma koszyk.
import { saveEntry, deleteEntry, restoreEntry, setSetting } from '../db.js';
import { fmtMoney, fmtDateShort, keypadPress, amountInputToGrosze, addDays, monthOf } from '../format.js';
import { basketsForMonth, entryKind } from '../calc.js';
import { esc, ICON, SOURCES, SRC_SHORT, dm, groszeToKeypad, isPlan, KIND_LABEL, entryLabel } from './util.js';
import { findOcc, maybeAskNext } from './occ.js';
import { showToast } from './toast.js';
import { readReceipt } from './receipt.js';

function $(id) { return document.getElementById(id); }

const KINDS = [['expense', 'Wydatek'], ['cardRepay', 'Spłata karty'], ['income', 'Wpływ'], ['transfer', 'Przelew']];
const TITLES = { expense: 'Nowy wydatek', cardRepay: 'Spłata karty', income: 'Nowy wpływ', transfer: 'Przelew własny' };
const KIND_HINT = {
  cardRepay: 'To nie wydatek: zmniejsza konto i dług karty.',
  income: 'Zwiększa saldo konta (gdy źródło to Konto). Nie liczy się do koszyków.',
  transfer: 'Pieniądze wychodzą z konta na Twój inny rachunek (np. oszczędności). To nie wydatek.',
};

function defaultSource(ctx) {
  const lastSrc = ctx.data.settings && ctx.data.settings.lastSource;
  return SOURCES.indexOf(lastSrc) >= 0 ? lastSrc : 'konto';
}

export function openSheet(ctx, init) {
  init = init || {};
  const f = {
    id: null,
    kind: 'expense',
    amt: '',
    basket: init.basket || null,
    date: ctx.today,
    source: defaultSource(ctx),
    note: '',
    refund: false,
    reimb: false,
    saving: init.saving || null, // przelew: na który cel oszczędzania
    occId: null,
    occLock: false,     // potwierdzenie płatności planowanej: rodzaj wpisu zablokowany na Wydatek
    prevSource: null,   // źródło wydatku zapamiętane przy przełączeniu na inny rodzaj
    daysOpen: false,
    busy: false,
    original: null,
  };
  if (init.entry) {
    const e = init.entry;
    const k = entryKind(e);
    f.id = e.id;
    f.kind = k;
    f.amt = groszeToKeypad(e.amount);
    f.basket = k === 'expense' && e.basket ? e.basket : null;
    f.date = e.date;
    f.source = e.source;
    f.note = e.note || '';
    f.refund = k === 'expense' && !!e.isRefund;
    f.reimb = k === 'expense' && !!e.reimb;
    f.saving = k === 'transfer' && e.saving ? e.saving : null;
    f.occId = e.occId || null;
    f.occLock = !!e.occId;
    f.original = Object.assign({}, e);
  } else if (init.occ) {
    const o = init.occ;
    f.amt = groszeToKeypad(o.amount);
    f.basket = o.basket;
    f.source = o.source;
    f.note = o.name;
    f.occId = o.occId;
    f.occLock = true;
    f.date = o.date <= ctx.today ? o.date : ctx.today;
  }
  if (init.saving) { f.kind = 'transfer'; f.basket = null; f.source = 'konto'; }
  ctx.ui.sheet = f;
  $('sheet').innerHTML = '';
  renderSheet(ctx);
  void $('sheet').offsetHeight; // paragon najpierw stoi schowany w szczelinie, dopiero potem wyjeżdża
  $('scrim').classList.add('on');
  $('sheet').classList.add('on');
}

export function closeSheet(ctx) {
  ctx.ui.sheet = null;
  $('scrim').classList.remove('on');
  $('sheet').classList.remove('on');
  const a = document.activeElement;
  if (a && a.blur) a.blur();
}

function dateLabel(ctx, ymd) {
  if (ymd === ctx.today) return 'Dziś';
  if (ymd === addDays(ctx.today, -1)) return 'Wczoraj';
  return fmtDateShort(ymd);
}

// wpis, któremu zwrot już wpłynął (settleReimb): ma powiązany wpływ, więc rodzaj i "Do zwrotu" są zablokowane
function isReimbDone(f) { return !!(f.original && f.original.reimbDone); }

function kindLocked(f) { return f.occLock || isReimbDone(f); }

// zwrot i wpływ pokazują kwotę z plusem (pieniądze wracają)
function isPlus(f) { return f.kind === 'income' || (f.kind === 'expense' && f.refund); }

function amtText(f) {
  return (isPlus(f) && f.amt !== '' ? '+' : '') + esc(f.amt === '' ? '0' : f.amt);
}

function amtClass(f) {
  return 'amt num' + (f.amt === '' ? ' zero' : '') + (isPlus(f) ? ' refund' : '') + (f.scanning ? ' scanning' : '');
}

function saveLabel(ctx, f) {
  const g = amountInputToGrosze(f.amt);
  if (f.kind !== 'expense') {
    if (g > 0) return f.id ? 'Zapisz zmiany' : 'Zapisz · ' + esc(KIND_LABEL[f.kind]);
    return 'Wpisz kwotę';
  }
  const b = ctx.data.baskets.find((x) => x.id === f.basket);
  if (g > 0 && b) return f.id ? 'Zapisz zmiany' : 'Zapisz · ' + esc(b.name);
  return b ? 'Wpisz kwotę' : 'Wybierz koszyk';
}

function canSave(ctx, f) {
  if (amountInputToGrosze(f.amt) <= 0) return false;
  if (f.kind !== 'expense') return true;
  return !!ctx.data.baskets.find((x) => x.id === f.basket);
}

export function renderSheet(ctx) {
  const f = ctx.ui.sheet;
  if (!f) return;
  const isExp = f.kind === 'expense';
  const lockKind = kindLocked(f);
  const title = f.id ? 'Edytuj wpis' : TITLES[f.kind];
  // rodzaj wpisu schowany pod tytułem: prawie zawsze to wydatek
  const kindsOn = !lockKind && (!!f.kindOpen || !isExp);
  let h = '<div class="sh-top"><button type="button" class="back" data-act="sheet-close">' + ICON.back + 'Wróć</button>' +
    (lockKind ? '<h2>' + title + '</h2>' : '<button type="button" class="kt" data-act="sheet-kinds" aria-expanded="' + kindsOn + '" aria-label="' + title + ', zmień rodzaj wpisu">' + title + ICON.fwd + '</button>') +
    (f.id ? '<button type="button" class="dl" data-act="sheet-delete">Usuń</button>' : '<span class="ph"></span>') + '</div>';

  if (kindsOn) h += '<div class="seg kseg" role="group" aria-label="Rodzaj wpisu">' + KINDS.map((k) =>
    '<button type="button" data-act="sheet-kind" data-k="' + k[0] + '" class="' + (f.kind === k[0] ? 'on' : '') + '">' + esc(k[1]) + '</button>'
  ).join('') + '</div>';
  if (f.occLock) h += '<div class="hintk">Potwierdzenie płatności planowanej zostaje wydatkiem.</div>';
  else if (isReimbDone(f)) h += '<div class="hintk">Zwrot już wpłynął, więc rodzaj wpisu jest zablokowany.</div>';

  h += '<div class="' + amtClass(f) + '" id="amt">' +
    (f.scanning ? 'czytam paragon…' : amtText(f) + '<small>zł</small>') + '</div>';

  if (isExp) {
    const sorted = ctx.data.baskets.slice().sort((a, b) => a.order - b.order);
    // koszyki widoczne w miesiącu wybranej daty + zawsze aktualnie wybrany (edycja starego wpisu)
    const visible = basketsForMonth(sorted, monthOf(f.date));
    const baskets = sorted.filter((b) => visible.indexOf(b) >= 0 || b.id === f.basket || (!b.deleted && b.since && b.since > monthOf(f.date)));
    const msb = ctx.ms.baskets.find((b) => b.id === f.basket);
    h += '<div class="bgrid">' + baskets.map((b) =>
      '<button type="button" class="bk' + (b.kind === 'outside' ? ' out2' : '') + (f.basket === b.id ? ' on' : '') + '" data-act="sheet-basket" data-id="' + esc(b.id) + '">' + esc(b.name) + '</button>'
    ).join('') + '</div>';

    // płatności planowane dla koszyka fixed/planned
    if (!f.id && msb && isPlan(msb)) {
      const occs = (msb.occurrences || []).filter((o) => o.state === 'due' || o.state === 'pending');
      if (occs.length) {
        h += '<div class="occs on">' + occs.map((o) =>
          '<button type="button" class="chip' + (f.occId === o.occId ? ' on' : '') + ' num" data-act="sheet-occ" data-occ="' + esc(o.occId) + '">' +
          esc(o.name) + ' · ' + dm(o.date) + ' · ' + fmtMoney(o.amount) + '</button>'
        ).join('') + '</div>';
      }
    }
  } else {
    h += '<div class="hintk">' + esc(KIND_HINT[f.kind]) + '</div>';
    if (f.kind === 'transfer') {
      const goals = ctx.data.baskets.filter((b) => b.kind === 'outside' && (!b.deleted || b.id === f.saving)).sort((a, b) => a.order - b.order);
      if (goals.length) {
        h += '<div class="flab">Na który cel? (opcjonalnie)</div><div class="bgrid">' + goals.map((b) =>
          '<button type="button" class="bk out2' + (f.saving === b.id ? ' on' : '') + '" data-act="sheet-saving" data-id="' + esc(b.id) + '">' + esc(b.name) + '</button>'
        ).join('') + '</div>';
      }
    }
  }

  // aparat na środku ekranu: duży guzik od razu robi zdjęcie, obok zrzut z galerii (tylko nowy wydatek)
  if (!f.id && isExp) {
    const pick = (cam) => f.scanning ? '' : '<input type="file" accept="image/*"' + (cam ? ' capture="environment"' : '') + ' data-change="sheet-receipt" aria-label="' + (cam ? 'Zrób zdjęcie paragonu' : 'Wybierz zdjęcie lub zrzut ekranu z galerii') + '">';
    h += '<div class="shoot"><label class="cam' + (f.scanning ? ' busy' : '') + '">' + ICON.cam + pick(true) + '</label>' +
      '<label class="gal' + (f.scanning ? ' busy' : '') + '">' + (f.scanning ? 'Czytam…' : 'Z galerii') + pick(false) + '</label></div>';
  }

  // data, opis i rzadkie opcje (zwroty) w jednym rzędzie
  const moreOn = isExp && (!!f.moreOpen || f.refund || f.reimb);
  h += '<div class="opts"><button type="button" class="dchip" data-act="sheet-datechip" aria-expanded="' + !!f.daysOpen + '">' + ICON.cal + esc(dateLabel(ctx, f.date)) + '</button>' +
    '<input class="desc" id="note" data-input="sheet-note" placeholder="' + (isExp ? 'Sklep, opis' : 'Opis') + '" maxlength="120" value="' + esc(f.note) + '" autocomplete="off" enterkeyhint="done" aria-label="Opis (opcjonalnie)">' +
    (isExp ? '<button type="button" class="more' + (moreOn ? ' on' : '') + '" data-act="sheet-more" aria-expanded="' + moreOn + '" aria-label="Zwroty">' + ICON.more + '</button>' : '') + '</div>';
  if (moreOn) {
    h += '<div class="opts"><button type="button" class="tog c' + (f.refund ? ' on' : '') + '" data-act="sheet-refund">To zwrot<i></i></button>' +
      '<button type="button" class="tog c' + (f.reimb ? ' on' : '') + '" data-act="sheet-reimb"' + (isReimbDone(f) ? ' disabled' : '') + '>Do zwrotu<i></i></button></div>';
  }
  // opis przełącznika "Do zwrotu" tylko gdy włączony (oszczędza miejsce w arkuszu na 874 px)
  if (isExp && f.reimb) h += '<div class="hintk">Nie liczy się do koszyka, ale schodzi z konta, dopóki nie wróci.</div>';
  const other = f.date !== ctx.today && f.date !== addDays(ctx.today, -1);
  h += '<div class="days' + (f.daysOpen ? ' on' : '') + '">' +
    '<button type="button" class="chip' + (f.date === ctx.today ? ' on' : '') + '" data-act="sheet-day" data-d="0">Dziś</button>' +
    '<button type="button" class="chip' + (f.date === addDays(ctx.today, -1) ? ' on' : '') + '" data-act="sheet-day" data-d="1">Wczoraj</button>' +
    '<label class="chip datepick' + (other ? ' on' : '') + '">' + (other ? esc(fmtDateShort(f.date)) : 'Inna data') +
    '<input type="date" value="' + esc(f.date) + '" data-change="sheet-date" aria-label="Wybierz datę"></label></div>';

  if (f.kind === 'cardRepay' || f.kind === 'transfer') {
    // źródło stałe: Konto (nieedytowalne)
    h += '<div class="seg src2 locked"><button type="button" class="on" disabled>' + esc(SRC_SHORT.konto) + '</button></div>';
  } else {
    h += '<div class="seg src2">' + SOURCES.map((s) =>
      '<button type="button" data-act="sheet-src" data-s="' + s + '" class="' + (f.source === s ? 'on' : '') + '">' + esc(SRC_SHORT[s]) + '</button>'
    ).join('') + '</div>';
  }
  h += '<div class="keys">' + ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'back'].map((k) =>
    '<button type="button" class="key num" data-act="sheet-key" data-k="' + k + '"' + (k === 'back' ? ' aria-label="Usuń cyfrę"' : '') + '>' + (k === 'back' ? ICON.bs : k) + '</button>'
  ).join('') + '</div>';
  h += '<button type="button" class="primary" id="save" data-act="sheet-save"' + (canSave(ctx, f) ? '' : ' disabled') + '>' + saveLabel(ctx, f) + '</button>';
  const old = $('sheet').querySelector('.form');
  const top = old ? old.scrollTop : 0;
  $('sheet').innerHTML = '<div class="slot"></div><div class="feed"><div class="paper form">' + h + '</div></div>';
  $('sheet').querySelector('.form').scrollTop = top;
}

function updateAmt(ctx) {
  const f = ctx.ui.sheet;
  if (!f) return;
  const a = $('amt');
  a.className = amtClass(f).replace(' scanning', '');
  a.innerHTML = amtText(f) + '<small>zł</small>';
  const s = $('save');
  s.disabled = !canSave(ctx, f);
  s.innerHTML = saveLabel(ctx, f);
}

// Migawka wpisu do "Cofnij" po edycji: jawne kind/reimb, bo saveEntry scala pola z wpisem już zapisanym.
function undoSnapshot(base) {
  return Object.assign({}, base, { kind: base.kind || 'expense', reimb: !!base.reimb, saving: base.saving || '' });
}

export const actions = {
  'open-sheet'(el, ctx) {
    openSheet(ctx, { basket: ctx.ui.basket && ctx.ui.tab === 'home' ? ctx.ui.basket : null });
  },
  'edit-entry'(el, ctx) {
    const e = ctx.data.entries.find((x) => x.id === el.dataset.id);
    if (e) openSheet(ctx, { entry: e });
  },
  'sheet-close'(el, ctx) { if (ctx.ui.sheet) closeSheet(ctx); },
  'sheet-kinds'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.scanning) return;
    f.kindOpen = !f.kindOpen;
    renderSheet(ctx);
  },
  'sheet-more'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f) return;
    f.moreOpen = !f.moreOpen;
    renderSheet(ctx);
  },
  'sheet-kind'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || kindLocked(f) || f.scanning) return;
    const k = el.dataset.k;
    if (!k || k === f.kind) return;
    if (f.kind === 'expense') f.prevSource = f.source;
    f.kind = k;
    f.kindOpen = false;
    // przełączenie rodzaju czyści koszyk, zwrot, "Do zwrotu" i powiązanie z płatnością planowaną
    f.basket = null;
    f.refund = false;
    f.reimb = false;
    f.saving = null;
    f.occId = null;
    if (k === 'expense') f.source = f.prevSource || defaultSource(ctx);
    else f.source = 'konto'; // Spłata karty i Przelew: Konto na stałe; Wpływ: Konto domyślnie
    renderSheet(ctx);
  },
  'sheet-basket'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.kind !== 'expense') return;
    if (f.basket !== el.dataset.id) f.occId = f.id ? f.occId : null;
    f.basket = el.dataset.id;
    renderSheet(ctx);
  },
  'sheet-saving'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.kind !== 'transfer') return;
    f.saving = f.saving === el.dataset.id ? null : el.dataset.id;
    renderSheet(ctx);
  },
  'sheet-key'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.scanning) return;
    f.amt = keypadPress(f.amt, el.dataset.k);
    updateAmt(ctx);
  },
  'sheet-src'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f) return;
    f.source = el.dataset.s;
    renderSheet(ctx);
  },
  'sheet-refund'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.kind !== 'expense') return;
    f.refund = !f.refund;
    f.moreOpen = true; // rząd przełączników nie znika spod palca
    if (f.refund) f.reimb = false; // zwrot i "do zwrotu" się wykluczają
    renderSheet(ctx);
  },
  'sheet-reimb'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.kind !== 'expense') return;
    if (isReimbDone(f)) return;
    f.reimb = !f.reimb;
    f.moreOpen = true;
    if (f.reimb) f.refund = false;
    renderSheet(ctx);
  },
  'sheet-datechip'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f) return;
    f.daysOpen = !f.daysOpen;
    renderSheet(ctx);
  },
  'sheet-day'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f) return;
    f.date = addDays(ctx.today, -(+el.dataset.d));
    f.daysOpen = false;
    renderSheet(ctx);
  },
  'sheet-occ'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.kind !== 'expense') return;
    const id = el.dataset.occ;
    if (f.occId === id) {
      f.occId = null;
    } else {
      const o = findOcc(ctx, id);
      if (!o) return;
      f.occId = id;
      f.amt = groszeToKeypad(o.amount);
      f.source = o.source;
      f.note = o.name;
      f.refund = false;
      f.reimb = false;
      f.date = o.date <= ctx.today ? o.date : ctx.today;
    }
    renderSheet(ctx);
  },
  async 'sheet-save'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || f.busy) return;
    const kind = f.kind;
    const isExp = kind === 'expense';
    const g = amountInputToGrosze(f.amt);
    const basket = isExp ? ctx.data.baskets.find((x) => x.id === f.basket) : null;
    if (!(g > 0) || (isExp && !basket)) return;
    f.busy = true;
    try {
      const base = f.original;
      const source = kind === 'cardRepay' || kind === 'transfer' ? 'konto' : f.source;
      const entry = Object.assign({}, base || {}, {
        date: f.date,
        amount: g,
        isRefund: isExp && !!f.refund,
        basket: isExp ? f.basket : '',
        source,
        note: f.note.trim(),
        origin: base ? base.origin : (isExp && f.occId ? 'schedule' : 'manual'),
        deleted: false,
      });
      // kind: brak = wydatek (stare wpisy zostają bez pola); zmiana z innego rodzaju na wydatek ustawia go jawnie
      if (!isExp) entry.kind = kind;
      else if (base && base.kind) entry.kind = 'expense';
      else delete entry.kind;
      // "Do zwrotu": tylko wydatek; wyłączenie na wpisie, który je miał, zapisuje false (saveEntry scala pola)
      if (isExp && f.reimb) entry.reimb = true;
      else if (base && base.reimb) entry.reimb = false;
      else delete entry.reimb;
      // cel oszczędzania: pusty napis czyści wcześniejszy wybór (saveEntry scala pola)
      if (kind === 'transfer') entry.saving = f.saving || '';
      else delete entry.saving;
      if (isExp && f.occId) entry.occId = f.occId; else delete entry.occId;
      const occ = isExp && !base && f.occId ? findOcc(ctx, f.occId) : null;
      const saved = await saveEntry(entry);
      if (isExp) await setSetting('lastSource', f.source);
      if (occ) maybeAskNext(ctx, occ, saved.date || f.date);
      closeSheet(ctx);
      await ctx.reload();
      const label = isExp ? basket.name : KIND_LABEL[kind];
      if (base) {
        showToast('Zapisano zmiany · ' + label, async () => {
          await saveEntry(undoSnapshot(base));
          await ctx.reload();
        });
      } else {
        const plus = kind === 'income' || (isExp && f.refund);
        showToast('Zapisano · ' + label + ' ' + fmtMoney(plus ? g : -g, { sign: true }) + (isExp && f.reimb ? ' · do zwrotu' : ''), async () => {
          await deleteEntry(saved.id);
          ctx.ui.next = null;
          await ctx.reload();
        });
      }
    } catch (err) {
      showToast(err && err.message ? err.message : 'Nie udało się zapisać');
    } finally {
      f.busy = false;
    }
  },
  async 'sheet-delete'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || !f.id) return;
    const e = f.original;
    const id = f.id;
    closeSheet(ctx);
    await deleteEntry(id);
    await ctx.reload();
    const bn = (ctx.data.baskets.find((x) => x.id === e.basket) || {}).name || '';
    showToast('Usunięto · ' + (e.note || entryLabel(e, bn)) + ' ' + fmtMoney(e.amount), async () => {
      await restoreEntry(id);
      await ctx.reload();
    });
  },
};

export const changes = {
  async 'sheet-receipt'(el, ctx) {
    const f = ctx.ui.sheet;
    const file = el.files && el.files[0];
    if (!f || !file || f.scanning || f.kind !== 'expense') return;
    f.scanning = true;
    renderSheet(ctx);
    try {
      const r = await readReceipt(file, ctx);
      if (ctx.ui.sheet !== f) return; // arkusz zamknięty w trakcie
      if (r.grosze) f.amt = groszeToKeypad(r.grosze);
      if (r.date) f.date = r.date;
      if (r.merchant) f.note = r.merchant;
      if (r.basket) { f.basket = r.basket; f.occId = null; }
      f.refund = r.refund;
      if (f.refund) f.reimb = false;
      const miss = [];
      if (!r.grosze) miss.push('kwoty');
      if (!r.basket) miss.push('koszyka');
      showToast(miss.length ? 'Nie odczytałem ' + miss.join(' ani ') + ', uzupełnij' : (r.confidence === 'high' ? 'Odczytane, sprawdź i zapisz' : 'Odczytane, ale sprawdź dokładnie'));
    } catch (err) {
      showToast(err && err.message ? err.message : 'Nie udało się odczytać zdjęcia');
    } finally {
      f.scanning = false;
      if (ctx.ui.sheet === f) renderSheet(ctx);
    }
  },
  'sheet-date'(el, ctx) {
    const f = ctx.ui.sheet;
    if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(el.value)) return;
    f.date = el.value;
    f.daysOpen = false;
    renderSheet(ctx);
  },
};

export const inputs = {
  'sheet-note'(el, ctx) { if (ctx.ui.sheet) ctx.ui.sheet.note = el.value; },
};
