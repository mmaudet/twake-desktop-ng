// What to show in a meeting, where the system does not ask by itself (Linux, Windows): the page, and what it answers.
import { describe, expect, it } from 'vitest';
import { choiceOf, chosenAlready, pickerPage } from '../../src/visio/picker';

const shown = (id: string, name: string) => ({ id, name, image: 'data:image/jpeg;base64,AAAA' });
const SCREEN = shown('screen:0:0', 'Entire screen'), MAIL = shown('window:12:0', 'Mail'), EVIL = shown('window:13:0', '</span><script>alert(1)</script>" & co');
/** The buttons in the order of the page: the first one is what the Enter key does. */
const buttons = (page: string) => [...page.matchAll(/<button name="id" value="([^"]*)"/g)].map(m => m[1]);

describe('the page', () => {
  it('has the screens, then the windows; the Enter key shares nothing by itself', () => {
    expect(buttons(pickerPage([MAIL, SCREEN, EVIL], false))).toEqual(['', 'screen:0:0', 'window:12:0', 'window:13:0']);
  });
  it('names the screens in French, and numbers them when there are several', () => {
    expect(pickerPage([SCREEN], false)).toContain('<span>Tout l&#39;écran</span>');
    const two = pickerPage([SCREEN, shown('screen:1:0', 'Screen 2')], false);
    expect(two).toMatch(/<span>Écran 1<\/span>[\s\S]*<span>Écran 2<\/span>/);
  });
  it('shows the title of a window as it is, whatever it holds', () => {
    const page = pickerPage([EVIL], false);
    expect(page).not.toContain('<script');
    expect(page).toContain('&lt;/span&gt;&lt;script&gt;alert(1)&lt;/script&gt;&quot; &amp; co');
  });
  it('says so when no window can be shown', () => {
    expect(pickerPage([SCREEN], false)).not.toContain('Fenêtres');
    expect(pickerPage([shown('window:1:0', '')], false)).toContain('Fenêtre sans titre');
  });
  it('offers the sound where it can be shared, without choosing it', () => {
    expect(pickerPage([SCREEN], false)).not.toContain('name="sound"');
    expect(pickerPage([SCREEN], true)).toMatch(/<input type="checkbox" name="sound">/);
  });
});

describe('it is not shown when the desktop has already asked', () => {
  const GNOME = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' };
  it('Linux under Wayland: its only answer is what the user chose', () => expect(chosenAlready([MAIL], 'linux', GNOME)).toBe(true));
  it.each([
    // Sway started from a console: Chromium does not go through the desktop there, and lists everything.
    ['a session that does not say it is Wayland', [SCREEN], 'linux', { XDG_SESSION_TYPE: 'tty', WAYLAND_DISPLAY: 'wayland-1' }],
    ['no display of Wayland', [SCREEN], 'linux', { XDG_SESSION_TYPE: 'wayland' }],
    ['several things to choose from', [MAIL, SCREEN], 'linux', GNOME],
    ['nothing', [], 'linux', GNOME],
    ['another system', [SCREEN], 'win32', GNOME],
  ] as const)('%s: nobody has chosen anything yet', (_, sources, platform, env) => expect(chosenAlready(sources, platform, env)).toBe(false));
});

describe('its answer', () => {
  const action = (page: string) => page.match(/<form action="([^"]+)"/)![1];
  const sent = (o: Record<string, string>) => `${action(pickerPage([SCREEN], true))}?${new URLSearchParams(o)}`;
  it('what the user has chosen, with the sound when they want it', () => {
    expect(choiceOf(sent({ id: 'screen:0:0' }))).toEqual({ id: 'screen:0:0', sound: false });
    expect(choiceOf(sent({ sound: 'on', id: 'window:12:0' }))).toEqual({ id: 'window:12:0', sound: true });
  });
  it('nothing when they cancel, nor from any other address', () => {
    expect(choiceOf(sent({ id: '' }))).toBeNull();
    expect(choiceOf('https://example.org/?id=screen:0:0')).toBeNull();
  });
});
