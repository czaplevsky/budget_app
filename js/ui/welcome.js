// Ekran powitalny (pierwsze uruchomienie): czat AI, ręcznie, chmura albo kopia.
import { setSetting } from '../db.js';
import { esc, ICON } from './util.js';
import { importText } from './backup.js';
import { importMsgHtml, syncErrText } from './settings.js';
import { startPanelHtml } from './start.js';
import { restoreFromCloud, isConfigured } from '../sync.js';
import { showToast } from './toast.js';

export function shouldShowWelcome(data) {
  const s = data.settings || {};
  if (s.onboarded) return false;
  if (data.entries && data.entries.length > 0) return false;
  return data.baskets.every((b) => !b.limit);
}

// ui.welcomeStep: null (wybór drogi) | 'ai' | 'cloud' | 'copy'
export function renderWelcome(ctx) {
  const ui = ctx.ui;
  const back = '<button type="button" class="back" data-act="welcome-go" data-s="">' + ICON.back + 'Wróć</button>';
  if (ui.welcomeStep === 'ai') return back + '<h1>Ułóż z czatem AI</h1>' + startPanelHtml(ctx, false);
  if (ui.welcomeStep === 'cloud') return back + '<h1>Połącz z chmurą</h1>' + cloudHtml(ui);
  if (ui.welcomeStep === 'copy') return back + '<h1>Wczytaj kopię</h1>' + copyHtml(ctx);
  const linked = isConfigured();
  const opt = (attrs, icon, title, sub, cls) => '<button type="button" class="wopt ' + (cls || '') + '" ' + attrs + '><i>' + icon + '</i><span><b>' + title + '</b><small>' + sub + '</small></span>' + ICON.fwd + '</button>';
  return '<div class="logo">' + ICON.basket + '</div><h1>Ile jeszcze<br>możesz wydać?</h1>' +
    '<p>Dzielisz wydatki na koszyki z miesięcznym limitem. Koszyki pilnują reszty.</p>' +
    (linked && !ui.welcomeCloudMsg ? '<div class="res okr" role="status" style="margin:0 0 16px">Chmura połączona. Teraz ułóż swoje koszyki, zapiszą się w niej same.</div>' : '') +
    opt('data-act="welcome-go" data-s="ai"', ICON.chat, 'Ułóż z czatem AI', 'Czat zapyta o wydatki i zaproponuje limity', 'main') +
    opt('data-act="welcome-skip"', ICON.basket, 'Ustaw ręcznie', 'Zacznij od pięciu gotowych koszyków') +
    (linked && !ui.welcomeCloudMsg ? '' : opt('data-act="welcome-go" data-s="cloud"', ICON.cloud, 'Mam hasło do chmury', 'Twoje dane, osobno od innych osób')) +
    opt('data-act="welcome-go" data-s="copy"', ICON.down, 'Mam kopię zapasową', 'Plik albo wklejony tekst');
}

function cloudHtml(ui) {
  let h = '<div class="card step sbtn"><div class="sub" style="margin:0 0 12px">Każda osoba ma własne hasło i osobne koszyki. Hasło dostajesz od osoby, która dała Ci appkę.</div>';
  if (isConfigured()) {
    h += ui.welcomeCloudMsg
      ? '<div class="res err" role="status">' + esc(ui.welcomeCloudMsg.text) + '</div>'
      : '<div class="res okr" role="status">Chmura połączona. Wróć i ułóż swoje koszyki, zapiszą się w niej same.</div>';
  } else {
    h += '<input type="password" class="cloudpw" id="welcomeSecret" data-input="welcome-secret" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Hasło do chmury" aria-label="Hasło do chmury" value="' + esc(ui.welcomeSecret || '') + '">' +
      '<button type="button" class="btn pri block" data-act="welcome-cloud-get"' + (ui.welcomeBusy ? ' disabled' : '') + '>' + (ui.welcomeBusy ? 'Łączę…' : 'Połącz') + '</button>';
    if (ui.welcomeCloudMsg) h += '<div class="res ' + (ui.welcomeCloudMsg.ok ? 'okr' : 'err') + '" role="status">' + esc(ui.welcomeCloudMsg.text) + '</div>';
    if (ui.welcomeCloudMsg && ui.welcomeCloudMsg.mix) h += '<button type="button" class="btn sec2 block" data-act="welcome-cloud-get" data-mix="1">To moje dane, połącz</button>';
  }
  return h + '</div>';
}

function copyHtml(ctx) {
  return '<div class="card step sbtn">' +
    '<label class="btn pri block filebtn">Wybierz plik<input type="file" accept=".json,application/json" data-change="file-import"></label>' +
    '<textarea class="paste" id="welcomeBox" data-input="welcome-paste" placeholder="albo wklej treść kopii" aria-label="Treść kopii" spellcheck="false" autocapitalize="off" autocomplete="off" style="margin-top:8px">' + esc(ctx.ui.welcomeText || '') + '</textarea>' +
    '<button type="button" class="btn sec2 block" data-act="welcome-import">Wczytaj wklejony tekst</button>' + importMsgHtml(ctx) + '</div>';
}

export const actions = {
  'welcome-go'(el, ctx) {
    ctx.ui.welcomeStep = el.dataset.s || null;
    if (!isConfigured()) ctx.ui.welcomeCloudMsg = null; // połączono, ale bez pobrania: komunikat musi zostać
    ctx.render();
    document.getElementById('welcome').scrollTop = 0;
  },
  async 'welcome-import'(el, ctx) {
    const box = document.getElementById('welcomeBox');
    await importText(ctx, box ? box.value : ctx.ui.welcomeText);
  },
  async 'welcome-cloud-get'(el, ctx) {
    const ui = ctx.ui;
    if (ui.welcomeBusy) return;
    const box = document.getElementById('welcomeSecret');
    const secret = String(box ? box.value : (ui.welcomeSecret || '')).trim();
    ui.welcomeSecret = secret;
    if (!secret) {
      ui.welcomeCloudMsg = { ok: false, text: 'Wpisz hasło do chmury.' };
      ctx.render();
      return;
    }
    ui.welcomeBusy = true;
    ui.welcomeCloudMsg = null;
    ctx.render();
    let r;
    try { r = await restoreFromCloud(ctx, secret, { allowMix: el.dataset.mix === '1' }); } catch (err) { console.warn(err); r = { ok: false, kind: 'server' }; }
    ui.welcomeBusy = false;
    if (r && r.ok && r.pulled > 0) {
      // restoreFromCloud zapisał onboarded i przeładował dane: powitanie samo znika
      ui.welcomeSecret = '';
      ui.welcomeCloudMsg = null;
      ctx.render();
      showToast('Dane pobrane z chmury');
      return;
    }
    if (r && r.ok) {
      ui.welcomeSecret = '';
      ui.welcomeCloudMsg = null;
      ui.welcomeStep = null; // chmura pusta: wracamy do wyboru, jak ułożyć koszyki
    } else {
      ui.welcomeCloudMsg = { ok: false, text: (isConfigured() ? 'Połączono, ale pobranie się nie udało. ' : '') + syncErrText(r && r.kind), mix: !!(r && r.kind === 'mix') };
    }
    ctx.render();
  },
  async 'welcome-skip'(el, ctx) {
    await setSetting('onboarded', true);
    await ctx.reload();
  },
};

export const inputs = {
  'welcome-paste'(el, ctx) { ctx.ui.welcomeText = el.value; },
  'welcome-secret'(el, ctx) { ctx.ui.welcomeSecret = el.value; },
};
