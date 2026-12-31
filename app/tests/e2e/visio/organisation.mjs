// An organisation that has Visio, simulated (ADR 039): a Twake space whose Visio application shows a Meet site in a frame,
// the sign-in page of the organisation (OpenID Connect) and its calendar server. One https server on this computer tells
// them apart by their names. Each one does what the real ones were seen to do, and no more; `seen` keeps what they were
// asked, for the tests.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const DOMAIN = 'visio-e2e.localtest.me'; // any name under localtest.me is this computer
export const MEETING = 'abc-defg-hij', OTHER_MEETING = 'klm-nopq-rst';

function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visio-e2e-'));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=visio-e2e', '-addext', `subjectAltName=DNS:*.${DOMAIN}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const read = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true, force: true });
  return read;
}

/** The Visio application of a space (cozy-lasuite-visio): a frame, whose address is chosen once, from its own route. */
const wrapper = meet => `<!doctype html><meta charset="utf-8"><title>Visio</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0}</style>
<div role="application" data-cozy="{}"></div>
<script>
  const f = document.createElement('iframe');
  f.id = 'embeddedApp'; f.allow = 'microphone; camera; display-capture; clipboard-read; clipboard-write';
  f.src = ${JSON.stringify(meet)} + location.hash.replace(/^#\\/bridge/, '').replace(/^#?\\/?/, '/');
  document.body.append(f);
</script>`;

/** The Meet site: asks who the user is, sends them to the sign-in page when it does not know, and has the controls of a
 *  meeting. Its microphone button is found by its shortcut, its keys are those of the real one. */
const meetPage = `<!doctype html><meta charset="utf-8"><title>Meet</title><body style="font:16px sans-serif;padding:16px">
<p id="who">…</p><button id="signin" hidden>Se connecter</button><a id="out" href="https://example.org/aide" target="_blank">Aide</a>
<p id="room"></p><div id="controls" hidden>
<button id="mic" aria-pressed="false" aria-label="Couper le micro (Ctrl+d)">micro</button>
<button id="share" data-attr="controls-screenshare-start">Partager l'écran</button><button data-attr="controls-leave">Quitter</button></div>
<video id="shared" data-lk-source="screen_share" autoplay muted style="max-width:600px;display:block"></video><p id="said"></p>
<script>
  const el = id => document.getElementById(id), here = encodeURIComponent(location.href);
  const signin = silent => { location.href = '/api/v1.0/authenticate/?silent=' + silent + '&returnTo=' + here; };
  el('signin').onclick = () => signin(false);
  fetch('/api/v1.0/users/me/').then(async r => {
    if (r.ok) { el('who').textContent = (await r.json()).full_name; return; }
    const last = Number(localStorage.getItem('silent-login-retry') || 0);
    if (Date.now() - last > 30000) { localStorage.setItem('silent-login-retry', Date.now()); signin(true); return; }
    el('who').textContent = 'Invité'; el('signin').hidden = false;
  });
  const code = location.pathname.slice(1);
  if (/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(code)) { el('room').textContent = 'Réunion ' + code; el('controls').hidden = false; }
  const mic = el('mic'), toggle = () => mic.setAttribute('aria-pressed', String(mic.getAttribute('aria-pressed') !== 'true'));
  mic.onclick = toggle;
  window.addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'd' && !el('controls').hidden) { e.preventDefault(); toggle(); } });
  el('share').onclick = async () => {
    try { el('shared').srcObject = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true, selfBrowserSurface: 'include' }); el('said').textContent = 'partagé'; }
    catch (e) { el('said').textContent = 'refusé : ' + e.name; }
  };
</script>`;

const loginPage = q => `<!doctype html><meta charset="utf-8"><title>Organisation</title><body style="font:16px sans-serif;padding:24px"><h1>Connexion</h1>
<form method="post" action="/authorize?${q.replace(/"/g, '&quot;')}"><p><input id="user" name="user" value="alice"></p><p><input id="password" name="password" type="password"></p><button id="go">Se connecter</button></form>`;

const stamp = ms => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');
const event = e => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${e.id}\r\nSUMMARY:${e.title}\r\nDTSTART:${stamp(e.start)}\r\nDTEND:${stamp(e.start + 30 * 60_000)}\r\nX-OPENPAAS-VIDEOCONFERENCE:${e.url}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

