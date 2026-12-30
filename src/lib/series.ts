import type {BookingStatus} from './booking';
import type {OwnTexts} from './own-texts';

/** A service whose clients may repeat a booking: how often, and on which days. Shared by the booking page and the server. */

export const EVERY = ['WEEK', 'TWO_WEEKS', 'MONTH'] as const;
export type Every = (typeof EVERY)[number];
export const isEvery = (value: unknown): value is Every => (EVERY as readonly unknown[]).includes(value);

export const EVERY_LABELS: Record<Every, string> = {WEEK: 'Every week', TWO_WEEKS: 'Every 2 weeks', MONTH: 'Every month'};

/** Visits a client may book at once, the first included. */
export const SERIES_LIMITS = {min: 2, max: 24} as const;

/** One date of a repeat, as the page shows it before booking. */
export interface RepeatVisit {
  start: string;
  end: string;
  /** `taken`: somebody else's now. `closed`: not a time people can book (a day off, too far ahead). */
  state: 'free' | 'taken' | 'closed';
}

export interface RepeatAnswer {
  visits: RepeatVisit[];
  /** A service whose hosts take turns: false = nobody is free on every date; the free ones shown are all with the same person. */
  sameHost: boolean;
}

/** Bookings made together, as the page shows them afterwards. */
export interface BookedSet {
  kind: 'SERIES' | 'CHAIN';
  every: Every | null;
  visits: {title: string; start: string; end: string}[];
}

/** `GET /site-api/visits/:token`: bookings made in one go, for the client whose link it is. */
export interface Visits {
  kind: 'SERIES' | 'CHAIN';
  every: Every | null;
  visits: {
    title: string;
    /** The title in other languages. */
    texts?: OwnTexts;
    startsAt: string;
    endsAt: string;
    timezone: string;
    status: BookingStatus;
    /** The one this link is for. */
    current: boolean;
    /** Its own manage page; null = cancelled, or not confirmed by email yet. */
    path: string | null;
    canCancel: boolean;
    canMove: boolean;
  }[];
}

/** `GET /site-api/visits/admin/:id`: the same for staff. `left`: how many are still to come. */
export interface StaffVisits {
  kind: Visits['kind'];
  every: Every | null;
  visits: {id: number; title: string; startsAt: string; status: BookingStatus}[];
  left: number;
  /** Cancelling all that are left emails the client, unless staff choose otherwise: one service that does so is enough. */
  notifies: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The days (`YYYY-MM-DD`) of `count` visits, the first on `date`. Monthly: the same day number, and a month without it
 * uses its last day (31 January, 28 February, 31 March).
 */
export function seriesDates(date: string, every: Every, count: number): string[] {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return Array.from({length: count}, (_, i) => {
    if (every === 'MONTH') {
      const first = new Date(Date.UTC(year, month - 1 + i, 1));
      const last = new Date(Date.UTC(year, month + i, 0)).getUTCDate();
      return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
    }
    return new Date(Date.UTC(year, month - 1, day + i * (every === 'WEEK' ? 7 : 14))).toISOString().slice(0, 10);
  });
}
