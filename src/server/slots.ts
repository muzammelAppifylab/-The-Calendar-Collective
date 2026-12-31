/**
 * Slot computation: PURE (no database, no clock of its own, no I/O), unit-tested in
 * `tests/slots.test.ts`. The slot route reads the host's booked intervals in ONE query
 * (`loadIntervals`, `routes/appointments.ts`), then asks this module which starts are free.
 *
 * Rules, in order, for every candidate start:
 *   1. Candidates come from the day's hours in the appointment's timezone (its schedule's, when it
 *      links one; the caller resolves which hours apply): the date overrides
 *      for that date when there are any (closed = none), else the weekly hours of that weekday.
 *      Starts step by `slotStepMin` (default: the duration); the slot must END inside the range. Hours to 24:00 go on in
 *      those of the next date from 00:00: a slot may cross midnight, and is one of the date it starts on.
 *      On a day of a trip (`trips`) the hours are read in the trip's zone. A team service's `extra` windows are added.
 *      `startTimes: 'FIT'`: on a day something is already in the way of, only the starts that touch it, or an edge of the
 *      hours, so no gap is left that nobody can book (`fitStarts`).
 *   2. Not before `now + minNoticeMin`; not after `now + bookingWindowDays` (`windowWeekdays`: that many weekdays), or only from `bookingFrom` to
 *      `bookingUntil` (whole days in `timezone`) when it has dates, at most a year from now.
 *   3. Inside the requested range [rangeStart, rangeEnd).
 *   4. Capacity: intervals with the SAME seat (this appointment, this start) take seats;
 *      `remaining` = capacity − taken, and a full slot is left out.
 *   5. Clashes: any other interval of the host (buffers included) and any of their busy time (time
 *      off, `busy_blocks`) must not overlap this slot widened by the appointment's buffers.
 *   6. Meeting limits: a slot that would START a new meeting is left out when its day, week
 *      (from Monday), month or year, in the appointment's zone, already holds the most meetings (or minutes of
 *      meetings) the appointment, the host, or one of the host's limits over several services allows. A seat in a group
 *      slot that already has people is not a new meeting. (On a trip, days stay the appointment's own.)
 *
 * `explainStart` answers why one start is not offered, from the same pieces the sweep uses.
 *
 * Pooled appointments (`computePoolSlots`, step 2.1): every host of the pool is swept on their own
 * intervals and limits, then round robin offers the UNION of their free starts and collective the
 * INTERSECTION. Round robin's ranking (`countingHosts`, `rankHosts`) and the reset of its counts
 * (`poolChanged`) are here too, pure.
 *
 * The sweep: candidates and intervals are sorted once, then walked together, so the cost is
 * O(c + b) after the sorts instead of O(c × b). The database keeps a host's booked intervals
 * from overlapping unless they share a seat (`booking_hosts_no_overlap`), so merged blocks each
 * belong to one seat; busy time may overlap anything, and is never a seat.
 */

import {weekdaySpan} from '../lib/booking-window';

const MINUTE = 60_000;
const DAY_MIN = 24 * 60;
const DAY = DAY_MIN * MINUTE;
/** Nothing is bookable further ahead than this, whatever dates a service has (`BOOKING_LIMITS.bookingWindowDays.max`). */
const MAX_AHEAD_DAYS = 365;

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

/** Most meetings a day, a week (Monday to Sunday), a month and a year, and most minutes of meetings; null = no limit. */
export interface MeetingLimits {
  day: number | null;
  week: number | null;
  month: number | null;
  year?: number | null;
  dayMinutes?: number | null;
  weekMinutes?: number | null;
  monthMinutes?: number | null;
}

/** One limit of a host over some of their services together. */
export interface LimitGroupRule {
  id: number;
  services: number[];
  limits: MeetingLimits;
}

/** Days (both included) a schedule's hours are read in another zone. */
export interface Trip {
  from: string;
  until: string;
  timezone: string;
}

export interface ExtraRange {
  /** `YYYY-MM-DD` */
  date: string;
  startMin: number;
  endMin: number;
}

/** Meetings already in a year, of this appointment and of the host in all: counted by the database, a year is too many rows. */
export type YearCounts = Record<number, {own: number; all: number}>;

export const NO_LIMITS: MeetingLimits = {day: null, week: null, month: null};

/**
 * Time a host has booked (a `booking_hosts` row). `appointmentId` + `startMs` is the seat: the seats
 * of one group slot share it, and may share the time. `from` / `to` include the booking's buffers.
 * `busy`: time the host can't be booked that is not a meeting (time off, a `busy_blocks` row): it
 * blocks every slot it touches, takes no seat and never counts toward a meeting limit.
 */
