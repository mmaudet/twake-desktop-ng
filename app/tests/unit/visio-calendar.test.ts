// The next meetings, from the answers of a Twake Calendar server.
import { describe, expect, it } from 'vitest';
import { calendarOf, fetchMeetings, readMeetings, upcoming } from '../../src/visio/calendar';
import type { Meeting } from '../../src/visio/calendar';

const MEET = 'https://meet.example.org/mjj-beyv-zai';
const HOUR = 3600_000;

/** As the server sends it: a time zone with its own dates, a reminder with its own title, folded lines. */
const REAL = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Linagora//Twake-Calendar//EN
BEGIN:VTIMEZONE
TZID:Europe/Paris
BEGIN:DAYLIGHT
DTSTART:19700329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:3fd6d933-6337-41d0-a84b-b6df22146c82
DTSTART;TZID=Europe/Paris:20260803T093000
X-OPENPAAS-VIDEOCONFERENCE:https://meet.example.org/mjj
 -beyv-zai
SUMMARY:Comité\\, suite
DTEND;TZID=Europe/Paris:20260803T110000
ORGANIZER;CN=Alice Martin:mailto:alice@example.org
DESCRIPTION:Join Visio : ${MEET}
CONFERENCE;VALUE=URI;FEATURE=AUDIO,VIDEO;LABEL=Join video call:${MEET}
BEGIN:VALARM
TRIGGER:-PT10M
SUMMARY:Rappel
DURATION:PT5M
END:VALARM
END:VEVENT
END:VCALENDAR`.replace(/\n/g, '\r\n');

const event = (...lines: string[]) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:u', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
const at = (...lines: string[]) => readMeetings(event('DTSTART:20260803T080000Z', ...lines))[0];

describe('an event of the calendar', () => {
  it('as the server sends it', () => {
    expect(readMeetings(REAL)).toEqual([{ id: '3fd6d933-6337-41d0-a84b-b6df22146c82', title: 'Comité, suite', url: MEET,
      start: Date.UTC(2026, 7, 3, 7, 30), end: Date.UTC(2026, 7, 3, 9) }]);
  });
  it.each([
    ['in winter', 'DTSTART;TZID=Europe/Paris:20261230T093000', Date.UTC(2026, 11, 30, 8, 30)],
    ['the morning the clocks go forward', 'DTSTART;TZID=Europe/Paris:20260329T033000', Date.UTC(2026, 2, 29, 1, 30)],
    ['the morning they go back', 'DTSTART;TZID=Europe/Paris:20261025T093000', Date.UTC(2026, 9, 25, 8, 30)],
    ['in New York', 'DTSTART;TZID=America/New_York:20260803T093000', Date.UTC(2026, 7, 3, 13, 30)],
    ['in UTC', 'DTSTART:20260803T093000Z', Date.UTC(2026, 7, 3, 9, 30)],
    ['without a time zone: the one of the computer', 'DTSTART:20260803T093000', new Date(2026, 7, 3, 9, 30).getTime()],
    ['in a time zone that nobody knows: the same', 'DTSTART;TZID=Nowhere:20260803T093000', new Date(2026, 7, 3, 9, 30).getTime()],
  ])('its time, %s', (_, start, ms) => expect(readMeetings(event(start, `LOCATION:${MEET}`))[0].start).toBe(ms));

  it.each([[['DURATION:PT1H30M'], 1.5], [['DURATION:P1DT2H'], 26], [['DTEND:20260803T081500Z'], 0.25], [[], 1], [['DURATION:nonsense'], 1]])('how long it lasts: %j', (lines, hours) => {
    const m = at(`LOCATION:${MEET}`, ...lines);
    expect((m.end - m.start) / HOUR).toBe(hours);
  });

  it('a whole day starts at midnight, and has no hour', () => {
    const [day] = readMeetings(event('DTSTART;VALUE=DATE:20260803', 'DTEND;VALUE=DATE:20260804', `LOCATION:${MEET}`));
    expect([day.start, day.end, day.wholeDay]).toEqual([new Date(2026, 7, 3).getTime(), new Date(2026, 7, 4).getTime(), true]);
    expect(at(`LOCATION:${MEET}`).wholeDay).toBeUndefined();
  });

  it('its link: the one made for it first, then a meeting among the others, then the first one', () => {
    expect(at(`X-OPENPAAS-VIDEOCONFERENCE:${MEET}`, 'LOCATION:https://zoom.us/j/1').url).toBe(MEET);
    expect(at(`CONFERENCE;VALUE=URI:${MEET}`, 'LOCATION:https://zoom.us/j/1').url).toBe(MEET);
    expect(at(`DESCRIPTION:Aide : https://example.org/aide\\nEntrer : ${MEET}`).url).toBe(MEET);
    expect(at('DESCRIPTION:https://example.org/aide https://teams.microsoft.com/l/meetup-join/19%3a').url).toBe('https://teams.microsoft.com/l/meetup-join/19%3a');
    expect(at('LOCATION:https://example.org/salle').url).toBe('https://example.org/salle');
  });
  it('without a link, or cancelled, it is not a meeting to join', () => {
    expect([at('LOCATION:Salle 3'), at('DESCRIPTION:javascript:alert(1)'), at(`LOCATION:${MEET}`, 'STATUS:CANCELLED')]).toEqual([undefined, undefined, undefined]);
  });
  it('a link that leads nowhere is not one: an invitation may hold anything', () => {
    expect([at('LOCATION:https://['), at('CONFERENCE;VALUE=URI:https://meet.example.org:port/')]).toEqual([undefined, undefined]);
    expect(at('LOCATION:https://[', `DESCRIPTION:${MEET}`).url).toBe(MEET);
  });
  it('one meeting per date of a series', () => {
    const date = (d: string) => event(`DTSTART:${d}`, `RECURRENCE-ID:${d}`, `LOCATION:${MEET}`);
    expect([...readMeetings(date('20260803T080000Z')), ...readMeetings(date('20260804T080000Z'))].map(m => m.id)).toEqual(['u:20260803T080000Z', 'u:20260804T080000Z']);
  });
});

