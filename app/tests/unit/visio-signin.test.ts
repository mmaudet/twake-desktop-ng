// Signing in to Visio, with a sign-in page simulated here: it checks what a real one checks (client, return address,
// PKCE, code used once) and gives tokens that end.
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { isReturn, Signin } from '../../src/visio/signin';
import type { KeptSignin, SigninDeps, Vault } from '../../src/visio/signin';

const SITE = 'https://meet.example.org', SSO = 'https://sso.example.org', RETURN = 'twakevisio://callback', CLIENT = 'visio-app';
const HOUR = 3600_000;

function world(o: { config?: Record<string, unknown>; site?: string | null } = {}) {
  let now = 1_800_000_000_000, n = 0, site = o.site === undefined ? SITE : o.site;
  /** Does the sign-in page know the user? Does the network answer? `silent`: it takes the request, and says nothing more. */
  const page = { knows: true, up: true, silent: false, rotates: true, status: 0 };
  /** Does the site take the tokens of this page? */
  const meet = { takes: true };
  const codes = new Map<string, { challenge: string }>(), alive = new Set<string>();
  const calls: string[] = [], logs: string[] = [], revoked: string[] = [];
  const vault: Vault & { kept: KeptSignin | null; fails?: boolean } = {
    kept: null,
    load: async () => vault.kept,
    save: async k => { if (vault.fails) throw new Error('no vault'); vault.kept = { ...k }; },
    clear: async () => { vault.kept = null; },
  };
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  const server = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (!page.up) throw new TypeError('fetch failed');
    if (url === `${SITE}/api/v1.0/config/`) return json(o.config ?? { oidc: { issuer: SSO, mobile_client_id: CLIENT } });
    if (url === `${SITE}/api/v1.0/users/me/`) return json({}, meet.takes && /^Bearer access-/.test((init?.headers as Record<string, string>).Authorization) ? 200 : 401);
    if (url === `${SSO}/.well-known/openid-configuration`) return json({ authorization_endpoint: `${SSO}/oauth2/authorize`, token_endpoint: `${SSO}/oauth2/token`, revocation_endpoint: `${SSO}/oauth2/revoke`, scopes_supported: ['openid', 'workplaceFqdn'] });
    const q = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (url === `${SSO}/oauth2/revoke`) { revoked.push(q.token); alive.delete(q.token); return json({}); }
    if (url !== `${SSO}/oauth2/token`) return json({}, 404);
    if (page.status) return json({ error: 'x' }, page.status);
    if (q.client_id !== CLIENT) return json({ error: 'invalid_client' }, 401);
    if (q.grant_type === 'authorization_code') {
      const c = codes.get(q.code);
      codes.delete(q.code);
      if (!c || q.redirect_uri !== RETURN || crypto.createHash('sha256').update(q.code_verifier ?? '').digest('base64url') !== c.challenge) return json({ error: 'invalid_grant' }, 400);
    } else if (!alive.has(q.refresh_token)) return json({ error: 'invalid_grant' }, 400);
    const id = ++n;
    if (q.grant_type === 'authorization_code' || page.rotates) { alive.delete(q.refresh_token); alive.add(`renew-${id}`); }
    return json({ access_token: `access-${id}`, expires_in: 36_000, ...(q.grant_type === 'authorization_code' || page.rotates ? { refresh_token: `renew-${id}` } : {}) });
  }) as unknown as typeof fetch;
  /** The page, asked with the session of the user: where it sends them. `signs`: they sign in there. */
  const goThrough = (url: string, signs = false): string | null => {
    const u = new URL(url), q = u.searchParams;
    if (url === `${SITE}/api/v1.0/authenticate/`) return `${SSO}/oauth2/authorize?client_id=meet-web&state=x`;
    if (u.origin + u.pathname !== `${SSO}/oauth2/authorize` || q.get('client_id') !== CLIENT || q.get('redirect_uri') !== RETURN || !q.get('nonce') || q.get('code_challenge_method') !== 'S256') return null;
    if (!page.knows && !signs) return q.get('prompt') === 'none' ? `${RETURN}?error=login_required&state=${q.get('state')}` : null;
    const code = `code-${crypto.randomUUID()}`;
    codes.set(code, { challenge: q.get('code_challenge')! });
    return `${RETURN}?code=${code}&state=${q.get('state')}`;
  };
  const deps: SigninDeps = {
    site: () => site, fetch: server, vault, now: () => now, changed: () => {}, log: (event, data) => logs.push(JSON.stringify({ event, ...data })),
    redirect: async (url, signal) => {
      if (!page.up) throw new Error('net::ERR_INTERNET_DISCONNECTED');
      return page.silent ? new Promise((_, no) => signal?.addEventListener('abort', () => no(signal.reason))) : goThrough(url);
    },
  };
  return { page, meet, vault, calls, logs, revoked, goThrough, alive, app: () => new Signin(deps), later: (ms: number) => { now += ms; }, moveTo: (s: string | null) => { site = s; } };
}

