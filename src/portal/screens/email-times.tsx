import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';

import {type AppointmentSummary, BOOKING_LIMITS as L, durationText} from '../../lib/booking';
import {clockLabel, emailTimes} from '../../lib/email-times';
import {copyText, localDateKey} from '../booking-shared';
import {addDays} from '../calendar-dates';
import {timeZones} from '../hours-editor';
import {browserTimeZone, publicSlotsQuery} from '../queries';
import {Button, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useToast} from '../ui';

/** How far one read of the times looks. */
const LOOK_AHEAD_DAYS = 14;
const today = () => localDateKey(new Date());
const dayText = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC'});

/** Text with its links for an email program, plain text for the rest. */
async function copyRich(text: string, html: string): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({'text/plain': new Blob([text], {type: 'text/plain'}), 'text/html': new Blob([html], {type: 'text/html'})})]);
    return true;
  } catch {
    return copyText(text);
  }
}

type Service = Pick<AppointmentSummary, 'slug' | 'title' | 'durationMin' | 'durationOptions'>;

/**
 * Pick up to ten free times and copy them, each a link, into an email of one's own. The times are the ones the booking page
 * offers clients. `token`: a single-use link's, so the times book through it.
 */
export function EmailTimes({service, token = null}: {service: Service; token?: string | null}) {
  const toast = useToast();
  const [timezone, setTimezone] = useState(browserTimeZone);
  const [duration, setDuration] = useState(service.durationMin);
  const [date, setDate] = useState(today);
  const [chosen, setChosen] = useState<string[]>([]);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today();
  const to = valid ? localDateKey(addDays(new Date(`${date}T00:00:00`), LOOK_AHEAD_DAYS - 1)) : date;
  const slots = useQuery({...publicSlotsQuery(service.slug, {from: date, to, tz: timezone}, duration, token), enabled: valid});
  const days = slots.data?.days.filter(d => d.slots.some(s => Date.parse(s.start) > Date.now())) ?? [];
  const free = days.find(d => d.date === date)?.slots ?? [];
  const next = days.find(d => d.date > date);
  const full = chosen.length >= L.emailTimes;
  const made = emailTimes({origin: window.location.origin, slug: service.slug, title: service.title, starts: chosen, timezone, duration: duration === service.durationMin ? null : duration, token});
  const toggle = (start: string) => setChosen(list => (list.includes(start) ? list.filter(s => s !== start) : [...list, start]));

  return (
    <div className="form-stack">
      <Field id="email-times-zone" label="Client’s time zone" hint="The times are written in it.">
        <Select id="email-times-zone" value={timezone} onChange={event => setTimezone(event.target.value)} options={(timeZones.includes(timezone) ? timeZones : [timezone, ...timeZones]).map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
      </Field>
      {service.durationOptions.length > 1 && (
        <Field id="email-times-duration" label="Duration">
          <Select
            id="email-times-duration"
            value={String(duration)}
            onChange={event => {
              setDuration(Number(event.target.value));
              setChosen([]);
            }}
            options={service.durationOptions.map(d => ({value: String(d), label: durationText(d)}))}
          />
        </Field>
      )}
      <Field id="email-times-day" label="Day" error={valid ? undefined : 'Choose a day from today.'}>
        <input id="email-times-day" type="date" min={today()} value={date} onChange={event => setDate(event.target.value)} aria-invalid={valid ? undefined : true} aria-describedby={valid ? undefined : 'email-times-day-error'} />
      </Field>
      <fieldset className="staff-times">
        <legend>
          Free times, <span className="num">{chosen.length}</span> of {L.emailTimes} chosen
        </legend>
        {!valid ? null : slots.error ? (
          <ErrorNote error={slots.error} />
        ) : slots.isPending ? (
          <LoadingBlock rows={2} />
        ) : slots.data.paused ? (
          <Notice tone="warning" title="Bookings are paused">
            Clients can’t book it now, so there are no times to copy. Resume bookings first.
          </Notice>
        ) : free.length ? (
          <div className="staff-times-grid">
            {free.map(slot => (
              <label key={slot.start} className="staff-time">
                <input type="checkbox" checked={chosen.includes(slot.start)} disabled={full && !chosen.includes(slot.start)} onChange={() => toggle(slot.start)} />
                <span className="num">{clockLabel(slot.start, timezone)}</span>
              </label>
            ))}
          </div>
        ) : (
          <p className="muted" role="status">
            No free times on this day.
          </p>
        )}
        {next && (
          <Button variant="secondary" size="sm" onClick={() => setDate(next.date)}>
            Next free day: {dayText(next.date)}
          </Button>
        )}
      </fieldset>
      {made.lines.length > 0 && (
        <>
          <ul className="email-times-list" aria-label="Chosen times">
            {made.lines.map(line => (
              <li key={line.start}>
                <span className="num">{line.label}</span>
                <Button variant="ghost" size="sm" icon="x" onClick={() => toggle(line.start)} aria-label={`Leave out ${line.label}`}>
                  Leave out
                </Button>
              </li>
            ))}
          </ul>
          <p className="muted">These times are not kept: somebody else may book one first. The client then sees your calendar.{token ? ' The link still books only as often as you allowed.' : ''}</p>
          <div>
            <Button icon="copy" onClick={() => void copyRich(made.text, made.html).then(ok => (ok ? toast.success('Copied. Paste it into your email.') : toast.danger('Copy did not work. Allow this site to use the clipboard.')))}>
              Copy for an email
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** From a service's ⋯ menu. */
export function EmailTimesDrawer({service, onClose}: {service: Service | null; onClose: () => void}) {
  return (
    <Drawer
      open={service !== null}
      onClose={onClose}
      title="Copy times for an email"
      description={service ? `Choose free times of “${service.title}”, then paste them into your own email. One click opens the booking page on that time.` : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }>
      {service && <EmailTimes key={service.slug} service={service} />}
    </Drawer>
  );
}
