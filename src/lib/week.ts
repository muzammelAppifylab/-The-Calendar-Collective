/** Weeks that start on the owner's day (Booking settings): 0 = Sunday … 6 = Saturday. Browser-safe and pure. */

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** The first day of the week holding `date` (both `YYYY-MM-DD`). */
export const weekStartOf = (date: string, weekStartsOn: number): string => {
  const back = (new Date(at(date)).getUTCDay() - weekStartsOn + 7) % 7;
  return new Date(at(date) - back * DAY).toISOString().slice(0, 10);
};

/** The weekdays in the order a week shows them. */
export const weekdaysFrom = (weekStartsOn: number): number[] => Array.from({length: 7}, (_, i) => (weekStartsOn + i) % 7);

const longDay = new Intl.DateTimeFormat(undefined, {weekday: 'long', timeZone: 'UTC'});
/** "Tuesday" (2024-01-07 was a Sunday). */
export const weekdayName = (weekday: number): string => longDay.format(new Date(Date.UTC(2024, 0, 7 + weekday)));
