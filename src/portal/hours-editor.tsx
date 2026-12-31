import type {Dispatch, SetStateAction} from 'react';

import {BOOKING_LIMITS as L, DATE_RE, type DateOverrideInput, timeToMinutes, type WeeklyHoursInput} from '../lib/booking';
import {Button, Checkbox, IconButton, InfoTip, Menu, type MenuItem, Select, Switch} from './ui';

/**
 * THE editor of availability hours: weekly ranges (with copy-to-days) and date-specific hours.
 * Used by an appointment's own hours (`screens/appointment-form.tsx`) and by availability schedules
 * (`screens/availability.tsx`), so both look, behave and check the same. Every rule mirrors
 * `parseWeeklyHours` / `parseDateOverrides` in `src/server/routes/appointments.ts`.
 */

export const WEEKDAYS = [
  {day: 1, name: 'Monday', short: 'Mon'},
  {day: 2, name: 'Tuesday', short: 'Tue'},
  {day: 3, name: 'Wednesday', short: 'Wed'},
  {day: 4, name: 'Thursday', short: 'Thu'},
  {day: 5, name: 'Friday', short: 'Fri'},
  {day: 6, name: 'Saturday', short: 'Sat'},
  {day: 0, name: 'Sunday', short: 'Sun'},
] as const;

export type Range = {start: string; end: string};
export type Override = {key: number; date: string; closed: boolean; start: string; end: string};

const clock = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit', timeZone: 'UTC'});
const clockText = (time: string) => clock.format(new Date(`2026-01-01T${time === '24:00' ? '00:00' : time}:00Z`));

/** Weekly hours in a line each: "Mon – Fri, 9:00 – 17:00". Days in a row with the same hours are one line. */
export function weekLines(hours: readonly WeeklyHoursInput[]): string[] {
  const lines: {first: string; last: string; times: string}[] = [];
  let before = '';
  for (const {day, short} of WEEKDAYS) {
    const times = hours
      .filter(h => h.weekday === day)
      .map(h => `${clockText(h.start)} – ${clockText(h.end)}`)
      .join(' and ');
    const line = lines.at(-1);
    if (times && line && times === before) line.last = short;
    else if (times) lines.push({first: short, last: short, times});
    before = times;
  }
  return lines.map(l => `${l.first === l.last ? l.first : `${l.first} – ${l.last}`}, ${l.times}`);
}

let keySeq = 1;
export const nextKey = () => keySeq++;

export const DEFAULT_WEEK = (): Range[][] =>
  Array.from({length: 7}, (_, day) => (day >= 1 && day <= 5 ? [{start: '09:00', end: '17:00'}] : []));

const overlaps = (ranges: Array<[number, number]>) => {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  return sorted.some((r, i) => i > 0 && r[0] < sorted[i - 1]![1]);
};

/** Weekly hours, as the server checks them. */
export function checkWeek(week: Range[][]): string | null {
  const count = week.reduce((n, day) => n + day.length, 0);
  if (count > L.weeklyHours) return `Add at most ${L.weeklyHours} ranges.`;
  for (const day of week) {
    const mins: Array<[number, number]> = [];
    for (const r of day) {
      const s = timeToMinutes(r.start);
      const e = timeToMinutes(r.end);
      if (s === null || e === null || s >= e || s >= 1440) return 'Each range needs a start before its end, like 09:00 to 17:00.';
      mins.push([s, e]);
    }
    if (overlaps(mins)) return 'Ranges on the same day must not overlap.';
  }
  return null;
}

export function checkOverrides(list: Override[]): string | null {
  if (list.length > L.dateOverrides) return `Add at most ${L.dateOverrides} date changes.`;
  for (const o of list) {
    if (!DATE_RE.test(o.date)) return 'Each date change needs a date like 2026-12-24.';
    if (o.closed) continue;
    const s = timeToMinutes(o.start);
    const e = timeToMinutes(o.end);
    if (s === null || e === null || s >= e || s >= 1440) return 'Each date change is closed, or has a start before its end.';
  }
  for (const date of new Set(list.map(o => o.date))) {
    const day = list.filter(o => o.date === date);
    if (day.some(o => o.closed) && day.length > 1) return 'A closed date cannot also have hours.';
    if (overlaps(day.map(o => [timeToMinutes(o.start)!, timeToMinutes(o.end)!]))) return 'Hours on the same date must not overlap.';
  }
  return null;
}

/** Every IANA zone the browser knows (UTC first), for the time zone pickers. */
export const timeZones = (() => {
  try {
    const list = (Intl as unknown as {supportedValuesOf?: (key: string) => string[]}).supportedValuesOf?.('timeZone');
    if (list?.length) return list.includes('UTC') ? list : ['UTC', ...list];
  } catch {
    // Older browser: the short list below.
  }
  return ['UTC', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'Asia/Dhaka', 'Asia/Tokyo', 'Australia/Sydney'];
})();

