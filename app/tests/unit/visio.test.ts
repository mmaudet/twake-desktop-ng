// Visio of an account, with a simulated space, site, sign-in page, calendar and window.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spaceHosts } from '../../src/apps/hosts';
import { Visio } from '../../src/visio';
import { MicKeys } from '../../src/visio/mic';
import type { KeptSignin } from '../../src/visio/signin';

const SITE = 'https://meet.example.org', SSO = 'https://sso.example.org', CALENDAR = 'https://tcalendar-side-service.example.org';
const SPACE = spaceHosts('https://alice.example.org');
const NOW = Date.UTC(2026, 7, 3, 7);
const RETURN = 'twakevisio://callback';

const all: Visio[] = [];
afterEach(() => { for (const v of all.splice(0)) v.stop(); });

/** The keyboard, common to the accounts. As Electron's, it does not give twice the same keys, even to us. */
function keyboard() {
  const keys = new Map<string, () => void>();
  const system = { register: (k: string, f: () => void) => !keys.has(k) && !!keys.set(k, f), unregister: (k: string) => { keys.delete(k); } } as unknown as Electron.GlobalShortcut;
  return { keys, micKeys: new MicKeys({ keys: system, candidates: () => ['K'], log: () => {} }) };
}

function computer({ keys, micKeys } = keyboard()) {
  let n = 0, kept: KeptSignin | null = null;
  const w = {
    /** The site known from the last time, and what the space says of it now. */
    site: SITE as string | null, asked: 0, says: () => {},
    /** The sign-in page knows the user; they sign in when it is shown to them. */
    known: true, signs: true, shown: 0,
    opened: [] as (string | undefined)[], browser: [] as string[], reminders: [] as { text: { title: string; body: string }; join: () => void }[], mics: [] as unknown[],
    cookies: [{ name: 'sessionid', domain: 'meet.example.org', path: '/' }, { name: 'csrftoken', domain: '.meet.example.org', path: '/' }, { name: 'lemonldap', domain: '.example.org', path: '/' }],
    keys, leaves: false, questions: 0, now: NOW,
    calendar: [] as string[], refusedTokens: new Set<string>(), siteTakes: true,
    /** The window: the address of its frame, and what the page of the site answers. */
    frame: null as string | null, call: false as boolean | Promise<boolean>, mic: 'off' as unknown, reloads: 0,
  };
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  const listeners = new Map<string, () => void>();
  const page = {
    isDestroyed: () => false, reload: () => { w.reloads++; },
    on: (e: string, f: () => void) => { listeners.set(e, f); }, once: (e: string, f: () => void) => { listeners.set(e, f); },
    get mainFrame() {
      return { framesInSubtree: [{ url: 'https://alice-visio.example.org/' }, ...(w.frame ? [{ url: w.frame, executeJavaScript: async (js: string) => (js.includes('KeyboardEvent') ? w.mic : w.call) }] : [])] };
    },
  } as unknown as Electron.WebContents;
  const server = (async (url: string, init?: RequestInit) => {
    if (url === `${SITE}/api/v1.0/config/`) return json({ oidc: { issuer: SSO, mobile_client_id: 'visio-app' } });
    if (url === `${SITE}/api/v1.0/users/me/`) return json({}, w.siteTakes ? 200 : 401);
    if (url.startsWith(`${SSO}/.well-known/`)) return json({ authorization_endpoint: `${SSO}/authorize`, token_endpoint: `${SSO}/token`, revocation_endpoint: `${SSO}/revoke` });
    if (url === `${SSO}/token`) return json({ access_token: `access-${++n}`, refresh_token: `renew-${n}`, expires_in: 36_000 });
    if (url === `${SSO}/revoke`) return json({});
    const token = (init?.headers as Record<string, string>).Authorization;
    if (!url.startsWith(CALENDAR) || !/^Bearer access-/.test(token) || w.refusedTokens.has(token.slice(7))) return json({}, 401);
    if (url === `${CALENDAR}/api/user`) return json({ _id: 'u1' });
    if (url.includes('.json?')) return json({ _embedded: { 'dav:calendar': [{ _links: { self: { href: '/calendars/u1/own.json' } } }] } });
    return new Response(`<x><cal:calendar-data>BEGIN:VCALENDAR\n${w.calendar.join('\n')}\nEND:VCALENDAR</cal:calendar-data></x>`, { status: 207 });
  }) as unknown as typeof fetch;
  const back = (url: string) => `${RETURN}?code=c&state=${new URL(url).searchParams.get('state')}`;
  const v = new Visio({
    space: () => SPACE, site: () => w.site, askSpace: async () => { w.asked++; w.says(); return true; }, fetch: server,
    cookies: { get: async () => w.cookies as Electron.Cookie[], remove: async (_u: string, name: string) => { w.cookies = w.cookies.filter(c => c.name !== name); } } as unknown as Electron.Cookies,
    redirect: async url => (w.known ? back(url) : `${RETURN}?error=login_required&state=${new URL(url).searchParams.get('state')}`),
    vault: { load: async () => kept, save: async k => { kept = k; }, clear: async () => { kept = null; } },
    showPassage: async p => { w.shown++; return w.signs && p.finish(back(p.url)); },
    open: url => w.opened.push(url), page: () => (w.frame === null ? null : page), askToLeave: async () => { w.questions++; return w.leaves; }, openUrl: u => w.browser.push(u),
    lead: () => 5, remind: (text, join) => w.reminders.push({ text, join }), micKeys, micChanged: m => w.mics.push(m),
    changed: () => {}, log: () => {}, now: () => w.now,
  });
  all.push(v);
  return Object.assign(w, {
    v, kept: () => kept,
    /** The window shows another page in its frame. */
    goTo: (url: string | null) => { w.frame = url; if (url === null) listeners.get('destroyed')?.(); else { if (!listeners.size) v.opened(page); listeners.get('did-frame-navigate')!(); } },
    started: async (signin = 'signed-in') => { v.start(); await vi.waitFor(() => expect(v.signin.state()).toBe(signin)); await v.agenda.refresh(); },
  });
}
const event = (minutes: number, url: string, title = 'Comité') => {
  const at = (m: number) => new Date(NOW + m * 60_000).toISOString().replace(/[-:]|\.\d+/g, '');
  return `BEGIN:VEVENT\nUID:${title}\nSUMMARY:${title}\nDTSTART:${at(minutes)}\nDTEND:${at(minutes + 30)}\nX-OPENPAAS-VIDEOCONFERENCE:${url}\nEND:VEVENT`;
};
/** A request of a page: of the site itself, unless said. */
const request = (url: string, headers: Record<string, string> = {}, initiatorOrigin: string | undefined = SITE) => ({ url, headers: new Headers(headers), body: null, initiatorOrigin });

