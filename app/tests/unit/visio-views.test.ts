// The next meetings in the menu of the icon, for one account and for several.
import { describe, expect, it } from 'vitest';
import type { VisioView } from '../../src/shared/ipc';
import { nextMeetings } from '../../src/shared/meetings';
import { buildLinuxMenu, buildPanelContextMenu, tooltip } from '../../src/shared/trayMenu';
import type { TrayInput } from '../../src/shared/trayMenu';

const meeting = (id: string, start: number, title = id) => ({ id, title, start, hours: '14:00 – 14:30', url: `https://meet.example.org/${id}` });
const account = (id: string, meetings: ReturnType<typeof meeting>[] | null, visio?: Partial<VisioView> | null) => ({ id, label: id.toUpperCase(), ...(visio === null ? {} : { visio: { signin: 'signed-in' as const, mic: { keys: null }, meetings, ...visio } }) });

describe('the meetings to show', () => {
  it('those of an account, as they come', () => {
    expect(nextMeetings([account('perso', [meeting('a', 1), meeting('b', 2)])])).toEqual([{ ...meeting('a', 1), account: 'perso' }, { ...meeting('b', 2), account: 'perso' }]);
  });
  it('those of several accounts in one list, each with its account, three at most', () => {
    const list = nextMeetings([account('perso', [meeting('a', 1), meeting('d', 9)]), account('pro', [meeting('b', 2), meeting('c', 3)])]);
    expect(list.map(m => [m.id, m.account, m.label])).toEqual([['a', 'perso', 'PERSO'], ['b', 'pro', 'PRO'], ['c', 'pro', 'PRO']]);
  });
  it('none without Visio, nor while they are not known', () => {
    expect(nextMeetings([account('perso', null), account('pro', [], null)])).toEqual([]);
  });
});

describe('the menu of the icon', () => {
  const input = (meetings: TrayInput['meetings'], more: Partial<TrayInput> = {}): TrayInput => ({ status: null, connected: false, activity: [], meetings, ...more });
  const two = nextMeetings([account('perso', [meeting('a', 1, 'Point produit'), meeting('b', 2, 'Une réunion dont le titre est bien trop long pour un menu')])]);
  const labels = (items: ReturnType<typeof buildLinuxMenu>) => items.map(i => (i.separator ? '—' : i.label));

  it.each([['Linux', buildLinuxMenu], ['Windows and macOS', buildPanelContextMenu]])('has the next meetings, after the state (%s)', (_, build) => {
    const menu = build(input(two)), at = labels(menu).indexOf('Prochaines réunions');
    expect(menu[at]).toEqual({ label: 'Prochaines réunions', enabled: false });
    expect(menu[at + 1]).toEqual({ label: '14:00 – 14:30 · Point produit', action: 'join-meeting', url: 'https://meet.example.org/a', account: 'perso' });
    expect(menu[at + 2].label).toBe('14:00 – 14:30 · Une réunion dont le titre est bien trop…');
    expect(at).toBeLessThan(labels(menu).indexOf('Ouvrir Twake'));
  });
  it('says the account of a meeting when there are several', () => {
    const of = (id: string) => ({ id, label: id, folder: id, status: null, connected: true, activity: [] });
    const menu = buildLinuxMenu(input(nextMeetings([account('perso', []), account('pro', [meeting('a', 1, 'Comité')])]), { accounts: [of('perso'), of('pro')] }));
    expect(labels(menu)).toContain('14:00 – 14:30 · Comité (PRO)');
  });
  it('says where a meeting of another service leads: anybody can send an invitation', () => {
    const away = { ...meeting('a', 1, 'Comité'), server: 'zoom.us' };
    expect(labels(buildLinuxMenu(input(nextMeetings([account('perso', [away])]))))).toContain('14:00 – 14:30 · Comité (zoom.us)');
    expect(labels(buildLinuxMenu(input(nextMeetings([account('perso', [away]), account('pro', [])]))))).toContain('14:00 – 14:30 · Comité (PERSO, zoom.us)');
  });
  it.each([['Linux', buildLinuxMenu], ['Windows and macOS', buildPanelContextMenu]])('says nothing of meetings when there is none (%s)', (_, build) => {
    for (const none of [undefined, []]) expect(labels(build(input(none)))).toEqual(labels(build(input(undefined))));
    expect(labels(build(input([])))).not.toContain('Prochaines réunions');
  });
  it('the icon says the next one', () => {
    expect(tooltip(input(two))).toMatch(/^Twake Desktop NG — .+ · 14:00 – 14:30 Point produit$/);
    expect(tooltip(input([]))).not.toMatch(/14:00/);
  });
});
