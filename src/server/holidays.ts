/**
 * Public holidays by country, for "Add public holidays" on Availability. The dates are data made from the MIT-licensed
 * `holidays` package (scripts/make-holidays.py writes `holidays/data.json`, its licence beside it); nothing is asked of
 * another site when a host opens the list. A government can still move a day, so the host always sees and ticks the list.
 */

interface HolidayData {
  source: string;
  from: number;
  to: number;
  /** `[name, dates, regions?]`: regions only when it is not a holiday of the whole country. */
  countries: Record<string, Array<[string, string[], string[]?]>>;
}

export interface Holiday {
  date: string;
  name: string;
  /** The regions that keep it (by name), or [] when it is the whole country's. */
  regions: string[];
}

let loaded: Promise<HolidayData> | undefined;

/** Read once per isolate, and only when somebody opens the list: as text, so it costs nothing until then. */
export const holidayData = (): Promise<HolidayData> =>
  (loaded ??= import('./holidays/data.json?raw').then(m => JSON.parse(m.default) as HolidayData));

/** A country's holidays of `years`, by date; null = no such country. A date with two holidays is listed once per name. */
export async function holidaysOf(country: string, years: readonly number[]): Promise<Holiday[] | null> {
  const {countries} = await holidayData();
  if (!Object.hasOwn(countries, country)) return null;
  const wanted = new Set(years.map(String));
  return countries[country]!
    .flatMap(([name, dates, regions]) => dates.filter(d => wanted.has(d.slice(0, 4))).map(date => ({date, name, regions: regions ?? []})))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.regions.length - b.regions.length));
}