/** `00:00` .. `24:00` in 15-minute steps: the hours dropdowns (starts drop 24:00, ends drop 00:00). */
const QUARTERS = Array.from({length: 97}, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);
const clockFormat = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit', timeZone: 'UTC'});
const clockLabel = (value: string) => {
  const minutes = timeToMinutes(value);
  if (minutes === null) return value;
  return minutes === 1440 ? 'Midnight' : clockFormat.format(Date.UTC(2000, 0, 1, 0, minutes));
};

/** One end of a range: a dropdown of quarter hours; a saved time off that grid (09:10) stays in the list. */
export function TimeSelect({id, label, value, end, onChange}: {id: string; label: string; value: string; end?: boolean; onChange: (value: string) => void}) {
  const grid = end ? QUARTERS.slice(1) : QUARTERS.slice(0, -1);
  const values = !value || grid.includes(value) ? grid : [...grid, value].sort();
  return (
    <div className="field hours-time">
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <Select id={id} value={value} onChange={e => onChange(e.target.value)} options={values.map(v => ({value: v, label: clockLabel(v)}))} />
    </div>
  );
}

/** Saved weekly hours → the editor's week (index = weekday). */
export function weekOf(list: WeeklyHoursInput[]): Range[][] {
  const week: Range[][] = Array.from({length: 7}, () => []);
  for (const w of list) week[w.weekday]?.push({start: w.start, end: w.end});
  return week;
}

/** Saved date overrides → the editor's rows. */
export const overridesOf = (list: DateOverrideInput[]): Override[] =>
  list.map(o => ({key: nextKey(), date: o.date, closed: o.closed, start: o.start ?? '09:00', end: o.end ?? '17:00'}));

/** The editor's week → what the API takes. */
export const weeklyPayload = (week: Range[][]): WeeklyHoursInput[] => week.flatMap((day, weekday) => day.map(r => ({weekday, start: r.start, end: r.end})));

/** The editor's date rows → what the API takes. */
export const overridesPayload = (list: Override[]): DateOverrideInput[] =>
  list.map(o => (o.closed ? {date: o.date, closed: true} : {date: o.date, closed: false, start: o.start, end: o.end}));

