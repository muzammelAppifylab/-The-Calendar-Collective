/**
 * Analytics' shared shapes and limits (docs/CALENDLY-PARITY-DESIGN.md step 2.7): what
 * `GET /site-api/analytics` answers with and the rules the dashboard's range picker mirrors.
 * Browser-safe: no server code. docs/API.md has the request and the answer.
 *
 * What a day counts, each on the day it HAPPENED (in `STATS_TIMEZONE`), never moved later:
 *   created      bookings made that day (unpaid holds that ran out or whose payment failed are not counted);
 *   cancelled    bookings the invitee or a host cancelled that day;
 *   rescheduled  bookings moved to another time that day (a booking moved twice in one day counts once);
 *   noShow       bookings a host marked as a no-show that day.
 */

/**
 * The zone analytics' days are in: the `stats-rollup` schedule's `tz` in background.json (a test keeps
 * the two the same). UTC: the site has no zone of its own, and UTC has no summer-time days of 23 or 25
 * hours. Changing it: change both, then set `platform_settings.stats_through` to NULL so the next run
 * builds the last 90 days again in the new zone (older days stay in the old one).
 */
export const STATS_TIMEZONE = 'UTC';

export const ANALYTICS_LIMITS = {
  /** Days in one read (from and to included). */
  rangeDays: 366,
  /** Days the read counts live from `bookings` when the rollup is behind (today, and the days since its last run). */
  liveDays: 7,
  /** Days the rollup's first run builds (and the most it ever goes back). */
  backfillDays: 90,
  /** Rows in each breakdown (by appointment, by host), most bookings first. */
  breakdownRows: 100,
} as const;

/** The four counts of a day, an appointment, a host or the whole range. */
export interface StatCounts {
  created: number;
  cancelled: number;
  rescheduled: number;
  noShow: number;
}

export const STAT_KEYS = ['created', 'cancelled', 'rescheduled', 'noShow'] as const satisfies readonly (keyof StatCounts)[];

export const STAT_LABELS: Record<keyof StatCounts, {label: string; help: string}> = {
  created: {label: 'Booked', help: 'Bookings made, on the day they were made.'},
  cancelled: {label: 'Cancelled', help: 'Bookings the invitee or a host cancelled, on the day they were cancelled.'},
  rescheduled: {label: 'Rescheduled', help: 'Bookings moved to another time, on the day they were moved.'},
  noShow: {label: 'No-shows', help: 'Bookings marked as a no-show, on the day they were marked.'},
};

export interface AnalyticsDay extends StatCounts {
  /** `YYYY-MM-DD` in `STATS_TIMEZONE`. */
  day: string;
}

export interface AnalyticsAppointmentRow extends StatCounts {
  id: number;
  /** null: the appointment was deleted. */
  title: string | null;
  tag: number | null;
}

export interface AnalyticsHostRow extends StatCounts {
  id: number;
  /** null: the account was deleted. */
  name: string | null;
}

export interface AnalyticsReport {
  /** The range read, `YYYY-MM-DD` in `timezone`, both included. */
  from: string;
  to: string;
  timezone: string;
  /** `all` (every booking) or `own` (bookings of appointments they host or are booked with). */
  /** `group`: their own, and the team they look after. */
  scope: 'all' | 'group' | 'own';
  summary: StatCounts;
  /** Every day of the range, oldest first (zeros included). */
  series: AnalyticsDay[];
  /** Up to `breakdownRows`, most booked first. `more`: there were more. */
  appointments: {items: AnalyticsAppointmentRow[]; more: boolean};
  /** Bookings each host was booked with (a collective booking counts for each). Own scope: only theirs. */
  hosts: {items: AnalyticsHostRow[]; more: boolean};
  /**
   * Days in the range that are not counted yet: the rollup is more than `liveDays` behind (it was paused, or
   * its first run is still building). null = every day is counted.
   */
  gap: {from: string; to: string} | null;
  /** The first day analytics has numbers for (days before it read as zero); null = the rollup never ran. */
  countsFrom: string | null;
}

/** The empty counts. */
export const zeroCounts = (): StatCounts => ({created: 0, cancelled: 0, rescheduled: 0, noShow: 0});
