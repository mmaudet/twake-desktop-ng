// The next meetings, read again while the app runs, and their reminders (ADR 039). Everything is decided from the time of
// the day and not from timers: a computer that slept says what it missed as soon as it wakes.
import { upcoming } from './calendar';
import type { Meeting } from './calendar';

/** How often the calendar is read; sooner after a failure. */
const READ_MS = 5 * 60_000, RETRY_MS = 60_000;
const TICK_MS = 15_000;
/** A meeting that has started is still worth a reminder for this long. */
const LATE_MS = 10 * 60_000;

export interface AgendaDeps {
  /** The next meetings, from the calendar of the user; null: they are signed out. Throws when it cannot be read. */
  read: () => Promise<Meeting[] | null>;
  /** How long before a meeting the user is reminded of it, in minutes; null: never. */
  lead: () => number | null;
  remind: (m: Meeting) => void;
  /** The list to show is not the same. */
  changed: () => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

export class Agenda {
  private meetings: Meeting[] | null = null;
  private nextRead = -Infinity;
  private reading: Promise<void> | null = null;
  /** Changes with the user: a reading that ends after that is not for them. */
  private turn = 0;
  private readonly said = new Set<string>();
  private shown = '';
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly d: AgendaDeps) {}

  private now() { return (this.d.now ?? Date.now)(); }

  start() {
    this.timer ??= setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** The meetings to show, soonest first; null: not known (signed out, or never read). */
  list(): Meeting[] | null { return this.meetings && upcoming(this.meetings, this.now()); }

  /** Reads the calendar now. When it cannot be read, what was known of it stays. */
  refresh(): Promise<void> {
    if (this.reading) return this.reading;
    const turn = this.turn;
    const mine = (then: () => void) => { if (turn === this.turn) then(); };
    return this.reading = this.d.read().then(meetings => mine(() => {
      this.meetings = meetings;
      this.nextRead = this.now() + READ_MS;
      this.d.log('visio-agenda', { meetings: meetings?.length ?? null });
    }), e => mine(() => {
      this.nextRead = this.now() + RETRY_MS;
      this.d.log('visio-agenda-failed', { error: String(e) });
    })).finally(() => mine(() => { this.reading = null; this.follow(); }));
  }

  /** The user has signed in, or out. */
  reset(): Promise<void> {
    this.turn++;
    this.meetings = null;
    this.reading = null;
    return this.refresh();
  }

  /** What the passing of time changes: a calendar to read again, a meeting to announce, another one that is over. */
  async tick(): Promise<void> {
    if (this.now() >= this.nextRead) await this.refresh(); else this.follow();
  }

  private follow() {
    const list = this.list(), now = this.now(), lead = this.d.lead();
    for (const m of list ?? []) {
      // A meeting moved to another time has another reminder.
      const key = `${m.id} ${m.start}`;
      if (lead === null || m.wholeDay || this.said.has(key) || now < m.start - lead * 60_000 || now >= m.start + LATE_MS) continue;
      this.said.add(key);
      this.d.remind(m);
    }
    const shown = JSON.stringify([list, new Date(now).toDateString()]); // « Demain » becomes today
    if (shown === this.shown) return;
    this.shown = shown;
    this.d.changed();
  }
}

/** The text of a reminder. */
export function reminderText(m: Meeting, now: number): { title: string; body: string } {
  const minutes = Math.round((m.start - now) / 60_000);
  const when = minutes > 0 ? `Dans ${inWords(minutes)}` : minutes === 0 ? 'Maintenant' : `Commencée il y a ${inWords(-minutes)}`;
  return { title: m.title || 'Réunion', body: `${when} · ${hours(m)}` };
}

const inWords = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`);
const clock = (ms: number) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
/** « 14:00 – 15:00 ». */
export const hours = (m: Pick<Meeting, 'start' | 'end' | 'wholeDay'>) => (m.wholeDay ? 'Toute la journée' : `${clock(m.start)} – ${clock(m.end)}`);
/** « Demain, 09:00 – 10:00 »: the meetings shown start within a day. */
export const whenShown = (m: Meeting, now: number) => (m.start >= new Date(now).setHours(24, 0, 0, 0) ? `Demain, ${hours(m).toLowerCase()}` : hours(m));