describe('without showing anything', () => {
  it('the sign-in page knows the user, who has just opened their space: they are signed in', async () => {
    const w = world(), s = w.app();
    await s.start();
    expect(s.state()).toBe('signed-in');
    expect(await s.token()).toBe('access-1');
    expect(w.vault.kept).toEqual({ site: SITE, refreshToken: 'renew-1' });
  });
  it('it does not: they are signed out, and nothing is kept', async () => {
    const w = world(), s = w.app();
    w.page.knows = false;
    await s.start();
    expect([s.state(), await s.token(), w.vault.kept]).toEqual(['signed-out', null, null]);
  });
  it('the scope of the calendar is asked where it exists, and a token that lasts', async () => {
    const p = await world().app().passage();
    expect(new URL(p!.url).searchParams.get('scope')).toBe('openid email profile offline_access workplaceFqdn');
  });
  it('a site that says nothing of its sign-in page: found where its own sign-in leads, for the sites we know only', async () => {
    const w = world({ config: {} }), s = w.app();
    await s.start();
    expect([s.state(), await s.token()]).toEqual(['unsupported', null]);
  });
  it('without Visio, nothing is asked to anybody', async () => {
    const w = world({ site: null }), s = w.app();
    await s.start();
    expect([s.state(), await s.token(), w.calls]).toEqual(['unknown', null, []]);
  });
});

describe('in the window', () => {
  it('the user signs in, and the page sends them back to the app', async () => {
    const w = world(), s = w.app();
    w.page.knows = false;
    const p = (await s.passage())!;
    expect(p.host).toBe('sso.example.org');
    const back = w.goThrough(p.url, true)!;
    expect(isReturn(back)).toBe(true);
    expect(await p.finish(back)).toBe(true);
    expect([s.state(), await s.token()]).toEqual(['signed-in', 'access-1']);
  });
  it('an answer to another request is refused, and one that brings no code', async () => {
    const w = world(), s = w.app();
    const [mine, other] = [(await s.passage())!, (await s.passage())!];
    expect(await mine.finish(w.goThrough(other.url)!)).toBe(false);
    expect(await mine.finish(`${RETURN}?error=access_denied&state=${new URL(mine.url).searchParams.get('state')}`)).toBe(false);
    expect(await mine.finish('https://sso.example.org/?code=x')).toBe(false);
    expect(await s.token()).toBeNull();
  });
  it.each(['twakevisio://callback.evil', 'twakevisio://room/abc', 'https://twakevisio://callback', ''])('not for the app: « %s »', u => expect(isReturn(u)).toBe(false));
});

