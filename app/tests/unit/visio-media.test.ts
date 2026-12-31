// Camera, microphone and screen in the application windows: who may ask, and what the user answers.
import { describe, expect, it, vi } from 'vitest';
import { shareMedia } from '../../src/visio/media';
import type { MediaDeps } from '../../src/visio/media';

const SITE = 'https://meet.example.org';
const SCREEN = { video: { id: 'screen:0', name: 'Écran' } } as Electron.Streams;

function windows(d: Partial<MediaDeps> = {}) {
  let screen: Parameters<Electron.Session['setDisplayMediaRequestHandler']>[0] = null;
  let permission: Parameters<Electron.Session['setPermissionRequestHandler']>[0] = null;
  let system: boolean | undefined;
  const ses = {
    setDisplayMediaRequestHandler: (h: typeof screen, o?: { useSystemPicker: boolean }) => { screen = h; system = o?.useSystemPicker; },
    setPermissionRequestHandler: (h: typeof permission) => { permission = h; },
  } as unknown as Electron.Session;
  shareMedia(ses, { site: () => SITE, choose: async () => SCREEN, systemPicker: false, log: () => {}, ...d });
  return {
    systemPicker: () => system,
    share: (securityOrigin: string, audioRequested = true) => new Promise<Electron.Streams | null>(answer => {
      screen!({ frame: null, securityOrigin, videoRequested: true, audioRequested, userGesture: true }, answer);
    }),
    /** Without a handler, Electron says yes to everything. */
    allowed: (name: string, mediaTypes?: ('video' | 'audio')[], from = SITE) => new Promise<boolean>(answer => {
      if (!permission) { answer(true); return; }
      permission({} as Electron.WebContents, name as 'media', answer, { isMainFrame: false, requestingUrl: from, securityOrigin: `${from}/`, mediaTypes });
    }),
  };
}

describe('sharing the screen', () => {
  it('a meeting gets what the user chooses', async () => {
    const choose = vi.fn(async () => SCREEN);
    expect(await windows({ choose }).share(`${SITE}/`)).toBe(SCREEN);
    expect(choose).toHaveBeenCalledWith({ sound: true });
  });
  it('without the sound when the meeting does not ask for it', async () => {
    const choose = vi.fn(async () => SCREEN);
    await windows({ choose }).share(`${SITE}/`, false);
    expect(choose).toHaveBeenCalledWith({ sound: false });
  });
  it('a meeting gets nothing when the user cancels, nor when nothing can be shown', async () => {
    expect(await windows({ choose: async () => null }).share(`${SITE}/`)).toBeNull();
    expect(await windows({ choose: async () => { throw new Error('no screen'); } }).share(`${SITE}/`)).toBeNull();
  });
  it.each(['https://alice-drive.example.org/', 'https://meet.example.org.evil.example/', 'null', ''])('any other page is refused, the user is not even asked: « %s »', async from => {
    const choose = vi.fn(async () => SCREEN);
    expect(await windows({ choose }).share(from)).toBeNull();
    expect(choose).not.toHaveBeenCalled();
  });
  it('everything is refused in a space without Visio', async () => expect(await windows({ site: () => null }).share(`${SITE}/`)).toBeNull());
  it('macOS asks the user itself', () => {
    expect(windows({ systemPicker: true }).systemPicker()).toBe(true);
    expect(windows().systemPicker()).toBe(false);
  });
  it('macOS: its panel opens for a meeting only, nothing else can stop it', async () => {
    const w = windows({ systemPicker: true, askForDevice: async () => true });
    expect(await w.allowed('display-capture', ['video', 'audio'])).toBe(true);
    expect(await w.allowed('display-capture', ['video'], 'https://alice-drive.example.org')).toBe(false);
    expect(await windows({ systemPicker: true, askForDevice: async () => true, site: () => null }).allowed('display-capture', ['video'])).toBe(false);
  });
});

describe('the camera and the microphone', () => {
  it('Linux and Windows: nothing changes', async () => expect(await windows().allowed('media', ['video', 'audio'])).toBe(true));

  it('macOS: the user is asked for each device before the page gets it', async () => {
    const askForDevice = vi.fn(async () => true);
    expect(await windows({ askForDevice }).allowed('media', ['audio', 'video'])).toBe(true);
    expect(askForDevice.mock.calls).toEqual([['microphone'], ['camera']]);
  });
  it('macOS: a device they refuse is said, the page gets the other one', async () => {
    const refused = vi.fn();
    const w = windows({ askForDevice: async device => device === 'microphone', refused });
    expect(await w.allowed('media', ['audio', 'video'])).toBe(true);
    expect(refused).toHaveBeenCalledWith(['camera']);
  });
  it('macOS: nothing for the page when they refuse all it asks for', async () => {
    expect(await windows({ askForDevice: async () => false }).allowed('media', ['audio'])).toBe(false);
  });
  it('macOS: the other permissions do not change, and the user is not asked', async () => {
    const askForDevice = vi.fn(async () => false);
    const w = windows({ askForDevice });
    for (const name of ['notifications', 'clipboard-sanitized-write', 'fullscreen']) expect(await w.allowed(name)).toBe(true);
    expect(askForDevice).not.toHaveBeenCalled();
  });
});
