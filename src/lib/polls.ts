import type {LocationKind} from './booking';
import {CLOCK, clockTag, dateTag} from './i18n/dates';
import {SOURCE} from './i18n/languages';
import type {BrowserSay} from './i18n/translate';

/** Meeting polls (docs/FEATURE-LIST.md C8): what the poll page, the Site API and the dashboard share. Browser-safe. */
export const POLL_LIMITS = {
  /** Proposed times. */
  times: 40,
  /** People who can answer. */
  voters: 30,
  /** The fewest people a poll can be limited to. */
  fewest: 2,
  name: 80,
  page: 20,
  /** Days the answers are kept after the last time. */
  keepDays: 90,
} as const;

/** Where a poll's meeting can be: never "the client's phone", since nobody is asked for a number. */
export const POLL_PLACES = ['PLATFORM_MEETING', 'PHONE_HOST', 'LINK', 'IN_PERSON'] as const satisfies readonly LocationKind[];

/** `over`: its last day passed, or every time did. `cancelled`: it was booked, and that meeting was called off. */
export type PollState = 'open' | 'over' | 'closed' | 'booked' | 'cancelled';
export const POLL_WORDS: Record<PollState, string> = {open: 'Open', over: 'Time is up', closed: 'Closed', booked: 'Booked', cancelled: 'Meeting cancelled'};

/** Whether it still takes answers. Pure. */
export function pollState(p: {closesAt: Date | null; closedAt: Date | null; booking: {status: string} | null; lastStart: Date | null}, now = new Date()): PollState {
  if (p.booking) return p.booking.status === 'CANCELLED' ? 'cancelled' : 'booked';
  if (p.closedAt) return 'closed';
  return (p.closesAt && p.closesAt <= now) || !p.lastStart || p.lastStart <= now ? 'over' : 'open';
}

/** The times that can still be booked, best first: the most people, then the earliest. Nobody can come: not one of them. Pure. */
export const bestTimes = <T extends {startsAt: Date; count: number}>(times: readonly T[], now = new Date()): T[] =>
  times.filter(t => t.count > 0 && t.startsAt > now).sort((a, b) => b.count - a.count || a.startsAt.getTime() - b.startsAt.getTime());

/** Of the times offered, the ones that will have passed when voting ends: nobody can book them then. Pure. */
export const timesBefore = (times: readonly string[], closesAt: Date): string[] => times.filter(t => Date.parse(t) <= closesAt.getTime()).sort();

export interface PollTimeView {
  id: number;
  startsAt: string;
  endsAt: string;
  /** People it suits. */
  count: number;
  /** Who, by name; only where staff chose to show it. */
  names: string[] | null;
}

/** `/poll/<ref>/` as anybody with the link sees it. */
export interface PollPage {
  title: string;
  host: string | null;
  place: LocationKind;
  durationMin: number;
  timezone: string;
  state: PollState;
  closesAt: string | null;
  answers: number;
  times: PollTimeView[];
  /** The time of the meeting it became. */
  chosen: string | null;
  /** People who answer see who else can come. */
  showNames: boolean;
  /** One time per person. */
  oneEach: boolean;
  /** As many people answered as staff wanted: only they can still change their answer. */
  full: boolean;
  /** This person's own answer, for whoever has its link. */
  mine: PollMine | null;
}

export interface PollMine {
  name: string;
  email: string;
  timeIds: number[];
  /** Once it is booked, for the people it suits. */
  calendarUrl: string | null;
  joinUrl: string | null;
  /** They join from this page (`POST …/join`): the booking had no place left for one more guest. */
  joinHere: boolean;
}

export interface PollSummary {
  id: number;
  title: string;
  host: string | null;
  state: PollState;
  answers: number;
  times: number;
  closesAt: string | null;
  chosen: string | null;
  bookingId: number | null;
  createdAt: string;
}

export interface PollDetail extends PollSummary {
  /** Its page; null in a local run without the site's secret. */
  path: string | null;
  durationMin: number;
  place: LocationKind;
  showNames: boolean;
  keepFree: boolean;
  oneEach: boolean;
  /** Null: no limit of its own. */
  maxAnswers: number | null;
  autoBook: boolean;
  /** Voting ended and no time could be booked by itself: staff decide. */
  autoFailed: boolean;
  timeList: PollTimeView[];
  votes: {id: number; name: string; email: string; timeIds: number[]}[];
}

/* ------------------------------- in words ------------------------------- */

const format = (options: Intl.DateTimeFormatOptions, timeZone: string, t?: BrowserSay, tag = dateTag(t)) => {
  try {
    return new Intl.DateTimeFormat(tag, {...options, timeZone});
  } catch {
    return new Intl.DateTimeFormat(tag, {...options, timeZone: 'UTC'});
  }
};
/** "10:00 AM": the clock of the emails and the booking pages. */
const clock = (timeZone: string, t?: BrowserSay) => format(CLOCK, timeZone, t, clockTag(t));
/** "Monday 5 January at 10:00 AM"; `t`: as the reader's language writes it. */
export const pollWhen = (at: string, timeZone: string, t?: BrowserSay): string =>
  t && t.lang !== SOURCE
    ? format({weekday: 'long', day: 'numeric', month: 'long', ...CLOCK}, timeZone, t).format(new Date(at))
    : `${format({weekday: 'long', day: 'numeric', month: 'long'}, timeZone).format(new Date(at))} at ${clock(timeZone).format(new Date(at))}`;

export interface PollDay {
  date: string;
  times: {id: number; startsAt: string; label: string; count: string}[];
}

/** The times by day, as they read in one time zone. Pure. */
export function pollDays(times: readonly PollTimeView[], timeZone: string, say?: BrowserSay): PollDay[] {
  const day = format({weekday: 'long', day: 'numeric', month: 'long'}, timeZone, say);
  const hour = clock(timeZone, say);
  const days: PollDay[] = [];
  for (const t of times) {
    const date = day.format(new Date(t.startsAt));
    if (days.at(-1)?.date !== date) days.push({date, times: []});
    const [from, to] = [hour.format(new Date(t.startsAt)), hour.format(new Date(t.endsAt))];
    days.at(-1)!.times.push({
      id: t.id,
      startsAt: t.startsAt,
      label: say ? say('cal.slot', {from, to}) : `${from} to ${to}`,
      count: t.names?.length ? t.names.join(say?.('comma') ?? ', ') : t.count ? (say?.('poll.canCome', {count: t.count}) ?? `${t.count} can come`) : '',
    });
  }
  return days;
}
