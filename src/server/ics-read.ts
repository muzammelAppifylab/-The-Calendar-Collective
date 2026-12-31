import {addDays, dateIn, isCalendarDate, isTimeZone, zonedToUtc} from './slots';

/**
 * Reads the busy times out of an iCalendar file (RFC 5545), as calendar links serve them (src/server/calendar-links.ts).
 * Pure: text in, times out, never a title, a place or a guest.
 *
 * Read: DTSTART with DTEND or DURATION, whole days, floating and named time zones (IANA names, or the file's own
 * VTIMEZONE, which Outlook needs), RRULE by day, week, month and year (INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY,
 * BYMONTH, BYSETPOS, WKST), RDATE, EXDATE and changed single dates (RECURRENCE-ID). Not busy: cancelled, TRANSP
 * TRANSPARENT, Outlook's "Free". An event it can't work out is counted (`unread`), never guessed at.
 */

export interface IcsEvent {
  uid: string;
  start: Date;
  end: Date;
}
export type IcsRead = {ok: true; events: IcsEvent[]; unread: number} | {ok: false; why: 'not_a_calendar' | 'cut_off' | 'too_big'};

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Steps of one repeating event, and busy times of a file, at most. */
const STEPS_MAX = 20_000;
/** Days looked at for ALL the repeating events and time zones of a file: each event alone may be small. */
const WORK_MAX = 500_000;
/** What is left of `WORK_MAX`, shared by everything read from one file. */
interface Work {
  left: number;
}
class TooMuchWork extends Error {}
const EVENTS_MAX = 20_000;
/** Days a rule may name (`BYDAY`). */
const RULE_DAYS_MAX = 60;
const LONGEST_DAYS = 400;

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}
interface Component {
  name: string;
  props: Prop[];
  children: Component[];
}

/** A wall-clock moment: a date, and seconds after its midnight. */
interface Local {
  date: string;
  sec: number;
}
type Zone = {kind: 'utc'} | {kind: 'iana'; name: string} | {kind: 'own'; rules: Onset[]; years: Map<string, {at: number; to: number}[]>; work: Work};
interface Onset {
  /** The first change to this offset, in the wall clock before it. */
  at: Local;
  rule: Rule | null;
  dates: Local[];
  /** Seconds. */
  from: number;
  to: number;
}
interface Moment extends Local {
  zone: Zone;
  wholeDay: boolean;
}

/** `NAME;PARAM="a:b";X=y:value`, quotes respected. */
function propOf(line: string): Prop | null {
  let quoted = false;
  let colon = -1;
  const cuts: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === ';') cuts.push(i);
    else if (!quoted && ch === ':') {
      colon = i;
      break;
    }
  }
  if (colon < 1) return null;
  const ends = [...cuts, colon];
  const params: Record<string, string> = {};
  for (let i = 0; i < cuts.length; i++) {
    const part = line.slice(cuts[i]! + 1, ends[i + 1]);
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replaceAll('"', '');
  }
  return {name: line.slice(0, ends[0]).toUpperCase(), params, value: line.slice(colon + 1)};
}

/** Only what is needed is kept: descriptions, guests and titles are dropped line by line. */
const KEEP = new Set(['UID', 'DTSTART', 'DTEND', 'DURATION', 'RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID', 'STATUS', 'TRANSP', 'X-MICROSOFT-CDO-BUSYSTATUS', 'TZID', 'TZOFFSETFROM', 'TZOFFSETTO', 'X-WR-TIMEZONE']);

function treeOf(text: string): Component | null {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const stack: Component[] = [];
  let root: Component | null = null;
  for (const line of lines) {
    if (!line) continue;
    const head = /^(BEGIN|END):\s*([A-Za-z0-9-]+)\s*$/i.exec(line);
    if (head) {
      const name = head[2]!.toUpperCase();
      if (head[1]!.toUpperCase() === 'BEGIN') {
        const made: Component = {name, props: [], children: []};
        stack.at(-1)?.children.push(made);
        stack.push(made);
        // A second VCALENDAR in one file: its events count too.
        if (stack.length === 1) {
          if (root) stack[0] = root;
          else if (name !== 'VCALENDAR') return null;
          else root = made;
        }
      } else if (stack.at(-1)?.name === name) stack.pop();
      else return null;
      continue;
    }
    if (!stack.length) {
      if (!root) return null;
      continue;
    }
    const at = line.search(/[;:]/);
    if (at < 1 || !KEEP.has(line.slice(0, at).toUpperCase())) continue;
    const prop = propOf(line);
    if (prop) stack.at(-1)!.props.push(prop);
  }
  return stack.length ? null : root;
}

