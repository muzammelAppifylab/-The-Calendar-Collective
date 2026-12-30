import type {ComponentProps, Dispatch, SetStateAction} from 'react';

import {BOOKING_LIMITS as L, DATE_RE, type ExtraHoursInput, LIMIT_FIELDS, type LimitFields, limitMessage, timeToMinutes, type TripInput} from '../lib/booking';
import {nextKey, TimeSelect, timeZones} from './hours-editor';
import {Button, Field, FormGroup, IconButton, InfoTip, Select} from './ui';

/**
 * The parts of a schedule's or a service's times that most people never open: trips to another zone, a team service's
 * extra hours, and the limits under "More limits". Every rule mirrors the server's (`parseTrips`, `parseExtraHours`,
 * `LIMIT_FIELDS`).
 */

const PLACEHOLDER = {placeholder: 'No limit', inputMode: 'numeric'} as const;

/* ---------------------------------- trips ---------------------------------- */

export type Trip = TripInput & {key: number};
export const tripsOf = (list: TripInput[]): Trip[] => list.map(t => ({...t, key: nextKey()}));
export const tripsPayload = (list: Trip[]): TripInput[] => list.map(({key: _key, ...t}) => t);

/** `zone`: the schedule's own. */
export function checkTrips(list: Trip[], zone: string): string | null {
  for (const t of list) if (!DATE_RE.test(t.from) || !DATE_RE.test(t.until) || t.until < t.from) return 'Each trip needs a first day, and a last day that is not before it.';
  if (list.some(t => !t.timezone)) return 'Say where you will be: choose the time zone there.';
  if (list.some(t => t.timezone === zone)) return `A trip needs another time zone than the schedule’s (${zone.replaceAll('_', ' ')}): in the same one nothing changes.`;
  const sorted = [...list].sort((a, b) => (a.from < b.from ? -1 : 1));
  return sorted.some((t, i) => i > 0 && t.from <= sorted[i - 1]!.until) ? 'Two trips can’t be on the same day.' : null;
}