describe('the token', () => {
  it('is kept while it lasts, then renewed before its end', async () => {
    const w = world(), s = w.app();
    await s.start();
    w.later(9.9 * HOUR);
    expect(await s.token()).toBe('access-1');
    w.later(0.02 * HOUR); // less than 5 minutes left
    expect(await s.token()).toBe('access-2');
    expect(w.vault.kept?.refreshToken).toBe('renew-2');
  });
  it('is renewed once for all the requests of a page', async () => {
    const w = world(), s = w.app();
    await s.start();
    w.later(11 * HOUR);
    expect(await Promise.all([s.token(), s.token(), s.token()])).toEqual(['access-2', 'access-2', 'access-2']);
  });
  it('is found again at the next start, without the page', async () => {
    const w = world();
    await w.app().start();
    w.page.knows = false;
    const s = w.app();
    await s.start();
    expect([s.state(), await s.token()]).toEqual(['signed-in', 'access-2']);
  });
  it('a server that does not give a new refresh token: the one it knows is used again', async () => {
    const w = world(), s = w.app();
    w.page.rotates = false;
    await s.start();
    for (const n of [2, 3]) { w.later(10 * HOUR); expect(await s.token()).toBe(`access-${n}`); }
    expect(w.vault.kept?.refreshToken).toBe('renew-1');
  });
  it('refused by a server before its end: another one is asked, unless it was too recent for that', async () => {
    const w = world(), s = w.app();
    await s.start();
    expect(await s.another('access-0')).toBe('access-1'); // it has already been replaced
    expect(await s.another('access-1', HOUR)).toBeNull();
    expect(await s.token()).toBe('access-1');
    expect(await s.another('access-1')).toBe('access-2');
    w.later(HOUR);
    expect(await s.another('access-2', HOUR)).toBe('access-3');
  });
});

describe('what goes wrong', () => {
  it('no network: the token serves until its end, the user stays signed in, the server is not asked all the time', async () => {
    const w = world(), s = w.app();
    await s.start();
    w.page.up = false;
    w.later(9.95 * HOUR);
    expect(await s.token()).toBe('access-1');
    w.later(HOUR);
    const before = w.calls.length;
    expect(await s.token()).toBeNull();
    expect(await s.token()).toBeNull();
    expect(w.calls.length - before).toBe(1);
    expect([s.state(), w.vault.kept?.refreshToken]).toEqual(['signed-in', 'renew-1']);
    w.page.up = true;
    w.later(10_000);
    expect(await s.token()).toBe('access-2');
  });
  it('the sign-in page never answers: the windows, which wait for the sign-in, open all the same', async () => {
    const limit = AbortSignal.timeout.bind(AbortSignal), short = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => limit(5));
    const w = world(), s = w.app();
    w.page.silent = true;
    void s.start();
    expect([await s.token(), s.state()]).toEqual([null, 'signed-out']);
    w.page.silent = false;
    expect([await s.silently(), await s.token()]).toEqual([true, 'access-1']);
    short.mockRestore();
  }, 1000);
  it.each([500, 503, 429])('the server answers %i: the same as no network', async status => {
    const w = world(), s = w.app();
    await s.start();
    w.later(11 * HOUR);
    w.page.status = status;
    expect([await s.token(), s.state()]).toEqual([null, 'signed-in']);
    expect(w.vault.kept).not.toBeNull();
  });
  it('the sign-in was revoked: signed out, unless the page still knows the user', async () => {
    const w = world(), s = w.app();
    await s.start();
    w.alive.clear();
    w.later(11 * HOUR);
    expect([await s.token(), s.state()]).toEqual(['access-2', 'signed-in']);
    w.alive.clear();
    w.page.knows = false;
    w.later(11 * HOUR);
    expect([await s.token(), s.state(), w.vault.kept]).toEqual([null, 'signed-out', null]);
  });
  it('the site does not take the tokens: nothing is kept, its own page signs in', async () => {
    const w = world(), s = w.app();
    w.meet.takes = false;
    await s.start();
    expect([s.state(), await s.token(), w.vault.kept, w.revoked]).toEqual(['unsupported', null, null, ['renew-1']]);
    w.page.knows = false; // the user has signed out of the page since
    await s.start();
    expect(s.state()).toBe('signed-out');
  });
  it('no vault: signed in until the app quits', async () => {
    const w = world(), s = w.app();
    w.vault.fails = true;
    await s.start();
    w.later(11 * HOUR);
    expect([s.state(), await s.token(), w.vault.kept]).toEqual(['signed-in', 'access-2', null]);
  });
  it('the space shows another site: its sign-in is not used there', async () => {
    const w = world();
    await w.app().start();
    w.vault.kept = { ...w.vault.kept!, site: 'https://former.example.org' };
    w.page.knows = false;
    const s = w.app();
    await s.start();
    expect([s.state(), await s.token()]).toEqual(['signed-out', null]);
  });
  it('the space moves to another site while the app runs: the token does not follow, the sign-in is given up', async () => {
    const w = world(), s = w.app();
    await s.start();
    w.moveTo('https://other.example.org');
    expect(await s.token()).toBeNull();
    await s.start();
    expect([await s.token(), w.vault.kept, w.revoked]).toEqual([null, null, ['renew-1']]);
    w.moveTo(SITE);
    await s.start();
    expect([s.state(), await s.token()]).toEqual(['signed-in', 'access-2']); // it has moved, the user has not left
  });
  it('a window opened at the start waits for the vault: it is not taken for signed out', async () => {
    const w = world();
    await w.app().start();
    const s = w.app();
    void s.start();
    expect(await s.token()).toBe('access-2');
  });
});