const first = (c: Component, name: string) => c.props.find(p => p.name === name);

/* -------------------------------- times -------------------------------- */

function localOf(value: string): (Local & {utc: boolean; dateOnly: boolean}) | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isCalendarDate(date)) return null;
  const [h, min, s] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  if (h > 23 || min > 59 || s > 60) return null;
  return {date, sec: h * 3600 + min * 60 + Math.min(s, 59), utc: Boolean(m[7]), dateOnly: m[4] === undefined};
}

const offsetOf = (value: string | undefined): number | null => {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value?.trim() ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0)) : null;
};

/** The wall clock as if it were UTC, in ms: for comparing and for own zones. */
const flat = (l: Local) => Date.parse(`${l.date}T00:00:00Z`) + l.sec * 1000;
const localAt = (ms: number): Local => {
  const date = new Date(ms).toISOString().slice(0, 10);
  return {date, sec: Math.round((ms - Date.parse(`${date}T00:00:00Z`)) / 1000)};
};

/** The last change before this wall clock decides the offset; before the first one, what was there before it. */
function ownOffset(zone: Extract<Zone, {kind: 'own'}>, l: Local): number {
  const year = l.date.slice(0, 4);
  let changes = zone.years.get(year);
  if (!changes) {
    // At most one change a year of each kind: this year's and the one before are enough.
    const [lo, hi] = [Date.parse(`${year}-01-01T00:00:00Z`) - 800 * DAY, Date.parse(`${year}-12-31T00:00:00Z`) + 2 * DAY];
    changes = zone.rules
      .flatMap(o => [flat(o.at), ...o.dates.map(flat), ...(o.rule ? [...occurrences(o.at, o.rule, lo, hi, zone.work)].map(flat) : [])].map(at => ({at, to: o.to})))
      .sort((a, b) => a.at - b.at);
    zone.years.set(year, changes);
  }
  const at = flat(l);
  const last = changes.findLast(c => c.at <= at);
  return last ? last.to : [...zone.rules].sort((a, b) => flat(a.at) - flat(b.at))[0]!.from;
}

function instant(l: Local, zone: Zone): number {
  if (zone.kind === 'utc') return flat(l);
  if (zone.kind === 'own') return flat(l) - ownOffset(zone, l) * 1000;
  return zonedToUtc(l.date, Math.floor(l.sec / 60), zone.name).getTime() + (l.sec % 60) * 1000;
}

/** Names seen in real files: `Europe/Berlin`, `/freeassociation.sourceforge.net/Europe/Berlin`, or one the file explains. */
function zoneOf(tzid: string | undefined, own: ReadonlyMap<string, Zone>, floating: Zone): Zone | null {
  if (!tzid) return floating;
  if (/^(utc|gmt|etc\/utc|z)$/i.test(tzid)) return {kind: 'utc'};
  if (isTimeZone(tzid)) return {kind: 'iana', name: tzid};
  const tail = /([A-Za-z_]+\/[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)?)$/.exec(tzid)?.[1];
  for (const name of [tail, tail?.split('/').slice(-2).join('/')]) if (name && isTimeZone(name)) return {kind: 'iana', name};
  return own.get(tzid) ?? null;
}

function momentOf(prop: Prop | undefined, own: ReadonlyMap<string, Zone>, floating: Zone): Moment | null {
  const local = prop && localOf(prop.value);
  if (!local) return null;
  if (local.dateOnly) return {date: local.date, sec: 0, zone: floating, wholeDay: true};
  const zone = local.utc ? ({kind: 'utc'} as const) : zoneOf(prop.params.TZID, own, floating);
  return zone && {date: local.date, sec: local.sec, zone, wholeDay: false};
}

