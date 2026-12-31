// Visio in Twake Desktop NG (ADR 039). The Visio application of a Twake space shows, in a frame, the Meet site of the
// organisation. One of these per account gives its window what a browser cannot: the user is signed in to the site
// without being asked, the links of meetings open in it, the keyboard reaches its microphone from any application, and
// the next meetings of the calendar are announced. Screen and devices: media.ts.
import type { SpaceHosts } from '../apps/hosts';
import type { VisioView } from '../shared/ipc';
import { Agenda, reminderText, whenShown } from './agenda';
import { calendarOf, fetchMeetings } from './calendar';
import type { Meeting } from './calendar';
import { TOGGLE_MIC } from './mic';
import type { Mic, MicKeys } from './mic';
import { Signin } from './signin';
import type { Passage, SigninDeps, Vault } from './signin';
import { meetingOf, meetingUrl, serverOf } from './site';

/** How often the space is asked which site it shows; sooner when it did not answer. */
const FOLLOW_MS = 60 * 60_000, RETRY_MS = 60_000;
/** The calendar is read all day long: when it refuses the tokens, it does not have a new one each time. */
const CALENDAR_TOKEN_MS = 30 * 60_000;
/** How long the page is given to say whether the user is in a meeting. */
const ANSWER_MS = 2000;

export interface VisioDeps {
  space: () => SpaceHosts | null;
  /** Origin of the Meet site that the space shows, as far as is known; null without Visio. */
  site: () => string | null;
  /** Asks the space again; false: it does not answer. */
  askSpace: () => Promise<boolean>;
  /** Cookies of the account's windows. */
  cookies: Pick<Electron.Cookies, 'get' | 'remove'>;
  fetch: typeof fetch;
  redirect: SigninDeps['redirect'];
  vault: Vault;
  /** Shows the sign-in page; true once the user is signed in. */
  showPassage: (p: Passage) => Promise<boolean>;
  /** The window of the application: opened at an address (or brought to the front), and its page when it is open. */
  open: (url?: string) => void;
  page: () => Electron.WebContents | null;
  /** The user is in a meeting and wants another one. */
  askToLeave: () => Promise<boolean>;
  /** Any other address: the browser. */
  openUrl: (url: string) => void;
  /** Minutes before a meeting; null: no reminder. */
  lead: () => number | null;
  remind: (text: { title: string; body: string }, join: () => void) => void;
  /** The shortcut of the microphone, the same for all the accounts. */
  micKeys: MicKeys;
  /** The keyboard was used for the microphone. */
  micChanged: (mic: Mic) => void;
  /** What the views show of Visio has changed. */
  changed: () => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

/** A request of a page, with the origin of that page as Electron gives it. */
type PageRequest = Pick<GlobalRequest, 'url' | 'headers'> & { initiatorOrigin?: string };

export class Visio {
  readonly signin: Signin;
  readonly agenda: Agenda;
  /** What the shortcut does in the meeting of this account. */
  private readonly press = () => void this.toggleMic();
  private running = false;
  private next: NodeJS.Timeout | undefined;
  /** The site's own sessions are being removed (`oneIdentity`). */
  private cleaned: Promise<void> = Promise.resolve();
  private showing: Promise<boolean> | null = null;

  constructor(private readonly d: VisioDeps) {
    this.signin = new Signin({ site: d.site, fetch: d.fetch, redirect: d.redirect, vault: d.vault, now: d.now, log: d.log, changed: () => this.signinChanged() });
    this.agenda = new Agenda({ read: known => this.meetings(known), lead: d.lead, remind: m => this.remind(m), changed: d.changed, log: d.log, now: d.now });
  }

  private now() { return (this.d.now ?? Date.now)(); }
  private site() { return this.d.site(); }

  // ------------------------------------------------------------ life
  start() {
    if (this.running) return;
    this.running = true;
    // The sign-in first: the windows wait for it, and the space may be slow to answer.
    void this.signin.start().then(() => this.follow());
  }

  stop() {
    this.running = false;
    clearTimeout(this.next);
    this.agenda.stop();
    this.d.micKeys.during(this.press, false);
  }