describe('the site of a space', () => {
  it('not known yet: the user is signed in to it as soon as the space tells it', async () => {
    const c = computer();
    Object.assign(c, { site: null, says: () => { c.site = SITE; } });
    await c.started();
    expect(c.v.view()).toMatchObject({ signin: 'signed-in', meetings: [] });
  });
  it('without Visio, nothing is shown and nobody is asked for anything', async () => {
    const c = computer();
    c.site = null;
    c.v.start();
    await vi.waitFor(() => expect(c.asked).toBe(1));
    expect([c.v.view(), c.v.signin.state(), c.v.openLink(`${SITE}/abc-defg-hij`)]).toEqual([undefined, 'unknown', false]);
  });
  it('the space no longer has it: its sign-in is given up', async () => {
    const c = computer();
    c.says = () => { c.site = null; };
    c.v.start();
    await vi.waitFor(() => expect(c.v.signin.state()).toBe('signed-out'));
    expect([c.v.view(), c.kept()]).toEqual([undefined, null]);
  });
  it('an account that leaves takes its sign-in with it, for good: its window is still there for a moment, and asks', async () => {
    const c = computer();
    await c.started();
    await c.v.forget();
    await c.v.answer(request(`${SITE}/api/v1.0/authenticate/?silent=true&returnTo=${SITE}/`));
    await c.v.signInFromViews();
    expect([c.kept(), await c.v.signin.token(), c.shown]).toEqual([null, null, 0]);
  });
});