/** `P1DT2H`, `PT30M`, `P2W`: whole days (wall clock) and seconds. */
function durationOf(value: string): {days: number; sec: number} | null {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(value.trim());
  if (!m || m.slice(1).every(x => x === undefined)) return null;
  const n = (i: number) => Number(m[i] ?? 0);
  return {days: n(1) * 7 + n(2), sec: n(3) * 3600 + n(4) * 60 + n(5)};
}

/* ------------------------------ repeating ------------------------------ */

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: string | null;
  byDay: {n: number; day: number}[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  weekStart: number;
}

function ruleOf(value: string): Rule | null {
  const parts = new Map<string, string>();
  for (const part of value.trim().split(';')) {
    if (!part) continue;
    const [key, v] = part.split('=');
    if (!key || !v) return null;
    parts.set(key.toUpperCase(), v.toUpperCase());
  }
  const known = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'WKST']);
  if ([...parts.keys()].some(k => !known.has(k))) return null;
  const freq = parts.get('FREQ') as Rule['freq'];
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
  const whole = (raw: string | undefined, lo: number, hi: number): number[] | null => {
    if (raw === undefined) return [];
    const list = [...new Set(raw.split(','))].map(Number);
    return list.every(x => Number.isInteger(x) && x !== 0 && x >= lo && x <= hi) ? list : null;
  };
  const days = [...new Set((parts.get('BYDAY') ?? '').split(','))].filter(Boolean);
  if (days.length > RULE_DAYS_MAX) return null;
  const byDay = days.map(raw => {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(raw);
    return m ? {n: Number(m[1] ?? 0), day: WEEKDAYS.indexOf(m[2]!)} : null;
  });
  const [interval, count, byMonthDay, byMonth, bySetPos] = [whole(parts.get('INTERVAL') ?? '1', 1, 10_000), whole(parts.get('COUNT'), 1, 1_000_000), whole(parts.get('BYMONTHDAY'), -31, 31), whole(parts.get('BYMONTH'), 1, 12), whole(parts.get('BYSETPOS'), -366, 366)];
  const weekStart = WEEKDAYS.indexOf(parts.get('WKST') ?? 'MO');
  const until = parts.get('UNTIL') ?? null;
  if (!interval || !count || !byMonthDay || !byMonth || !bySetPos || weekStart < 0 || byDay.some(d => !d) || (until && !localOf(until))) return null;
  if ((freq === 'DAILY' || freq === 'WEEKLY') && byDay.some(d => d!.n)) return null;
  return {freq, interval: interval[0]!, count: count[0] ?? null, until, byDay: byDay as Rule['byDay'], byMonthDay, byMonth, bySetPos, weekStart};
}

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const datesOf = (from: string, days: number) => Array.from({length: days}, (_, i) => addDays(from, i));

/** The days of a span (a month or a year) a BYDAY list names: `2TU` counts within the span. */
function named(span: string[], byDay: Rule['byDay']): string[] {
  const out = new Set<string>();
  for (const {n, day} of byDay) {
    const same = span.filter(d => weekdayOf(d) === day);
    if (!n) for (const d of same) out.add(d);
    else {
      const hit = n > 0 ? same[n - 1] : same[same.length + n];
      if (hit) out.add(hit);
    }
  }
  return [...out].sort();
}

function monthDates(year: number, month: number, rule: Rule, own: number): string[] {
  const length = daysIn(year, month);
  const span = datesOf(`${pad(year, 4)}-${pad(month)}-01`, length);
  const inMonthDays = (d: string) => rule.byMonthDay.some(n => Number(d.slice(8)) === (n > 0 ? n : length + 1 + n));
  if (rule.byDay.length) return named(span, rule.byDay).filter(d => !rule.byMonthDay.length || inMonthDays(d));
  if (rule.byMonthDay.length) return span.filter(inMonthDays);
  return own <= length ? [span[own - 1]!] : [];
}

/** The days `periodDates` looks at for one step; a rule naming more than a week's worth of days looks at them again for each week's worth. */
function costOf(rule: Rule): number {
  const days = {DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: rule.byMonth.length ? 31 * rule.byMonth.length : rule.byDay.length || rule.byMonthDay.length ? 366 : 31}[rule.freq];
  return days * Math.max(1, Math.ceil(rule.byDay.length / 7));
}

