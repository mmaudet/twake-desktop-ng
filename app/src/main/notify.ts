// The notifications that lead somewhere.
import { Notification } from 'electron';
import type { NotificationConstructorOptions } from 'electron';

/** Electron forgets the click of a notification that nothing holds, and the user may come to it much later. */
const waiting = new Set<Notification>();

/** `click`: what it opens. `action`: its button (`options.actions`). */
export function notify(options: NotificationConstructorOptions, on: { click: () => void; action: () => void }): void {
  if (!Notification.isSupported()) return;
  const n = new Notification(options), chosen = (then: () => void) => () => { waiting.delete(n); then(); };
  waiting.add(n);
  n.on('click', chosen(on.click));
  n.on('action', chosen(on.action));
  n.on('close', () => waiting.delete(n));
  n.show();
}
