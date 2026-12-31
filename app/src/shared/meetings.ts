// The next meetings of the accounts (ADR 039), as the menu of the icon and the windows show them.
import type { AccountView, VisioView } from './ipc';

/** `label`: that of its account, when there are several. */
export type NextMeeting = NonNullable<VisioView['meetings']>[number] & { account: string; label?: string };

const SHOWN = 3;

export function nextMeetings(accounts: Pick<AccountView, 'id' | 'label' | 'visio'>[]): NextMeeting[] {
  return accounts.flatMap(a => (a.visio?.meetings ?? []).map(m => ({ ...m, account: a.id, ...(accounts.length > 1 && { label: a.label }) })))
    .sort((a, b) => a.start - b.start).slice(0, SHOWN);
}