/** The dates one period (day, week, month, year) of the rule gives, in order. */
function periodDates(start: string, rule: Rule, index: number): string[] | null {
  const [y, m, d] = start.split('-').map(Number) as [number, number, number];
  const step = index * rule.interval;
  let dates: string[];
  if (rule.freq === 'DAILY') {
    const date = addDays(start, step);
    const length = daysIn(Number(date.slice(0, 4)), Number(date.slice(5, 7)));
    const fits = (!rule.byDay.length || rule.byDay.some(x => x.day === weekdayOf(date))) && (!rule.byMonthDay.length || rule.byMonthDay.some(n => Number(date.slice(8)) === (n > 0 ? n : length + 1 + n)));
    dates = fits ? [date] : [];
  } else if (rule.freq === 'WEEKLY') {
    const week = addDays(start, -((weekdayOf(start) - rule.weekStart + 7) % 7) + step * 7);
    const days = rule.byDay.length ? rule.byDay.map(x => x.day) : [weekdayOf(start)];
    dates = datesOf(week, 7).filter(x => days.includes(weekdayOf(x)));
  } else if (rule.freq === 'MONTHLY') {
    const month = m - 1 + step;
    dates = monthDates(y + Math.floor(month / 12), (month % 12) + 1, rule, d);
  } else {
    const year = y + step;
    if (year > 9000) return null;
    const months = rule.byMonth.length ? [...rule.byMonth].sort((a, b) => a - b) : null;
    // `BYDAY` alone counts within the whole year; with a month, or with days of the month, within that.
    if (rule.byDay.length && !months && !rule.byMonthDay.length) dates = named(datesOf(`${pad(year, 4)}-01-01`, daysIn(year, 2) === 29 ? 366 : 365), rule.byDay);
    else dates = (months ?? (rule.byMonthDay.length ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [m])).flatMap(mm => monthDates(year, mm, rule, d));
  }
  if (rule.byMonth.length) dates = dates.filter(x => rule.byMonth.includes(Number(x.slice(5, 7))));
  if (rule.bySetPos.length) dates = [...new Set(rule.bySetPos.map(n => (n > 0 ? dates[n - 1] : dates[dates.length + n])).filter((x): x is string => Boolean(x)))].sort();
  return dates;
}

/**
 * The wall-clock starts of a rule from `lo` to `hi` (ms of the flat clock), the event's own start first. UNTIL as a
 * moment in UTC is the caller's (`untilUtc`); as a date or a floating time it is compared here. Throws past STEPS_MAX, and `TooMuchWork` once the file's `work` is used up.
 */
function* occurrences(start: Local, rule: Rule, lo: number, hi: number, work: Work): Generator<Local> {
  const cost = costOf(rule);
  const until = rule.until ? localOf(rule.until)! : null;
  const last = until && !until.utc ? (until.dateOnly ? flat({date: until.date, sec: 86_399}) : flat(until)) : Infinity;
  const days = {DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366}[rule.freq] * rule.interval;
  let count = 0;
  // Without a COUNT what is long past needn't be walked through.
  let index = rule.count ? 0 : Math.max(0, Math.floor((lo - flat(start)) / (days * DAY)) - 1);
  let steps = 0;
  if (index === 0) {
    count = 1;
    yield start;
  }
  for (; ; index++) {
    if (++steps > STEPS_MAX) throw new Error('too many');
    if ((work.left -= cost) < 0) throw new TooMuchWork();
    const dates = periodDates(start.date, rule, index);
    if (!dates) return;
    for (const date of dates) {
      if (date <= start.date) continue;
      const at = flat({date, sec: start.sec});
      if (at > last || at > hi) return;
      if (rule.count && count >= rule.count) return;
      count++;
      yield {date, sec: start.sec};
    }
    // A rule that names no day in a period (30 February) still ends.
    if (rule.count && count >= rule.count) return;
    if (flat(start) + (index * days - 400) * DAY * (rule.freq === 'MONTHLY' ? 0.9 : 1) > Math.min(hi, last)) return;
  }
}

