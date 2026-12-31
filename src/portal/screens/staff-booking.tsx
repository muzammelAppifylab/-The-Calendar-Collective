import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {BOOKING_LIMITS as L, type BookingAdminDetail, durationText, isRotating, normalizePhone} from '../../lib/booking';
import {joinWords} from '../../lib/choose-hosts';
import {splitName} from '../../lib/contact-import';
import {CONTACT_LIMITS} from '../../lib/contacts';
import {attemptKey, forgetAttempt} from '../../lib/idempotency';
import {isPriced, pricesOf} from '../../lib/prices';
import {ApiError} from '../api';
import {bookingApi, type StaffBookingPayload} from '../booking-api';
import {formatMoney, formatWhen, LOCATION_LABELS, localDateKey} from '../booking-shared';
import {timeZones} from '../hours-editor';
import {bookingQuery, browserTimeZone, contactsQuery, handoverHostsQuery, meQuery, pricesQuery, staffServiceQuery, staffServicesQuery} from '../queries';
import {Button, Checkbox, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useForm, useToast} from '../ui';
import {OutsideTime} from './outside-time';
import {useTakeKept} from './take-kept';
import {type Suits, TimePicker, today} from './time-picker';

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

/** Somebody on a service's waiting list who is given a time: booked with the name, address, zone and language they joined with. */
export interface WaitingFor {
  id: number;
  name: string;
  appointmentId: number;
  /** The days that suit them, for the staff member to see. */
  days: string;
  /** The same, as dates, and the time kept for them now. */
  suits: Suits;
  /** Their own time zone. */
  timezone: string;
}

const zoneName = (tz: string) => tz.replaceAll('_', ' ');
const inZone = (iso: string, tz: string) => new Date(iso).toLocaleString(undefined, {weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz});