  /** The space may have got Visio, lost it, or moved to another site. */
  private async follow(): Promise<void> {
    if (!this.running) return;
    const answered = await this.d.askSpace().catch(() => false);
    await this.signin.start();
    if (!this.running) return;
    if (this.site()) {
      this.agenda.start();
      if (!this.d.micKeys.current()) this.d.micKeys.apply();
    } else this.agenda.stop();
    this.next = setTimeout(() => void this.follow(), answered ? FOLLOW_MS : RETRY_MS);
    this.next.unref();
  }

  /** The account leaves this computer. */
  forget(): Promise<void> { this.stop(); return this.signin.forget(); }

  // ------------------------------------------------------------ the requests of the windows
  /** Of the pages of the site itself: another page (a message shown in Mail, a frame) must not act as the user there. */
  private ours(req: PageRequest, ...paths: string[]): string | null {
    const site = this.site();
    return site && req.initiatorOrigin === site && paths.some(p => req.url.startsWith(`${site}${p}`)) ? site : null;
  }

  /** The site sends its user to the sign-in page: they come back signed in, without a session of the site. Null: not
   *  that request, or a site that signs in by itself. */
  async answer(req: PageRequest): Promise<Response | null> {
    const site = this.ours(req, '/api/v1.0/authenticate/');
    if (!site) return null;
    const q = new URL(req.url).searchParams;
    const done = await this.signIn(q.get('silent') !== 'true');
    if (!done && ['unknown', 'unsupported'].includes(this.signin.state())) return null;
    const back = q.get('returnTo') ?? '';
    return new Response(null, { status: 302, headers: { location: back.startsWith(`${site}/`) ? back : `${site}/` } });
  }

  /** Sends a request of a page (`through`), with the token of the user when it is for the site. Refused before its end:
   *  once more with another. Refused again: the site takes none, the user will have to sign in. */
  async send(req: GlobalRequest & PageRequest, through: (req: GlobalRequest, token: string | null) => Promise<GlobalResponse>): Promise<GlobalResponse> {
    const token = await this.authorize(req);
    const again = token && req.body ? req.clone() : null; // a body is read only once
    const answer = await through(req, token);
    const other = token && answer.status === 401 ? await this.signin.another(token) : null;
    if (!other) { void again?.body?.cancel(); return answer; }
    const second = await through(again ?? req, other);
    if (second.status === 401) await this.signin.drop();
    return second;
  }

  /** The token of a request to the site; null for the others, and for those that already have one (LiveKit). */
  async authorize(req: PageRequest): Promise<string | null> {
    if (!this.ours(req, '/api/', '/media/') || req.headers.has('authorization')) return null;
    const token = await this.signin.token();
    await this.cleaned;
    return token;
  }

  // ------------------------------------------------------------ signing in
  /** `shown`: the sign-in page may be shown to the user, once at a time. */
  async signIn(shown: boolean): Promise<boolean> {
    if (await this.signin.token() || await this.signin.silently()) return true;
    if (!shown) return false;
    return this.showing ??= this.signin.passage().then(p => !!p && this.d.showPassage(p)).finally(() => { this.showing = null; });
  }

  /** Asked by the user in our views: the page of the site, if it is open, has to know. */
  async signInFromViews(): Promise<void> {
    if (this.signin.state() === 'unsupported') { this.d.open(); return; }
    if (await this.signIn(true) && this.meeting() === null) this.d.page()?.reload();
  }

  private signinChanged() {
    if (this.signin.state() === 'signed-in') this.cleaned = this.oneIdentity();
    void this.agenda.reset();
    this.d.changed();
  }

  /** A session of the site, from its own sign-in, would win over the token. The cookies of the sign-in page stay: they
   *  are the organisation's. */
  private async oneIdentity(): Promise<void> {
    const site = this.site();
    if (!site) return;
    const host = new URL(site).hostname;
    const cookies = await this.d.cookies.get({ url: `${site}/api/` }).catch(() => []);
    await Promise.all(cookies.filter(c => c.domain?.replace(/^\./, '') === host).map(c => this.d.cookies.remove(`${site}${c.path ?? '/'}`, c.name).catch(() => {})));
  }

