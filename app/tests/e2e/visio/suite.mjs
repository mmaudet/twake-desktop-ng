// Visio in the app (ADR 040), against a simulated organisation (organisation.mjs): links, signing in, microphone, screen,
// meetings of the calendar, signing out. Run by run-e2e.mjs (suite `visio`).
import fs from 'node:fs';
import path from 'node:path';
import { MEETING, OTHER_MEETING, organisation } from './organisation.mjs';

const MINUTE = 60_000;

/** `t`: the tools of run-e2e.mjs. */
export async function testVisio(t) {
  const { check, close, hook, sleep } = t;
  console.log('\n# Visio (organisation simulée) : liens, connexion, micro, écran, réunions de l\'agenda, retrait du compte');
  const org = await organisation();
  const now = Date.now();
  org.events.push(
    { id: 'soon', title: 'Point produit', start: now + 4 * MINUTE, url: `${org.meet}/${OTHER_MEETING}` },
    { id: 'later', title: 'Appel client', start: now + 120 * MINUTE, url: 'https://zoom.example.org/j/123' },
  );
  const tokenFile = path.join(t.dir, 'visio-account.json');
  fs.writeFileSync(tokenFile, JSON.stringify({ version: 1, instance: org.space, client_id: 'c', client_secret: 's', registration_access_token: 'r', access_token: 'device', refresh_token: 'device-r', scope: '*', updated_at: now / 1000 }), { mode: 0o600 });
  const start = o => t.launch('visio', {
    TDESK_SERVICE: 'mock:up_to_date', TDESK_TEST_TOKEN_FILE: tokenFile, NODE_TLS_REJECT_UNAUTHORIZED: '0',
    TDESK_TEST_ACCOUNT: JSON.stringify({ url: org.space, name: 'Alice', deviceName: 'Twake Desktop NG (e2e)' }),
  }, { ...o, args: ['--ignore-certificate-errors', '--use-fake-device-for-media-stream'] });

  /** What `f` gives, once it is something; null after `ms`. */
  const until = async (f, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await Promise.resolve().then(f).catch(() => null); if (v) return v; }
    return null;
  };
  let app = await start();
  const visio = (what, ...args) => app.evaluate((_e, [w, a]) => { const { visio: v, micKeys } = globalThis.__tdesk; return w.startsWith('mic.') ? micKeys[w.slice(4)](...a) : v[w](...a); }, [what, args]);
  const find = test => app.context().pages().find(p => { try { return test(p.url()); } catch { return false; } });
  const window = () => find(u => u.includes('alice-visio.'));
  /** The Meet site, in the window of Visio. */
  const frame = () => window()?.frames().find(f => f.url().startsWith(`${org.meet}/`));
  const text = id => frame().locator(`#${id}`).textContent();
  /** In the page itself: a click of the mouse is lost where nothing draws the windows (screen asleep). */
  const click = (p, id) => p.locator(`#${id}`).evaluate(b => b.click());
  const inMeeting = code => until(async () => (await text('room')) === `Réunion ${code}`);
  const openWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => w.isVisible()).map(w => w.getTitle()));

  try {
    check('La page de connexion ne connaît pas la personne : hors connexion, sans rien demander',
      !!await until(async () => (await visio('view'))?.signin === 'signed-out') && !(await openWindows()).some(x => x.startsWith('Connexion')));

    // ---- a link of a meeting, clicked in another application
    await hook(app, 'openApp', ['drive']);
    await until(() => find(u => u.includes('alice-drive.')));
    await click(find(u => u.includes('alice-drive.')), 'invitation');
    check('Un lien de réunion cliqué dans Drive ouvre la réunion dans la fenêtre Visio', !!await inMeeting(MEETING), window()?.url());
    check('Invité tant que la personne n\'est pas connectée', !!await until(async () => (await text('who')) === 'Invité'));
    check('Le site a demandé une connexion muette, sans fenêtre', org.seen.silent > 0 && !(await openWindows()).some(x => x.startsWith('Connexion')), `${org.seen.silent} demande(s)`);

    // ---- signing in
    await click(frame(), 'signin');
    const login = await until(() => find(u => u.startsWith(`${org.sso}/authorize`)));
    const title = await until(async () => (await openWindows()).find(x => x.startsWith('Connexion à Visio')));
    check('« Se connecter » : la page de l\'organisation, dans sa fenêtre qui dit à qui elle est', !!login && title === `Connexion à Visio — ${new URL(org.sso).host}`, title);
    await login.locator('#password').fill('secret');
    await t.shot(app, 'Connexion à Visio', '15-visio-connexion.png');
    await click(login, 'go');
    check('Connectée : la réunion est toujours là, au nom de la personne', !!await until(async () => (await text('who')) === 'Alice Martin') && !!await inMeeting(MEETING));
    check('La fenêtre de connexion s\'est fermée', !!await until(async () => !(await openWindows()).some(x => x.startsWith('Connexion'))));
    check('Les pages du site n\'ont ni jeton ni session à elles', (await frame().evaluate(() => document.cookie + JSON.stringify(localStorage))).length < 60
      && (await app.evaluate(async ({ session }, url) => (await session.fromPartition('persist:twake-apps').cookies.get({ url })).length, org.meet)) === 0);
    const ask = p => p.evaluate(u => fetch(u).then(r => r.status), `${org.meet}/api/v1.0/probe/`);
    await ask(window()); await ask(find(u => u.includes('alice-drive.')));
    check('Une autre page qui interroge le site ne porte pas le jeton', JSON.stringify(org.seen.foreign) === '[false,false]', JSON.stringify(org.seen.foreign));

    // ---- the microphone from the keyboard
    const keys = await visio('mic.current');
    check('En réunion, un raccourci du système est pris pour le micro', !!keys && await app.evaluate(({ globalShortcut }, k) => globalShortcut.isRegistered(k), keys), keys);
    const pressed = () => frame().locator('#mic').getAttribute('aria-pressed');
    check('Il coupe le micro, puis le rend', await visio('toggleMic') === 'off' && await pressed() === 'true' && await visio('toggleMic') === 'on' && await pressed() === 'false');
    await hook(app, 'openApp', ['drive']);
    const inFront = () => app.evaluate(({ BaseWindow }) => BaseWindow.getFocusedWindow()?.getTitle() ?? '');
    await until(async () => (await inFront()).startsWith('Twake Drive'), 3000);
    const sign = async mic => { await visio('toggleMic'); return !!await until(async () => (await openWindows()).includes(mic), 3000) && !(await inFront()).startsWith('Micro'); };
    check('Derrière une autre fenêtre : un signe dit ce qu\'est devenu le micro, sans prendre le clavier, puis s\'en va', await sign('Micro coupé') && await sign('Micro activé')
      && !!await until(async () => !(await openWindows()).some(x => x.startsWith('Micro')), 5000));

    // ---- the screen (macOS asks the user itself, and its own permission for the tests to look at the screen)
    if (process.platform !== 'darwin') {
      const share = async choose => {
        await click(frame(), 'share');
        const picker = await until(() => find(u => u.startsWith('data:') && u.includes('choice.invalid')));
        const seen = await picker?.evaluate(() => ({ groups: [...document.querySelectorAll('h2')].map(e => e.textContent), images: [...document.images].map(i => i.naturalWidth) }));
        await t.shot(app, 'Partager l\'écran', '18-visio-partage.png');
        await picker?.locator(choose).first().evaluate(b => b.click());
        return seen;
      };
      const seen = await share('button[value^="screen:"]');
      check('« Partager l\'écran » : l\'app propose les écrans et les fenêtres, avec leur image', seen?.groups[0] === 'Écrans' && seen.groups[1] === 'Fenêtres' && seen.images.every(w => w > 0), JSON.stringify(seen));
      const size = await until(() => frame().locator('#shared').evaluate(v => v.videoWidth && `${v.videoWidth}x${v.videoHeight}`));
      check('La réunion reçoit l\'image de l\'écran choisi', !!size && await text('said') === 'partagé', size);
      await share('button[value=""]');
      check('« Annuler » : rien n\'est partagé', !!await until(async () => (await text('said')).startsWith('refusé')), await text('said'));
      const drive = find(u => u.includes('alice-drive.'));
      check('Une autre application de l\'espace n\'obtient pas l\'écran, et ne fait rien demander', (await drive.evaluate(() => navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'partagé', e => e.name))) !== 'partagé'
        && !(await openWindows()).some(x => x.startsWith('Partager')));
    }

    // ---- the meetings of the calendar
    const view = await until(async () => { const v = await visio('view'); return v?.meetings?.length ? v : null; });
    check('Les prochaines réunions de l\'agenda, dans l\'ordre', JSON.stringify(view?.meetings.map(m => m.title)) === '["Point produit","Appel client"]', JSON.stringify(view?.meetings));
    const logged = () => fs.readFileSync(path.join(app.userData, 'logs', 'app.jsonl'), 'utf8');
    check('Un seul rappel : celui de la réunion qui commence dans quatre minutes', !!await until(() => logged().includes('"visio-reminder"')) && logged().split('"visio-reminder"').length === 2);
    const entries = (await hook(app, 'trayMenu')).filter(i => i.action === 'join-meeting').map(i => i.label);
    check('Le menu de l\'icône les montre, avec leurs heures, et le serveur de celle d\'un autre service', entries.length === 2 && /^(Demain, )?\d\d:\d\d – \d\d:\d\d · Point produit$/.test(entries[0])
      && / · Appel client \(zoom\.example\.org\)$/.test(entries[1]), JSON.stringify(entries));
    const ours = async (view, args) => { await hook(app, 'openView', [view, args]); return until(() => find(u => u.includes(`view=${view}`))); };
    const panel = await ours('panel');
    const rows = await until(async () => { const x = await panel.locator('[data-testid=meetings] .nm').allTextContents(); return x.length ? x : null; });
    const where = await panel.locator('[data-testid=meetings] .meta').allTextContents();
    check('Le panneau aussi', JSON.stringify(rows) === '["Point produit","Appel client"]' && !where[0].includes('example.org') && where[1].endsWith(' · zoom.example.org'), JSON.stringify([rows, where]));
    await t.shot(app, 'panel', '16-visio-panneau.png');
    await panel.locator('[data-testid=meetings] button').first().evaluate(b => b.click());
    check('« Rejoindre » : l\'autre réunion remplace la première', !!await inMeeting(OTHER_MEETING), frame()?.url());

    // ---- the preferences
    const prefs = await ours('preferences', { tab: 'visio' });
    check('Préférences › Visio : la connexion est activée', !!await until(() => prefs.locator('[data-testid=visio-signin][data-state=signed-in]').count()));
    await prefs.locator('[data-testid=visio-reminder]').selectOption('15');
    await prefs.locator('[data-testid=visio-mic-change]').evaluate(b => b.click());
    await prefs.locator('[data-testid=visio-mic-capture]').evaluate(e => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'J', code: 'KeyJ', ctrlKey: true, shiftKey: true, bubbles: true })));
    check('Le raccourci choisi est pris tout de suite, à la place de l\'autre', !!await until(async () => await visio('mic.current') === 'Control+Shift+J')
      && !await app.evaluate(({ globalShortcut }, k) => globalShortcut.isRegistered(k), keys));
    check('Et il est affiché', !!await until(async () => (await prefs.locator('[data-testid=visio-mic-keys] .kbd').allTextContents()).at(-1) === 'J'));
    await t.shot(app, 'preferences', '17-visio-preferences.png');
    await prefs.locator('[data-testid=visio-mic-none]').evaluate(b => b.click());
    check('« Aucun » le rend aux autres applications', !!await until(async () => await visio('mic.current') === null) && !(await visio('mic.view')).error);
    check('Les réglages sont gardés', !!await until(() => { const c = JSON.parse(fs.readFileSync(path.join(app.userData, 'config.json'), 'utf8')); return c.visioReminder === 15 && c.visioMicShortcut === null; }));

    // ---- later
    org.expire();
    await window().reload();
    check('Jeton expiré : la personne reste connectée', !!await until(async () => (await text('who')) === 'Alice Martin') && org.seen.refreshed > 0, `${org.seen.refreshed} renouvellement(s)`);
    await close(app);
    const asked = org.seen.silent;
    app = await start({ keep: true });
    check('Au démarrage suivant : connectée d\'emblée, sans repasser par la page de connexion', !!await until(async () => (await visio('view'))?.signin === 'signed-in') && org.seen.silent === asked);
    await until(async () => (await visio('view')).meetings); // read with a new token: the vault has been written again
    check('Aucun jeton lisible dans les données de l\'app ni dans ses journaux', !org.tokens().some(x => files(app.userData).some(f => read(f).includes(x))));

    // ---- the account leaves this computer, while its window is still there and asks to be signed in again
    const vault = files(app.userData).find(f => f.endsWith('visio-signin.bin'));
    await hook(app, 'openApp', ['visio']);
    await until(async () => (await text('who')) === 'Alice Martin');
    await frame().evaluate(() => { setInterval(() => void fetch('/api/v1.0/authenticate/?silent=true&returnTo=/').catch(() => {}), 50); });
    await hook(app, 'logout');
    check('Compte retiré : plus aucun jeton sur l\'ordinateur, ni valable sur le serveur', !!vault && !fs.existsSync(vault) && org.seen.revoked.length > 0 && org.alive() === 0, `${org.alive()} valable(s)`);
  } catch (e) {
    check('Visio : déroulé complet', false, String(e.stack || e).split('\n').slice(0, 3).join(' | '));
  } finally { await close(app); await org.close(); fs.rmSync(tokenFile, { force: true }); }
}

const files = dir => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name));
/** Nothing when the app has just replaced it. */
const read = file => { try { return fs.readFileSync(file, 'latin1'); } catch { return ''; } };