export function HoursEditor({
  week,
  setWeek,
  overrides,
  setOverrides,
  weekError,
  overridesError,
}: {
  week: Range[][];
  setWeek: Dispatch<SetStateAction<Range[][]>>;
  overrides: Override[];
  setOverrides: Dispatch<SetStateAction<Override[]>>;
  /** Shown under the weekly hours (the form decides when: on submit, or from the server). */
  weekError?: string;
  overridesError?: string;
}) {
const setRange = (weekday: number, index: number, patch: Partial<Range>) =>
  setWeek(current => current.map((day, d) => (d === weekday ? day.map((r, i) => (i === index ? {...r, ...patch} : r)) : day)));
const addRange = (weekday: number) =>
  setWeek(current =>
    current.map((day, d) => {
      if (d !== weekday) return day;
      const last = day.at(-1);
      const start = last ? last.end : '09:00';
      const startMin = timeToMinutes(start) ?? 540;
      const end = startMin + 60 < 1440 ? `${String(Math.floor((startMin + 60) / 60)).padStart(2, '0')}:${String((startMin + 60) % 60).padStart(2, '0')}` : '24:00';
      return [...day, last ? {start, end} : {start: '09:00', end: '17:00'}];
    })
  );
const removeRange = (weekday: number, index: number) =>
  setWeek(current => current.map((day, d) => (d === weekday ? day.filter((_, i) => i !== index) : day)));
const toggleDay = (weekday: number, on: boolean) =>
  setWeek(current => current.map((day, d) => (d === weekday ? (on ? [{start: '09:00', end: '17:00'}] : []) : day)));
/** Copy one day's ranges onto other days (the copy-to menu on each row). */
const copyDay = (from: number, to: number[]) =>
  setWeek(current => current.map((day, d) => (to.includes(d) && d !== from ? current[from]!.map(r => ({...r})) : day)));
const copyMenu = (from: number): MenuItem[] => [
  {label: 'Copy to weekdays (Mon–Fri)', icon: 'copy', onSelect: () => copyDay(from, [1, 2, 3, 4, 5])},
  {label: 'Copy to every day', icon: 'copy', onSelect: () => copyDay(from, [0, 1, 2, 3, 4, 5, 6])},
  'separator',
  ...WEEKDAYS.filter(w => w.day !== from).map(w => ({label: `Copy to ${w.name}`, onSelect: () => copyDay(from, [w.day])})),
];
const addOverride = () => setOverrides(current => [...current, {key: nextKey(), date: '', closed: true, start: '09:00', end: '17:00'}]);

const setOverride = (key: number, patch: Partial<Override>) =>
  setOverrides(current => current.map(o => (o.key === key ? {...o, ...patch} : o)));

  return (
    <>
      <div className="hours-editor" role="group" aria-labelledby="hours-title" aria-describedby={weekError ? 'hours-error' : undefined}>
        <div className="editor-head">
          <p className="editor-title" id="hours-title">
            Weekly hours
          </p>
        </div>
        <ul className="hours-days">
          {WEEKDAYS.map(({day, name}) => {
            const rangeCount = week.reduce((n, d) => n + d.length, 0);
            const ranges = week[day] ?? [];
            const on = ranges.length > 0;
            // Another range starts where the last one ends, so none fits after midnight.
            const canAdd = rangeCount < L.weeklyHours && (timeToMinutes(ranges.at(-1)?.end ?? '') ?? 0) < 1440;
            return (
              <li key={day} className="hours-day" data-off={on ? undefined : ''}>
                <div className="hours-toggle">
                  <Switch label={name} checked={on} onChange={value => toggleDay(day, value)} />
                </div>
                {on ? (
                  <div className="hours-ranges">
                    {ranges.map((range, i) => (
                      <div key={i} className="hours-range">
                        <TimeSelect id={`wh-${day}-${i}-s`} label={`${name} range ${i + 1} start`} value={range.start} onChange={start => setRange(day, i, {start})} />
                        <span className="hours-dash" aria-hidden="true">
                          –
                        </span>
                        <TimeSelect id={`wh-${day}-${i}-e`} label={`${name} range ${i + 1} end`} value={range.end} end onChange={end => setRange(day, i, {end})} />
                        {/* The first line adds and copies; each later line only removes itself. */}
                        <div className="hours-tools">
                          {i === 0 ? (
                            <>
                              <IconButton icon="plus" size="sm" label={`Add another range on ${name}`} disabled={!canAdd} onClick={() => addRange(day)} />
                              <Menu icon="copy" label={`Copy ${name}'s hours to other days`} items={copyMenu(day)} />
                            </>
                          ) : (
                            <IconButton icon="trash" size="sm" label={`Remove ${name} range ${i + 1}`} onClick={() => removeRange(day, i)} />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <span className="hours-off">Unavailable</span>
                )}
              </li>
            );
          })}
        </ul>
        {weekError ? (
          <p className="field-error editor-error" id="hours-error" role="alert" tabIndex={-1}>
            {weekError}
          </p>
        ) : (
          week.every(day => !day.length) && (
            <p className="field-hint">No weekly hours: only the dates you add below can be booked.</p>
          )
        )}
      </div>

      <div className="overrides-editor" role="group" aria-labelledby="overrides-title" aria-describedby="overrides-hint">
        <div className="editor-head">
          <div className="field-label-row">
            <p className="editor-title" id="overrides-title">
              Date-specific hours
            </p>
            <InfoTip id="overrides-hint" label="About date-specific hours">
              Close a holiday, or open different hours on one date.
            </InfoTip>
          </div>
          <Button variant="secondary" size="sm" icon="plus" disabled={overrides.length >= L.dateOverrides} onClick={addOverride}>
            Add date
          </Button>
        </div>
        {overrides.length > 0 && (
          <ul className="overrides-list">
            {overrides.map((o, i) => (
              <li key={o.key} className="override-row">
                <div className="field override-date">
                  <label className="visually-hidden" htmlFor={`ov-${o.key}-d`}>
                    Date change {i + 1}: date
                  </label>
                  <input id={`ov-${o.key}-d`} type="date" value={o.date} onChange={e => setOverride(o.key, {date: e.target.value})} />
                </div>
                <div className="override-hours">
                  {o.closed ? (
                    <span className="hours-off">Unavailable</span>
                  ) : (
                    <div className="hours-range">
                      <TimeSelect id={`ov-${o.key}-s`} label={`Date change ${i + 1}: start`} value={o.start} onChange={start => setOverride(o.key, {start})} />
                      <span className="hours-dash" aria-hidden="true">
                        –
                      </span>
                      <TimeSelect id={`ov-${o.key}-e`} label={`Date change ${i + 1}: end`} value={o.end} end onChange={end => setOverride(o.key, {end})} />
                    </div>
                  )}
                  <Checkbox label="Closed all day" checked={o.closed} onChange={closed => setOverride(o.key, {closed})} />
                </div>
                <IconButton icon="x" size="sm" label={`Remove date change ${i + 1}`} onClick={() => setOverrides(current => current.filter(x => x.key !== o.key))} />
              </li>
            ))}
          </ul>
        )}
        {overridesError && (
          <p className="field-error editor-error" role="alert" tabIndex={-1}>
            {overridesError}
          </p>
        )}
      </div>
    </>
  );
}
