// What to show in a meeting, on Linux and Windows (ADR 039): the page where the user chooses a screen or a window. macOS
// has its own panel. A form without a script: the titles of the windows come from other applications.

/** A screen or a window, with its miniature (address of an image). */
export interface Shown { id: string; name: string; image: string }

const ANSWER = 'https://choice.invalid/';
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' };
const escaped = (s: string) => s.replace(/[&<>"']/g, c => ENTITIES[c]);

const STYLE = `*{box-sizing:border-box}body{margin:0;font:14px system-ui,sans-serif;color:#1f2430;background:#fff}
form{height:100vh;display:flex;flex-direction:column}header,footer{display:flex;align-items:center;gap:16px;padding:14px 20px}
h1{flex:1;margin:0;font-size:17px}h2{margin:16px 0 8px;font-size:12.5px;color:#757779;text-transform:uppercase}
main{flex:1;overflow:auto;padding:0 20px 16px;border-block:1px solid #e1e3e6}.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
button{font:inherit;color:inherit;cursor:pointer;background:none;border:1px solid #e1e3e6;border-radius:10px;padding:8px}
button:hover,button:focus-visible{border-color:#0a84ff;background:#d2e9ff;outline:none}header button{padding:6px 16px;border-radius:99px}
img{display:block;width:100%;height:120px;object-fit:contain;background:#f3f6f9;border-radius:6px}
span{display:block;margin-top:8px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}small{display:block;color:#757779}`;

/** Linux under Wayland: the desktop has asked the user by itself, and gives only what they chose. Chromium goes through it
 *  on these terms (`DesktopCapturer::IsRunningUnderWayland`); otherwise `sources` is everything there is to show. */
export const chosenAlready = (sources: readonly unknown[], platform: string, env: Record<string, string | undefined>) =>
  platform === 'linux' && !!env.XDG_SESSION_TYPE?.startsWith('wayland') && env.WAYLAND_DISPLAY !== undefined && sources.length === 1;

/** `sound`: that of the computer can be shared too. « Annuler » comes first: it is what the Enter key chooses. */
export function pickerPage(shown: Shown[], sound: boolean): string {
  const screens = shown.filter(s => s.id.startsWith('screen:')), windows = shown.filter(s => !screens.includes(s));
  const group = (title: string, list: Shown[], name: (s: Shown, i: number) => string) => (!list.length ? '' : `<h2>${title}</h2><div class="grid">${list.map((s, i) => `
<button name="id" value="${escaped(s.id)}" title="${escaped(name(s, i))}"><img src="${escaped(s.image)}" alt=""><span>${escaped(name(s, i))}</span></button>`).join('')}</div>`);
  return `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Partager l'écran</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action ${ANSWER}"><style>${STYLE}</style>
<form action="${ANSWER}"><header><h1>Que voulez-vous montrer ?</h1><button name="id" value="">Annuler</button></header><main>
${group('Écrans', screens, (_, i) => (screens.length > 1 ? `Écran ${i + 1}` : 'Tout l\'écran'))}
${group('Fenêtres', windows, s => s.name || 'Fenêtre sans titre')}</main>
${sound ? `<footer><label><input type="checkbox" name="sound"> Partager aussi le son de l'ordinateur
<small>Tout ce que l'ordinateur joue, y compris les voix de la réunion : les participants s'entendront parler.</small></label></footer>` : ''}</form></html>`;
}

/** What the page answers, from the address it goes to; null: nothing. */
export function choiceOf(url: string): { id: string; sound: boolean } | null {
  if (!url.startsWith(ANSWER)) return null;
  const q = new URL(url).searchParams, id = q.get('id');
  return id ? { id, sound: q.has('sound') } : null;
}