export interface Interval {
  appointmentId: number;
  startMs: number;
  from: number;
  to: number;
  busy?: boolean;
  /** Kept for somebody filling in the form: it blocks, but it is no meeting yet (no limit, nothing to fit next to). */
  held?: boolean;
  /** The meeting's own length (buffers not counted), when a limit counts minutes. */
  minutes?: number;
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
  /** `bookingWindowDays` counts Mondays to Fridays, in `timezone`. */
  windowWeekdays?: boolean;
  /** The first and last day it can be booked, in `timezone`: both set, they replace `bookingWindowDays`. */
  bookingFrom?: string | null;
  bookingUntil?: string | null;
  /** IANA zone the hours (and the limits' days, weeks and months) are written in. */
  timezone: string;
  weekly: WeeklyRange[];
  overrides: OverrideRange[];
  /** This appointment's meeting limits (default: none). */
  limits?: MeetingLimits;
  /** The host's meeting limits across all their appointments (default: none). */
  hostLimits?: MeetingLimits | null;
  /** The host's limits over several services, those this appointment is one of. */
  groups?: LimitGroupRule[];
  /** Counted elsewhere (else from the intervals). */
  years?: YearCounts;
  trips?: Trip[];
  extra?: ExtraRange[];
  /** `STEP` (default) or `FIT`. */
  startTimes?: 'STEP' | 'FIT';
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

/** The instant the wall clock shows this. For a time it skips (the clocks go forward) two: read with the offset from `after` the change, and from `before` it. */
function instantsOf(date: string, minutes: number, timeZone: string): {after: number; before: number} {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, 0, 0) + minutes * MINUTE;
  const first = offsetAt(guess, timeZone);
  const second = offsetAt(guess - first, timeZone);
  const shown = second === first ? first : offsetAt(guess - second, timeZone) === second ? second : null;
  return shown === null ? {after: guess - Math.max(first, second), before: guess - Math.min(first, second)} : {after: guess - shown, before: guess - shown};
}

/**
 * The instant when the wall clock in `timeZone` shows `date` + `minutes` after midnight. A time the clocks skip is as much
 * later (02:30 → 03:30), as a browser and Postgres read it; one that comes twice is one of the two.
 */
export const zonedToUtc = (date: string, minutes: number, timeZone: string): Date => new Date(instantsOf(date, minutes, timeZone).before);

/** When hours until `minutes` are over: as `zonedToUtc`, but inside the hour the clocks skip they end as it begins. */
function closesAt(date: string, minutes: number, timeZone: string): number {
  const {after, before} = instantsOf(date, minutes, timeZone);
  if (after === before) return before;
  // The first of the two is before the change, the second is not: the first minute of the new offset, between them.
  let [lo, hi] = [after, before];
  const offset = offsetAt(hi, timeZone);
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / MINUTE / 2) * MINUTE;
    if (offsetAt(mid, timeZone) === offset) hi = mid;
    else lo = mid;
  }
  return hi;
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

/** The zone the hours of `date` are read in: the trip's that covers it, else the rules' own. */
export const zoneOn = (rules: Pick<SlotRules, 'timezone' | 'trips'>, date: string): string =>
  rules.trips?.find(t => t.from <= date && date <= t.until)?.timezone ?? rules.timezone;

type Hours = Pick<SlotRules, 'weekly' | 'overrides' | 'timezone' | 'trips' | 'extra'>;

/** The hours of one date alone, as instants, the extra ones joined to those they touch. */
function hoursOn(rules: Hours, date: string): Array<[number, number]> {
  const inZone = (zone: string) => ([from, to]: [number, number]): [number, number] => [zonedToUtc(date, from, zone).getTime(), closesAt(date, to, zone)];
  // The clocks may skip all of a range.
  const some = ([from, to]: [number, number]) => from < to;
  const own = rangesFor(rules, date).map(inZone(zoneOn(rules, date))).filter(some);
  const extra = (rules.extra ?? []).filter(e => e.date === date);
  if (!extra.length) return own;
  const all = [...own, ...extra.map(e => inZone(rules.timezone)([e.startMin, e.endMin])).filter(some)].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [from, to] of all) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** When a meeting may start and must be over: `[from, to]`. `last`: starts are this date's before it (`to`, or midnight). */
export type OpenWindow = [from: number, to: number, last: number];

