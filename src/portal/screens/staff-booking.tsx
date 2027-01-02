import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {BOOKING_LIMITS as L, type BookingAdminDetail, durationText, isRotating, normalizePhone} from '../../lib/booking';
import {joinWords} from '../../lib/choose-hosts';
import {CONTACT_LIMITS} from '../../lib/contacts';
import {attemptKey, forgetAttempt} from '../../lib/idempotency';
import {isPriced, pricesOf} from '../../lib/prices';
import {ApiError} from '../api';
import {bookingApi, type StaffBookingPayload} from '../booking-api';
import {formatMoney, formatWhen, LOCATION_LABELS, localDateKey} from '../booking-shared';
import {timeZones} from '../hours-editor';
import {bookingQuery, browserTimeZone, handoverHostsQuery, pricesQuery, staffServicesQuery} from '../queries';
import {Button, Checkbox, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useForm, useToast} from '../ui';
import {ClientPicker} from './client-picker';
import {OutsideTime} from './outside-time';
import {TimePicker, today} from './time-picker';

/**
 * Staff book for a client (`NewBooking`), and move a booking or hand it to another host (`MoveBooking`): two
 * drawers of the Bookings screen. Times are shown in the staff member's own zone, like the rest of the screen.
 */

const EMPTY = {service: '', duration: '', location: '', host: '', price: '', firstName: '', lastName: '', email: '', phone: '', timezone: 'UTC', note: ''};

/** Who it is for, when it starts from a contact. Kept in memory: an address never goes in a link. */
export interface BookFor {
  /** The contact's handle. */
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  /** The address and number are partly hidden from this person: they are shown as they are, and the server fills them in. */
  hidden: boolean;
}

