/**
 * Slot computation: PURE (no database, no clock of its own, no I/O), unit-tested in
 * `tests/slots.test.ts`. The routes load the appointment and the bookings that could clash,
 * then ask this module which starts are free.
 *
 * Rules, in order, for every candidate start:
 *   1. Candidates come from the day's hours in the APPOINTMENT's timezone: the date overrides
 *      for that date when there are any (closed = none), else the weekly hours of that weekday.
 *      Starts step by `slotStepMin` (default: the duration); the slot must END inside the range.
 *   2. Not before `now + minNoticeMin`; not after `now + bookingWindowDays`.
 *   3. Inside the requested range [rangeStart, rangeEnd).
 *   4. Capacity: bookings of THIS appointment at the SAME start take seats; `remaining` =
 *      capacity − taken, and a full slot is left out.
 *   5. Clashes: any other busy booking (another appointment of the host, or this appointment
 *      at a different start), widened by ITS buffers, must not overlap this slot widened by the
 *      appointment's buffers.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface WeeklyRange {
  weekday: number;
  startMin: number;
  endMin: number;
}

export interface OverrideRange {
  /** `YYYY-MM-DD` */
  date: string;
  /** null + null = closed that day. */
  startMin: number | null;
  endMin: number | null;
}

export interface BusyBooking {
  appointmentId: number;
  startsAt: Date;
  endsAt: Date;
  bufferBeforeMin: number;
  bufferAfterMin: number;
}

export interface SlotRules {
  appointmentId: number;
  durationMin: number;
  slotStepMin: number | null;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  capacity: number;
  minNoticeMin: number;
  bookingWindowDays: number;
  /** IANA zone the hours are written in. */
  timezone: string;
  weekly: WeeklyRange[];
  overrides: OverrideRange[];
}

export interface ComputedSlot {
  start: Date;
  end: Date;
  remaining: number;
}

/* ------------------------------ time zones ------------------------------ */

const FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = FORMATTERS.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    // Small and public: at most a few hundred zones exist.
    if (FORMATTERS.size > 500) FORMATTERS.clear();
    FORMATTERS.set(timeZone, f);
  }
  return f;
}

/** True for a zone this runtime knows (`Europe/London`, `UTC`). */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(value)) return false;
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallTime(instant: number, timeZone: string): WallTime {
  const parts: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(instant))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour! % 24, minute: parts.minute!, second: parts.second!};
}