/** Contacts whose name starts with what is typed: one press fills the form in, so a client who booked before isn't typed again. */
function KnownClients({typed, onPick}: {typed: string; onPick: (person: BookFor) => void}) {
  const abilities = useQuery(meQuery).data?.abilities;
  const now = typed.trim();
  const [words, setWords] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setWords(now), 350);
    return () => window.clearTimeout(timer);
  }, [now]);
  const sees = Boolean(abilities?.seeBookings || abilities?.seeOwnBookings);
  const found = useInfiniteQuery({...contactsQuery({search: words}), enabled: sees && words.length > 1});
  const people = words.length > 1 && words === now ? (found.data?.pages[0]?.items.slice(0, 4) ?? []) : [];
  if (!people.length) return null;
  return (
    <div role="group" aria-label="Already in your contacts">
      <p className="field-hint">Already in your contacts</p>
      <ul className="list correct-list">
        {people.map(c => (
          <li key={c.id} className="list-row">
            <div className="list-row-text">
              <p className="list-row-title">{c.name}</p>
              {(c.email || c.phone) && <p className="list-row-sub">{c.email ?? c.phone}</p>}
            </div>
            <div className="list-row-buttons">
              <Button size="sm" variant="secondary" aria-label={`Book for ${c.name}`} onClick={() => onPick({id: c.id, ...splitName(c.name), email: c.email, phone: c.phone, hidden: !abilities?.seeBookingEmails})}>
                Choose
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** "New booking": staff book a client who phoned, wrote or walked in. Confirmed at once; no payment is taken. */
export function NewBooking({open, onClose, person: from, waiting}: {open: boolean; onClose: () => void; person?: BookFor; waiting?: WaitingFor}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const takeKept = useTakeKept();
  const all = useQuery({...staffServicesQuery, enabled: open && !waiting});
  const one = useQuery({...staffServiceQuery(waiting?.appointmentId ?? 0), enabled: open && Boolean(waiting)});
  const services = waiting ? one : all;
  /** Chosen from the contacts while typing. */
  const [picked, setPicked] = useState<BookFor | null>(null);
  const person = from ?? picked ?? undefined;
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

  /** Fills in who it is for; null: empty again, everything else as it is. */
  const choose = (who: BookFor | null) => {
    setPicked(who);
    form.set('firstName', who?.firstName ?? '');
    form.set('lastName', who?.lastName ?? '');
    form.set('email', (!who?.hidden && who?.email) || '');
    form.set('phone', (!who?.hidden && who?.phone) || '');
    setOnFile({email: Boolean(who?.hidden && who.email), phone: Boolean(who?.hidden && who.phone)});
  };

  // Each opening starts empty, in this browser's zone.
  useEffect(() => {
    if (!open) return;
    setPicked(null);
    const shown = from && !from.hidden ? {email: from.email ?? '', phone: from.phone ?? ''} : {};
    form.reset({...EMPTY, timezone: browserTimeZone(), ...(from ? {firstName: from.firstName, lastName: from.lastName, ...shown} : {}), ...(waiting ? {firstName: waiting.name} : {})});
    setOnFile({email: Boolean(from?.hidden && from.email), phone: Boolean(from?.hidden && from.phone)});
    const first = waiting?.suits.offerStart ? localDateKey(waiting.suits.offerStart) : waiting?.suits.from;
    setDate(first && first > today() ? first : today());
    setStart('');
    setTimeError(undefined);
    setOutside(false);
    book.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // From a waiting list the service is known: chosen once, when it is loaded.
  useEffect(() => {
    if (open && waiting && services.data && !form.values.service) {
      pickService(String(waiting.appointmentId));
      // The time kept for them is the likeliest one.
      setStart(waiting.suits.offerStart ?? '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, services.data]);

  const book = useMutation({
    mutationFn: (body: StaffBookingPayload) => takeKept(take => {
      const sent = {...body, ...(take ? {takeKept: take} : {})};
      return bookingApi.bookForClient(sent, attemptKey(['staff-booking', sent]));
    }),
    onSuccess: (answer, body) => {
      // They kept to "Choose another time".
      if (!answer) return void queryClient.invalidateQueries({queryKey: ['bookings', 'slots']});
      for (const sent of [body, {...body, takeKept: true}]) forgetAttempt(['staff-booking', sent]);
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      if (waiting) void queryClient.invalidateQueries({queryKey: ['waiting']});
      toast.success(`Booked ${body.firstName} for ${formatWhen(answer.startsAt)}.`);
      onClose();
    },
    onError: error => {
      if (waiting) void queryClient.invalidateQueries({queryKey: ['waiting']});
      if (!(error instanceof ApiError)) return;
      const {appointmentId, hostId, priceKey, start: when, ...rest} = error.fields;
      form.setServerErrors({...rest, ...(appointmentId ? {service: appointmentId} : {}), ...(hostId ? {host: hostId} : {}), ...(priceKey ? {price: priceKey} : {})});
      if (when) setTimeError(when);
      // The time went meanwhile: show what is free now. A client who has a booking already keeps the time chosen.
      if (error.status === 409 && error.code !== 'already_booked' && error.code !== 'too_many_bookings') {
        if (!outside) setStart('');
        void queryClient.invalidateQueries({queryKey: ['bookings', 'slots']});
      }
    },
  });

  const submit = form.submit(v => {
    // The field says why already.
    if (!start || Date.parse(start) <= Date.now()) return;
    if (chosen?.choose && joining.length < chosen.choose.min) return;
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
      ...(waiting ? {waiting: waiting.id} : {}),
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
      title={waiting ? `Give ${waiting.name} a time` : 'New booking'}
      description={waiting ? `They asked for ${waiting.days}. Their time zone is ${zoneName(waiting.timezone)}. Once booked they get the confirmation email and leave the waiting list.` : from ? `For ${[from.firstName, from.lastName].filter(Boolean).join(' ')}. Change anything you need to.` : 'Book for a client who phoned, wrote or came in.'}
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
      {services.isLoadingError ? (
        <ErrorNote error={services.error} />
      ) : !services.data ? (
        <LoadingBlock rows={4} />
      ) : !services.data.items.length ? (
        <Notice title="No services to book">{waiting ? 'This service isn’t live, or you may not book it.' : 'Only live services can be booked. Make one live on the Appointments screen first.'}</Notice>
      ) : (
        <div className="form-stack">
          {!waiting && <Field id="f-service" label="Service" error={form.error('service')} hint={services.data.truncated ? 'The first 100 services, by name.' : undefined}>
            <Select
              {...form.field('service')}
              onChange={event => pickService(event.target.value)}
              options={[{value: '', label: 'Choose a service…'}, ...services.data.items.map(s => ({value: String(s.id), label: s.paused ? `${s.title} (paused)` : s.title}))]}
            />
          </Field>}
          {chosen?.paused && <Notice tone="info" title="Bookings are paused">Clients can’t book this service now. You still can, for them.</Notice>}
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
              ) : chosen.choose && joining.length < chosen.choose.min ? (
                <p className={timeError ? 'field-error' : 'muted'} role={timeError ? 'alert' : undefined}>
                  Choose who joins to see the free times.
                </p>
              ) : (
                <>
                  <TimePicker
                    source={{kind: 'service', id: chosen.id, hostId: values.host ? Number(values.host) : null, hostIds: joining, duration: Number(values.duration), ...(waiting ? {waiting: waiting.id} : {})}}
                    suits={waiting?.suits}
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
              {waiting && start && waiting.timezone !== browserTimeZone() && (
                <p className="field-hint">
                  For {waiting.name} that is {inZone(start, waiting.timezone)}, in {zoneName(waiting.timezone)} time.
                </p>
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
          {picked && (
            <p className="muted">
              From your contacts.{' '}
              <Button variant="link" size="sm" onClick={() => choose(null)}>
                Somebody else
              </Button>
            </p>
          )}
          {!waiting && <Field id="f-firstName" label="Client’s first name" error={form.error('firstName')}>
            <input {...form.field('firstName')} type="text" autoComplete="off" maxLength={L.firstName} />
          </Field>}
          {!waiting && <Field id="f-lastName" label="Client’s last name" optional error={form.error('lastName')}>
            <input {...form.field('lastName')} type="text" autoComplete="off" maxLength={L.lastName} />
          </Field>}
          {open && !waiting && !person && <KnownClients typed={`${values.firstName.trim()} ${values.lastName.trim()}`} onPick={choose} />}
          {person?.hidden && person.email && (
            <Checkbox label={`Email the confirmation to ${person.email}`} description="The address in their contact. Turn it off to type another one." checked={onFile.email} onChange={email => setOnFile(now => ({...now, email}))} />
          )}
          {!waiting && !onFile.email && (
            <Field id="f-email" label="Client’s email" optional error={form.error('email')} hint="They get the confirmation and reminders here. Without one, tell them yourself.">
              <input {...form.field('email')} type="email" autoComplete="off" maxLength={L.email} />
            </Field>
          )}
          {person?.hidden && person.phone && (
            <Checkbox label={`Use their number, ${person.phone}`} description="The number in their contact. Turn it off to type another one." checked={onFile.phone} onChange={phone => setOnFile(now => ({...now, phone}))} />
          )}
          {!onFile.phone && (
            <Field id="f-phone" label="Client’s phone" optional={!callsClient} error={form.error('phone')} hint={callsClient ? 'With its country code: you call them on it.' : 'With its country code, like +44 20 7946 0000.'}>
              <input {...form.field('phone')} type="tel" autoComplete="off" maxLength={32} />
            </Field>
          )}
          {!waiting && <Field id="f-timezone" label="Client’s time zone" error={form.error('timezone')} hint="Their emails show the time in this zone.">
            <Select {...form.field('timezone')} options={(timeZones.includes(values.timezone) ? timeZones : [values.timezone, ...timeZones]).map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
          </Field>}
          <Field id="f-note" label="Note for the host" optional error={form.error('note')} hint="The service’s questions aren’t asked, so write what matters here. Only you and other staff see it.">
            <textarea {...form.field('note')} rows={3} maxLength={CONTACT_LIMITS.hostNote} />
          </Field>
          {book.error && !(book.error instanceof ApiError && Object.keys(book.error.fields).length) && <ErrorNote error={book.error} />}
          {waiting && book.error instanceof ApiError && book.error.status === 409 && <p className="field-hint">{waiting.name} is still on the waiting list.</p>}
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
  const takeKept = useTakeKept();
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
  /** Nobody to hand it to: only its time can change, so its times show at once. */
  const timeOnly = Boolean(hosts.data && (hosts.data.fixed || !others.length));
  const moving = when === 'new' || timeOnly;
  const ownContact = b.location.kind === 'LINK' || b.location.kind === 'PHONE_HOST';

  const move = useMutation({
    mutationFn: () =>
      takeKept(take => bookingApi.moveBooking(b.id, {...(moving ? {start, ...(outside ? {outside: true as const} : {})} : {}), ...(newHost ? {hostId: newHost.id} : {}), ...(newHost && ownContact && place.trim() ? {place: place.trim()} : {}), ...(take ? {takeKept: take} : {})})),
    onSuccess: answer => {
      if (!answer) return void queryClient.invalidateQueries({queryKey: ['bookings', 'slots']});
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
        if (moving && Date.parse(start) <= Date.now()) return setError('That time has passed. Choose a later one.');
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
        {canHandOver && !hosts.error && !timeOnly && (
          <Field id="move-host" label="Host" hint={hosts.data ? undefined : 'Loading the hosts…'}>
            <Select
              id="move-host"
              value={host}
              disabled={!others.length}
              aria-describedby={hosts.data ? undefined : 'move-host-hint'}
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
        {canHandOver && !timeOnly && (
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
        {moving && outside && (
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
        {moving && !outside && (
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
        {moving && !outside && (
          <OutsideButton
            onClick={() => {
              setOutside(true);
              setStart('');
              setError(undefined);
            }}
          />
        )}
        {!moving && error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <p className="muted">
          {b.invitee.email
            ? 'The client is emailed about the change.'
            : !b.everybodyEmailed
              ? 'There is no email for this client: tell them yourself.'
              : moving
                ? 'Everybody who can come is emailed the new time.'
                : 'Nobody who comes is emailed about another host: tell them yourself.'}
        </p>
        {move.error && !placeError && <ErrorNote error={move.error} />}
      </div>
    </Drawer>
  );
}
