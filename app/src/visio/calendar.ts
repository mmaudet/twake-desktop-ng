// The next meetings of the user (ADR 040): the events of their calendar that have a link, read with the token of Visio
// from Twake Calendar, a CalDAV server behind its side service. Same rules as Twake Visio, the application for phones, but
// for the meetings that are over: it shows them for an hour more. Nothing of a calendar is logged nor kept on the disk.

export interface Meeting {
  /** One event, or one date of a series. */
  id: string;
  title: string;
  start: number;
  end: number;
  /** Always a web address. */
  url: string;
  /** Without an hour: nothing to be reminded of. */
  wholeDay?: true;
  /** The calendar it was read from. */
  calendar?: string;
}

const HOUR = 3600_000;
/** How far the calendar is read. */
const AHEAD = 24 * HOUR;

/** The sites whose calendar does not have the usual name. */
const CALENDARS: Record<string, string> = { 'meet.linagora.com': 'twcalendar' };

/** The calendar server of an organisation, next to its Meet site: `meet.example.org` → `tcalendar-side-service.example.org`.
 *  Null for a site that is alone at the root of its domain: what would be next to it belongs to anybody. */
export function calendarOf(site: string): string | null {
  const { host } = new URL(site), domain = host.split('.').slice(1);
  return domain.length < 2 ? null : `https://${CALENDARS[host] ?? 'tcalendar-side-service'}.${domain.join('.')}`;
}

// ---------------------------------------------------------------- iCalendar (RFC 5545)
interface Property { name: string; params: string; value: string }

/** The first colon ends the name and its parameters (`ORGANIZER;CN=…:mailto:…`), unless it is between quotes. */
function property(line: string): Property | null {
  const m = /^([^:;]+)(?:;((?:"[^"]*"|[^":])*))?:(.*)$/.exec(line);
  return m && { name: m[1].toUpperCase(), params: m[2] ?? '', value: m[3] };
}

/** How far a time zone is ahead of UTC at a given moment, in ms; the computer's own when it is not known. */
function offset(timeZone: string | undefined, at: number): number {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(at).map(p => [p.type, Number(p.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(at / 1000) * 1000;
  } catch { return offset(undefined, at); }
}

/** `20260803T073000Z`, `20260803T093000` in the time zone of the property (`TZID`), or a whole day. */
function instant(p: Property): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(p.value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(x => Number(x ?? 0));
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  if (m[7]) return wall;
  const zone = /TZID="?([^;"]+)/.exec(p.params)?.[1];
  // Twice: around a change of hour, the offset at the first guess is not the one of the event.
  return wall - offset(zone, wall - offset(zone, wall));
}

function duration(value: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  const [w, d, h, mi, s] = (m ?? []).slice(1).map(x => Number(x ?? 0));
  return m ? ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000 : 0;
}