/** How far the zone's wall clock is ahead of UTC at `instant`, in ms. */
function offsetAt(instant: number, timeZone: string): number {
  const w = wallTime(instant, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** The instant when the wall clock in `timeZone` shows `date` + `minutes` after midnight. */
export function zonedToUtc(date: string, minutes: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, 0, 0) + minutes * MINUTE;
  const first = offsetAt(guess - 0, timeZone);
  let instant = guess - first;
  const second = offsetAt(instant, timeZone);
  if (second !== first) instant = guess - second;
  return new Date(instant);
}

/** The `YYYY-MM-DD` date at `instant` in `timeZone`. */
export function dateIn(instant: Date | number, timeZone: string): string {
  const w = wallTime(typeof instant === 'number' ? instant : instant.getTime(), timeZone);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

/** `HH:MM` at `instant` in `timeZone`. */
export function timeIn(instant: Date | number, timeZone: string): string {
  const w = wallTime(typeof instant === 'number' ? instant : instant.getTime(), timeZone);
  return `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
}

/** `2026-11-02` + 3 → `2026-11-05` (calendar arithmetic, no zone). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a calendar date. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

/** A real calendar date (`2026-02-30` is not). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return addDays(value, 0) === value;
}

/** Whole days from `a` to `b` (calendar dates). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
}

/* -------------------------------- slots -------------------------------- */

/** The open ranges (minutes) of one local date. */
export function rangesFor(rules: Pick<SlotRules, 'weekly' | 'overrides'>, date: string): Array<[number, number]> {
  const overrides = rules.overrides.filter(o => o.date === date);
  if (overrides.length) {
    return overrides
      .filter((o): o is OverrideRange & {startMin: number; endMin: number} => o.startMin !== null && o.endMin !== null && o.startMin < o.endMin)
      .map(o => [o.startMin, o.endMin] as [number, number])
      .sort((a, b) => a[0] - b[0]);
  }
  const weekday = weekdayOf(date);
  return rules.weekly
    .filter(w => w.weekday === weekday && w.startMin < w.endMin)
    .map(w => [w.startMin, w.endMin] as [number, number])
    .sort((a, b) => a[0] - b[0]);
}

/**
 * Every bookable slot of `rules` that starts in [rangeStart, rangeEnd), with the seats left.
 * `busy` = the active bookings that could clash (this appointment's and the host's others).
 * Sorted by start; at most `limit` slots.
 */
export function computeSlots(
  rules: SlotRules,
  busy: readonly BusyBooking[],
  range: {start: Date; end: Date},
  now: Date,
  limit = 5000
): ComputedSlot[] {
  const duration = rules.durationMin * MINUTE;
  const step = Math.max(5, rules.slotStepMin ?? rules.durationMin) * MINUTE;
  const earliest = Math.max(range.start.getTime(), now.getTime() + rules.minNoticeMin * MINUTE);
  const latest = Math.min(range.end.getTime(), now.getTime() + rules.bookingWindowDays * DAY + 1);
  if (!(duration > 0) || earliest >= latest) return [];

  const before = rules.bufferBeforeMin * MINUTE;
  const after = rules.bufferAfterMin * MINUTE;

  // Seats taken at an exact start of THIS appointment; everything else is a clash.
  const taken = new Map<number, number>();
  const clashes: Array<[number, number]> = [];
  for (const b of busy) {
    const s = b.startsAt.getTime();
    if (b.appointmentId === rules.appointmentId) taken.set(s, (taken.get(s) ?? 0) + 1);
    clashes.push([s - b.bufferBeforeMin * MINUTE, b.endsAt.getTime() + b.bufferAfterMin * MINUTE]);
  }
  const sameStartSelf = (b: BusyBooking, start: number) => b.appointmentId === rules.appointmentId && b.startsAt.getTime() === start;

  // Local dates that can hold a start inside [earliest, latest): one day of margin each side.
  const firstDate = addDays(dateIn(earliest, rules.timezone), -1);
  const lastDate = addDays(dateIn(latest, rules.timezone), 1);
  const out: ComputedSlot[] = [];
  const seen = new Set<number>();

  for (let date = firstDate, guard = 0; date <= lastDate && guard < 400; date = addDays(date, 1), guard++) {
    for (const [from, to] of rangesFor(rules, date)) {
      const windowStart = zonedToUtc(date, from, rules.timezone).getTime();
      const windowEnd = zonedToUtc(date, to, rules.timezone).getTime();
      for (let start = windowStart; start + duration <= windowEnd; start += step) {
        if (start < earliest || start >= latest || seen.has(start)) continue;
        const end = start + duration;
        const remaining = rules.capacity - (taken.get(start) ?? 0);
        if (remaining <= 0) continue;
        const lo = start - before;
        const hi = end + after;
        let clash = false;
        for (let i = 0; i < busy.length; i++) {
          if (sameStartSelf(busy[i]!, start)) continue;
          const [bs, be] = clashes[i]!;
          if (bs < hi && be > lo) {
            clash = true;
            break;
          }
        }
        if (clash) continue;
        seen.add(start);
        out.push({start: new Date(start), end: new Date(end), remaining});
        if (out.length >= limit) return out.sort((a, b) => a.start.getTime() - b.start.getTime());
      }
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Groups slots by their local date in `timeZone` (for the visitor's calendar). */
export function groupByDate(slots: readonly ComputedSlot[], timeZone: string) {
  const days = new Map<string, {start: string; end: string; time: string; remaining: number}[]>();
  for (const slot of slots) {
    const date = dateIn(slot.start, timeZone);
    let list = days.get(date);
    if (!list) days.set(date, (list = []));
    list.push({start: slot.start.toISOString(), end: slot.end.toISOString(), time: timeIn(slot.start, timeZone), remaining: slot.remaining});
  }
  return [...days].map(([date, list]) => ({date, slots: list}));
}
