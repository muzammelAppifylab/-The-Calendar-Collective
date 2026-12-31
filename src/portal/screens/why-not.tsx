import {keepPreviousData, useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {type ReactNode, useEffect, useState} from 'react';

import {durationText, type WhyNot, type WhyReason, type WhyThing} from '../../lib/booking';
import {formatTime, formatWhen, localDateKey} from '../booking-shared';
import {whyNotQuery, whyServicesQuery} from '../hours-api';
import {browserTimeZone} from '../queries';
import {useMe} from '../shared';
import {Button, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Notice, Select} from '../ui';

/**
 * "Why can't people book this time?" on Availability (`GET /site-api/why-not`): a service, a day and a time, and every
 * reason in plain words with where to change it. The reasons come from the slot code itself.
 */

const span = (t: {startsAt: string; endsAt: string}) => `${formatWhen(t.startsAt)} – ${localDateKey(t.startsAt) === localDateKey(t.endsAt) ? formatTime(t.endsAt) : formatWhen(t.endsAt)}`;

const PERIOD = {day: 'that day', week: 'that week', month: 'that month', year: 'that year'} as const;
const WHOSE = {service: 'this appointment', host: 'the host, over all their appointments', group: 'several appointments together'} as const;

const things = (list: WhyThing[]) =>
  list.map((t, i) => (
    <li key={i}>
      {t.kind === 'booking'
        ? [t.name ?? 'A booking', t.title].filter(Boolean).join(', ')
        : t.kind === 'held'
          ? `Somebody is filling the form in for ${t.title ?? 'an appointment'} right now`
          : t.kind === 'time_off'
            ? `Time off${t.title ? `: ${t.title}` : ''}`
            : t.kind === 'event'
              ? `Hosts the event${t.title ? ` “${t.title}”` : ''}`
            : `Busy in ${t.title ?? 'a connected calendar'}`}
      <span className="muted"> ({span(t)})</span>
    </li>
  ));

/** One reason: what it is, and where it is changed. */
function Reason({reason, answer, host, onHost, onSchedule}: {reason: WhyReason; answer: WhyNot; host: number | null; onHost: (id: number | null) => void; onSchedule: (id: number) => void}) {
  const {schedule, service} = answer;
  const can = useMe().data?.abilities;
  // Only to a screen this person can open.
  const opensServices = Boolean(can?.manageAppointments || can?.manageOwnAppointments || can?.seeSetup);
  const toService = (label: string) =>
    opensServices ? (
      <Link to="/appointments" search={{edit: service.id}}>
        {label}
      </Link>
    ) : null;
  const toBookings = can?.seeBookings || can?.seeOwnBookings ? <Link to="/bookings">See the bookings</Link> : null;
  const toHours = schedule?.open ? (
    <button type="button" className="link-button" onClick={() => onSchedule(schedule.id)}>
      Open “{schedule.name}”
    </button>
  ) : schedule ? null : (
    toService('Change its hours')
  );
  const hoursOf = schedule ? `the hours of “${schedule.name}”` : 'this appointment’s own hours';
  let text: ReactNode;
  let fix: ReactNode = null;
  switch (reason.kind) {
    case 'draft':
      text = 'This appointment is a draft, so nobody can book it.';
      fix = toService('Open the appointment');
      break;
    case 'paused':
      text = 'Bookings of this appointment are paused, so clients can’t book it. You still can.';
      fix = toService('Open the appointment');
      break;
    case 'host_gone':
      text = 'Its host can’t take bookings: their account is suspended or gone, or no role lets them host.';
      fix = toService('Choose another host');
      break;
    case 'no_hosts':
      text = 'Nobody in its pool of hosts takes bookings.';
      fix = toService('Open the appointment');
      break;
    case 'past':
      text = 'This time has passed.';
      break;
    case 'too_soon':
      text = `It is too soon: people can book from ${formatWhen(reason.opens)} on.`;
      fix = toService('Change the notice or the first day');
      break;
    case 'too_late':
      text = `It is too far ahead: people can book until ${formatWhen(reason.closes)}.`;
      fix = toService('Change how far ahead people can book');
      break;
    case 'day_off':
      text = reason.closed ? `The day is closed in ${hoursOf}.` : `That weekday has no hours in ${hoursOf}.`;
      fix = toHours;
      break;
    case 'hours':
      text = `The meeting doesn’t fit inside ${hoursOf} that day.`;
      fix = toHours;
      break;
    case 'start_times':
      text = reason.fit
        ? 'Something is booked that day, and this appointment then only offers times right next to it (“Close to other meetings”).'
        : 'It is inside the hours, but not one of the start times this appointment offers.';
      fix = toService('Change the start times');
      break;
    case 'full':
      text = service.assignment === 'SINGLE' ? 'It is booked: every seat is taken.' : 'It is booked already.';
      fix = toBookings;
      break;
    case 'clash':
      text = (
        <>
          Something is in the way (the gaps before and after count too):
          <ul>{things(reason.things)}</ul>
        </>
      );
      fix = reason.things.some(t => t.kind === 'booking') ? (
        toBookings
      ) : reason.things.some(t => t.kind !== 'held') ? (
        <button type="button" className="link-button" onClick={() => onHost(host)}>
          See the time off and calendars
        </button>
      ) : null;
      break;
    case 'limit':
      text = (
        <>
          A limit is reached:
          <ul>
            {reason.hits.map((h, i) => (
              <li key={i}>{`At most ${h.max} ${h.unit === 'minutes' ? 'minutes of meetings' : h.max === 1 ? 'meeting' : 'meetings'} ${PERIOD[h.period]}, for ${WHOSE[h.who]}`}</li>
            ))}
          </ul>
        </>
      );
      fix = reason.hits.some(h => h.who !== 'service') ? (
        opensServices && (
          <Link to="/appointments" search={{limits: 1}}>
            Change the host’s limits
          </Link>
        )
      ) : (
        toService('Change its limits')
      );
      break;
    case 'ahead':
      text = 'They have had more meetings than the others, so it is the others’ turn first (equal shares).';
      fix = toService('Change how meetings are shared');
      break;
    case 'busy':
      text = 'They can’t then.';
  }
  return (
    <li>
      <div>{text}</div>
      {fix && <div className="why-fix">{fix}</div>}
    </li>
  );
}

function Answer({answer, onHost, onSchedule}: {answer: WhyNot; onHost: (id: number | null) => void; onSchedule: (id: number) => void}) {
  const list = (reasons: WhyReason[], host: number | null = null) => (
    <ul className="why-list">
      {reasons.map((reason, i) => (
        <Reason key={i} reason={reason} answer={answer} host={host} onHost={onHost} onSchedule={onSchedule} />
      ))}
    </ul>
  );
  const blocked = answer.hosts.filter(h => h.reasons.length);
  const team = answer.service.assignment !== 'SINGLE';
  if (answer.offered) {
    return (
      <>
        <Notice tone="success" title="People can book this time">
          {`${span({startsAt: answer.start, endsAt: answer.end})} is on the booking page now. If somebody doesn’t see it, their page may be old, or they look at another length or day in their own time zone.`}
        </Notice>
        {team && blocked.length > 0 && (
          <details>
            <summary>{`${blocked.length === 1 ? 'One host' : `${blocked.length} hosts`} can’t take it`}</summary>
            {blocked.map(h => (
              <div key={h.id}>
                <p className="editor-title">{h.name}</p>
                {list(h.reasons, h.id)}
              </div>
            ))}
          </details>
        )}
      </>
    );
  }
  return (
    <div className="form-stack">
      <Notice tone="warning" title="People can’t book this time">
        {`${span({startsAt: answer.start, endsAt: answer.end})}, in your time zone.`}
      </Notice>
      {answer.reasons.length > 0 && list(answer.reasons)}
      {blocked.map(h => (
        <div key={h.id}>
          {team && <p className="editor-title">{h.name}</p>}
          {list(h.reasons, h.id)}
        </div>
      ))}
      {!answer.reasons.length && !blocked.length && <p>Another host of the team can’t take it.</p>}
    </div>
  );
}

/** `onHost`: closes this and shows that host's time off and calendars. */
export function WhyNotDrawer({open, onClose, onSchedule, onHost}: {open: boolean; onClose: () => void; onSchedule: (id: number) => void; onHost: (id: number | null) => void}) {
  const services = useQuery({...whyServicesQuery, enabled: open});
  const [service, setService] = useState(0);
  const [host, setHost] = useState(0);
  const [duration, setDuration] = useState(0);
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [asked, setAsked] = useState<Parameters<typeof whyNotQuery>[0] | null>(null);
  const answer = useQuery({...whyNotQuery(asked ?? {service: 0, start: '', duration: null, hostId: null}), enabled: open && asked !== null, placeholderData: keepPreviousData});

  useEffect(() => {
    if (!open) return;
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    setDay(localDateKey(tomorrow));
    setTime('10:00');
    setAsked(null);
  }, [open]);
  const items = services.data?.items ?? [];
  const chosen = items.find(s => s.id === service) ?? items[0];
  /** Two hosts with an appointment of one name: whose it is, too. */
  const nameOf = (s: (typeof items)[number]) => {
    const twice = items.some(o => o.id !== s.id && o.title === s.title);
    return `${s.title}${twice && s.hosts.length ? `, ${s.hosts[0]!.name}` : ''}${s.status === 'LIVE' ? '' : ' (draft)'}`;
  };
  const start = day && time ? new Date(`${day}T${time}`) : null;
  const ready = Boolean(chosen && start && !Number.isNaN(start.getTime()));
  return (
    <Drawer
      open={open}
      onClose={onClose}
      unsaved={false}
      title="Why is a time missing?"
      description="Choose an appointment and a time to see what is in the way."
      onSubmit={event => {
        event.preventDefault();
        if (!ready) return;
        const next = {service: chosen!.id, start: start!.toISOString(), duration: chosen!.durations.includes(duration) ? duration : null, hostId: host || null};
        // The same question again: ask again, something may have changed.
        if (JSON.stringify(next) === JSON.stringify(asked)) void answer.refetch();
        else setAsked(next);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" disabled={!ready} pending={answer.isFetching} pendingLabel="Checking…">
            Check this time
          </Button>
        </>
      }>
      {services.isLoadingError ? (
        <ErrorNote error={services.error} title="The appointments could not load" />
      ) : services.isPending ? (
        <LoadingBlock rows={4} />
      ) : !chosen ? (
        <EmptyState icon="calendar" title="No appointments yet">
          Make one first, under Appointments.
        </EmptyState>
      ) : (
        <div className="form-stack">
          <Field id="f-why-service" label="Appointment">
            <Select
              id="f-why-service"
              value={String(chosen.id)}
              onChange={event => {
                setService(Number(event.target.value));
                setHost(0);
              }}
              options={items.map(s => ({value: String(s.id), label: nameOf(s)}))}
            />
          </Field>
          {chosen.hosts.length > 1 && (
            <Field id="f-why-host" label="Host">
              <Select id="f-why-host" value={String(host)} onChange={event => setHost(Number(event.target.value))} options={[{value: '0', label: 'Every host'}, ...chosen.hosts.map(h => ({value: String(h.id), label: h.name}))]} />
            </Field>
          )}
          {chosen.durations.length > 1 && (
            <Field id="f-why-duration" label="How long">
              <Select id="f-why-duration" value={String(chosen.durations.includes(duration) ? duration : chosen.durations[0])} onChange={event => setDuration(Number(event.target.value))} options={chosen.durations.map(d => ({value: String(d), label: durationText(d)}))} />
            </Field>
          )}
          <div className="form-grid">
            <Field id="f-why-day" label="Day">
              <input id="f-why-day" type="date" value={day} onChange={event => setDay(event.target.value)} />
            </Field>
            <Field id="f-why-time" label="Time">
              <input id="f-why-time" type="time" value={time} onChange={event => setTime(event.target.value)} aria-describedby="f-why-zone" />
            </Field>
          </div>
          <p className="field-hint why-zone" id="f-why-zone">{`In your time zone (${browserTimeZone().replaceAll('_', ' ')}).`}</p>
          <div aria-live="polite">
            {answer.error ? <ErrorNote error={answer.error} title="This time could not be checked" /> : asked && answer.data ? <Answer answer={answer.data} onHost={onHost} onSchedule={onSchedule} /> : null}
          </div>
        </div>
      )}
    </Drawer>
  );
}
