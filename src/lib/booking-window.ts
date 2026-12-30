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

/**
 * Hours at the weekend only (`open`: 0 = Sunday … 6 = Saturday): how far ahead it must be bookable for a day to be in reach
 * whatever day it is, or null when it is, or when a weekday is open too. Today isn't counted: its hours may be over.
 */
export function weekendNeeds(open: readonly number[], count: number, weekdays: boolean): number | null {
  if (!open.length || open.some(d => d >= 1 && d <= 5)) return null;
  const reaches = (n: number) =>
    // 1 March 2026 is a Sunday.
    Array.from({length: 7}, (_, d) => d).every(d => {
      const span = weekdays ? weekdaySpan(`2026-03-0${d + 1}`, n) : n;
      return open.some(o => ((o - d + 6) % 7) + 1 <= span);
    });
  if (reaches(count)) return null;
  let need = count + 1;
  while (!reaches(need)) need += 1;
  return need;
}
