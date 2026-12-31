// The microphone from the keyboard, whatever application is in front (ADR 039): while the user is in a meeting, a global
// shortcut presses the site's own one (Ctrl+D) in its page. The page stays the only one to decide: an organiser may have
// closed the microphones, the user may be waiting to be let in…
import type { VisioView } from '../shared/ipc';
import { isGnome } from '../shared/launcher';

/** `null`: the page did not follow (no microphone, not allowed, not in the meeting yet). */
export type Mic = 'on' | 'off' | null;

/** In the page. Its microphone button has no name of its own, but says its shortcut in every language: « Couper le micro
 *  (⌘+d) »; it is pressed when the microphone is off. */
export const TOGGLE_MIC = `new Promise(done => {
  const button = () => [...document.querySelectorAll('button[aria-pressed]')].find(b => /\\+\\s?d\\)\\s*$/i.test(b.getAttribute('aria-label') || ''));
  const off = () => button()?.getAttribute('aria-pressed') ?? null;
  const before = off();
  if (before === null || !document.querySelector('[data-attr="controls-leave"]')) return done(null);
  const end = mic => { seen.disconnect(); clearTimeout(silent); done(mic); };
  const seen = new MutationObserver(() => { const now = off(); if (now !== null && now !== before) end(now === 'true' ? 'off' : 'on'); });
  const silent = setTimeout(() => end(null), 3000);
  seen.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed'] });
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', code: 'KeyD', ctrlKey: true, bubbles: true, cancelable: true }));
})`;

/** The keys tried when the user has not chosen theirs; the first that no other application has. Not Ctrl+Alt on Windows:
 *  it is AltGr, which writes characters. */
export function micCandidates(platform: string, chosen?: string, desktop?: string): string[] {
  if (chosen) return [chosen];
  if (platform === 'darwin') return ['Control+Alt+M', 'Super+Shift+D'];
  if (platform === 'win32') return ['Control+Shift+M', 'Control+Shift+D'];
  return isGnome(desktop) ? ['Control+Alt+M', 'Control+Shift+M'] : ['Super+Shift+M', 'Control+Alt+M'];
}

export interface MicKeysDeps {
  /** Electron's `globalShortcut`. */
  keys: Pick<Electron.GlobalShortcut, 'register' | 'unregister'>;
  /** The keys to try; none when the user does not want any. */
  candidates: () => string[];
  /** Why the system gives no keys to an application, when it does not. */
  cannot?: string;
  log: (event: string, data?: Record<string, unknown>) => void;
}

/** The global shortcut, taken from the other applications during a meeting only. One for all the accounts: the system does
 *  not give the same keys twice, even to us. */
export class MicKeys {
  private taken: string | null = null;
  /** What the keys do in each of the meetings that the user is in. */
  private readonly meetings: (() => void)[] = [];
  private seen: VisioView['mic'] = { keys: null };

  constructor(private readonly d: MicKeysDeps) {}

  /** The keys in use; null: none (no meeting, or all of them are another application's). */
  current(): string | null { return this.taken; }

  /** The keys of the meetings, this one or the next: known from the first `apply`. */
  view(): VisioView['mic'] { return this.seen; }

  /** The user enters a meeting, or leaves it. In two of them (two accounts), the keys are for the last one entered. */
  during(press: () => void, meeting: boolean) {
    const at = this.meetings.indexOf(press), none = !this.meetings.length;
    if (meeting === at >= 0) return;
    if (meeting) this.meetings.push(press); else this.meetings.splice(at, 1);
    if (none || !this.meetings.length) this.apply();
  }

  /** Finds the keys again: a meeting begins or ends, or the user has chosen others. */
  apply() {
    if (this.taken) this.d.keys.unregister(this.taken);
    const wanted = this.d.candidates(), tried = this.d.cannot ? [] : wanted;
    const keys = tried.find(k => { try { return this.d.keys.register(k, () => this.meetings.at(-1)?.()); } catch { return false; } }) ?? null;
    this.taken = this.meetings.length ? keys : null;
    if (keys && !this.taken) this.d.keys.unregister(keys);
    this.seen = { keys, ...(!keys && wanted.length && { error: this.d.cannot ?? 'Une autre application utilise déjà ce raccourci.' }) };
    this.d.log('visio-mic-keys', { keys, meetings: this.meetings.length, tried });
  }
}
