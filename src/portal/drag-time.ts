/** Pure rules for dragging a booking on the staff calendar (screens/calendar-drag.tsx). Times are wall-clock minutes of a day, in the browser's zone. */
import type {SlotDay} from '../lib/booking';

/** Without the free times yet, a drop lands on a quarter of an hour. */
const STEP = 15;
/** How far from a free time the pointer still takes it. */
const NEAR = 30;

export type DropTime = {day: string; minute: number; start: string; state: 'free' | 'taken' | 'unknown'};

const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Where a booking let go at `minute` of `day` (`YYYY-MM-DD`) lands: the nearest free time, else a quarter of an hour that is taken (or not known yet, `days` null: the server decides). */
export function dropTime(days: SlotDay[] | null, day: string, minute: number): DropTime {
  if (days) {
    let best: {minute: number; start: string} | undefined;
    for (const slot of days.find(d => d.date === day)?.slots ?? []) {
      const at = minuteOf(slot.time);
      if (Math.abs(at - minute) <= NEAR && (!best || Math.abs(at - minute) < Math.abs(best.minute - minute))) best = {minute: at, start: slot.start};
    }
    if (best) return {day, minute: best.minute, start: best.start, state: 'free'};
  }
  const snapped = Math.min(24 * 60 - STEP, Math.max(0, Math.round(minute / STEP) * STEP));
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return {day, minute: snapped, start: new Date(y, m - 1, d, 0, snapped).toISOString(), state: days ? 'taken' : 'unknown'};
}