/**
 * The open windows of one date as instants. One until 24:00 goes on in the next date's that opens then, so a meeting may cross
 * midnight. (No meeting is long enough to reach a third date.)
 */
export function windowsOn(rules: Hours, date: string): OpenWindow[] {
  const own = hoursOn(rules, date);
  const late = own.length > 0 && (rangesFor(rules, date).some(([, to]) => to === DAY_MIN) || rules.extra?.some(e => e.date === date && e.endMin === DAY_MIN));
  const next = late ? hoursOn(rules, addDays(date, 1)) : [];
  return own.map(([from, to]) => [from, next.find(([opens]) => opens === to)?.[1] ?? to, to]);
}

/** The Monday of `date`'s week (weeks run Monday to Sunday). */
export const weekOf = (date: string): string => addDays(date, -((weekdayOf(date) + 6) % 7));

/** The first day of `date`'s month. */
export const monthOf = (date: string): string => `${date.slice(0, 7)}-01`;

const nextMonth = (first: string): string => {
  const [y, m] = first.split('-').map(Number);
  return m === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, '0')}-01`;
};

/** The [start, end) instants of the day, week, month and year holding the local `date` in `timeZone`. */
export function periodsOf(date: string, timeZone: string) {
  const at = (d: string) => zonedToUtc(d, 0, timeZone);
  const week = weekOf(date);
  const month = monthOf(date);
  const year = Number(date.slice(0, 4));
  return {
    day: {start: at(date), end: at(addDays(date, 1))},
    week: {start: at(week), end: at(addDays(week, 7))},
    month: {start: at(month), end: at(nextMonth(month))},
    year: {start: at(`${year}-01-01`), end: at(`${year + 1}-01-01`)},
  };
}

export const hasLimit = (l: MeetingLimits | null | undefined): l is MeetingLimits =>
  Boolean(l && (l.day || l.week || l.month || l.year || l.dayMinutes || l.weekMinutes || l.monthMinutes));
export const hasMinuteLimit = (l: MeetingLimits | null | undefined) => Boolean(l && (l.dayMinutes || l.weekMinutes || l.monthMinutes));

/**
 * The instants whose intervals a slot read over `range` needs: a day either side (buffers and
 * durations reach at most 16 hours past a start), widened to whole weeks or months when a weekly or
 * monthly limit counts meetings outside the range. (A yearly one is counted by the database: `YearCounts`.) `others`: more
 * limits that count, those of a pool's hosts.
 */
export function intervalWindow(
  rules: Pick<SlotRules, 'timezone' | 'limits' | 'hostLimits' | 'groups'>,
  range: {start: Date; end: Date},
  others: readonly (MeetingLimits | null)[] = []
): {start: Date; end: Date} {
  let start = range.start.getTime() - DAY;
  let end = range.end.getTime() + DAY;
  const limits = [rules.limits, rules.hostLimits, ...(rules.groups ?? []).map(g => g.limits), ...others].filter(hasLimit);
  if (limits.length) {
    const first = periodsOf(dateIn(range.start, rules.timezone), rules.timezone);
    const last = periodsOf(dateIn(range.end.getTime() - 1, rules.timezone), rules.timezone);
    if (limits.some(l => l.week || l.weekMinutes)) {
      start = Math.min(start, first.week.start.getTime());
      end = Math.max(end, last.week.end.getTime());
    }
    if (limits.some(l => l.month || l.monthMinutes)) {
      start = Math.min(start, first.month.start.getTime());
      end = Math.max(end, last.month.end.getTime());
    }
  }
  return {start: new Date(start), end: new Date(end)};
}

const seatOf = (appointmentId: number, startMs: number) => `${appointmentId}:${startMs}`;
/** The seat of busy time: no candidate's seat is ever this, so busy time always clashes. */
const BUSY = 'busy';

type Tally = Map<string, {meetings: number; minutes: number}>;

/** Meetings (distinct seats) and their minutes per period: `a|d|2026-11-02`, `h|w|2026-11-02`, `g7|m|2026-11-01`, `h|y|2026`… */
function tallyMeetings(rules: SlotRules, intervals: readonly Interval[]): Tally {
  const tally: Tally = new Map();
  const seen = new Set<string>();
  const bump = (key: string, minutes: number) => {
    const was = tally.get(key);
    if (was) {
      was.meetings++;
      was.minutes += minutes;
    } else tally.set(key, {meetings: 1, minutes});
  };
  for (const iv of intervals) {
    if (iv.busy || iv.held) continue;
    const seat = seatOf(iv.appointmentId, iv.startMs);
    if (seen.has(seat)) continue;
    seen.add(seat);
    const minutes = iv.minutes ?? Math.round((iv.to - iv.startMs) / MINUTE);
    const who = ['h', ...(iv.appointmentId === rules.appointmentId ? ['a'] : []), ...(rules.groups ?? []).filter(g => g.services.includes(iv.appointmentId)).map(g => `g${g.id}`)];
    for (const p of Object.values(periodKeys(dateIn(iv.startMs, rules.timezone)))) for (const w of who) bump(`${w}|${p}`, minutes);
  }
  return tally;
}

const periodKeys = (date: string) => ({day: `d|${date}`, week: `w|${weekOf(date)}`, month: `m|${monthOf(date)}`, year: `y|${date.slice(0, 4)}`});

/** A limit a new meeting would pass: whose, over which period, counted in meetings or in minutes. */
export interface LimitHit {
  who: 'service' | 'host' | 'group';
  period: 'day' | 'week' | 'month' | 'year';
  unit: 'meetings' | 'minutes';
  max: number;
  /** `group`: which one. */
  group?: number;
}

/** What counts against the limits of `rules`; null when it has none. */
export const periodTally = (rules: SlotRules, intervals: readonly Interval[]): Tally | null => (isLimited(rules) ? tallyMeetings(rules, intervals) : null);

/** The limits a new meeting on local `date` would pass (none = it may be booked). */
export function limitHits(rules: SlotRules, tally: Pick<Tally, 'get'>, date: string): LimitHit[] {
  const keys = periodKeys(date);
  const year = rules.years?.[Number(date.slice(0, 4))];
  const hits: LimitHit[] = [];
  const check = (who: LimitHit['who'], key: string, l: MeetingLimits | null | undefined, group?: number) => {
    if (!l) return;
    for (const period of ['day', 'week', 'month', 'year'] as const) {
      const used = tally.get(`${key}|${keys[period]}`);
      const of = group === undefined ? {} : {group};
      const max = l[period];
      const meetings = period === 'year' && rules.years ? ((who === 'service' ? year?.own : year?.all) ?? 0) : (used?.meetings ?? 0);
      if (max && meetings >= max) hits.push({who, period, unit: 'meetings', max, ...of});
      const minutes = period === 'year' ? null : l[`${period}Minutes`];
      if (minutes && (used?.minutes ?? 0) + rules.durationMin > minutes) hits.push({who, period, unit: 'minutes', max: minutes, ...of});
    }
  };
  check('service', 'a', rules.limits);
  check('host', 'h', rules.hostLimits);
  for (const g of rules.groups ?? []) check('group', `g${g.id}`, g.limits, g.id);
  return hits;
}

const isLimited = (rules: SlotRules) => hasLimit(rules.limits) || hasLimit(rules.hostLimits) || Boolean(rules.groups?.length);

interface Block {
  from: number;
  to: number;
  seat: string;
}

/** Intervals sorted and merged where they overlap AND share a seat. */
function blocksOf(intervals: readonly Interval[]): Block[] {
  const sorted = [...intervals].sort((x, y) => x.from - y.from || x.to - y.to);
  const blocks: Block[] = [];
  for (const iv of sorted) {
    const seat = iv.busy ? BUSY : seatOf(iv.appointmentId, iv.startMs);
    const last = blocks.at(-1);
    if (last && last.seat === seat && iv.from < last.to) last.to = Math.max(last.to, iv.to);
    else blocks.push({from: iv.from, to: iv.to, seat});
  }
  return blocks;
}

/** This block is in the way of a meeting blocking [lo, hi) at `seat`. */
const inTheWay = (block: Block, lo: number, hi: number, seat: string) => block.from < hi && block.to > lo && block.seat !== seat;

const FIVE = 5 * MINUTE;
const up5 = (at: number) => Math.ceil(at / FIVE) * FIVE;
const down5 = (at: number) => Math.floor(at / FIVE) * FIVE;

/**
 * The starts of one date that leave no odd gap (`startTimes: 'FIT'`): for each free stretch of `windows`, right at its
 * beginning and right at its end (to 5 minutes), and a group session that has begun to fill. Null when nothing is in the
 * windows' way: that day has its usual times.
 */
function fitStarts(rules: SlotRules, windows: ReadonlyArray<readonly [from: number, to: number]>, taken: readonly Interval[]): number[] | null {
  const duration = rules.durationMin * MINUTE;
  const before = rules.bufferBeforeMin * MINUTE;
  const after = rules.bufferAfterMin * MINUTE;
  const out: number[] = [];
  let any = false;
  for (const [opens, closes] of windows) {
    let from = opens;
    /** A free stretch: a meeting may start from `from` and must be over by `until`; `cut`: something ends there, not the hours. */
    const gap = (until: number, cutBefore: boolean, cutAfter: boolean) => {
      if (from + duration > until) return;
      const first = cutBefore ? up5(from) : from;
      const last = cutAfter ? down5(until - duration) : until - duration;
      if (first > last) out.push(from);
      else out.push(first, last);
    };
    let cut = false;
    for (const iv of taken) {
      if (iv.to + before <= opens || iv.from - after >= closes) continue;
      any = true;
      if (!iv.busy && rules.capacity > 1 && iv.appointmentId === rules.appointmentId && iv.startMs >= opens && iv.startMs + duration <= closes) out.push(iv.startMs);
      if (iv.from - after > from) gap(iv.from - after, cut, true);
      if (iv.to + before > from) {
        from = iv.to + before;
        cut = true;
      }
    }
    gap(closes, cut, false);
  }
  return any ? out : null;
}

/**
 * Every candidate start in [earliest, latest), ascending, with its local date (the one limits count it on). `taken`: what a
 * `FIT` service's starts fit around.
 */
function candidatesOf(rules: SlotRules, earliest: number, latest: number, taken: readonly Interval[]): Array<{start: number; date: string}> {
  const duration = rules.durationMin * MINUTE;
  const step = Math.max(5, rules.slotStepMin ?? rules.durationMin) * MINUTE;
  // Local dates that can hold a start inside [earliest, latest): one day of margin each side.
  const firstDate = addDays(dateIn(earliest, rules.timezone), -1);
  const lastDate = addDays(dateIn(latest, rules.timezone), 1);
  const around = rules.startTimes === 'FIT' ? taken.filter(iv => !iv.held).sort((x, y) => x.from - y.from || x.to - y.to) : [];
  const out: Array<{start: number; date: string}> = [];
  const seen = new Set<number>();
  for (let date = firstDate, guard = 0; date <= lastDate && guard < 400; date = addDays(date, 1), guard++) {
    const windows = windowsOn(rules, date);
    // On a trip a start can fall on another date in the appointment's own zone.
    const own = zoneOn(rules, date) === rules.timezone;
    const add = (start: number) => {
      if (start < earliest || start >= latest || seen.has(start)) return;
      seen.add(start);
      out.push({start, date: own ? date : dateIn(start, rules.timezone)});
    };
    // Midnight is an edge of the hours like any other here; where they go on, a start next to a meeting may cross it as well.
    const fitting = around.length ? fitStarts(rules, windows.map(([from, , last]) => [from, last]), around) : null;
    if (fitting) {
      fitting.forEach(add);
      for (const [from, to, last] of windows) {
        if (to > last) fitStarts(rules, [[from, Math.min(to, last + duration)]], around)?.filter(start => start < last && start + duration > last).forEach(add);
      }
    } else for (const [from, to, last] of windows) for (let start = from; start < last && start + duration <= to; start += step) add(start);
  }
  return out.sort((x, y) => x.start - y.start);
}

/** When bookings of `rules` may start, seen from `now` (epoch ms, `closes` itself excluded): the notice, then the days ahead or its own dates. */
export function bookingSpan(rules: Pick<SlotRules, 'minNoticeMin' | 'bookingWindowDays' | 'windowWeekdays' | 'bookingFrom' | 'bookingUntil' | 'timezone'>, now: Date): {opens: number; closes: number} {
  const opens = now.getTime() + rules.minNoticeMin * MINUTE;
  if (!rules.bookingFrom || !rules.bookingUntil) {
    // Weekdays: to the end of the last one. (By the hour, a time open on Friday would close again on Saturday.)
    if (rules.windowWeekdays) {
      const today = dateIn(now, rules.timezone);
      return {opens, closes: zonedToUtc(addDays(today, weekdaySpan(today, rules.bookingWindowDays) + 1), 0, rules.timezone).getTime()};
    }
    return {opens, closes: now.getTime() + rules.bookingWindowDays * DAY + 1};
  }
  return {
    opens: Math.max(opens, zonedToUtc(rules.bookingFrom, 0, rules.timezone).getTime()),
    closes: Math.min(zonedToUtc(addDays(rules.bookingUntil, 1), 0, rules.timezone).getTime(), now.getTime() + MAX_AHEAD_DAYS * DAY + 1),
  };
}

/**
 * Every bookable slot of `rules` that starts in [rangeStart, rangeEnd), with the seats left.
 * `intervals` = the host's active booked time (this appointment's and every other one's) and busy
 * time, read over `intervalWindow(rules, range)`. Sorted by start; at most `limit` slots. `around`: what a `FIT` service
 * fits its starts to, when that is more than this host's own time (a collective's hosts together).
 */
export function computeSlots(
  rules: SlotRules,
  intervals: readonly Interval[],
  range: {start: Date; end: Date},
  now: Date,
  limit = 5000,
  around: readonly Interval[] = intervals
): ComputedSlot[] {
  const duration = rules.durationMin * MINUTE;
  const span = bookingSpan(rules, now);
  const earliest = Math.max(range.start.getTime(), span.opens);
  const latest = Math.min(range.end.getTime(), span.closes);
  if (!(duration > 0) || earliest >= latest) return [];

  const before = rules.bufferBeforeMin * MINUTE;
  const after = rules.bufferAfterMin * MINUTE;
  const taken = new Map<string, number>();
  for (const iv of intervals) {
    if (iv.busy || iv.appointmentId !== rules.appointmentId) continue;
    const seat = seatOf(iv.appointmentId, iv.startMs);
    taken.set(seat, (taken.get(seat) ?? 0) + 1);
  }
  const tally = isLimited(rules) ? tallyMeetings(rules, intervals) : null;
  const blocks = blocksOf(intervals);

  const out: ComputedSlot[] = [];
  let first = 0; // blocks before it end at or before every later candidate's window
  for (const {start, date} of candidatesOf(rules, earliest, latest, around)) {
    const seat = seatOf(rules.appointmentId, start);
    const seats = taken.get(seat) ?? 0;
    const remaining = rules.capacity - seats;
    if (remaining <= 0) continue;
    const lo = start - before;
    const hi = start + duration + after;
    while (first < blocks.length && blocks[first]!.to <= lo) first++;
    let clash = false;
    for (let i = first; i < blocks.length && blocks[i]!.from < hi; i++) {
      if (inTheWay(blocks[i]!, lo, hi, seat)) {
        clash = true;
        break;
      }
    }
    if (clash) continue;
    if (tally && seats === 0 && limitHits(rules, tally, date).length) continue;
    out.push({start: new Date(start), end: new Date(start + duration), remaining});
    if (out.length >= limit) break;
  }
  return out;
}

/** True when `start` is one of the start times now (hours, trips, notice, window), whatever is booked there. `taken`: what a `FIT` service fits around. */
export function isStart(rules: SlotRules, taken: readonly Interval[], start: Date, now: Date): boolean {
  const at = start.getTime();
  const {opens, closes} = bookingSpan(rules, now);
  return at >= opens && at < closes && candidatesOf(rules, at, at + 1, taken).length === 1;
}

/** Why a start is not offered (`explainStart`). */
export type Blocker =
  /** Sooner than its notice, or before its first bookable day: from `opens`. */
  | {kind: 'too_soon'; opens: number}
  /** Later than people may book: until `closes`. */
  | {kind: 'too_late'; closes: number}
  /** The day has no hours at all (`closed`: a date set to closed), or the meeting doesn't fit inside them. */
  | {kind: 'day_off'; closed: boolean}
  | {kind: 'hours'}
  /** Inside the hours, but not one of the start times (`fit`: that day only starts next to other meetings are). */
  | {kind: 'start_times'; fit: boolean}
  | {kind: 'full'}
  | {kind: 'clash'}
  | {kind: 'limit'; hits: LimitHit[]};

/**
 * Everything that keeps `start` from being offered on this host's calendar, first things first; none = `computeSlots` offers
 * it. Same rules, same intervals, same functions as the sweep (tests/slots-hours.test.ts holds the two together).
 */
export function explainStart(rules: SlotRules, intervals: readonly Interval[], start: Date, now: Date, around: readonly Interval[] = intervals): Blocker[] {
  const at = start.getTime();
  const out: Blocker[] = [];
  const duration = rules.durationMin * MINUTE;
  const {opens, closes} = bookingSpan(rules, now);
  if (at < opens) out.push({kind: 'too_soon', opens});
  if (at >= closes) out.push({kind: 'too_late', closes});
  const candidate = candidatesOf(rules, at, at + 1, around)[0];
  const home = dateIn(at, rules.timezone);
  if (!candidate) {
    const dates = [addDays(home, -1), home, addDays(home, 1)].filter(date => dateIn(at, zoneOn(rules, date)) === date);
    const date = dates[0] ?? home;
    const windows = windowsOn(rules, date);
    if (!windows.length) out.push({kind: 'day_off', closed: rules.overrides.some(o => o.date === date)});
    else if (!dates.some(d => windowsOn(rules, d).some(([from, to]) => at >= from && at + duration <= to))) out.push({kind: 'hours'});
    else out.push({kind: 'start_times', fit: candidatesOf({...rules, startTimes: 'STEP'}, at, at + 1, around).length > 0});
  }
  const seat = seatOf(rules.appointmentId, at);
  const seats = intervals.filter(iv => !iv.busy && iv.appointmentId === rules.appointmentId && iv.startMs === at).length;
  if (seats >= rules.capacity) out.push({kind: 'full'});
  const lo = at - rules.bufferBeforeMin * MINUTE;
  const hi = at + duration + rules.bufferAfterMin * MINUTE;
  if (blocksOf(intervals).some(block => inTheWay(block, lo, hi, seat))) out.push({kind: 'clash'});
  const hits = isLimited(rules) && seats === 0 ? limitHits(rules, tallyMeetings(rules, intervals), home) : [];
  if (hits.length) out.push({kind: 'limit', hits});
  return out;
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

/* ----------------------------- pooled hosts ----------------------------- */

/** Equal distribution hides a host this many meetings (or more) ahead of the host with the fewest. */
export const EQUAL_AHEAD = 3;

/** One host of a pooled appointment, as the sweep needs them: their calendar key and their own limits. */
export interface PoolMember {
  key: number;
  hostLimits: MeetingLimits | null;
  groups?: LimitGroupRule[];
  years?: YearCounts;
  /** `FIXED_ROTATING`: needed for every time. */
  fixed?: boolean;
}

/** The rules as one host of the pool is held to them. */
export const rulesFor = (rules: SlotRules, m: PoolMember): SlotRules => ({...rules, hostLimits: m.hostLimits, groups: m.groups, years: m.years});

/** A host's round-robin standing (`appointment_hosts`): read fresh, never from the cache. */
export interface RrStanding {
  userId: number;
  /** 1 (lowest) to 5 (highest). */
  priority: number;
  rrCount: number;
  /** Epoch ms; null = never given a meeting since the pool last changed. */
  lastAssignedAt: number | null;
  /** `SHARE`: their part of the meetings, against the others'. */
  share?: number;
}

/**
 * The hosts that may be offered (and given) a round-robin meeting. `AVAILABILITY`: all of them.
 * `SHARE`: all of them, too (the shares only order them). `EQUAL`: every host fewer than EQUAL_AHEAD meetings ahead of the active host with the fewest, so a
 * host who is far ahead waits until the others catch up (even when nobody else is free then).
 */
export function countingHosts(mode: 'AVAILABILITY' | 'EQUAL' | 'SHARE', standings: readonly RrStanding[]): Set<number> {
  if (mode !== 'EQUAL' || !standings.length) return new Set(standings.map(s => s.userId));
  const least = Math.min(...standings.map(s => s.rrCount));
  return new Set(standings.filter(s => s.rrCount < least + EQUAL_AHEAD).map(s => s.userId));
}

/**
 * How far each host is below their share once one more meeting is given (whole numbers, so equal is equal): of the
 * N + 1 meetings, what their part of the shares comes to, minus what they have.
 */
export function belowShare(hosts: readonly RrStanding[]): Map<number, number> {
  const all = hosts.reduce((sum, h) => sum + (h.share ?? 1), 0);
  const meetings = hosts.reduce((sum, h) => sum + h.rrCount, 1);
  return new Map(hosts.map(h => [h.userId, meetings * (h.share ?? 1) - h.rrCount * all]));
}

/**
 * Free hosts in the order a round-robin booking tries them: the highest priority first, then the one
 * given a meeting least recently (never = first), then at random (`random` in [0, 1)). `shares`: every host of the pool,
 * for one that gives meetings by share: the host furthest below theirs comes before all that (`belowShare`).
 */
export function rankHosts<T extends RrStanding>(free: readonly T[], random: () => number = Math.random, shares: readonly RrStanding[] | null = null): T[] {
  const draws = new Map(free.map(h => [h.userId, random()]));
  const below = shares ? belowShare(shares) : null;
  return [...free].sort(
    (x, y) =>
      (below ? (below.get(y.userId) ?? 0) - (below.get(x.userId) ?? 0) : 0) ||
      y.priority - x.priority ||
      (x.lastAssignedAt ?? -Infinity) - (y.lastAssignedAt ?? -Infinity) ||
      draws.get(x.userId)! - draws.get(y.userId)!
  );
}

/**
 * True when round-robin counts start over: a host joined, left, was switched on or off, or became fixed or not, or the
 * distribution mode changed. A new priority alone keeps the counts.
 */
export function poolChanged(
  before: readonly {userId: number; active: boolean; fixed?: boolean}[],
  after: readonly {userId: number; active: boolean; fixed?: boolean}[],
  modeBefore: string,
  modeAfter: string
): boolean {
  if (modeBefore !== modeAfter || before.length !== after.length) return true;
  const state = (h: {active: boolean; fixed?: boolean}) => `${h.active}|${Boolean(h.fixed)}`;
  const was = new Map(before.map(h => [h.userId, state(h)]));
  return after.some(h => was.get(h.userId) !== state(h));
}

/**
 * The bookable slots of a pooled appointment. Each host is swept on their own intervals (`intervals`,
 * by calendar key) and their own limits; round robin offers a start when ANY host is free then (one
 * seat: pooled appointments are one-to-one), collective only when EVERY host is, fixed and rotating when every fixed
 * host is and one of the others.
 */
export function computePoolSlots(
  rules: SlotRules,
  assignment: 'ROUND_ROBIN' | 'COLLECTIVE' | 'FIXED_ROTATING',
  members: readonly PoolMember[],
  intervals: ReadonlyMap<number, readonly Interval[]>,
  range: {start: Date; end: Date},
  now: Date,
  limit = 5000
): ComputedSlot[] {
  if (!members.length) return [];
  if (assignment === 'FIXED_ROTATING') {
    // Everybody a booking would have, for each host whose turn it could be; any of those will do.
    const fixed = members.filter(m => m.fixed);
    const out = new Map<number, ComputedSlot>();
    for (const m of members.filter(x => !x.fixed)) {
      for (const slot of computePoolSlots(rules, 'COLLECTIVE', [...fixed, m], intervals, range, now, 5000)) out.set(slot.start.getTime(), slot);
    }
    return [...out.values()].sort((x, y) => x.start.getTime() - y.start.getTime()).slice(0, limit);
  }
  const seen = new Map<number, {slot: ComputedSlot; hosts: number}>();
  // Everyone has to be free: times fit around everybody's meetings, not each host's own.
  const together = assignment === 'COLLECTIVE' && rules.startTimes === 'FIT' ? members.flatMap(m => intervals.get(m.key) ?? []) : undefined;
  for (const m of members) {
    for (const slot of computeSlots(rulesFor(rules, m), intervals.get(m.key) ?? [], range, now, 5000, together)) {
      const at = slot.start.getTime();
      const entry = seen.get(at);
      if (entry) entry.hosts++;
      else seen.set(at, {slot: {...slot, remaining: 1}, hosts: 1});
    }
  }
  const need = assignment === 'COLLECTIVE' ? members.length : 1;
  return [...seen.values()]
    .filter(e => e.hosts >= need)
    .map(e => e.slot)
    .sort((x, y) => x.start.getTime() - y.start.getTime())
    .slice(0, limit);
}

/** The calendar keys of `members` free for a meeting starting exactly at `start` (rules, intervals, limits). */
export function freeHostsAt(
  rules: SlotRules,
  members: readonly PoolMember[],
  intervals: ReadonlyMap<number, readonly Interval[]>,
  start: Date,
  now: Date
): number[] {
  const range = {start, end: new Date(start.getTime() + 1)};
  return members
    .filter(m => {
      const found = computeSlots(rulesFor(rules, m), intervals.get(m.key) ?? [], range, now, 1);
      return found.length === 1 && found[0]!.start.getTime() === start.getTime();
    })
    .map(m => m.key);
}

/** `freeHostsAt` for a service with fixed hosts: the rotating ones free then, none while a fixed one isn't. */
export function freeRotatingAt(
  rules: SlotRules,
  members: readonly PoolMember[],
  intervals: ReadonlyMap<number, readonly Interval[]>,
  start: Date,
  now: Date
): number[] {
  const range = {start, end: new Date(start.getTime() + 1)};
  const fixed = members.filter(m => m.fixed);
  return members.filter(m => !m.fixed && computePoolSlots(rules, 'COLLECTIVE', [...fixed, m], intervals, range, now, 1).length === 1).map(m => m.key);
}
