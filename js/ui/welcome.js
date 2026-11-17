// Ekran powitalny (pierwsze uruchomienie): kopia startowa albo start od zera.
import { setSetting } from '../db.js';
import { esc, ICON } from './util.js';
import { importText } from './backup.js';
import { importMsgHtml, syncErrText } from './settings.js';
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
    '<p>Budżet w koszykach z miesięcznymi limitami. Dane zostają w tym telefonie. Na start wczytaj kopię startową z limitami i płatnościami albo zacznij od pustych koszyków.</p>' +
    '<label class="btn pri block filebtn" style="position:relative;overflow:hidden">Wczytaj kopię startową z pliku' +
    '<input type="file" accept=".json,application/json" data-change="file-import" style="position:absolute;inset:0;width:100%;height:100%;opacity:0;font-size:16px"></label>';
  if (ui.welcomePaste) {
    h += '<textarea class="paste" id="welcomeBox" data-input="welcome-paste" placeholder="Wklej tu treść kopii (JSON)" spellcheck="false" autocapitalize="off" autocomplete="off" style="margin-top:8px">' + esc(ui.welcomeText || '') + '</textarea>' +
      '<button type="button" class="btn sec2 block" data-act="welcome-import">Wczytaj wklejony tekst</button>';
  } else {
    h += '<button type="button" class="btn sec2 block" data-act="welcome-paste">Wklej kopię</button>';
  }
  h += importMsgHtml(ctx);
  if (ui.welcomeCloud) {
    h += '<input type="password" class="cloudpw" id="welcomeSecret" data-input="welcome-secret" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Hasło do chmury" aria-label="Hasło do chmury" value="' + esc(ui.welcomeSecret || '') + '" style="margin-top:8px">' +
      '<button type="button" class="btn pri block" data-act="welcome-cloud-get"' + (ui.welcomeBusy ? ' disabled' : '') + '>' + (ui.welcomeBusy ? 'Pobieram…' : 'Pobierz z chmury') + '</button>';
    if (ui.welcomeCloudMsg) h += '<div class="res ' + (ui.welcomeCloudMsg.ok ? 'okr' : 'err') + '" role="status">' + esc(ui.welcomeCloudMsg.text) + '</div>';
  } else {
    h += '<button type="button" class="btn sec2 block" data-act="welcome-cloud">Mam dane w chmurze</button>';
  }
  h += '<button type="button" class="btn sec2 block" data-act="welcome-skip" style="margin-top:24px">Zacznij od zera</button>';
  return h;
}

export const actions = {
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
    try { r = await restoreFromCloud(ctx, secret); } catch (err) { console.warn(err); r = { ok: false, kind: 'server' }; }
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
      ui.welcomeCloudMsg = { ok: false, text: 'Połączono, ale chmura jest pusta. Wczytaj kopię albo zacznij od zera: nowe wpisy zapiszą się w chmurze.' };
    } else {
      ui.welcomeCloudMsg = { ok: false, text: (isConfigured() ? 'Połączono, ale pobranie się nie udało. ' : '') + syncErrText(r && r.kind) };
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
