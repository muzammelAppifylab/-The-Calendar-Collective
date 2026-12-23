import type {LocationKind} from './booking';

/** Meeting polls (docs/FEATURE-LIST.md C8): what the poll page, the Site API and the dashboard share. Browser-safe. */
export const POLL_LIMITS = {
  /** Proposed times. */
  times: 40,
  /** People who can answer. */
  voters: 30,
  name: 80,
  page: 20,
  /** Days the answers are kept after the last time. */
  keepDays: 90,
} as const;

/** Where a poll's meeting can be: never "the client's phone", since nobody is asked for a number. */
export const POLL_PLACES = ['PLATFORM_MEETING', 'PHONE_HOST', 'LINK', 'IN_PERSON'] as const satisfies readonly LocationKind[];

export const POLL_PLACE_WORDS: Partial<Record<LocationKind, string>> = {PLATFORM_MEETING: 'Online', PHONE_HOST: 'By phone', LINK: 'Online', IN_PERSON: 'In person'};

/** `over`: its last day passed, or every time did. `cancelled`: it was booked, and that meeting was called off. */
export type PollState = 'open' | 'over' | 'closed' | 'booked' | 'cancelled';
export const POLL_WORDS: Record<PollState, string> = {open: 'Open', over: 'Time is up', closed: 'Closed', booked: 'Booked', cancelled: 'Meeting cancelled'};

/** Whether it still takes answers. Pure. */
export function pollState(p: {closesAt: Date | null; closedAt: Date | null; booking: {status: string} | null; lastStart: Date | null}, now = new Date()): PollState {
  if (p.booking) return p.booking.status === 'CANCELLED' ? 'cancelled' : 'booked';
  if (p.closedAt) return 'closed';
  return (p.closesAt && p.closesAt <= now) || !p.lastStart || p.lastStart <= now ? 'over' : 'open';
}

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
  timeList: PollTimeView[];
  votes: {id: number; name: string; email: string; timeIds: number[]}[];
}

/* ------------------------------- in words ------------------------------- */

const format = (options: Intl.DateTimeFormatOptions, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat('en-GB', {...options, timeZone});
  } catch {
    return new Intl.DateTimeFormat('en-GB', {...options, timeZone: 'UTC'});
  }
};
/** "Monday 5 January at 10:00" */
export const pollWhen = (at: string, timeZone: string) =>
  `${format({weekday: 'long', day: 'numeric', month: 'long'}, timeZone).format(new Date(at))} at ${format({hour: '2-digit', minute: '2-digit'}, timeZone).format(new Date(at))}`;

export interface PollDay {
  date: string;
  times: {id: number; startsAt: string; label: string; count: string}[];
}

/** The times by day, as they read in one time zone. Pure. */
export function pollDays(times: readonly PollTimeView[], timeZone: string): PollDay[] {
  const day = format({weekday: 'long', day: 'numeric', month: 'long'}, timeZone);
  const hour = format({hour: '2-digit', minute: '2-digit'}, timeZone);
  const days: PollDay[] = [];
  for (const t of times) {
    const date = day.format(new Date(t.startsAt));
    if (days.at(-1)?.date !== date) days.push({date, times: []});
    days.at(-1)!.times.push({
      id: t.id,
      startsAt: t.startsAt,
      label: `${hour.format(new Date(t.startsAt))} to ${hour.format(new Date(t.endsAt))}`,
      count: t.names?.length ? t.names.join(', ') : t.count ? `${t.count} can come` : '',
    });
  }
  return days;
}