/* -------------------------------- the file -------------------------------- */

/** An UNTIL in UTC, on the wall clock a change of clocks is told in. */
function wallUntil(until: string, offset: number): string {
  const at = localOf(until)!;
  if (!at.utc) return until;
  const wall = localAt(flat(at) + offset * 1000);
  const two = (n: number) => pad(Math.floor(n));
  return `${wall.date.replaceAll('-', '')}T${two(wall.sec / 3600)}${two((wall.sec % 3600) / 60)}${two(wall.sec % 60)}`;
}

function zonesOf(root: Component, work: Work): Map<string, Zone> {
  const out = new Map<string, Zone>();
  for (const c of root.children) {
    if (c.name !== 'VTIMEZONE') continue;
    const id = first(c, 'TZID')?.value.trim();
    const rules: Onset[] = [];
    for (const part of c.children) {
      const at = localOf(first(part, 'DTSTART')?.value ?? '');
      const [from, to] = [offsetOf(first(part, 'TZOFFSETFROM')?.value), offsetOf(first(part, 'TZOFFSETTO')?.value)];
      if (!at || from === null || to === null) continue;
      const raw = first(part, 'RRULE')?.value;
      const rule = raw ? ruleOf(raw) : null;
      if (raw && !rule) continue;
      rules.push({at, rule: rule && {...rule, until: rule.until && wallUntil(rule.until, from)}, dates: part.props.filter(p => p.name === 'RDATE').flatMap(p => p.value.split(',').flatMap(v => localOf(v) ?? [])), from, to});
    }
    if (id && rules.length) out.set(id, {kind: 'own', rules, years: new Map(), work});
  }
  return out;
}