describe('the meetings to show', () => {
  const NOW = Date.UTC(2026, 7, 3, 12);
  const m = (id: string, start: number, end = start + 1): Meeting => ({ id, title: id, url: MEET, start: NOW + start * HOUR, end: NOW + end * HOUR });
  it('those under way or starting within a day, in their order and once each', () => {
    const list = [m('tomorrow', 23.9), m('soon', 0.1), m('now', -0.5), m('just over', -1), m('after tomorrow', 24), m('soon', 0.1)];
    expect(upcoming(list, NOW).map(x => x.id)).toEqual(['now', 'soon', 'tomorrow']);
  });
});

it.each([
  ['https://meet.example.org', 'https://tcalendar-side-service.example.org'],
  ['https://meet.example.org:8443', 'https://tcalendar-side-service.example.org:8443'],
  ['https://meet.linagora.com', 'https://twcalendar.linagora.com'],
  // tcalendar-side-service.org would be somebody else's, and would be given the token of the user.
  ['https://example.org', null],
  ['https://localhost:8443', null],
])('the calendar next to %s', (site, calendar) => {
  expect(calendarOf(site)).toBe(calendar);
});

describe('the server', () => {
  const NOW = Date.UTC(2026, 7, 3, 7);
  const xml = (ics: string) => `<d:multistatus xmlns:cal="x"><d:response><cal:calendar-data>${ics.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r/g, '&#13;')}</cal:calendar-data></d:response></d:multistatus>`;
  function server(calendars: Record<string, () => Response>, user: unknown = { _id: 'u 1' }) {
    const asked: string[] = [], bodies: string[] = [];
    const ask = async (path: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${path}`);
      if (init?.body) bodies.push(`${(init.headers as Record<string, string>).Depth} ${String(init.body)}`);
      if (path === '/api/user') return Response.json(user);
      // Twake Calendar gives its list to those that ask for JSON, and nothing to the others.
      if (path.includes('.json') && (init?.headers as Record<string, string> | undefined)?.Accept !== 'application/json') return new Response('', { status: 501 });
      if (path === '/dav/calendars/u%201.json?personal=true') return Response.json({ _embedded: { 'dav:calendar': Object.keys(calendars).map(id => ({ _links: { self: { href: `/calendars/u%201/${id}.json` } } })) } });
      return calendars[path.split('/').pop()!]();
    };
    return { ask, asked, bodies };
  }
  it('gives those of all the calendars, one that is refused aside', async () => {
    const s = server({ own: () => new Response(xml(REAL), { status: 207 }), shared: () => new Response('', { status: 403 }), team: () => new Response(xml(event('DTSTART:20260803T080000Z', `LOCATION:${MEET}?a=1&b=2`)), { status: 207 }) });
    expect((await fetchMeetings(s.ask, NOW)).map(m => [m.title, m.url])).toEqual([['Comité, suite', MEET], ['Réunion', `${MEET}?a=1&b=2`]]);
    expect(s.asked).toEqual(['GET /api/user', 'GET /dav/calendars/u%201.json?personal=true', 'REPORT /dav/calendars/u%201/own', 'REPORT /dav/calendars/u%201/shared', 'REPORT /dav/calendars/u%201/team']);
    expect(s.bodies[0]).toMatch(/^1 /);
    expect(s.bodies[0].match(/start="20260803T070000Z" end="20260804T070000Z"/g)).toHaveLength(2); // series, and events
  });
  it('one calendar among others cannot be read any more: what was known of it stays, and nothing of one that is gone', async () => {
    const answer = (title: string) => () => new Response(xml(event('DTSTART:20260803T080000Z', `RECURRENCE-ID:${title}`, `SUMMARY:${title}`, `LOCATION:${MEET}`)), { status: 207 });
    const known = await fetchMeetings(server({ own: answer('mine'), team: answer('of the team'), former: answer('of a former team') }).ask, NOW);
    const later = await fetchMeetings(server({ own: answer('mine, moved'), team: () => new Response('', { status: 503 }) }).ask, NOW, known);
    expect(later.map(m => m.title)).toEqual(['mine, moved', 'of the team']);
  });
  it('leaves out those that the user has declined, at any of their addresses', async () => {
    const invited = (title: string, answers: Record<string, string>) => event('DTSTART:20260803T080000Z', `RECURRENCE-ID:${title}`, `SUMMARY:${title}`, `LOCATION:${MEET}`,
      ...Object.entries(answers).map(([address, answer]) => `ATTENDEE;PARTSTAT=${answer};ROLE=REQ-PARTICIPANT;CN="Martin: Alice":mailto:${address}`));
    const calendar = [invited('mine', { 'Alice@example.org': 'DECLINED' }), invited('my other address', { 'am@example.org': 'DECLINED', 'bob@example.org': 'ACCEPTED' }),
      invited('of another guest', { 'alice@example.org': 'ACCEPTED', 'bob@example.org': 'DECLINED' }), invited('not answered', { 'alice@example.org': 'NEEDS-ACTION' })].join('\r\n');
    const s = server({ own: () => new Response(xml(calendar), { status: 207 }) }, { _id: 'u 1', preferredEmail: 'alice@example.org', emails: ['alice@example.org', 'am@example.org'] });
    expect((await fetchMeetings(s.ask, NOW)).map(m => m.title)).toEqual(['of another guest', 'not answered']);
  });
  it('nothing planned is not an error; nothing read is', async () => {
    expect(await fetchMeetings(server({ own: () => new Response(xml(''), { status: 207 }) }).ask, NOW)).toEqual([]);
    expect(await fetchMeetings(server({}).ask, NOW)).toEqual([]);
    await expect(fetchMeetings(server({ own: () => new Response('', { status: 503 }) }).ask, NOW)).rejects.toThrow('HTTP 503');
    await expect(fetchMeetings(server({}, {}).ask, NOW)).rejects.toThrow('unknown user');
    await expect(fetchMeetings(async () => new Response('', { status: 401 }), NOW)).rejects.toThrow('HTTP 401');
  });
});