/** "New booking": staff book a client who phoned, wrote or walked in. Confirmed at once; no payment is taken. */
export function NewBooking({open, onClose, person: from}: {open: boolean; onClose: () => void; person?: BookFor}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const services = useQuery({...staffServicesQuery, enabled: open});
  /** Chosen here, from the clients they already have. */
  const [picked, setPicked] = useState<BookFor | null>(null);
  const person = picked ?? from;
  const [date, setDate] = useState(today);
  const [start, setStart] = useState('');
  const [timeError, setTimeError] = useState<string>();
  /** The contact's hidden address and number, used as they are. */
  const [onFile, setOnFile] = useState({email: false, phone: false});
  const [outside, setOutside] = useState(false);
  /** Who joins, on a service where that is chosen for each booking. */
  const [joining, setJoining] = useState<number[]>([]);

  const service = (id: string) => services.data?.items.find(s => String(s.id) === id);
  const form = useForm(EMPTY, {
    service: [v => (v ? null : 'Choose a service.')],
    firstName: [v => (v.trim() ? null : 'Enter the client’s first name.')],
    email: [v => (!v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? null : 'Enter an email address like name@example.com.')],
    phone: [v => (!v.trim() || normalizePhone(v) ? null : 'Enter the phone number with its country code, like +44 20 7946 0000.')],
    note: [v => (v.trim().length > CONTACT_LIMITS.hostNote ? `Keep the note to ${CONTACT_LIMITS.hostNote.toLocaleString()} characters.` : null)],
  });
  const {values} = form;
  const chosen = service(values.service);
  const place = chosen?.locations.find(l => String(l.position) === values.location);
  const callsClient = place?.kind === 'PHONE_INVITEE';
  const prices = useQuery({...pricesQuery, enabled: open && Boolean(chosen && isPriced(chosen))});
  /** What the chosen length costs. */
  const priceKeys = chosen ? pricesOf(chosen, Number(values.duration)) : [];
  const priceLabel = (key: string) => {
    const p = prices.data?.prices.find(x => x.key === key);
    return p ? `${p.name}, ${formatMoney(p.amountCents, p.currency)}` : key;
  };

  /** Its own duration, place, host and price first: a new service starts them over. */
  const pickService = (id: string) => {
    const s = service(id);
    form.set('service', id);
    form.set('duration', String(s?.durations[0] ?? ''));
    form.set('location', String(s?.locations[0]?.position ?? ''));
    form.set('host', s && !s.anyHost ? String(s.hosts[0]?.id ?? '') : '');
    form.set('price', (s && pricesOf(s, s.durations[0]!)[0]) ?? '');
    setJoining(s?.choose ? s.hosts.slice(0, s.choose.min).map(h => h.id) : []);
    setStart('');
  };

  const clientOf = (p: BookFor | null | undefined) => ({
    firstName: p?.firstName ?? '',
    lastName: p?.lastName ?? '',
    email: p && !p.hidden ? (p.email ?? '') : '',
    phone: p && !p.hidden ? (p.phone ?? '') : '',
  });
  const onFileOf = (p: BookFor | null | undefined) => ({email: Boolean(p?.hidden && p.email), phone: Boolean(p?.hidden && p.phone)});
  /** Somebody else, or null: nobody chosen after all. The service and the time stay. */
  const pickClient = (p: BookFor | null) => {
    setPicked(p);
    for (const [name, value] of Object.entries(clientOf(p))) form.set(name as keyof typeof EMPTY, value);
    setOnFile(onFileOf(p));
  };

  // Each opening starts empty, in this browser's zone.
  useEffect(() => {
    if (!open) return;
    setPicked(null);
    form.reset({...EMPTY, timezone: browserTimeZone(), ...clientOf(from)});
    setOnFile(onFileOf(from));
    setDate(today());
    setStart('');
    setTimeError(undefined);
    setOutside(false);
    book.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const book = useMutation({
    mutationFn: (body: StaffBookingPayload) => bookingApi.bookForClient(body, attemptKey(['staff-booking', body])),
    onSuccess: (answer, body) => {
      forgetAttempt(['staff-booking', body]);
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      toast.success(`Booked ${body.firstName} for ${formatWhen(answer.startsAt)}.`);
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      const {appointmentId, hostId, priceKey, start: when, ...rest} = error.fields;
      form.setServerErrors({...rest, ...(appointmentId ? {service: appointmentId} : {}), ...(hostId ? {host: hostId} : {}), ...(priceKey ? {price: priceKey} : {})});
      if (when) setTimeError(when);
      // The time went meanwhile: show what is free now.
      if (error.status === 409) {
        if (!outside) setStart('');
        void queryClient.invalidateQueries({queryKey: ['bookings', 'slots']});
      }
    },
  });

  const submit = form.submit(v => {
    if (!start) return;
    if (callsClient && !v.phone.trim() && !onFile.phone) return form.setServerErrors({phone: 'Enter the client’s number: you call them for this one.'});
    setTimeError(undefined);
    book.mutate({
      appointmentId: Number(v.service),
      start,
      timezone: v.timezone,
      firstName: v.firstName.trim(),
      lastName: v.lastName.trim(),
      email: onFile.email ? null : v.email.trim() || null,
      phone: onFile.phone ? null : v.phone.trim() || null,
      ...(person && (onFile.email || onFile.phone) ? {contact: {id: person.id, ...onFile}} : {}),
      location: Number(v.location),
      duration: Number(v.duration),
      hostId: v.host ? Number(v.host) : null,
      ...(chosen?.choose ? {hostIds: joining} : {}),
      priceKey: v.price || null,
      note: v.note.trim() || null,
      ...(outside ? {outside: true as const} : {}),
    });
  });
  /** A missing time shows together with the other errors, not after they are fixed. */
  const onSubmit: typeof submit = event => {
    if (chosen && !start) setTimeError('Choose a time.');
    submit(event);
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!book.isPending}
      title="New booking"
      description={person ? `For ${[person.firstName, person.lastName].filter(Boolean).join(' ')}. Change anything you need to.` : 'Book for a client who phoned, wrote or came in.'}
      onSubmit={onSubmit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={book.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={book.isPending} pendingLabel="Booking…" disabled={!services.data?.items.length}>
            Book
          </Button>
        </>
      }>
      {services.error ? (
        <ErrorNote error={services.error} />
      ) : !services.data ? (
        <LoadingBlock rows={4} />
      ) : !services.data.items.length ? (
        <Notice title="No services to book">Publish a service first: only live ones can be booked.</Notice>
      ) : (
        <div className="form-stack">
          <Field id="f-service" label="Service" error={form.error('service')} hint={services.data.truncated ? 'The first 100 services, by name.' : undefined}>
            <Select
              {...form.field('service')}
              onChange={event => pickService(event.target.value)}
              options={[{value: '', label: 'Choose a service…'}, ...services.data.items.map(s => ({value: String(s.id), label: s.title}))]}
            />
          </Field>
          {chosen && (
            <>
              {chosen.durations.length > 1 && (
                <Field id="f-duration" label="Duration" error={form.error('duration')}>
                  <Select
                    {...form.field('duration')}
                    onChange={event => {
                      form.set('duration', event.target.value);
                      form.set('price', pricesOf(chosen, Number(event.target.value))[0] ?? '');
                      setStart('');
                    }}
                    options={chosen.durations.map(d => ({value: String(d), label: durationText(d)}))}
                  />
                </Field>
              )}
              {chosen.choose && (
                <fieldset className="staff-times">
                  <legend>{`Who joins? ${joinWords(chosen.choose.min, chosen.choose.max)}`}</legend>
                  {chosen.hosts.map(h => (
                    <Checkbox
                      key={h.id}
                      label={h.name}
                      checked={joining.includes(h.id)}
                      disabled={!joining.includes(h.id) && joining.length >= chosen.choose!.max}
                      onChange={on => {
                        setJoining(current => (on ? [...current, h.id] : current.filter(id => id !== h.id)));
                        setStart('');
                      }}
                    />
                  ))}
                </fieldset>
              )}
              {isRotating(chosen.assignment) && (
                <Field id="f-host" label="Host" error={form.error('host')}>
                  <Select
                    {...form.field('host')}
                    onChange={event => {
                      form.set('host', event.target.value);
                      setStart('');
                    }}
                    options={[...(chosen.anyHost ? [{value: '', label: 'Whoever is next'}] : []), ...chosen.hosts.map(h => ({value: String(h.id), label: h.name}))]}
                  />
                </Field>
              )}
              {chosen.locations.length > 1 && (
                <Field id="f-location" label="Where" error={form.error('location')}>
                  <Select {...form.field('location')} options={chosen.locations.map(l => ({value: String(l.position), label: l.value ? `${LOCATION_LABELS[l.kind]}: ${l.value}` : LOCATION_LABELS[l.kind]}))} />
                </Field>
              )}
              {outside ? (
                <OutsideTime
                  value={start}
                  onPick={value => {
                    setStart(value);
                    setTimeError(undefined);
                  }}
                  onBack={() => {
                    setOutside(false);
                    setStart('');
                  }}
                  error={timeError}
                />
              ) : chosen.choose && joining.length < chosen.choose.min ? null : (
                <>
                  <TimePicker
                    source={{kind: 'service', id: chosen.id, hostId: values.host ? Number(values.host) : null, hostIds: joining, duration: Number(values.duration)}}
                    date={date}
                    onDate={setDate}
                    value={start}
                    onPick={value => {
                      setStart(value);
                      setTimeError(undefined);
                    }}
                    error={timeError}
                  />
                  <OutsideButton
                    onClick={() => {
                      setOutside(true);
                      setStart('');
                      setTimeError(undefined);
                    }}
                  />
                </>
              )}
              {priceKeys.length > 0 && (
                <>
                  {priceKeys.length > 1 && (
                    <Field id="f-price" label="Price" error={form.error('price')}>
                      <Select {...form.field('price')} options={priceKeys.map(key => ({value: key, label: priceLabel(key)}))} />
                    </Field>
                  )}
                  <Notice tone="warning" title="This is a paid service">
                    No payment is taken here. Collect {prices.data ? priceLabel(values.price) : 'the price'} from the client yourself.
                  </Notice>
                </>
              )}
            </>
          )}
          {!from &&
            (picked ? (
              <Notice
                title={`For ${[picked.firstName, picked.lastName].filter(Boolean).join(' ') || 'this client'}`}
                action={
                  <Button variant="secondary" size="sm" onClick={() => pickClient(null)}>
                    Somebody else
                  </Button>
                }>
                One of your clients. This booking goes with their others.
              </Notice>
            ) : (
              <ClientPicker onPick={pickClient} />
            ))}
          <Field id="f-firstName" label="Client’s first name" error={form.error('firstName')}>
            <input {...form.field('firstName')} type="text" autoComplete="off" maxLength={L.firstName} />
          </Field>
          <Field id="f-lastName" label="Client’s last name" optional error={form.error('lastName')}>
            <input {...form.field('lastName')} type="text" autoComplete="off" maxLength={L.lastName} />
          </Field>
          {person?.hidden && person.email && (
            <Checkbox label={`Email the confirmation to ${person.email}`} description="The address on their client card. Turn it off to type another one." checked={onFile.email} onChange={email => setOnFile(now => ({...now, email}))} />
          )}
          {!onFile.email && (
            <Field id="f-email" label="Client’s email" optional error={form.error('email')} hint="They get the confirmation and reminders here. Without one, tell them yourself; they are not added to Clients.">
              <input {...form.field('email')} type="email" autoComplete="off" maxLength={L.email} />
            </Field>
          )}
          {person?.hidden && person.phone && (
            <Checkbox label={`Use their number, ${person.phone}`} description="The number on their client card. Turn it off to type another one." checked={onFile.phone} onChange={phone => setOnFile(now => ({...now, phone}))} />
          )}
          {!onFile.phone && (
            <Field id="f-phone" label="Client’s phone" optional={!callsClient} error={form.error('phone')} hint={callsClient ? 'With its country code: you call them on it.' : 'With its country code, like +44 20 7946 0000.'}>
              <input {...form.field('phone')} type="tel" autoComplete="off" maxLength={32} />
            </Field>
          )}
          <Field id="f-timezone" label="Client’s time zone" error={form.error('timezone')} hint="Their emails show the time in this zone.">
            <Select {...form.field('timezone')} options={(timeZones.includes(values.timezone) ? timeZones : [values.timezone, ...timeZones]).map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
          </Field>
          <Field id="f-note" label="Note for the host" optional error={form.error('note')} hint="Only you and other staff see it.">
            <textarea {...form.field('note')} rows={3} maxLength={CONTACT_LIMITS.hostNote} />
          </Field>
          {book.error && !(book.error instanceof ApiError && Object.keys(book.error.fields).length) && <ErrorNote error={book.error} />}
        </div>
      )}
    </Drawer>
  );
}

/** The quiet way to a time that isn't offered. */
const OutsideButton = ({onClick}: {onClick: () => void}) => (
  <div>
    <Button variant="link" size="sm" onClick={onClick}>
      Another time, outside the hours
    </Button>
  </div>
);

/** Move a booking to another time, or (staff who manage every booking, or their team's) hand it to another host. */
export function MoveBooking({id, onClose}: {id: number | null; onClose: () => void}) {
  const details = useQuery({...bookingQuery(id ?? 0), enabled: id !== null});
  const booking = details.data?.booking;
  if (id === null || !booking) {
    return (
      <Drawer open={id !== null} onClose={onClose} title="Move booking">
        {details.error ? <ErrorNote error={details.error} /> : <LoadingBlock rows={4} />}
      </Drawer>
    );
  }
  return <MoveForm key={booking.id} booking={booking} canHandOver={booking.canHandOver} onClose={onClose} />;
}

function MoveForm({booking: b, canHandOver, onClose}: {booking: BookingAdminDetail; canHandOver: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const hosts = useQuery({...handoverHostsQuery(b.id), enabled: canHandOver});
  /** '' = its host now. */
  const [host, setHost] = useState('');
  const [when, setWhen] = useState<'same' | 'new'>(canHandOver ? 'same' : 'new');
  // An underway or overdue booking opens on today.
  const [date, setDate] = useState(() => (localDateKey(b.startsAt) > today() ? localDateKey(b.startsAt) : today()));
  const [start, setStart] = useState('');
  const [error, setError] = useState<string>();
  const [place, setPlace] = useState('');
  const [outside, setOutside] = useState(false);

  const others = hosts.data?.hosts.filter(h => !b.hosts.some(x => x.id === h.id)) ?? [];
  const newHost = others.find(h => String(h.id) === host);
  const moving = when === 'new';
  const ownContact = b.location.kind === 'LINK' || b.location.kind === 'PHONE_HOST';

  const move = useMutation({
    mutationFn: () => bookingApi.moveBooking(b.id, {...(moving ? {start, ...(outside ? {outside: true as const} : {})} : {}), ...(newHost ? {hostId: newHost.id} : {}), ...(newHost && ownContact && place.trim() ? {place: place.trim()} : {})}),
    onSuccess: answer => {
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      toast.success(
        newHost ? `${b.invitee.name}'s booking is now with ${newHost.name}${moving ? `, ${formatWhen(answer.startsAt)}` : ''}.` : `Moved ${b.invitee.name}'s booking to ${formatWhen(answer.startsAt)}.`
      );
      onClose();
    },
    onError: failure => {
      if (failure instanceof ApiError && failure.status === 409) {
        if (!outside) setStart('');
        void queryClient.invalidateQueries({queryKey: ['bookings']});
      }
    },
  });
  // The new host's own number or link was refused: said at its field.
  const placeError = move.error instanceof ApiError ? move.error.fields.place : undefined;

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!move.isPending}
      title="Move booking"
      description={`${b.invitee.name}, ${b.appointment.title}, ${formatWhen(b.startsAt)}`}
      onSubmit={event => {
        event.preventDefault();
        if (moving && !start) return setError('Choose a new time.');
        if (!moving && !newHost) return setError('Choose another host, or another time.');
        setError(undefined);
        move.mutate();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={move.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={move.isPending} pendingLabel="Saving…">
            {newHost && !moving ? 'Hand over' : 'Move booking'}
          </Button>
        </>
      }>
      <div className="form-stack">
        {canHandOver && hosts.error && <ErrorNote error={hosts.error} />}
        {canHandOver && !hosts.error && !hosts.data?.fixed && (
          <Field id="move-host" label="Host" hint={!hosts.data ? 'Loading the hosts…' : others.length ? undefined : 'There is nobody else to hand it to yet.'}>
            <Select
              id="move-host"
              value={host}
              disabled={!others.length}
              aria-describedby="move-host-hint"
              onChange={event => {
                setHost(event.target.value);
                setStart('');
                setError(undefined);
              }}
              options={[{value: '', label: `${b.hosts.map(h => h.name).join(', ') || 'No host'} (now)`}, ...others.map(h => ({value: String(h.id), label: h.name}))]}
            />
          </Field>
        )}
        {hosts.data?.fixed && (
          <Notice>{hosts.data.fixed === 'collective' ? 'Every host attends this meeting, so only its time can change.' : 'A group session keeps its host, so only this client’s time can change.'}</Notice>
        )}
        {newHost && ownContact && (
          <Field
            id="move-place"
            label={b.location.kind === 'LINK' ? 'New host’s meeting link' : 'New host’s phone number'}
            optional
            error={placeError}
            hint={`Empty: the client keeps ${b.location.kind === 'LINK' ? 'the link' : 'the number'} they have now.`}>
            <input
              id="move-place"
              type={b.location.kind === 'LINK' ? 'url' : 'tel'}
              autoComplete="off"
              maxLength={L.url}
              value={place}
              onChange={event => setPlace(event.target.value)}
              placeholder={b.location.value ?? undefined}
              aria-invalid={placeError ? true : undefined}
              aria-describedby={placeError ? 'move-place-error' : 'move-place-hint'}
            />
          </Field>
        )}
        {canHandOver && !hosts.data?.fixed && (
          <Field id="move-when" label="Time">
            <Select
              id="move-when"
              value={when}
              onChange={event => {
                setWhen(event.target.value as 'same' | 'new');
                setError(undefined);
              }}
              options={[
                {value: 'same', label: `Keep ${formatWhen(b.startsAt)}`},
                {value: 'new', label: 'Choose another time'},
              ]}
            />
          </Field>
        )}
        {(moving || hosts.data?.fixed) && outside && (
          <OutsideTime
            value={start}
            onPick={value => {
              setWhen('new');
              setStart(value);
              setError(undefined);
            }}
            onBack={() => {
              setOutside(false);
              setStart('');
            }}
            error={error}
          />
        )}
        {(moving || hosts.data?.fixed) && !outside && (
          <TimePicker
            source={{kind: 'booking', id: b.id, hostId: newHost?.id ?? null}}
            now={newHost ? undefined : b.startsAt}
            date={date}
            onDate={setDate}
            value={start}
            onPick={value => {
              setWhen('new');
              setStart(value);
              setError(undefined);
            }}
            error={error}
          />
        )}
        {(moving || hosts.data?.fixed) && !outside && (
          <OutsideButton
            onClick={() => {
              setOutside(true);
              setStart('');
              setError(undefined);
            }}
          />
        )}
        {!moving && !hosts.data?.fixed && error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <p className="muted">{b.invitee.email ? 'The client is emailed about the change.' : 'There is no email for this client: tell them yourself.'}</p>
        {move.error && !placeError && <ErrorNote error={move.error} />}
      </div>
    </Drawer>
  );
}
