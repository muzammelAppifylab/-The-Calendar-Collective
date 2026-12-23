import {useState} from 'react';

import {formatWhen, localDateKey} from '../booking-shared';
import {addDays} from '../calendar-dates';
import {Button, Field} from '../ui';

/**
 * A day and a time typed by staff, whatever the service's hours are (`outside: true`). The rest still counts on the server:
 * other bookings, busy calendars, seats and limits. `value`: the start (ISO), or '' while there is none.
 */
export function OutsideTime({value, onPick, onBack, error}: {value: string; onPick: (start: string) => void; onBack: () => void; error?: string}) {
  const [day, setDay] = useState(value ? localDateKey(value) : '');
  const [time, setTime] = useState('');
  const change = (nextDay: string, nextTime: string) => {
    setDay(nextDay);
    setTime(nextTime);
    // Read in this browser's own time zone, like every time on this screen.
    const at = /^\d{4}-\d{2}-\d{2}$/.test(nextDay) && /^\d{2}:\d{2}$/.test(nextTime) ? new Date(`${nextDay}T${nextTime}:00`) : null;
    onPick(at && !Number.isNaN(at.getTime()) ? at.toISOString() : '');
  };
  const past = value !== '' && Date.parse(value) <= Date.now();
  const problem = past ? 'That time has passed. Choose a later one.' : error;
  return (
    <>
      <Field id="outside-day" label="Day">
        <input id="outside-day" type="date" min={localDateKey(new Date())} max={localDateKey(addDays(new Date(), 365))} value={day} onChange={event => change(event.target.value, time)} />
      </Field>
      <Field id="outside-time" label="Time, in your time zone" error={problem} hint={value ? `${formatWhen(value)}. This can be outside the hours; other bookings still count.` : 'This can be outside the hours; other bookings still count.'}>
        <input id="outside-time" type="time" value={time} onChange={event => change(day, event.target.value)} aria-invalid={problem ? true : undefined} aria-describedby={problem ? 'outside-time-error' : 'outside-time-hint'} />
      </Field>
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          Show the free times instead
        </Button>
      </div>
    </>
  );
}