const isFree = (c: Component) =>
  first(c, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED' || first(c, 'TRANSP')?.value.trim().toUpperCase() === 'TRANSPARENT' || first(c, 'X-MICROSOFT-CDO-BUSYSTATUS')?.value.trim().toUpperCase() === 'FREE';

/**
 * The busy times that touch [from, to). `zone`: where whole days and times without a zone are read, unless the file names
 * its own (`X-WR-TIMEZONE`).
 */
export function readIcs(text: string, from: Date, to: Date, zone: string): IcsRead {
  try {
    return readFile(text, from, to, zone, {left: WORK_MAX});
  } catch (error) {
    if (error instanceof TooMuchWork) return {ok: false, why: 'too_big'};
    throw error;
  }
}

function readFile(text: string, from: Date, to: Date, zone: string, work: Work): IcsRead {
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text.slice(0, 200))) return {ok: false, why: 'not_a_calendar'};
  const root = treeOf(text.trimStart());
  if (!root) return {ok: false, why: 'cut_off'};
  const own = zonesOf(root, work);
  const said = first(root, 'X-WR-TIMEZONE')?.value.trim();
  const floating: Zone = (said && zoneOf(said, own, {kind: 'utc'})) || {kind: 'iana', name: zone};
  const [lo, hi] = [from.getTime(), to.getTime()];
  const events: IcsEvent[] = [];
  let unread = 0;

  // Changed or cancelled single dates of a repeating event, by the moment they stood for.
  const changed = new Map<string, Set<number>>();
  const all = root.children.filter(c => c.name === 'VEVENT');
  for (const c of all) {
    const id = first(c, 'RECURRENCE-ID');
    const was = id && momentOf(id, own, floating);
    const uid = first(c, 'UID')?.value.trim() ?? '';
    if (was) changed.set(uid, (changed.get(uid) ?? new Set()).add(instant(was, was.zone)));
  }

  for (const c of all) {
    const uid = first(c, 'UID')?.value.trim().slice(0, 400) ?? '';
    if (isFree(c)) continue;
    const start = momentOf(first(c, 'DTSTART'), own, floating);
    if (!start) {
      unread++;
      continue;
    }
    // How long it takes: whole days by the calendar, anything else by the clock.
    const endProp = first(c, 'DTEND');
    const end = momentOf(endProp, own, floating);
    const length = first(c, 'DURATION') ? durationOf(first(c, 'DURATION')!.value) : null;
    if ((endProp && !end) || (first(c, 'DURATION') && !length)) {
      unread++;
      continue;
    }
    let days = 0;
    let ms = 0;
    if (start.wholeDay) days = end ? Math.round((flat({date: end.date, sec: 0}) - flat(start)) / DAY) : length ? length.days : 1;
    else if (end) ms = instant(end, end.wholeDay ? start.zone : end.zone) - instant(start, start.zone);
    else if (length) [days, ms] = [length.days, length.sec * 1000];
    if (days < 0 || ms < 0 || days > LONGEST_DAYS || ms > LONGEST_DAYS * DAY) {
      unread++;
      continue;
    }
    if (!days && !ms) continue;
    const push = (l: Local) => {
      const at = instant(l, start.zone);
      const until = days ? instant({date: addDays(l.date, days), sec: l.sec}, start.zone) + ms : at + ms;
      if (until > at && at < hi && until > lo) events.push({uid, start: new Date(at), end: new Date(until)});
    };
    const ruleProp = first(c, 'RRULE');
    const dates = c.props.filter(p => p.name === 'RDATE');
    if (first(c, 'RECURRENCE-ID') || (!ruleProp && !dates.length)) {
      push(start);
      if (first(c, 'RECURRENCE-ID')?.params.RANGE) unread++;
      continue;
    }
    const rule = ruleProp ? ruleOf(ruleProp.value) : null;
    if (ruleProp && !rule) {
      // Its first date is certain; the rest is not.
      unread++;
      push(start);
      continue;
    }
    // Left out: by moment, or by day where the file says only a day.
    const [outAt, outDay] = [new Set(changed.get(uid)), new Set<string>()];
    for (const p of c.props) {
      if (p.name !== 'EXDATE') continue;
      for (const value of p.value.split(',')) {
        const m = momentOf({...p, value}, own, floating);
        if (m && (m.wholeDay || start.wholeDay)) outDay.add(m.date);
        else if (m) outAt.add(instant(m, m.zone));
      }
    }
    const span = days * DAY + ms + 2 * DAY;
    const untilUtc = rule?.until && localOf(rule.until)!.utc ? flat(localOf(rule.until)!) : Infinity;
    const seen = new Set<number>();
    const add = (l: Local) => {
      const at = instant(l, start.zone);
      if (seen.has(at) || outAt.has(at) || outDay.has(l.date)) return;
      seen.add(at);
      push(l);
    };
    try {
      if (rule) {
        for (const l of occurrences(start, rule, lo - span, hi + 2 * DAY, work)) {
          if (flat(l) < lo - span) continue;
          // A whole-day event with an UNTIL in UTC (Google writes these) ends on that day.
          if (start.wholeDay ? flat({date: l.date, sec: 0}) > untilUtc : instant(l, start.zone) > untilUtc) break;
          add(l);
        }
      } else add(start);
      for (const p of dates) {
        for (const value of p.value.split(',')) {
          const m = momentOf({...p, value: value.split('/')[0]!}, own, floating);
          if (m) add(start.zone === m.zone || m.wholeDay ? m : localIn(instant(m, m.zone), start.zone, m));
        }
      }
    } catch (error) {
      if (error instanceof TooMuchWork) throw error;
      unread++;
    }
    if (events.length > EVENTS_MAX) return {ok: false, why: 'too_big'};
  }
  return events.length > EVENTS_MAX ? {ok: false, why: 'too_big'} : {ok: true, events, unread};
}

/** The wall clock of a moment in a zone (an RDATE written in another zone than the event). */
function localIn(ms: number, zone: Zone, fallback: Local): Local {
  if (zone.kind === 'utc') return localAt(ms);
  if (zone.kind === 'own') return localAt(ms + ownOffset(zone, localAt(ms)) * 1000);
  const date = dateIn(ms, zone.name);
  const midnight = zonedToUtc(date, 0, zone.name).getTime();
  const guess = {date, sec: Math.round((ms - midnight) / 1000)};
  return instant(guess, zone) === ms ? guess : instant({date, sec: guess.sec + 3600}, zone) === ms ? {date, sec: guess.sec + 3600} : instant({date, sec: guess.sec - 3600}, zone) === ms ? {date, sec: guess.sec - 3600} : fallback;
}
