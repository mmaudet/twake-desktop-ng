// Signing in to Visio (ADR 039). The token of the device (ADR 015) opens the Twake space, not the Meet site it shows nor
// the calendar of the organisation: these take the tokens of its sign-in page (OpenID Connect, public client, PKCE). The
// user has already been there to open their space: the page usually knows them, and gives a token without showing
// anything. What renews it is kept in the vault, as the token of the device is; the token itself only in memory. None of
// them is ever logged, or given to a page.
import crypto from 'node:crypto';
import { makePkce } from '../main/oauth';
import { originOf } from './site';

type Fetch = typeof fetch;

/** Where the sign-in page sends the user back. Nothing opens at this address: the app stops there. It is the one that
 *  the sites know, with the client below: those of Twake Visio, the application for phones. */
export const RETURN_URL = 'twakevisio://callback';
/** Name of that client on the sites that do not say it themselves (`oidc` in their configuration). */
const CLIENTS: Record<string, string> = { 'meet.linagora.com': 'twake-visio', 'visio.twake.app': 'twake-visio' };
/** `offline_access`: a token that outlives the session of the sign-in page. */
const SCOPE = 'openid email profile offline_access';
/** Asked where it exists: the calendar needs it to know the user. */
const WORKPLACE_SCOPE = 'workplaceFqdn';
/** A token is renewed this long before its end: a meeting entered with an old one is entered as a guest. */
const AHEAD_MS = 5 * 60_000;
/** After a failure, how long before the server is asked again. */
const RETRY_MS = 10_000;
const TIMEOUT_MS = 15_000;

/** What the vault keeps. */
export interface KeptSignin { site: string; refreshToken: string }
export interface Vault { load(): Promise<KeptSignin | null>; save(k: KeptSignin): Promise<void>; clear(): Promise<void> }

/** `unsupported`: the site does not say how to sign in; its own page still does it, in the window. */
export type SigninState = 'unknown' | 'signed-out' | 'signed-in' | 'unsupported';

export interface SigninDeps {
  /** Origin of the Meet site of the account, null without Visio. */
  site: () => string | null;
  fetch: Fetch;
  /** Where a page sends a request made with the session of the windows of the account; null: it wants to be seen. */
  redirect: (url: string, signal: AbortSignal) => Promise<string | null>;
  vault: Vault;
  changed: () => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

interface Provider { site: string; clientId: string; authorize: string; token: string; revoke?: string; scope: string }

/** One passage by the sign-in page: its address, then what it answers. `over`: the user has signed out, nobody waits for it
 *  any more. */
export interface Passage { url: string; host: string; over: AbortSignal; finish: (target: string) => Promise<boolean> }

export class Signin {
  private st: SigninState = 'unknown';
  private kept: KeptSignin | null = null;
  private access: { token: string; site: string; since: number; until: number } | null = null;
  private starting: Promise<void> | null = null;
  private renewing: Promise<string | null> | null = null;
  private asking: Promise<boolean> | null = null;
  private retryAt = 0;
  private known: Provider | null = null;
  /** Ends when the user signs out: what was begun before is not for them any more, and nothing begins until another site. */
  private here = new AbortController();

  constructor(private readonly d: SigninDeps) {}

  state(): SigninState { return this.st; }

  private set(st: SigninState) {
    if (st === this.st) return;
    this.st = st;
    this.d.log('visio-signin', { state: st });
    this.d.changed();
  }

  /** At the start, and whenever the site may be another one: the sign-in kept in the vault, else a silent one. */
  start(): Promise<void> { return this.starting ??= this.begin().finally(() => { this.starting = null; }); }

  private async begin(): Promise<void> {
    const site = this.d.site();
    if (this.kept && this.kept.site !== site) { await this.forget(); this.here = new AbortController(); }
    if (!site || this.kept) return;
    const { signal } = this.here, kept = await this.d.vault.load().catch(() => null);
    if (signal.aborted) return;
    if (kept?.site === site) { this.kept = kept; this.set('signed-in'); } else await this.silently();
  }

  /** The token for the site and the calendar, renewed when it has to be; null: signed out, or the server does not answer. */
  token(): Promise<string | null> {
    if (this.starting) return this.starting.then(() => this.token());
    const token = this.valid(), now = this.now();
    if (token && this.access!.until - now > AHEAD_MS) return Promise.resolve(token);
    if (this.kept?.site !== this.d.site() || now < this.retryAt) return Promise.resolve(token);
    return this.renewing ??= this.renew().finally(() => { this.renewing = null; });
  }