describe('the requests of the window', () => {
  it('to the site have the token of the user, the others do not', async () => {
    const c = computer();
    await c.started();
    expect(await c.v.authorize(request(`${SITE}/api/v1.0/users/me/`))).toBe('access-1');
    expect(await c.v.authorize(request(`${SITE}/media/recordings/1.mp4`))).toBe('access-1');
    for (const url of [`${SITE}/assets/index.js`, 'https://meet.example.org.evil.example/api/', 'http://meet.example.org/api/', 'https://alice.example.org/api/', `${SSO}/api/`]) {
      expect(await c.v.authorize(request(url))).toBeNull();
    }
    expect(await c.v.authorize(request(`${SITE}/api/v1.0/rooms/1/mute-participant/`, { Authorization: 'X-LiveKit-Token abc' }))).toBeNull();
  });
  it('from the page of another application, or a frame in it, do not act as the user', async () => {
    const c = computer();
    await c.started();
    for (const page of ['https://alice-mail.example.org', 'https://alice-visio.example.org', 'https://evil.example', 'null', '']) {
      expect(await c.v.authorize(request(`${SITE}/api/v1.0/rooms/`, {}, page))).toBeNull();
      expect(await c.v.answer(request(`${SITE}/api/v1.0/authenticate/?returnTo=${SITE}/`, {}, page))).toBeNull();
    }
  });
  it('have only one identity: the session that the site had opened is removed, not the one of the organisation', async () => {
    const c = computer();
    await c.started();
    await c.v.authorize(request(`${SITE}/api/v1.0/users/me/`));
    expect(c.cookies.map(x => x.name)).toEqual(['lemonldap']);
  });
  it('to its sign-in are answered here: the user is sent back, signed in', async () => {
    const c = computer();
    c.known = false;
    await c.started('signed-out');
    const ask = (silent: boolean, returnTo: string) => c.v.answer(request(`${SITE}/api/v1.0/authenticate/?silent=${silent}&returnTo=${encodeURIComponent(returnTo)}`));
    expect((await ask(true, `${SITE}/abc-defg-hij`))!.headers.get('location')).toBe(`${SITE}/abc-defg-hij`);
    expect([c.shown, c.v.signin.state()]).toEqual([0, 'signed-out']);
    const r = (await ask(false, `${SITE}/abc-defg-hij`))!;
    expect([r.status, r.headers.get('location'), c.shown, c.v.signin.state()]).toEqual([302, `${SITE}/abc-defg-hij`, 1, 'signed-in']);
    for (const elsewhere of ['https://evil.example/', 'https://meet.example.org.evil.example/', 'javascript:alert(1)']) expect((await ask(true, elsewhere))!.headers.get('location')).toBe(`${SITE}/`);
    expect(await c.v.answer(request(`${SITE}/api/v1.0/users/me/`))).toBeNull();
  });
  it('the user closes the sign-in page: they come back as they were', async () => {
    const c = computer();
    Object.assign(c, { known: false, signs: false });
    await c.started('signed-out');
    expect((await c.v.answer(request(`${SITE}/api/v1.0/authenticate/?silent=false&returnTo=${SITE}/`)))!.status).toBe(302);
    expect(c.v.signin.state()).toBe('signed-out');
  });
  /** Sends a request; the tokens it went with, and the last answer. The site takes those of `taken`. */
  const send = async (c: ReturnType<typeof computer>, taken: string[], url = `${SITE}/api/v1.0/users/me/`, init?: RequestInit) => {
    const tokens: (string | null)[] = [], bodies: string[] = [];
    const r = await c.v.send(Object.assign(new Request(url, init), { initiatorOrigin: SITE }), async (req, token) => {
      tokens.push(token);
      if (req.body) bodies.push(await req.text());
      return new Response(null, { status: !token || taken.includes(token) ? 200 : 401 });
    });
    return { tokens, status: r.status, ...(bodies.length && { bodies }) };
  };
  it('go once, with the token of the user when they are for the site', async () => {
    const c = computer();
    await c.started();
    expect(await send(c, ['access-1'])).toEqual({ tokens: ['access-1'], status: 200 });
    expect(await send(c, [], `${SITE}/assets/index.js`)).toEqual({ tokens: [null], status: 200 });
  });
  it('whose token is refused before its end go once more with another, and with all they say: entering a meeting is one', async () => {
    const c = computer();
    await c.started();
    expect(await send(c, ['access-2'])).toEqual({ tokens: ['access-1', 'access-2'], status: 200 });
    const entering = { method: 'POST', body: '{"username":"Alice"}' };
    expect(await send(c, ['access-3'], `${SITE}/api/v1.0/rooms/1/join/`, entering)).toEqual({ tokens: ['access-2', 'access-3'], status: 200, bodies: [entering.body, entering.body] });
    expect(c.v.signin.state()).toBe('signed-in');
  });
  it('the site takes no token any more: its own sign-in is left to it', async () => {
    const c = computer();
    await c.started();
    c.siteTakes = false;
    expect(await send(c, [])).toEqual({ tokens: ['access-1', 'access-2'], status: 401 });
    expect([c.v.signin.state(), c.kept()]).toEqual(['signed-out', null]);
    expect(await c.v.answer(request(`${SITE}/api/v1.0/authenticate/?silent=true&returnTo=${SITE}/`))).toBeNull();
    expect(c.v.signin.state()).toBe('unsupported');
    expect(await send(c, [])).toEqual({ tokens: [null], status: 200 });
  });
  it('the sign-in page is shown once, whoever asks for it', async () => {
    const c = computer();
    c.known = false;
    await c.started('signed-out');
    expect(await Promise.all([c.v.signIn(true), c.v.signIn(true)])).toEqual([true, true]);
    expect(c.shown).toBe(1);
  });
});

