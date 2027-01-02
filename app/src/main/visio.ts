// Visio of an account in the app (ADR 040): gives to src/visio the session of its windows, the system and the user.
import { desktopCapturer, dialog, globalShortcut, nativeImage, net, safeStorage, session, shell, systemPreferences } from 'electron';
import path from 'node:path';
import { spaceHosts } from '../apps/hosts';
import type { UiConfig } from '../shared/ipc';
import { isWayland } from '../shared/launcher';
import { Visio } from '../visio';
import { shareMedia } from '../visio/media';
import { MicKeys, micCandidates } from '../visio/mic';
import { chosenAlready } from '../visio/picker';
import { VISIO } from '../visio/site';
import { fileVault } from '../visio/vault';
import { showMic, showPassage, showPicker } from '../visio/window';
import type { AccountRuntime } from './account-runtime';
import { iconPng } from './icons';
import { notify } from './notify';

export interface VisioHost {
  config: () => UiConfig;
  /** Opens the window of the application, or brings it to the front. */
  open: (url?: string) => void;
  openUrl: (url: string) => void;
  micKeys: MicKeys;
  /** « … — Perso » when there are several accounts. */
  named: (text: string) => string;
  changed: () => void;
  test: boolean;
  log: (event: string, data?: Record<string, unknown>) => void;
}

/** Where a page sends a request made with the session of the windows, which follows no redirect by itself. */
function redirect(ses: Electron.Session, url: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const r = net.request({ url, session: ses, redirect: 'manual', useSessionCookies: true, credentials: 'include', bypassCustomProtocolHandlers: true });
    r.on('redirect', (_status, _method, location) => { r.abort(); resolve(location); });
    r.on('response', () => { r.abort(); resolve(null); });
    r.on('error', reject);
    signal.addEventListener('abort', () => { r.abort(); reject(signal.reason); });
    r.end();
  });
}

const WAYLAND = isWayland({ platform: process.platform, sessionType: process.env.XDG_SESSION_TYPE, waylandDisplay: !!process.env.WAYLAND_DISPLAY });
const DEVICES = { camera: { name: 'la caméra', pane: 'Privacy_Camera' }, microphone: { name: 'le micro', pane: 'Privacy_Microphone' } };

/** The shortcut of the microphone, for the meetings of all the accounts. */
export const micKeysOf = ({ config, log }: Pick<VisioHost, 'config' | 'log'>) => new MicKeys({
  keys: globalShortcut, log,
  cannot: WAYLAND ? 'Sous Wayland, une application ne peut pas capter un raccourci hors de ses fenêtres. Dans celle de la réunion, Ctrl D coupe le micro.' : undefined,
  candidates: () => { const chosen = config().visioMicShortcut; return chosen === null ? [] : micCandidates(process.platform, chosen, process.env.XDG_CURRENT_DESKTOP); },
});

export function visioOf(r: AccountRuntime, h: VisioHost): Visio {
  const ses = session.fromPartition(r.paths.partition), macos = process.platform === 'darwin';
  const icon = nativeImage.createFromBuffer(iconPng(64)), window = () => r.appWindows?.get(VISIO);
  /** Modal to the window of the application when it is open. */
  const ask = async (o: Electron.MessageBoxOptions) => { const w = window()?.base; return (await (w ? dialog.showMessageBox(w, o) : dialog.showMessageBox(o))).response; };

  // macOS asks the user itself, once and for all: this only says where they can change their mind, once per start.
  let told = false;
  shareMedia(ses, {
    site: () => r.meetSite(),
    systemPicker: macos && !h.test,
    choose: async ({ sound }) => {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 288, height: 180 } });
      if (chosenAlready(sources, process.platform, process.env)) return { video: sources[0] };
      return showPicker(sources, { parent: window()?.base, icon, sound: sound && process.platform === 'win32' });
    },
    ...(macos && !h.test && {
      askForDevice: d => systemPreferences.askForMediaAccess(d),
      refused: ([first, ...others]) => {
        if (told) return;
        told = true;
        void ask({
          type: 'info', buttons: ['Ouvrir les réglages', 'Plus tard'], defaultId: 0, cancelId: 1,
          message: `Votre Mac ne laisse pas Twake Desktop NG utiliser ${[first, ...others].map(d => DEVICES[d].name).join(' et ')}`,
          detail: 'Autorisez Twake Desktop NG dans Réglages Système › Confidentialité et sécurité, puis rechargez la fenêtre de Visio.',
        }).then(response => { if (response === 0) void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${DEVICES[first].pane}`); });
      },
    }),
    log: h.log,
  });

  return new Visio({
    space: () => spaceHosts(r.config.url), site: () => r.meetSite(),
    askSpace: async () => !(await r.listApps()).error && r.appsCache?.meet !== undefined, // not read yet: asked again soon
    cookies: ses.cookies, fetch, redirect: (url, signal) => redirect(ses, url, signal), vault: fileVault(path.join(r.paths.appsDir, 'visio-signin.bin'), safeStorage),
    showPassage: p => showPassage(p, { ses, icon, openUrl: h.openUrl }),
    open: h.open, openUrl: h.openUrl, page: () => window()?.wc ?? null,
    askToLeave: async () => h.test || await ask({
      type: 'question', buttons: ['Rejoindre l\'autre réunion', 'Rester'], defaultId: 1, cancelId: 1,
      message: 'Quitter la réunion en cours ?', detail: 'Vous êtes déjà dans une réunion. Rejoindre l\'autre vous fait quitter celle-ci.',
    }) === 0,
    lead: () => h.config().visioReminder,
    remind: (text, join) => { notify({ ...text, title: h.named(text.title), icon, actions: [{ type: 'button', text: 'Rejoindre' }] }, { click: join, action: join }); },
    // In front, the window shows it.
    micKeys: h.micKeys, micChanged: mic => { if (!window()?.base.isFocused()) showMic(mic); },
    changed: h.changed, log: h.log,
  });
}