  /** A server has refused this token, before its end: another one. Null: there is none, or this one was given less than
   *  `age` ms ago. */
  another(token: string, age = 0): Promise<string | null> {
    if (this.access?.token === token) {
      if (this.now() - this.access.since < age) return Promise.resolve(null);
      this.access = null;
    }
    return this.token();
  }

  private now() { return (this.d.now ?? Date.now)(); }
  private valid() { const a = this.access; return a && a.site === this.d.site() && a.until > this.now() ? a.token : null; }

  private async renew(): Promise<string | null> {
    const kept = this.kept!;
    const p = await this.provider();
    const r = p && p.site === kept.site ? await this.ask(p, { grant_type: 'refresh_token', refresh_token: kept.refreshToken }) : 'unreachable';
    if (this.kept !== kept) { // signed out, or in again, meanwhile
      if (typeof r === 'object') await this.revoke(p!, r.refresh_token);
      return this.valid();
    }
    if (r === 'unreachable') { this.retryAt = this.now() + RETRY_MS; return this.valid(); }
    if (r === 'refused') {
      // Revoked, or too old: the sign-in page may still know the user.
      await this.drop();
      return await this.silently() ? this.valid() : null;
    }
    await this.take(p!, r, kept.refreshToken);
    return this.valid();
  }

  /** Signs in without showing anything. False: the page wants to see the user. */
  silently(): Promise<boolean> { return this.asking ??= this.askQuietly().finally(() => { this.asking = null; }); }

  private async askQuietly(): Promise<boolean> {
    const passage = await this.passage({ prompt: 'none' });
    if (!passage) return false;
    let at: string | null = passage.url;
    for (let hop = 0; hop < 5 && at?.startsWith('https:'); hop++) at = await this.d.redirect(at, AbortSignal.timeout(TIMEOUT_MS)).catch(() => null);
    return at ? passage.finish(at) : this.failed('no answer');
  }

  private failed(reason: string, st: SigninState = 'signed-out'): false {
    this.d.log('visio-signin-refused', { reason });
    if (!this.kept) this.set(st);
    return false;
  }

  /** Prepares a passage by the sign-in page; null when the site does not say where it is, or does not answer, and once the
   *  user has signed out: the page of their window, still there for a moment, would sign them in again. */
  async passage(extra: Record<string, string> = {}): Promise<Passage | null> {
    const { signal } = this.here, p = await this.provider();
    if (!p || signal.aborted) return null;
    const { verifier, challenge } = makePkce();
    const state = crypto.randomBytes(16).toString('base64url');
    const u = new URL(p.authorize);
    for (const [k, v] of Object.entries({
      response_type: 'code', client_id: p.clientId, redirect_uri: RETURN_URL, scope: p.scope, state, nonce: crypto.randomBytes(16).toString('base64url'),
      code_challenge: challenge, code_challenge_method: 'S256', ...extra,
    })) u.searchParams.set(k, v);
    const finish = async (target: string) => {
      if (!isReturn(target)) return false;
      const q = new URLSearchParams(target.slice(target.indexOf('?') + 1).split('#')[0]);
      const code = q.get('code');
      if (q.get('state') !== state || !code) return this.failed(q.get('state') !== state ? 'state' : q.get('error') ?? 'no code');
      const r = await this.ask(p, { grant_type: 'authorization_code', code, redirect_uri: RETURN_URL, code_verifier: verifier });
      if (typeof r === 'string') return this.failed(r);
      const accepted = await this.accepts(p.site, r.access_token);
      if (!accepted || signal.aborted) {
        await this.revoke(p, r.refresh_token);
        return accepted ? false : this.failed('site', 'unsupported');
      }
      await this.take(p, r);
      this.set('signed-in');
      return true;
    };
    return { url: u.toString(), host: u.host, over: signal, finish };
  }

  /** Signs out: the vault is emptied at once, then the token is revoked, and those that the server was about to give. */
  async forget(): Promise<void> {
    const { kept, known, renewing, asking } = this, provider = kept && (known?.site === kept.site ? known : this.provider());
    this.here.abort();
    await this.drop();
    const p = await provider;
    if (kept && p?.site === kept.site) await this.revoke(p, kept.refreshToken);
    await Promise.allSettled([renewing, asking]);
  }