describe('meetings', () => {
  it('those of the calendar are shown, and announced', async () => {
    const c = computer();
    c.calendar = [event(3, `${SITE}/abc-defg-hij`), event(-10, 'https://teams.microsoft.com/l/meetup-join/1', '')];
    await c.started();
    expect(c.v.view()!.meetings!.map(m => [m.title, m.start])).toEqual([['Réunion', NOW - 10 * 60_000], ['Comité', NOW + 3 * 60_000]]);
    expect(c.reminders.map(r => r.text.title)).toEqual(['Comité']);
    c.reminders[0].join();
    await vi.waitFor(() => expect(c.opened).toEqual(['https://alice-visio.example.org/#/bridge/abc-defg-hij']));
  });
  it('of another service open in the browser, and say where they lead before', async () => {
    const c = computer();
    c.calendar = [event(3, 'https://teams.microsoft.com/l/meetup-join/1'), event(20, `${SITE}/abc-defg-hij`, 'Point')];
    await c.started();
    expect(c.v.view()!.meetings!.map(m => [m.title, m.server])).toEqual([['Comité', 'teams.microsoft.com'], ['Point', undefined]]);
    expect(c.reminders.map(r => r.text.body)).toEqual([expect.stringMatching(/ · teams\.microsoft\.com$/)]);
    c.reminders[0].join();
    expect([c.opened, c.browser]).toEqual([[], ['https://teams.microsoft.com/l/meetup-join/1']]);
  });
  it('are not looked for next to a site that is alone at the root of its domain', async () => {
    const c = computer();
    await c.started();
    expect(c.v.agenda.list()).toEqual([]);
    c.site = 'https://example.org';
    await c.v.agenda.refresh();
    expect(c.v.agenda.list()).toBeNull();
  });
  it('the calendar refuses the token: it is asked again with another', async () => {
    const c = computer();
    c.refusedTokens.add('access-1');
    c.calendar = [event(60, `${SITE}/abc-defg-hij`)];
    await c.started();
    c.now += 40 * 60_000;
    await c.v.agenda.refresh();
    expect(c.v.view()!.meetings).toHaveLength(1);
  });
  it('a calendar that takes no token: the user stays signed in to the site', async () => {
    const c = computer();
    for (const n of [1, 2, 3]) c.refusedTokens.add(`access-${n}`);
    await c.started();
    expect([c.v.view(), await c.v.signin.token()]).toMatchObject([{ signin: 'signed-in', meetings: null }, 'access-1']);
  });
  it('are not known while the user is signed out, and are read as soon as they sign in', async () => {
    const c = computer();
    c.known = false;
    c.calendar = [event(60, `${SITE}/abc-defg-hij`)];
    await c.started('signed-out');
    expect(c.v.view()).toMatchObject({ signin: 'signed-out', meetings: null });
    await c.v.signInFromViews();
    await vi.waitFor(() => expect(c.v.view()).toMatchObject({ signin: 'signed-in', meetings: [{ title: 'Comité' }] }));
  });
});

