/** Analytics' "Popular times" (`GET /site-api/analytics/popular-times`): its shape and the words about it. Browser-safe and pure. */

export interface PopularTime {
  /** 0 = Sunday … 6 = Saturday, by the service's own clock. */
  weekday: number;
  /** 0 to 23: a meeting counts in the hour it starts. */
  hour: number;
  meetings: number;
}

export interface PopularTimes {
  from: string;
  to: string;
  /** The services' time zone; null = they are in different ones (each meeting counts in its own), or nothing was counted. */
  timezone: string | null;
  /** Every meeting counted. */
  meetings: number;
  /** The hours with a meeting. */
  times: PopularTime[];
}

/** Equally busy hours named one by one; more than this, and none stands out. */
const MAX_NAMED = 3;

/** The busiest hours, in the week's order (`weekdays`); none when nothing was counted or no hour stands out. */
export function busiest(times: readonly PopularTime[], weekdays: readonly number[]): PopularTime[] {
  const most = Math.max(0, ...times.map(t => t.meetings));
  const top = times.filter(t => most > 0 && t.meetings === most).sort((a, b) => weekdays.indexOf(a.weekday) - weekdays.indexOf(b.weekday) || a.hour - b.hour);
  return top.length <= MAX_NAMED ? top : [];
}

/** Every hour from the first to the last with a meeting. */
export function hoursOf(times: readonly PopularTime[]): number[] {
  if (!times.length) return [];
  const hours = times.map(t => t.hour);
  const first = Math.min(...hours);
  return Array.from({length: Math.max(...hours) - first + 1}, (_, i) => first + i);
}

/** How full a cell is drawn: 0 (no meeting) to 4 (the busiest). */
export const levelOf = (meetings: number, most: number): number => (meetings <= 0 || most <= 0 ? 0 : Math.max(1, Math.ceil((meetings / most) * 4)));