  private async revoke(p: Provider, token: string | undefined): Promise<void> {
    if (!p.revoke || !token) return;
    const r = await this.post(p.revoke, { client_id: p.clientId, token, token_type_hint: 'refresh_token' }).catch(() => null);
    this.d.log('visio-signout', { revoked: !!r?.ok });
  }

  /** Forgets the user, without a word to the server. */
  async drop(): Promise<void> {
    this.kept = null; this.access = null; this.retryAt = 0;
    await this.d.vault.clear().catch(() => {});
    this.set('signed-out');
  }

  private async take(p: Provider, r: TokenAnswer, before?: string) {
    this.access = { token: r.access_token, site: p.site, since: this.now(), until: this.now() + (r.expires_in ?? 0) * 1000 };
    this.retryAt = 0;
    const refreshToken = r.refresh_token ?? before;
    if (!refreshToken) return; // until the end of this token
    if (this.kept?.refreshToken === refreshToken && this.kept.site === p.site) return;
    this.kept = { site: p.site, refreshToken };
    // Without a vault, the user stays signed in until the app quits.
    await this.d.vault.save(this.kept).catch(e => this.d.log('visio-vault', { error: String(e) }));
  }

  // ------------------------------------------------------------ the server
  /** Does the site know the user by this token? Not all of them take one; it does until it says otherwise. */
  private async accepts(site: string, token: string): Promise<boolean> {
    const r = await this.d.fetch(`${site}/api/v1.0/users/me/`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => null);
    return r?.status !== 401 && r?.status !== 403;
  }

  private post(url: string, body: Record<string, string>) {
    return this.d.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(TIMEOUT_MS) });
  }

  private async ask(p: Provider, body: Record<string, string>): Promise<TokenAnswer | 'refused' | 'unreachable'> {
    const r = await this.post(p.token, { client_id: p.clientId, ...body }).catch(() => null);
    if (!r || r.status >= 500 || r.status === 429) return 'unreachable';
    if (!r.ok) return 'refused';
    const answer = await r.json().catch(() => null) as TokenAnswer | null;
    return answer?.access_token ? answer : 'unreachable';
  }

  /** How to sign in to the site. Its configuration will say it (`oidc`); until it does, its sign-in page is where
   *  `authenticate/` leads. */
  private async provider(): Promise<Provider | null> {
    const site = this.d.site();
    if (!site) return null;
    if (this.known?.site === site) return this.known;
    const get = async (url: string) => { const r = await this.d.fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.json() as Record<string, unknown>; };
    try {
      const said = (await get(`${site}/api/v1.0/config/`)).oidc as { issuer?: string; mobile_client_id?: string } | undefined;
      const clientId = said?.mobile_client_id ?? CLIENTS[new URL(site).hostname];
      const issuer = said?.issuer ?? (clientId ? originOf(await this.d.redirect(`${site}/api/v1.0/authenticate/`, AbortSignal.timeout(TIMEOUT_MS))) : null);
      if (!clientId || !issuer) { this.set('unsupported'); return null; }
      const about = await get(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
      const { authorization_endpoint: authorize, token_endpoint: token, revocation_endpoint: revoke } = about as Record<string, string | undefined>;
      if (!isHttps(authorize) || !isHttps(token)) { this.set('unsupported'); return null; }
      const scopes = Array.isArray(about.scopes_supported) ? about.scopes_supported as string[] : [];
      this.known = { site, clientId, authorize, token, revoke: isHttps(revoke) ? revoke : undefined, scope: scopes.includes(WORKPLACE_SCOPE) ? `${SCOPE} ${WORKPLACE_SCOPE}` : SCOPE };
      return this.known;
    } catch (e) { this.d.log('visio-signin-unreachable', { error: String(e) }); return null; }
  }
}

interface TokenAnswer { access_token: string; refresh_token?: string; expires_in?: number }

/** The sign-in page has finished: this address is for the app. */
export const isReturn = (url: string) => url === RETURN_URL || url.startsWith(`${RETURN_URL}?`);
const isHttps = (u: string | undefined): u is string => originOf(u)?.startsWith('https:') === true;
