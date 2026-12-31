// Camera, microphone and screen of the user, for the pages of the application windows (ADR 039). Electron gives the
// first two to any page that asks: Chromium only lets the application itself, and the frames it names, do so. It
// refuses the screen, and the page says nothing of it, until somebody answers here.
import { originOf } from './site';

type Device = 'camera' | 'microphone';

export interface MediaDeps {
  /** Origin of the site whose meetings may show the screen; null: none. */
  site: () => string | null;
  /** Asks the user what to share, where the system does not do it by itself; null: nothing. */
  choose: (o: { sound: boolean }) => Promise<Electron.Streams | null>;
  /** The panel of macOS 15 asks them instead of `choose`. */
  systemPicker: boolean;
  /** macOS: asks the user for a device, the first time only, then gives their answer. */
  askForDevice?: (device: Device) => Promise<boolean>;
  /** macOS: they have refused these devices to this app, now or before. */
  refused?: (devices: Device[]) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
}

export function shareMedia(ses: Electron.Session, d: MediaDeps) {
  const mayShow = (securityOrigin?: string) => {
    const from = originOf(securityOrigin), yes = !!from && from === d.site();
    if (!yes) d.log('visio-screen-refused', { from });
    return yes;
  };
  ses.setDisplayMediaRequestHandler((request, answer) => {
    if (!mayShow(request.securityOrigin)) { answer(null); return; }
    void d.choose({ sound: request.audioRequested }).catch(e => { d.log('visio-screen-failed', { error: String(e) }); return null; })
      .then(streams => { d.log('visio-screen', { shared: !!streams, sound: !!streams?.audio }); answer(streams); });
  }, { useSystemPicker: d.systemPicker });

  const { askForDevice } = d;
  if (!askForDevice) return;
  ses.setPermissionRequestHandler((_wc, permission, answer, details) => {
    const { mediaTypes: types = [], securityOrigin } = details as Electron.MediaAccessPermissionRequest;
    // The panel of macOS opens right after this, without a word to the handler above.
    if (permission === 'display-capture') { answer(mayShow(securityOrigin)); return; }
    if (permission !== 'media') { answer(true); return; } // as without this handler
    const devices = types.map((t): Device => (t === 'video' ? 'camera' : 'microphone'));
    void (async () => {
      const refused: Device[] = [];
      for (const device of devices) if (!await askForDevice(device).catch(() => false)) refused.push(device);
      if (refused.length) { d.log('visio-device-refused', { devices: refused }); d.refused?.(refused); }
      answer(refused.length < devices.length || !devices.length);
    })();
  });
}
