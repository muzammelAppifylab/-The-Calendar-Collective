import {keepPreviousData, useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {type ReactNode, useEffect, useState} from 'react';

import {durationText, type WhyNot, type WhyReason, type WhyThing} from '../../lib/booking';
import {whyNotQuery, whyServicesQuery} from '../hours-api';
import {browserTimeZone} from '../queries';
import {Button, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Notice, Select} from '../ui';

/**
 * "Why can't people book this time?" on Availability (`GET /site-api/why-not`): a service, a day and a time, and every
 * reason in plain words with where to change it. The reasons come from the slot code itself.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const when = new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});
const clock = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit'});
const span = (t: {startsAt: string; endsAt: string}) => {
  const [from, to] = [new Date(t.startsAt), new Date(t.endsAt)];
  return `${when.format(from)} – ${localDay(from) === localDay(to) ? clock.format(to) : when.format(to)}`;
};

const PERIOD = {day: 'that day', week: 'that week', month: 'that month', year: 'that year'} as const;
const WHOSE = {service: 'this service', host: 'the host, over all their services', group: 'several services together'} as const;

const things = (list: WhyThing[]) =>
  list.map((t, i) => (
    <li key={i}>
      {t.kind === 'booking'
        ? `${t.name ? `${t.name}, ` : 'A booking, '}${t.title ?? ''}`
        : t.kind === 'held'
          ? `Somebody is filling the form in for ${t.title ?? 'a service'} right now`
          : t.kind === 'time_off'
            ? `Time off${t.title ? `: ${t.title}` : ''}`
            : t.kind === 'event'
              ? `Hosts the event${t.title ? ` “${t.title}”` : ''}`
            : `Busy in ${t.title ?? 'a connected calendar'}`}
      <span className="muted"> ({span(t)})</span>
    </li>
  ));

/** One reason: what it is, and where it is changed. */
function Reason({reason, answer, onClose, onSchedule}: {reason: WhyReason; answer: WhyNot; onClose: () => void; onSchedule: (id: number) => void}) {
  const {schedule, service} = answer;
  const toService = (label: string) => (
    <Link to="/appointments" search={{edit: service.id}}>
      {label}
    </Link>
  );
  const toHours = schedule?.open ? (
    <button type="button" className="link-button" onClick={() => onSchedule(schedule.id)}>
      Open “{schedule.name}”
    </button>
  ) : schedule ? null : (
    toService('Change its hours')
  );
  const hoursOf = schedule ? `the hours of “${schedule.name}”` : 'this service’s own hours';
  let text: ReactNode;
  let fix: ReactNode = null;
  switch (reason.kind) {
    case 'draft':
      text = 'This service is a draft, so nobody can book it.';
      fix = toService('Open the service');
      break;
    case 'paused':
      text = 'Bookings of this service are paused, so clients can’t book it. You still can.';
      fix = toService('Open the service');
      break;
    case 'host_gone':
      text = 'Its host’s account is no longer active.';
      fix = toService('Choose another host');
      break;
    case 'no_hosts':
      text = 'Nobody in its pool of hosts takes bookings.';
      fix = toService('Open the service');
      break;
    case 'past':
      text = 'This time has passed.';
      break;
    case 'too_soon':
      text = `It is too soon: people can book from ${when.format(new Date(reason.opens))} on.`;
      fix = toService('Change the notice or the first day');
      break;
    case 'too_late':
      text = `It is too far ahead: people can book until ${when.format(new Date(reason.closes))}.`;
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
        ? 'Something is booked that day, and this service then only offers times right next to it (“Close to other meetings”).'
        : 'It is inside the hours, but not one of the start times this service offers.';
      fix = toService('Change the start times');
      break;
    case 'full':
      text = service.assignment === 'SINGLE' ? 'It is booked: every seat is taken.' : 'It is booked already.';
      fix = <Link to="/bookings">See the bookings</Link>;
      break;
    case 'clash':
      text = (
        <>
          Something is in the way (the gaps before and after count too):
          <ul>{things(reason.things)}</ul>
        </>
      );
      fix = reason.things.some(t => t.kind === 'booking') ? (
        <Link to="/bookings">See the bookings</Link>
      ) : reason.things.some(t => t.kind !== 'held') ? (
        <button type="button" className="link-button" onClick={onClose}>
          Time off and calendars are on this page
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
        <Link to="/appointments" search={{limits: 1}}>
          Change the host’s limits
        </Link>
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

function Answer({answer, onClose, onSchedule}: {answer: WhyNot; onClose: () => void; onSchedule: (id: number) => void}) {
  const list = (reasons: WhyReason[]) => (
    <ul className="why-list">
      {reasons.map((reason, i) => (
        <Reason key={i} reason={reason} answer={answer} onClose={onClose} onSchedule={onSchedule} />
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
                {list(h.reasons)}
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
          {list(h.reasons)}
        </div>
      ))}
      {!answer.reasons.length && !blocked.length && <p>Another host of the team can’t take it.</p>}
    </div>
  );
}

export function WhyNotDrawer({open, onClose, onSchedule}: {open: boolean; onClose: () => void; onSchedule: (id: number) => void}) {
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
    setDay(localDay(tomorrow));
    setTime('10:00');
    setAsked(null);
  }, [open]);
  const items = services.data?.items ?? [];
  const chosen = items.find(s => s.id === service) ?? items[0];
  const start = day && time ? new Date(`${day}T${time}`) : null;
  const ready = Boolean(chosen && start && !Number.isNaN(start.getTime()));
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Why is a time missing?"
      description="Choose a service and a time: this checks it the way the booking page does, and says what is in the way."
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
      {services.error ? (
        <ErrorNote error={services.error} title="Your services could not load" />
      ) : services.isPending ? (
        <LoadingBlock rows={4} />
      ) : !chosen ? (
        <EmptyState icon="calendar" title="No services yet">
          Make a service first, under Appointments.
        </EmptyState>
      ) : (
        <div className="form-stack">
          <Field id="f-why-service" label="Service">
            <Select
              id="f-why-service"
              value={String(chosen.id)}
              onChange={event => {
                setService(Number(event.target.value));
                setHost(0);
              }}
              options={items.map(s => ({value: String(s.id), label: s.status === 'LIVE' ? s.title : `${s.title} (draft)`}))}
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
            {answer.error ? <ErrorNote error={answer.error} title="This time could not be checked" /> : asked && answer.data ? <Answer answer={answer.data} onClose={onClose} onSchedule={onSchedule} /> : null}
          </div>
        </div>
      )}
    </Drawer>
  );
}
