// Meetings of a Twake space (ADR 040): its Visio application shows the Meet site of the organisation in a frame
// (cozy-lasuite-visio). The address of that site is a flag of the space. Pure functions, unit-tested
// (tests/unit/visio-site.test.ts).
import { appUrl } from '../apps/hosts';
import type { SpaceHosts } from '../apps/hosts';

/** The Visio application of a space. */
export const VISIO = 'visio';

export const originOf = (url: string | null | undefined): string | null => { try { return url ? new URL(url).origin : null; } catch { return null; } };

/** The Meet site that the Visio application of a space shows, from the flags of the space; null when it has none. */
export function meetSite(flags: Record<string, unknown>): string | null {
  try {
    const u = new URL(String(flags[`${VISIO}.embedded-app-url`]));
    return u.protocol === 'https:' ? u.origin : null;
  } catch { return null; }
}

/** The code of a meeting as Meet writes it, `abc-defg-hij`; null for any other text. Meet also takes it in capitals
 *  and without its hyphens. */
export function meetingCode(text: string): string | null {
  const m = /^([a-z0-9]{3})-?([a-z0-9]{4})-?([a-z0-9]{3})$/i.exec(text.trim());
  return m && m.slice(1).join('-').toLowerCase();
}

/** The meeting that an address of the Meet site leads to, null for any other address. */
export function meetingOf(site: string | null, url: string): string | null {
  try {
    const u = new URL(url);
    return u.origin === site ? meetingCode(u.pathname.replace(/^\/|\/$/g, '')) : null;
  } catch { return null; }
}

/** The server that a link leads to, for the user to know before they follow it: anybody can send an invitation. Undefined
 *  for the site itself. Of a long name, the end: it says whose it is. */
export function serverOf(site: string | null, url: string): string | undefined {
  const { origin, host } = new URL(url);
  return origin === site ? undefined : host.length > 40 ? `…${host.slice(-39)}` : host;
}

/** The address of a meeting in the Visio application, which gives to its frame what follows `#/bridge`. */
export const meetingUrl = (s: SpaceHosts, code: string) => `${appUrl(s, VISIO)}#/bridge/${code}`;
