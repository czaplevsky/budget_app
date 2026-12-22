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

export function renderWelcome(ctx) {
  const ui = ctx.ui;
  let h = '<div class="logo">' + ICON.basket + '</div>' +
    '<h1>Koszyki</h1>' +
    '<p>Dzielisz wydatki na koszyki z miesięcznym limitem i widzisz, ile jeszcze możesz wydać. Dane są w tym telefonie.</p>';
  if (ui.welcomeAi) {
    h += '<div class="card list" style="margin-bottom:8px">' + startPanelHtml(ctx, false) + '</div>';
  } else {
    h += '<button type="button" class="btn pri block" data-act="welcome-ai">Ułóż koszyki z czatem AI</button>';
  }
  h += '<button type="button" class="btn sec2 block" data-act="welcome-skip">Ustawię koszyki ręcznie</button>' +
    '<div class="sec">Chmura i kopia</div>';
  if (isConfigured()) {
    h += ui.welcomeCloudMsg
      ? '<div class="res err" role="status">' + esc(ui.welcomeCloudMsg.text) + '</div>'
      : '<div class="res okr" role="status">Chmura połączona. Jest jeszcze pusta, więc ułóż koszyki powyżej. Zapiszą się w niej same.</div>';
  } else if (ui.welcomeCloud) {
    h += '<input type="password" class="cloudpw" id="welcomeSecret" data-input="welcome-secret" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Hasło do chmury" aria-label="Hasło do chmury" value="' + esc(ui.welcomeSecret || '') + '" style="margin-top:8px">' +
      '<button type="button" class="btn pri block" data-act="welcome-cloud-get"' + (ui.welcomeBusy ? ' disabled' : '') + '>' + (ui.welcomeBusy ? 'Łączę…' : 'Połącz z chmurą') + '</button>';
    if (ui.welcomeCloudMsg) h += '<div class="res ' + (ui.welcomeCloudMsg.ok ? 'okr' : 'err') + '" role="status">' + esc(ui.welcomeCloudMsg.text) + '</div>';
    if (ui.welcomeCloudMsg && ui.welcomeCloudMsg.mix) h += '<button type="button" class="btn sec2 block" data-act="welcome-cloud-get" data-mix="1">To moje dane, połącz</button>';
  } else {
    h += '<button type="button" class="btn sec2 block" data-act="welcome-cloud">Mam hasło do chmury</button>';
  }
  if (ui.welcomePaste) {
    h += '<label class="btn sec2 block filebtn" style="position:relative;overflow:hidden">Wybierz plik kopii' +
      '<input type="file" accept=".json,application/json" data-change="file-import" style="position:absolute;inset:0;width:100%;height:100%;opacity:0;font-size:16px"></label>' +
      '<textarea class="paste" id="welcomeBox" data-input="welcome-paste" placeholder="albo wklej treść kopii" spellcheck="false" autocapitalize="off" autocomplete="off" style="margin-top:8px">' + esc(ui.welcomeText || '') + '</textarea>' +
      '<button type="button" class="btn sec2 block" data-act="welcome-import">Wczytaj wklejony tekst</button>';
  } else {
    h += '<button type="button" class="btn sec2 block" data-act="welcome-paste">Mam kopię zapasową</button>';
  }
  h += importMsgHtml(ctx);
  return h;
}

export const actions = {
  'welcome-ai'(el, ctx) {
    ctx.ui.welcomeAi = true;
    ctx.render();
  },
  'welcome-paste'(el, ctx) {
    ctx.ui.welcomePaste = true;
    ctx.render();
  },
  async 'welcome-import'(el, ctx) {
    const box = document.getElementById('welcomeBox');
    await importText(ctx, box ? box.value : ctx.ui.welcomeText);
  },
  'welcome-cloud'(el, ctx) {
    ctx.ui.welcomeCloud = true;
    ctx.ui.welcomeCloudMsg = null;
    ctx.render();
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
      ui.welcomeCloud = false;
      ui.welcomeCloudMsg = null;
      ctx.render();
      showToast('Dane pobrane z chmury');
      return;
    }
    if (r && r.ok) {
      ui.welcomeSecret = '';
      ui.welcomeCloud = false;
      ui.welcomeCloudMsg = null;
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
