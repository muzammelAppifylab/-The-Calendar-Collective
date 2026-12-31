import {useQuery} from '@tanstack/react-query';

import {BOOKING_LIMITS as L, type SlotsAnswer} from '../../lib/booking';
import {formatDay, formatTime, localDateKey} from '../booking-shared';
import {addDays} from '../calendar-dates';
import {browserTimeZone, staffSlotsQuery} from '../queries';
import {Button, ErrorNote, Field, LoadingBlock} from '../ui';

/** How far one read of the times looks: the day asked for, and the next day with a free time. */
const LOOK_AHEAD_DAYS = 14;
export const today = () => localDateKey(new Date());
const lastDay = () => localDateKey(addDays(new Date(), L.bookingWindowDays.max));
/** `YYYY-MM-DD` as a local date. */
const dayOf = (key: string) => new Date(`${key}T00:00:00`);

type SlotSource = Parameters<typeof staffSlotsQuery>[0];

/** A day, then one of its free times. `value` is the chosen start (ISO), or '' while none is; `now`: the booking's own time, not offered as a move. */
export function TimePicker({source, now, date, onDate, value, onPick, error}: {source: SlotSource; now?: string; date: string; onDate: (date: string) => void; value: string; onPick: (start: string) => void; error?: string}) {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today() && date <= lastDay();
  const range = {from: date, to: valid ? localDateKey(addDays(dayOf(date), LOOK_AHEAD_DAYS - 1)) : date, tz: browserTimeZone()};
  const slots = useQuery({...staffSlotsQuery(source, range), enabled: valid});
  const days: SlotsAnswer['days'] = slots.data?.days.map(d => ({...d, slots: d.slots.filter(s => s.start !== now)})).filter(d => d.slots.length) ?? [];
  const free = days.find(d => d.date === date)?.slots ?? [];
  const next = days.find(d => d.date > date);
  return (
    <>
      <Field id="staff-date" label="Day" error={valid ? undefined : 'Choose a day from today, within a year.'}>
        <input
          id="staff-date"
          type="date"
          min={today()}
          max={lastDay()}
          value={date}
          onChange={event => {
            onDate(event.target.value);
            onPick('');
          }}
          aria-invalid={valid ? undefined : true}
          aria-describedby={valid ? undefined : 'staff-date-error'}
        />
      </Field>
      <fieldset className="staff-times" aria-describedby={error ? 'staff-times-error' : undefined}>
        <legend>{`Time (${browserTimeZone().replaceAll('_', ' ')})`}</legend>
        {!valid ? null : slots.error ? (
          <ErrorNote error={slots.error} />
        ) : slots.isPending ? (
          <LoadingBlock rows={2} />
        ) : free.length ? (
          <div className="staff-times-grid">
            {free.map(slot => (
              <label key={slot.start} className="staff-time">
                <input type="radio" name="staff-time" value={slot.start} checked={value === slot.start} onChange={() => onPick(slot.start)} />
                <span className="num">{formatTime(slot.start)}</span>
              </label>
            ))}
          </div>
        ) : (
          <div className="staff-times-none" role="status">
            <p className="muted">No free times on this day.</p>
            {next ? (
              <Button variant="secondary" size="sm" onClick={() => onDate(next.date)}>
                Next free day: {formatDay(next.slots[0]!.start)}
              </Button>
            ) : (
              <p className="muted">Nor in the two weeks after it. Try a later day.</p>
            )}
          </div>
        )}
        {error && (
          <p className="field-error" id="staff-times-error" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </>
  );
}
