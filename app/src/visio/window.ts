// The windows that Visio needs beside its own (ADR 040): the sign-in page of the organisation, the choice of what to show
// in a meeting (Linux, Windows), and the sign that says what became of the microphone.
import { BrowserWindow, dialog, screen } from 'electron';
import type { Mic } from './mic';
import { choiceOf, pickerPage } from './picker';
import { isReturn } from './signin';
import type { Passage } from './signin';

export interface PassageOptions {
  /** Session of the account's windows: the page may already know the user, and will the next time. */
  ses: Electron.Session;
  icon?: Electron.NativeImage;
  openUrl: (url: string) => void;
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return ''; } };

/** Shows the sign-in page, until it sends the user back to the app; true: they are signed in. Its title says whose page
 *  asks for a password, whatever the page itself says. */
export function showPassage(p: Passage, o: PassageOptions): Promise<boolean> {
  const w = new BrowserWindow({
    width: 520, height: 720, title: `Connexion à Visio — ${p.host}`, icon: o.icon, autoHideMenuBar: true, backgroundColor: '#ffffff',
    webPreferences: { session: o.ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  w.setMenu(null);
  const wc = w.webContents;
  let done = false;
  const load = () => void wc.loadURL(p.url).catch(() => { /* did-fail-load */ });
  const back = (e: Electron.Event<{ url: string }>) => {
    if (!isReturn(e.url)) return;
    e.preventDefault();
    void p.finish(e.url).then(ok => { done = ok; if (!w.isDestroyed()) w.destroy(); });
  };
  wc.on('will-redirect', back);
  wc.on('will-navigate', back);
  w.on('page-title-updated', e => e.preventDefault());
  wc.on('did-navigate', (_e, url) => w.setTitle(`Connexion à Visio — ${hostOf(url)}`));
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) o.openUrl(url); return { action: 'deny' }; });
  wc.on('did-fail-load', (_e, code, _text, url, main) => {
    if (!main || code === -3) return; // -3: we have stopped it, or another page replaces it
    void dialog.showMessageBox(w, { type: 'warning', message: 'La page de connexion ne répond pas', detail: hostOf(url), buttons: ['Réessayer', 'Annuler'], cancelId: 1 })
      .then(({ response }) => { if (response === 0) load(); else if (!w.isDestroyed()) w.close(); });
  });
  p.over.addEventListener('abort', () => { if (!w.isDestroyed()) w.destroy(); });
  load();
  return new Promise(resolve => { w.once('closed', () => resolve(done)); });
}

/** The user chooses a screen or a window; null: they do not share anything. */
export function showPicker(sources: Electron.DesktopCapturerSource[], o: { parent?: Electron.BaseWindow; icon?: Electron.NativeImage; sound: boolean }): Promise<Electron.Streams | null> {
  const w = new BrowserWindow({
    width: 780, height: 580, parent: o.parent, modal: !!o.parent, title: 'Partager l\'écran', icon: o.icon, autoHideMenuBar: true, minimizable: false, backgroundColor: '#ffffff', show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  w.setMenu(null);
  let chosen: Electron.Streams | null = null;
  w.webContents.on('will-navigate', e => {
    e.preventDefault();
    const choice = choiceOf(e.url), video = sources.find(s => s.id === choice?.id);
    if (video) chosen = { video, ...(choice!.sound && { audio: 'loopback' }) };
    w.close();
  });
  w.webContents.on('before-input-event', (_e, key) => { if (key.type === 'keyDown' && key.key === 'Escape') w.close(); });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.once('ready-to-show', () => w.show());
  const page = pickerPage(sources.map(s => ({ id: s.id, name: s.name, image: `data:image/jpeg;base64,${s.thumbnail.toJPEG(75).toString('base64')}` })), o.sound);
  show(w, page);
  return new Promise(resolve => { w.once('closed', () => resolve(chosen)); });
}

const show = (w: BrowserWindow, html: string) => void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => { /* closed meanwhile */ });

const MIC_TEXT = { on: 'Micro activé', off: 'Micro coupé', same: 'Micro inchangé : voyez la réunion' };
const SIGN = { width: 340, height: 64, ms: 1800 };
let last: BrowserWindow | undefined;

/** Says it for a moment at the bottom of the screen: the user is looking at another application. Not a notification: the
 *  systems keep them back while the screen is shared. It takes neither the keyboard nor the mouse. */
export function showMic(mic: Mic) {
  if (last && !last.isDestroyed()) last.destroy();
  const { workArea: a } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), text = MIC_TEXT[mic ?? 'same'];
  const w = last = new BrowserWindow({
    width: SIGN.width, height: SIGN.height, x: Math.round(a.x + (a.width - SIGN.width) / 2), y: a.y + a.height - SIGN.height - 48,
    frame: false, transparent: true, resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
    title: text, ...(process.platform === 'darwin' ? { type: 'panel' } : {}), webPreferences: { sandbox: true, javascript: false },
  });
  w.setIgnoreMouseEvents(true);
  w.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform !== 'win32') w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  w.once('ready-to-show', () => w.showInactive());
  show(w, `<!doctype html><meta charset="utf-8"><style>body{margin:0;height:100vh;display:grid;place-items:center;font:500 15px system-ui}
    p{margin:0;padding:12px 20px;border-radius:24px;color:#fff;background:${mic === 'on' ? '#1b7f3b' : '#2b2f36'}}</style><p>${text}</p>`);
  setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, SIGN.ms).unref();
}
