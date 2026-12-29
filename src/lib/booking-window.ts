/**
 * How far ahead a service can be booked when its days are counted in weekdays (Monday to Friday). Pure, on calendar dates
 * only, so summer time never matters; the server (`bookingSpan`) and the calendar on the page both ask it.
 */

/**
 * The calendar days from `today` (`YYYY-MM-DD`) to the `count`th weekday after it. Today isn't counted, as with calendar days
 * ("1 day ahead" is tomorrow): 1 from a Friday, Saturday or Sunday is Monday. 260 of them are at most 364 days.
 */
export function weekdaySpan(today: string, count: number): number {
  const [y, m, d] = today.split('-').map(Number);
  /** 0 = Monday … 6 = Sunday. */
  const day = (new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay() + 6) % 7;
  // Counted from the last weekday there was: Friday, at a weekend.
  const nth = Math.min(day, 4) + count;
  return Math.floor(nth / 5) * 7 + (nth % 5) - day;
}
