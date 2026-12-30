import type {OwnTexts} from './own-texts';

/**
 * What clients say after a visit (Booking settings › Ratings, off by default): 1 to 5 stars and an optional comment. Shared
 * by the Site API (src/server/ratings.ts), the rating page and the dashboard. Browser-safe: no server imports.
 */
export const RATING_LIMITS = {
  comment: 1000,
  /** Days a client may change what they said. */
  changeDays: 7,
  /** Days after the visit it can still be rated. */
  rateDays: 60,
  /** Somebody who comes often is asked at most once in this many days. */
  askAgainDays: 90,
  /** The booking page shows an average once this many different clients rated the service. */
  publicFrom: 5,
  /** This many stars or fewer: the hosts are told. */
  low: 2,
} as const;

/** Best first, as the page lists them. `key`: as a client reads it. */
export const STARS = [
  {value: 5, label: 'Excellent', key: 'rate.excellent'},
  {value: 4, label: 'Good', key: 'rate.good'},
  {value: 3, label: 'Okay', key: 'rate.okay'},
  {value: 2, label: 'Not good', key: 'rate.poor'},
  {value: 1, label: 'Bad', key: 'rate.bad'},
] as const;

export const starsWord = (stars: number) => STARS.find(s => s.value === stars)?.label ?? '';

/** `4 of 5 · Good` */
export const starsText = (stars: number) => `${stars} of 5 · ${starsWord(stars)}`;

/** `4.8` (a whole number stays whole: `5`); `4,8` where a language writes it so. */
export const averageText = (average: number, tag = 'en-GB') => new Intl.NumberFormat(tag, {maximumFractionDigits: 1}).format(average);

const DAY = 86_400_000;

/** Whether a visit that is on can be rated now: `early` (not over yet), `open`, or `over` (too late to rate, or to change it). Pure. */
export function rateState(v: {endsAt: Date; ratedAt: Date | null}, now = Date.now()): 'early' | 'open' | 'over' {
  if (v.ratedAt) return now < v.ratedAt.getTime() + RATING_LIMITS.changeDays * DAY ? 'open' : 'over';
  if (v.endsAt.getTime() > now) return 'early';
  return now < v.endsAt.getTime() + RATING_LIMITS.rateDays * DAY ? 'open' : 'over';
}

/** What the rating page shows (`GET /site-api/ratings/:ref`): the visit, and what this client said. */
export interface RatePage {
  title: string;
  /** Written in the other languages the owner offers (own-texts.ts); only then. */
  texts?: OwnTexts;
  startsAt: string;
  timezone: string;
  state: 'open' | 'over';
  rating: {stars: number; comment: string; changeUntil: string} | null;
  /** What the visit was booked in; missing = the site's default. */
  language?: string;
}

/** What staff see on a booking. */
export interface BookingRating {
  stars: number;
  comment: string;
  at: string;
}

/** A service's average, shown to everybody when the owner ticked it. */
export interface PublicRating {
  average: number;
  count: number;
}

export interface RatingRow {
  id: number;
  /** null: deleted since. */
  name: string | null;
  average: number;
  count: number;
}

/** What one client wrote, in Analytics: whoever sees the booking sees this. */
export interface RatingSaid {
  id: number;
  stars: number;
  comment: string;
  /** When the visit was. */
  startsAt: string;
  service: string;
  /** null: they left no name. */
  client: string | null;
}

/** `GET /site-api/analytics/ratings`: of the visits in these days. */
export interface RatingReport {
  from: string;
  to: string;
  average: number | null;
  count: number;
  low: number;
  services: RatingRow[];
  hosts: RatingRow[];
  /** The newest visits a client wrote something about. */
  said: RatingSaid[];
}