  // ------------------------------------------------------------ meetings
  private async meetings(known: Meeting[]): Promise<Meeting[] | null> {
    const site = this.site(), calendar = site && calendarOf(site);
    if (!calendar || this.signin.state() !== 'signed-in') return null;
    const ask = async (p: string, init: RequestInit = {}): Promise<Response> => {
      const go = (token: string) => this.d.fetch(`${calendar}${p}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      const token = await this.signin.token();
      if (!token) throw new Error('no token');
      const r = await go(token), other = r.status === 401 ? await this.signin.another(token, CALENDAR_TOKEN_MS) : null;
      return other ? go(other) : r;
    };
    return fetchMeetings(ask, this.now(), known);
  }

  private remind(m: Meeting) {
    const code = meetingOf(this.site(), m.url);
    if (code && code === this.meeting()) return; // already there
    this.d.log('visio-reminder');
    this.d.remind(reminderText(m, this.now(), serverOf(this.site(), m.url)), () => this.join(m.url));
  }

  /** A link was clicked: true when it is a meeting of the site, which opens in the window. */
  openLink(url: string): boolean {
    const code = meetingOf(this.site(), url);
    if (!code) return false;
    void this.enter(code);
    return true;
  }

  /** A meeting of the calendar: ours, or the one of another service. */
  join(url: string) { if (!this.openLink(url)) this.d.openUrl(url); }

  private async enter(code: string): Promise<void> {
    const space = this.d.space(), now = this.meeting();
    if (!space) return;
    if (now !== null && now !== code && await this.inCall() && !await this.d.askToLeave()) return;
    this.d.log('visio-open-meeting', { already: now === code });
    this.d.open(now === code ? undefined : meetingUrl(space, code));
  }

  // ------------------------------------------------------------ the window
  /** The window of the application was opened. */
  opened(page: Electron.WebContents) {
    const look = () => this.d.micKeys.during(this.press, this.meeting() !== null);
    page.on('did-frame-navigate', look);
    page.on('did-navigate-in-page', look);
    page.once('destroyed', () => this.d.micKeys.during(this.press, false));
    // The user may have signed in to the space since the last time the page was asked.
    if (this.signin.state() === 'signed-out') void this.signin.silently();
  }

  /** The site, in the window of the application. */
  private frame(): Electron.WebFrameMain | null {
    const site = this.site(), page = this.d.page();
    if (!site || !page || page.isDestroyed()) return null;
    return page.mainFrame.framesInSubtree.find(f => { try { return f.url.startsWith(`${site}/`); } catch { return false; } }) ?? null;
  }

  /** The meeting that the window shows: the user is in it, or about to enter it. */
  meeting(): string | null { const f = this.frame(); return f && meetingOf(this.site(), f.url); }

  /** A page that does not answer at once is taken for a meeting: it can be busy for long while it starts the sound. */
  private async inCall(): Promise<boolean> {
    const answer = this.frame()?.executeJavaScript('!!document.querySelector(\'[data-attr="controls-leave"]\')').then(Boolean, () => false) ?? false;
    let late: NodeJS.Timeout | undefined;
    const busy = new Promise<true>(r => { late = setTimeout(() => r(true), ANSWER_MS); });
    return Promise.race([answer, busy]).finally(() => clearTimeout(late));
  }

  async toggleMic(): Promise<Mic> {
    const mic = (await this.frame()?.executeJavaScript(TOGGLE_MIC).catch(() => null) ?? null) as Mic;
    this.d.log('visio-mic', { mic });
    this.d.micChanged(mic);
    return mic;
  }

  // ------------------------------------------------------------ the views
  /** What the panel, the menu and the preferences show; undefined without Visio. */
  view(): VisioView | undefined {
    if (!this.site()) return undefined;
    return {
      signin: this.signin.state(), mic: this.d.micKeys.view(),
      meetings: this.agenda.list()?.map(m => ({ id: m.id, title: m.title, start: m.start, hours: whenShown(m, this.now()), url: m.url, server: serverOf(this.site(), m.url) })) ?? null,
    };
  }
}