export function TripsEditor({trips, setTrips, error}: {trips: Trip[]; setTrips: Dispatch<SetStateAction<Trip[]>>; error?: string}) {
  const set = (key: number, patch: Partial<Trip>) => setTrips(current => current.map(t => (t.key === key ? {...t, ...patch} : t)));
  return (
    <div className="overrides-editor" role="group" aria-labelledby="trips-title" aria-describedby="trips-hint">
      <div className="editor-head">
        <div className="field-label-row">
          <p className="editor-title" id="trips-title">
            In another time zone
          </p>
          <InfoTip id="trips-hint" label="About trips">
            For days you work from somewhere else. The hours above stay the same, read in that place’s time: 9 to 5 means 9 to 5 there. Appointments with their own custom hours are not changed.
          </InfoTip>
        </div>
        <Button variant="secondary" size="sm" icon="plus" disabled={trips.length >= L.trips} onClick={() => setTrips(current => [...current, {key: nextKey(), from: '', until: '', timezone: ''}])}>
          Add trip
        </Button>
      </div>
      {trips.length > 0 && (
        <ul className="overrides-list">
          {trips.map((t, i) => (
            <li key={t.key} className="trip-row">
              <div className="field">
                <label htmlFor={`trip-${t.key}-f`}>From</label>
                <input id={`trip-${t.key}-f`} type="date" value={t.from} onChange={e => set(t.key, {from: e.target.value, ...(t.until && t.until >= e.target.value ? {} : {until: e.target.value})})} />
              </div>
              <div className="field">
                <label htmlFor={`trip-${t.key}-u`}>To</label>
                <input id={`trip-${t.key}-u`} type="date" value={t.until} min={t.from || undefined} onChange={e => set(t.key, {until: e.target.value})} />
              </div>
              <div className="field trip-zone">
                <label htmlFor={`trip-${t.key}-z`}>Time zone there</label>
                <Select id={`trip-${t.key}-z`} value={t.timezone} onChange={e => set(t.key, {timezone: e.target.value})} options={[{value: '', label: 'Where will you be?'}, ...timeZones.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))]} />
              </div>
              <IconButton icon="x" size="sm" label={`Remove trip ${i + 1}`} onClick={() => setTrips(current => current.filter(x => x.key !== t.key))} />
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="field-error editor-error" role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
    </div>
  );
}

/* -------------------------------- extra hours ------------------------------- */

export type Extra = ExtraHoursInput & {key: number};
export const extrasOf = (list: ExtraHoursInput[]): Extra[] => list.map(e => ({...e, key: nextKey()}));
export const extrasPayload = (list: Extra[]): ExtraHoursInput[] => list.map(({key: _key, ...e}) => e);

export function checkExtras(list: Extra[]): string | null {
  const ranges = list.map(e => ({date: e.date, from: timeToMinutes(e.start), to: timeToMinutes(e.end)}));
  if (ranges.some(r => !DATE_RE.test(r.date) || r.from === null || r.to === null || r.from >= r.to)) return 'Each extra time needs a date, and a start before its end.';
  return ranges.some((r, i) => ranges.some((o, j) => j > i && o.date === r.date && o.from! < r.to! && r.from! < o.to!)) ? 'Extra times on the same date must not overlap.' : null;
}

export function ExtraHoursEditor({extras, setExtras, error}: {extras: Extra[]; setExtras: Dispatch<SetStateAction<Extra[]>>; error?: string}) {
  const set = (key: number, patch: Partial<Extra>) => setExtras(current => current.map(e => (e.key === key ? {...e, ...patch} : e)));
  return (
    <div className="overrides-editor" role="group" aria-labelledby="extras-title" aria-describedby="extras-hint">
      <div className="editor-head">
        <div className="field-label-row">
          <p className="editor-title" id="extras-title">
            Extra times for this appointment
          </p>
          <InfoTip id="extras-hint" label="About extra times">
            On top of the hours above, for every host in the pool, like an open Saturday. Their bookings and time off still count.
          </InfoTip>
        </div>
        <Button variant="secondary" size="sm" icon="plus" disabled={extras.length >= L.extraHours} onClick={() => setExtras(current => [...current, {key: nextKey(), date: '', start: '09:00', end: '17:00'}])}>
          Add extra time
        </Button>
      </div>
      {extras.length > 0 && (
        <ul className="overrides-list">
          {extras.map((e, i) => (
            <li key={e.key} className="override-row">
              <div className="field override-date">
                <label className="visually-hidden" htmlFor={`ex-${e.key}-d`}>{`Extra time ${i + 1}: date`}</label>
                <input id={`ex-${e.key}-d`} type="date" value={e.date} onChange={event => set(e.key, {date: event.target.value})} />
              </div>
              <div className="override-hours">
                <div className="hours-range">
                  <TimeSelect id={`ex-${e.key}-s`} label={`Extra time ${i + 1}: start`} value={e.start} onChange={start => set(e.key, {start})} />
                  <span className="hours-dash" aria-hidden="true">
                    –
                  </span>
                  <TimeSelect id={`ex-${e.key}-e`} label={`Extra time ${i + 1}: end`} value={e.end} end onChange={end => set(e.key, {end})} />
                </div>
              </div>
              <IconButton icon="x" size="sm" label={`Remove extra time ${i + 1}`} onClick={() => setExtras(current => current.filter(x => x.key !== e.key))} />
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="field-error editor-error" role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
    </div>
  );
}

/* ---------------------------------- limits ---------------------------------- */

export type LimitValues = Record<keyof LimitFields, string>;
export const LIMITS_EMPTY = Object.fromEntries(LIMIT_FIELDS.map(f => [f.key, ''])) as LimitValues;
export const limitValuesOf = (row: LimitFields): LimitValues => Object.fromEntries(LIMIT_FIELDS.map(f => [f.key, row[f.key] === null ? '' : String(row[f.key])])) as LimitValues;
export const limitsPayload = (values: Record<string, unknown>): LimitFields =>
  Object.fromEntries(LIMIT_FIELDS.map(f => [f.key, String(values[f.key] ?? '').trim() ? Number(values[f.key]) : null])) as unknown as LimitFields;
/** For `useForm`: whole numbers inside each limit's bounds, or empty. */
export const LIMIT_RULES = Object.fromEntries(
  LIMIT_FIELDS.map(f => [f.key, [(value: string) => (!value.trim() || (/^\d+$/.test(value.trim()) && Number(value) >= f.min && Number(value) <= f.max) ? null : limitMessage(f))]])
) as Record<keyof LimitFields, ((value: string) => string | null)[]>;

export const LIMIT_KEYS = LIMIT_FIELDS.map(f => f.key);

/** The limits' fields: a day, a week and a month in sight, the others under "More limits". */
export function LimitInputs({field, error, values}: {field: (key: keyof LimitFields) => ComponentProps<'input'>; error: (key: keyof LimitFields) => string | undefined; values: Record<string, unknown>}) {
  const more = LIMIT_FIELDS.filter(f => f.more);
  const set = more.filter(f => String(values[f.key] ?? '').trim());
  const input = (f: (typeof LIMIT_FIELDS)[number]) => (
    <Field key={f.key} id={`f-${f.key}`} label={f.label} optional error={error(f.key)}>
      <input {...field(f.key)} {...PLACEHOLDER} />
    </Field>
  );
  return (
    <>
      <div className="form-grid">{LIMIT_FIELDS.filter(f => !f.more).map(input)}</div>
      <FormGroup
        title="More limits"
        summary={set.length ? set.map(f => `${values[f.key]} ${f.unit === 'meetings' ? 'meetings' : 'minutes'} ${f.period}`).join(', ') : 'Minutes a day, a week or a month, and meetings a year'}
        invalid={more.some(f => error(f.key))}>
        <p className="field-hint">Minutes are the meetings’ own length, without the gaps around them. A group session counts once.</p>
        <div className="form-grid">{more.map(input)}</div>
      </FormGroup>
    </>
  );
}