export async function organisation() {
  const seen = { refreshed: 0, revoked: [], silent: 0, foreign: [], signedRequests: 0 };
  /** Codes and tokens given, and the meetings of the calendar: `events`, that the tests fill. */
  const codes = new Map(), access = new Set(), refresh = new Set(), events = [];
  const server = https.createServer(certificate());
  await new Promise(r => { server.listen(0, '127.0.0.1', r); });
  const { port } = server.address(), at = name => `https://${name}.${DOMAIN}:${port}`;
  const space = at('alice'), meet = at('meet'), sso = at('sso');
  const give = () => {
    const [a, r] = [crypto.randomBytes(24).toString('base64url'), crypto.randomBytes(24).toString('base64url')];
    access.add(a); refresh.add(r);
    return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: 3600 };
  };

  const sites = {
    alice: ({ url, json }) => {
      if (url.pathname === '/apps/') return json(200, { data: ['visio', 'drive'].map(slug => ({ attributes: { slug, name: slug === 'visio' ? 'Twake Visio' : 'Twake Drive', state: 'ready' }, links: {} })) });
      if (url.pathname === '/settings/flags') return json(200, { data: { attributes: { 'visio.embedded-app-url': `${meet}/` } } });
      return json(404, {});
    },
    'alice-visio': ({ html }) => html(wrapper(meet)),
    'alice-drive': ({ html }) => html(`<!doctype html><title>Drive</title><div role="application" data-cozy="{}"></div><a id="invitation" href="${meet}/${MEETING}" target="_blank">la réunion</a>`),
    meet: ({ req, url, json, html, redirect }) => {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (url.pathname === '/api/v1.0/config/') return json(200, { oidc: { issuer: sso, mobile_client_id: 'twake-visio' } });
      if (url.pathname === '/api/v1.0/users/me/') {
        if (token) seen.signedRequests++;
        return access.has(token) ? json(200, { full_name: 'Alice Martin' }) : json(401, {});
      }
      // Asked by a page that is not the site's: it must come without the token of the user.
      if (url.pathname === '/api/v1.0/probe/') { seen.foreign.push(!!token); return json(200, {}, { 'access-control-allow-origin': '*' }); }
      if (url.pathname === '/api/v1.0/authenticate/') return redirect(`${sso}/authorize?client_id=the-site-itself`);
      return html(meetPage);
    },
    sso: async ({ req, url, json, html, redirect, form }) => {
      if (url.pathname === '/.well-known/openid-configuration') {
        return json(200, { issuer: sso, authorization_endpoint: `${sso}/authorize`, token_endpoint: `${sso}/token`, revocation_endpoint: `${sso}/revoke`, scopes_supported: ['openid', 'workplaceFqdn'] });
      }
      if (url.pathname === '/authorize') {
        const q = url.searchParams, back = extra => redirect(`${q.get('redirect_uri')}?${new URLSearchParams({ state: q.get('state'), ...extra })}`);
        if (q.get('prompt') === 'none') seen.silent++;
        const known = /(?:^|; )sso=alice/.test(req.headers.cookie ?? '');
        if (!known && req.method !== 'POST') return q.get('prompt') === 'none' ? back({ error: 'login_required' }) : html(loginPage(url.search.slice(1)));
        const code = crypto.randomBytes(12).toString('base64url');
        codes.set(code, q.get('code_challenge'));
        return back({ code });
      }
      if (url.pathname === '/token') {
        const f = await form();
        if (f.get('grant_type') === 'refresh_token') {
          if (!refresh.delete(f.get('refresh_token'))) return json(400, { error: 'invalid_grant' });
          seen.refreshed++;
          return json(200, give());
        }
        const challenge = codes.get(f.get('code'));
        codes.delete(f.get('code'));
        const proof = crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
        return challenge && proof === challenge ? json(200, give()) : json(400, { error: 'invalid_grant' });
      }
      if (url.pathname === '/revoke') { const f = await form(); seen.revoked.push(refresh.delete(f.get('token'))); return json(200, {}); }
      return json(404, {});
    },
    'tcalendar-side-service': ({ req, url, json, text }) => {
      if (!access.has(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1])) return json(401, {});
      if (url.pathname === '/api/user') return json(200, { _id: 'alice' });
      if (url.pathname.endsWith('.json') && req.headers.accept !== 'application/json') return json(501, {}); // as Twake Calendar does
      if (url.pathname === '/dav/calendars/alice.json') return json(200, { _embedded: { 'dav:calendar': [{ _links: { self: { href: '/calendars/alice/one.json' } } }] } });
      if (req.method === 'REPORT') return text(207, `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${events.map(e => `<d:response><c:calendar-data>${event(e)}</c:calendar-data></d:response>`).join('')}</d:multistatus>`);
      return json(404, {});
    },
  };

  server.on('request', (req, res) => {
    const url = new URL(req.url, `https://${req.headers.host}`), name = url.hostname.slice(0, -DOMAIN.length - 1);
    const send = (status, type, body, more = {}) => { res.writeHead(status, { 'content-type': type, ...more }); res.end(body); };
    const answer = {
      req, url,
      json: (status, body, more) => send(status, 'application/json', JSON.stringify(body), more),
      text: (status, body) => send(status, 'application/xml; charset=utf-8', body),
      html: body => send(200, 'text/html; charset=utf-8', body),
      // The sign-in page remembers the user who has just given their password, after the app has quit too.
      redirect: location => send(302, 'text/plain', '', { location, ...(req.method === 'POST' && name === 'sso' ? { 'set-cookie': 'sso=alice; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=None' } : {}) }),
      form: async () => { let b = ''; for await (const d of req) b += d; return new URLSearchParams(b); },
    };
    void Promise.resolve(sites[name] ? sites[name](answer) : answer.json(404, {})).catch(e => { console.error(e); answer.json(500, {}); });
  });

  return {
    space, meet, sso, events, seen,
    /** The tokens given so far, all kinds: none may be found on the disk nor in the logs. */
    tokens: () => [...access, ...refresh],
    /** Sign-ins that still work: with one of them, anybody would have the access of the user. */
    alive: () => refresh.size,
    /** The access tokens are over: the next requests need others. */
    expire: () => access.clear(),
    close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }),
  };
}