describe('the window', () => {
  it('a link to a meeting of the site opens in it, any other does not', async () => {
    const c = computer();
    await c.started();
    expect(c.v.openLink(`${SITE}/ABC-defg-hij?x=1`)).toBe(true);
    await vi.waitFor(() => expect(c.opened).toEqual(['https://alice-visio.example.org/#/bridge/abc-defg-hij']));
    for (const url of [`${SITE}/`, `${SITE}/legal-terms`, 'https://meet.other.example/abc-defg-hij']) expect(c.v.openLink(url)).toBe(false);
  });
  it('in a meeting: the user is asked before they leave it for another', async () => {
    const c = computer();
    await c.started();
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    c.call = true;
    c.v.openLink(`${SITE}/bbb-bbbb-bbb`);
    await vi.waitFor(() => expect(c.questions).toBe(1));
    expect(c.opened).toEqual([]);
    c.leaves = true;
    c.v.openLink(`${SITE}/bbb-bbbb-bbb`);
    await vi.waitFor(() => expect(c.opened).toEqual(['https://alice-visio.example.org/#/bridge/bbb-bbbb-bbb']));
  });
  it('a page too busy to answer (it starts the sound of a meeting): the user does not wait, they are asked', async () => {
    const c = computer();
    await c.started();
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    c.call = new Promise(() => {});
    vi.useFakeTimers();
    try {
      c.v.openLink(`${SITE}/bbb-bbbb-bbb`);
      await vi.advanceTimersByTimeAsync(2000);
      expect([c.questions, c.opened]).toEqual([1, []]);
    } finally { vi.useRealTimers(); }
  });
  it('the link of the meeting they are in brings the window to the front, and nobody announces it', async () => {
    const c = computer();
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    c.call = true;
    c.calendar = [event(3, `${SITE}/aaa-aaaa-aaa`)];
    await c.started();
    c.v.openLink(`${SITE}/aaa-aaaa-aaa`);
    await vi.waitFor(() => expect(c.opened).toEqual([undefined]));
    expect([c.questions, c.reminders]).toEqual([0, []]);
  });
  it('not in the meeting yet: another link does not ask anything', async () => {
    const c = computer();
    await c.started();
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    c.v.openLink(`${SITE}/bbb-bbbb-bbb`);
    await vi.waitFor(() => expect(c.opened).toHaveLength(1));
    expect(c.questions).toBe(0);
  });
  it('the keys of the microphone are taken while it shows a meeting', async () => {
    const c = computer();
    await c.started();
    await vi.waitFor(() => expect(c.v.view()!.mic).toEqual({ keys: 'K' })); // known before the first one
    c.goTo(`${SITE}/`);
    expect(c.keys.size).toBe(0);
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    c.keys.get('K')!();
    await vi.waitFor(() => expect(c.mics).toEqual(['off']));
    c.goTo(`${SITE}/feedback`);
    expect(c.keys.size).toBe(0);
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    c.goTo(null);
    expect(c.keys.size).toBe(0);
  });
  it('one keyboard for two accounts: the meeting of one does not pass for another application with the other', async () => {
    const board = keyboard(), alice = computer(board), bob = computer(board);
    await alice.started();
    alice.goTo(`${SITE}/aaa-aaaa-aaa`);
    await bob.started();
    await vi.waitFor(() => expect(bob.asked).toBe(1));
    expect([alice.v.view()!.mic, bob.v.view()!.mic]).toEqual([{ keys: 'K' }, { keys: 'K' }]);
    bob.goTo(`${SITE}/bbb-bbbb-bbb`);
    board.keys.get('K')!();
    await vi.waitFor(() => expect([alice.mics, bob.mics]).toEqual([[], ['off']]));
    bob.v.stop();
    board.keys.get('K')!();
    await vi.waitFor(() => expect([alice.mics, bob.mics]).toEqual([['off'], ['off']]));
  });
  it('the user signs in from the panel: its page follows, unless they are in a meeting as a guest', async () => {
    const c = computer();
    c.known = false;
    await c.started('signed-out');
    c.goTo(`${SITE}/`);
    await c.v.signInFromViews();
    expect(c.reloads).toBe(1);
    c.goTo(`${SITE}/aaa-aaaa-aaa`);
    await c.v.signInFromViews();
    expect(c.reloads).toBe(1);
  });
});
