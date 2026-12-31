// The next meetings while the app runs: when the calendar is read again, and when the user is reminded.
import { describe, expect, it } from 'vitest';
import { Agenda, hours, reminderText, whenShown } from '../../src/visio/agenda';
import type { Meeting } from '../../src/visio/calendar';

const MIN = 60_000;
const NOON = new Date(2026, 7, 3, 12).getTime();
const meeting = (id: string, inMinutes: number, more: Partial<Meeting> = {}): Meeting =>
  ({ id, title: id, url: 'https://meet.example.org/abc-defg-hij', start: NOON + inMinutes * MIN, end: NOON + (inMinutes + 30) * MIN, ...more });

function day(o: { calendar?: Meeting[] | null; lead?: number | null } = {}) {
  let now = NOON;
  const w = { calendar: (o.calendar ?? null) as Meeting[] | null, lead: o.lead === undefined ? 5 : o.lead, up: true, reads: 0, given: [] as string[][], reminded: [] as string[], changes: 0 };
  const a = new Agenda({
    read: async known => { w.reads++; w.given.push(known.map(m => m.id)); if (!w.up) throw new Error('HTTP 503'); return w.calendar; },
    lead: () => w.lead, remind: m => w.reminded.push(`${m.id} ${(now - NOON) / MIN}`), changed: () => { w.changes++; }, log: () => {}, now: () => now,
  });
  /** The minutes that pass, with the computer awake or asleep. */
  const to = async (minute: number, asleep = false) => {
    const end = NOON + minute * MIN;
    while (now < end) { now = asleep ? end : now + 15_000; await a.tick(); }
  };
  return Object.assign(w, { a, to });
}

describe('reminders', () => {
  it('once, at the chosen time before each meeting', async () => {
    const d = day({ calendar: [meeting('one', 20), meeting('two', 40)] });
    await d.to(60);
    expect(d.reminded).toEqual(['one 15', 'two 35']);
  });
  it('at the beginning, or never', async () => {
    const start = day({ calendar: [meeting('one', 20)], lead: 0 }), never = day({ calendar: [meeting('one', 20)], lead: null });
    await start.to(60); await never.to(60);
    expect([start.reminded, never.reminded]).toEqual([['one 20'], []]);
  });
  it('a meeting made at the last moment: as soon as it is known', async () => {
    const d = day({ calendar: [] });
    await d.to(1);
    d.calendar = [meeting('now', 8)];
    await d.to(20);
    expect(d.reminded).toEqual(['now 5.25']);
  });
  it('a computer that slept: on waking, unless the meeting started long ago', async () => {
    const d = day({ calendar: [meeting('early', 10), meeting('late', 25)] });
    await d.to(1);
    await d.to(28, true);
    expect(d.reminded).toEqual(['late 28']);
  });
  it('a meeting moved to later: again at its new time', async () => {
    const d = day({ calendar: [meeting('one', 10)] });
    await d.to(6);
    d.calendar = [meeting('one', 60)];
    await d.to(90);
    expect(d.reminded).toEqual(['one 5', 'one 55']);
  });
  it('a meeting that disappears from the calendar: none', async () => {
    const d = day({ calendar: [meeting('one', 30)] });
    await d.to(1);
    d.calendar = [];
    await d.to(60);
    expect(d.reminded).toEqual([]);
  });
  it('a whole day: none', async () => {
    const d = day({ calendar: [meeting('leave', 20, { wholeDay: true })] });
    await d.to(60);
    expect(d.reminded).toEqual([]);
  });
  it('another time chosen: taken into account at once', async () => {
    const d = day({ calendar: [meeting('one', 30)], lead: 5 });
    await d.to(2);
    d.lead = 30;
    await d.to(3);
    expect(d.reminded).toEqual(['one 2.25']);
  });
});

describe('the calendar', () => {
  it('is read every five minutes', async () => {
    const d = day({ calendar: [] });
    await d.to(11);
    expect(d.reads).toBe(3);
  });
  it('that cannot be read: what is known stays, the user is still reminded, and it is asked again after a minute', async () => {
    const d = day({ calendar: [meeting('one', 20)] });
    await d.to(1);
    d.up = false;
    await d.to(16);
    expect([d.a.list()?.length, d.reminded]).toEqual([1, ['one 15']]);
    const before = d.reads;
    await d.to(19);
    expect(d.reads - before).toBe(3);
  });
  it('is unknown while signed out, which is not the same as empty', async () => {
    const d = day();
    await d.to(1);
    expect(d.a.list()).toBeNull();
    d.calendar = [];
    await d.a.refresh();
    expect(d.a.list()).toEqual([]);
  });
  it('is asked once when two views want it', async () => {
    const d = day({ calendar: [] });
    await Promise.all([d.a.refresh(), d.a.refresh()]);
    expect(d.reads).toBe(1);
  });
  it('the views are told when what they show changes, and only then', async () => {
    const d = day({ calendar: [meeting('one', 10)] });
    await d.to(39.75);
    expect(d.changes).toBe(1);
    await d.to(40); // over
    expect([d.changes, d.a.list()]).toEqual([2, []]);
  });
  it('those who read it are given what was known of it, never of the user before', async () => {
    const d = day({ calendar: [meeting('one', 30)] });
    await d.a.refresh();
    await d.a.refresh();
    await d.a.reset();
    expect(d.given).toEqual([[], ['one'], []]);
  });
  it('the views are told that « Demain » is now today', async () => {
    const d = day({ calendar: [meeting('one', 14 * 60)] });
    await d.to(11 * 60);
    expect(d.changes).toBe(1);
    await d.to(12 * 60 + 1);
    expect(d.changes).toBe(2);
  });
});

describe('when a meeting is', () => {
  it.each([
    ['today', meeting('x', 60), '13:00 – 13:30'],
    ['tomorrow', meeting('x', 20 * 60), 'Demain, 08:00 – 08:30'],
    ['begun yesterday, not over', meeting('x', -13 * 60), '23:00 – 23:30'],
    ['tomorrow, all day long', meeting('x', 12 * 60, { wholeDay: true }), 'Demain, toute la journée'],
  ])('%s', (_, m, text) => { expect(whenShown(m, NOON)).toBe(text); });
});

describe('what a reminder says', () => {
  const nb = (s: string) => s.replace(/\u00a0/g, ' ');
  it.each([[5, 'Dans 5 min'], [60, 'Dans 1 h'], [75, 'Dans 1 h 15'], [62, 'Dans 1 h 02'], [0.3, 'Maintenant'], [-3, 'Commencée il y a 3 min']])('%d minutes before', (minutes, text) => {
    expect(nb(reminderText(meeting('Comité', minutes), NOON).body).split(' · ')[0]).toBe(text);
  });
  it('its title and its hours', () => {
    const { title, body } = reminderText(meeting('Comité', 5), NOON);
    expect([title, nb(body)]).toEqual(['Comité', 'Dans 5 min · 12:05 – 12:35']);
    expect(nb(reminderText(meeting('Comité', 5), NOON, 'zoom.us').body)).toBe('Dans 5 min · 12:05 – 12:35 · zoom.us');
    expect(hours(meeting('x', 0, { wholeDay: true }))).toBe('Toute la journée');
  });
});