const plain = (text: string) => text.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
const links = (text: string): string[] => (text.match(/https?:\/\/[^\s"'<>\\]+/g) ?? []).filter(l => URL.canParse(l));
/** The way into a meeting of the usual services, among the other links of an invitation (help, documents…). The last one:
 *  Google Meet and every site of La Suite Meet. */
const MEETING = /^https:\/\/(?:teams\.microsoft\.com\/(?:l\/meetup-join|meet)\/|[^/]*zoom\.us\/j\/|[^/]+\/[a-z]{3}-[a-z]{4}-[a-z]{3}(?:[?#]|$))/;

/** The meetings of an iCalendar text: its events that have a link, are not cancelled, and that the user (`mine`: their
 *  addresses) has not declined. A series comes as one event per date: the server unfolds it. */
export function readMeetings(ics: string, mine: string[] = []): Meeting[] {
  const meetings: Meeting[] = [];
  /** The properties of the event being read; those of what it contains (reminders: `VALARM`) have the same names. */
  let event: Property[] | null = null, inside = 0;
  for (const line of ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    const p = property(line);
    if (!p) continue;
    if (!event) { if (p.name === 'BEGIN' && p.value === 'VEVENT') event = []; }
    else if (p.name === 'BEGIN') inside++;
    else if (p.name === 'END' && inside) inside--;
    else if (p.name === 'END') { const m = meetingIn(event, mine); if (m) meetings.push(m); event = null; }
    else if (!inside) event.push(p);
  }
  return meetings;
}

const declined = (guest: Property) => /(?:^|;)PARTSTAT=DECLINED(?:;|$)/i.test(guest.params);
const addressOf = (guest: Property) => guest.value.trim().replace(/^mailto:/i, '').toLowerCase();

function meetingIn(event: Property[], mine: string[]): Meeting | null {
  const all = (name: string) => event.filter(p => p.name === name), one = (name: string) => all(name)[0];
  const start = one('DTSTART') && instant(one('DTSTART'));
  if (start === undefined || start === null || one('STATUS')?.value === 'CANCELLED') return null;
  if (all('ATTENDEE').some(g => declined(g) && mine.includes(addressOf(g)))) return null;
  const made = [...links(one('X-OPENPAAS-VIDEOCONFERENCE')?.value ?? ''), ...all('CONFERENCE').flatMap(p => links(p.value))];
  const written = ['LOCATION', 'DESCRIPTION'].flatMap(name => links(plain(one(name)?.value ?? '')));
  const url = made[0] ?? written.find(u => MEETING.test(u)) ?? written[0];
  if (!url) return null;
  const uid = one('UID')?.value ?? '', date = one('RECURRENCE-ID')?.value;
  const end = (one('DTEND') && instant(one('DTEND'))) ?? start + (duration(one('DURATION')?.value ?? '') || HOUR);
  const wholeDay = !one('DTSTART').value.includes('T');
  return { id: date ? `${uid}:${date}` : uid, title: plain(one('SUMMARY')?.value ?? '').trim() || 'Réunion', start, end, url, ...(wholeDay ? { wholeDay } : {}) };
}

/** The meetings to show, in their order: under way, or starting within a day. One that is in several calendars of the user
 *  is there once. */
export function upcoming(meetings: Meeting[], now: number): Meeting[] {
  const kept = new Map<string, Meeting>();
  for (const m of meetings) if (m.end > now && m.start < now + AHEAD && !kept.has(m.id)) kept.set(m.id, m);
  return [...kept.values()].sort((a, b) => a.start - b.start);
}

// ---------------------------------------------------------------- the calendar server
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');

/** `expand`: the server unfolds the series; without it, a weekly meeting comes with the date of its first time. */
function query(now: number): string {
  const range = `start="${stamp(now)}" end="${stamp(now + AHEAD)}"`;
  return '<?xml version="1.0" encoding="utf-8" ?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
    + `<d:prop><d:getetag/><c:calendar-data><c:expand ${range}/></c:calendar-data></d:prop>`
    + `<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ${range}/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
}

const unescaped = (xml: string) => xml.replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([\da-f]+));/gi, (e, dec?: string, hex?: string) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': '\'', '&amp;': '&' }[e.toLowerCase()]!);

/** The meetings to show, from all the calendars of the user; what was `known` of one that cannot be read stays. Throws when
 *  none can: an empty list would say that nothing is planned. `ask`: a request to the calendar server, signed in. */
export async function fetchMeetings(ask: (path: string, init?: RequestInit) => Promise<Response>, now: number, known: Meeting[] = []): Promise<Meeting[]> {
  /** Its lists exist in JSON only for those that ask for it. */
  const get = async <T>(path: string, init: RequestInit = { headers: { Accept: 'application/json' } }, as: (r: Response) => Promise<T> = r => r.json() as Promise<T>) => {
    const r = await ask(path, init);
    if (!r.ok) throw new Error(`calendar: HTTP ${r.status}`);
    return as(r);
  };
  const { _id: user, preferredEmail = '', emails = [] } = await get<{ _id?: string; preferredEmail?: string; emails?: string[] }>('/api/user');
  if (!user) throw new Error('calendar: unknown user');
  const mine = [preferredEmail, ...emails].map(a => a.toLowerCase());
  const list = await get<{ _embedded?: { 'dav:calendar'?: { _links?: { self?: { href?: string } } }[] } }>(`/dav/calendars/${encodeURIComponent(user)}.json?personal=true`);
  const hrefs = (list._embedded?.['dav:calendar'] ?? []).flatMap(c => c._links?.self?.href ?? []);
  const init = { method: 'REPORT', headers: { 'Content-Type': 'application/xml; charset=utf-8', Depth: '1' }, body: query(now) };
  // Its JSON form is `/calendars/<user>/<id>.json`, itself `/dav/calendars/<user>/<id>`.
  const answers = await Promise.allSettled(hrefs.map(href => get(`/dav${href.replace(/^\/dav(?=\/)/, '').replace(/\.json$/, '')}`, init, r => r.text())));
  if (hrefs.length && answers.every(a => a.status === 'rejected')) throw (answers[0] as PromiseRejectedResult).reason;
  return upcoming(answers.flatMap((a, i) => {
    const calendar = hrefs[i];
    if (a.status === 'rejected') return known.filter(m => m.calendar === calendar);
    return [...a.value.matchAll(/<[^>]*calendar-data[^>]*>([\s\S]*?)<\/[^>]*calendar-data>/g)].flatMap(e => readMeetings(unescaped(e[1]), mine)).map(m => ({ ...m, calendar }));
  }), now);
}