it.each([['', false], [', even when nothing has used it since the start', true]])('signing out revokes the sign-in and empties the vault%s', async (_, restarted) => {
  const w = world();
  let s = w.app();
  await s.start();
  if (restarted) { s = w.app(); await s.start(); }
  const end = s.forget();
  await Promise.resolve();
  expect(w.vault.kept).toBeNull();
  await end;
  expect([s.state(), await s.token(), w.revoked]).toEqual(['signed-out', null, ['renew-1']]);
});

describe('signing out while the server is answering: what it gives then is revoked too, and nothing is kept', () => {
  it('a renewal', async () => {
    const w = world(), s = w.app();
    await s.start();
    w.later(11 * HOUR);
    const renewal = s.token();
    await s.forget();
    expect([await renewal, s.state(), w.vault.kept, [...w.alive]]).toEqual([null, 'signed-out', null, []]);
  });
  it('a silent sign-in', async () => {
    const w = world(), s = w.app();
    const signingIn = s.start();
    await vi.waitFor(() => expect(w.alive.size).toBe(1));
    await s.forget();
    await signingIn;
    expect([s.state(), await s.token(), w.vault.kept, [...w.alive]]).toEqual(['signed-out', null, null, []]);
  });
  it('not the server yet, but the vault', async () => {
    const w = world();
    await w.app().start();
    const s = w.app(), starting = s.start();
    await s.forget();
    await starting;
    expect([s.state(), await s.token(), w.vault.kept]).toEqual(['signed-out', null, null]);
  });
  it('the sign-in page, that the user had left open', async () => {
    const w = world(), s = w.app();
    w.page.knows = false;
    await s.start();
    const p = (await s.passage())!;
    expect(p.over.aborted).toBe(false);
    await s.forget();
    expect(p.over.aborted).toBe(true); // its window closes
    expect([await p.finish(w.goThrough(p.url, true)!), s.state(), w.vault.kept, [...w.alive]]).toEqual([false, 'signed-out', null, []]);
  });
});

it('no token, code or secret is ever logged', async () => {
  const w = world(), s = w.app();
  await s.start();
  w.later(11 * HOUR);
  await s.token();
  const p = (await s.passage())!;
  await p.finish(w.goThrough(p.url)!);
  await p.finish(w.goThrough(p.url)!.replace('state=', 'state=x'));
  await s.forget();
  expect(w.logs.length).toBeGreaterThan(2);
  expect(w.logs.join('\n')).not.toMatch(/access-|renew-|code-|verifier|challenge/);
});
