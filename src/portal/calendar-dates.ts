/**
 * Pure date helpers for the bookings calendar, in the admin's browser zone (the same zone
 * the list uses). Weeks start on the owner's day (`weekStartsOn`, 0 = Sunday, Booking settings), like the
 * server's "This week". Kept apart from the (lazy) screen so the route's loader can warm the same range the screen asks for.
 */
import {localDateKey} from './booking-shared';

export type CalendarMode = 'month' | 'week' | 'day';
export const CALENDAR_MODES: CalendarMode[] = ['month', 'week', 'day'];

/** What the calendar opens in: the week, or on a phone (as in bookings-calendar.css) the day. */
export const firstMode = (): CalendarMode => (window.matchMedia('(max-width: 640px)').matches ? 'day' : 'week');

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** The first day of the week holding `d`. */
export const startOfWeek = (d: Date, weekStartsOn = 1) => addDays(startOfDay(d), -((d.getDay() - weekStartsOn + 7) % 7));

/** The days a mode shows around `anchor`: 42 for a month grid (6 weeks), 7 for a week, 1 for a day. */
export function visibleDays(mode: CalendarMode, anchor: Date, weekStartsOn = 1): Date[] {
  const first =
    mode === 'month' ? startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1), weekStartsOn) : mode === 'week' ? startOfWeek(anchor, weekStartsOn) : startOfDay(anchor);
  const count = mode === 'month' ? 42 : mode === 'week' ? 7 : 1;
  return Array.from({length: count}, (_, i) => addDays(first, i));
}

/** The `from` / `to` dates (inclusive, YYYY-MM-DD) the calendar route is asked for. */
export function visibleRange(mode: CalendarMode, anchor: Date, weekStartsOn = 1): {from: string; to: string} {
  const days = visibleDays(mode, anchor, weekStartsOn);
  return {from: localDateKey(days[0]!), to: localDateKey(days.at(-1)!)};
}

/** The next / previous month, week or day. A month opens on today when it holds it, else on its first day. */
export function stepAnchor(mode: CalendarMode, anchor: Date, by: 1 | -1, today = startOfDay(new Date())): Date {
  if (mode === 'month') {
    const first = new Date(anchor.getFullYear(), anchor.getMonth() + by, 1);
    return first.getMonth() === today.getMonth() && first.getFullYear() === today.getFullYear() ? today : first;
  }
  return addDays(anchor, mode === 'week' ? 7 * by : by);
}

const monthTitle = new Intl.DateTimeFormat(undefined, {
  month: 'long',
  year: 'numeric',
});
const dayTitle = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const weekTitle = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** "November 2026", "Nov 16 – 22, 2026", "Thursday, November 19, 2026", as the reader's language writes them. */
export function calendarTitle(mode: CalendarMode, anchor: Date, weekStartsOn = 1): string {
  if (mode === 'month') return monthTitle.format(anchor);
  if (mode === 'day') return dayTitle.format(anchor);
  const days = visibleDays('week', anchor, weekStartsOn);
  return weekTitle.formatRange(days[0]!, days[6]!);
}
