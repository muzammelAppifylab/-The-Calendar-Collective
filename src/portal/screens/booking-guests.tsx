import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {ANSWER_EMAIL_RE, type BookingAdminDetail, BOOKING_LIMITS as L, type GuestLink, type MyBooking} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatWhen} from '../booking-shared';
import {Badge, Button, Card, Drawer, ErrorNote, Field, useToast} from '../ui';

/** Each guest's own links, to forward: nobody here emails guests. */
export function GuestLinks({links}: {links: GuestLink[]}) {
  const toast = useToast();
  const copy = async (url: string, what: string) => ((await copyText(url)) ? toast.success(`${what} copied.`) : toast.danger('Copy did not work.'));
  const shown = links.filter(l => l.calendarUrl);
  if (!shown.length) return null;
  return (
    <div className="guest-links" role="status">
      <p className="muted">We don’t email guests. Send each one their own link:</p>
      <ul>
        {shown.map(l => (
          <li key={l.position}>
            <span className="answer-text">{l.email}</span>
            <span className="guest-links-actions">
              <Button variant="secondary" size="sm" icon="copy" onClick={() => void copy(l.calendarUrl!, 'Calendar link')} aria-label={`Copy the calendar link for ${l.email}`}>
                Calendar link
              </Button>
              {l.joinUrl && (
                <Button variant="secondary" size="sm" icon="copy" onClick={() => void copy(l.joinUrl!, 'Joining link')} aria-label={`Copy the joining link for ${l.email}`}>
                  Joining link
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const serverMessage = (error: unknown, keys: string[]) =>
  error instanceof ApiError ? Object.entries(error.fields).find(([key]) => keys.some(k => key === k || key.startsWith(`${k}.`)))?.[1] : undefined;

/** In a booking's details: who the client brings; add, remove, and once it has started, who didn't come. */
export function BookingGuests({booking: b, canManage}: {booking: BookingAdminDetail; canManage: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const [links, setLinks] = useState<GuestLink[]>([]);
  const refresh = () => queryClient.invalidateQueries({queryKey: ['bookings']});
  const edit = useMutation({
    mutationFn: (body: {add: string[]; remove: number[]}) => bookingApi.editGuests(b.id, body),
    onSuccess: (answer, body) => {
      setLinks(answer.guests);
      setEmail('');
      toast.success(body.add.length ? 'Guest added.' : 'Guest removed.');
      return refresh();
    },
    onError: failure => {
      setError(serverMessage(failure, ['add', 'guests']));
      if (failure instanceof ApiError && failure.status === 409) void refresh();
    },
  });
  const mark = useMutation({mutationFn: ({position, missed}: {position: number; missed: boolean}) => bookingApi.guestNoShow(b.id, position, missed), onSuccess: refresh});
  const started = Date.parse(b.startsAt) <= Date.now() && (b.status === 'CONFIRMED' || b.status === 'NO_SHOW');
  const edits = canManage && b.canEditGuests;
  if (!b.guestList.length && !edits) return null;
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!ANSWER_EMAIL_RE.test(email.trim())) return setError('Enter an email address like name@example.com.');
    setError(undefined);
    edit.mutate({add: [email.trim()], remove: []});
  };
  return (
    <Card title="People they bring" description="The client’s own guests. They are never emailed.">
      <div className="form-stack">
        {b.guestList.length > 0 && (
          <ul className="booking-guests">
            {b.guestList.map(g => (
              <li key={g.position}>
                <span className="answer-text">{g.email}</span>
                {g.noShow && <Badge tone="warning">Didn’t come</Badge>}
                {canManage && started && (
                  <Button variant="ghost" size="sm" disabled={mark.isPending} onClick={() => mark.mutate({position: g.position, missed: !g.noShow})} aria-label={g.noShow ? `${g.email} came after all` : `${g.email} didn’t come`}>
                    {g.noShow ? 'Undo' : 'Didn’t come'}
                  </Button>
                )}
                {edits && (
                  <Button variant="ghost" size="sm" icon="x" disabled={edit.isPending} onClick={() => edit.mutate({add: [], remove: [g.position]})} aria-label={`Remove ${g.email}`}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {edits && b.guestList.length < L.guests && (
          <form className="guest-add" onSubmit={add} noValidate>
            <Field id="guest-email" label="Add a guest" error={error}>
              <input
                id="guest-email"
                type="email"
                autoComplete="off"
                maxLength={L.email}
                placeholder="name@example.com"
                value={email}
                onChange={event => {
                  setEmail(event.target.value);
                  if (error) setError(undefined);
                }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'guest-email-error' : undefined}
              />
            </Field>
            <Button type="submit" variant="secondary" pending={edit.isPending && edit.variables.add.length > 0} pendingLabel="Adding…" disabled={edit.isPending}>
              Add
            </Button>
          </form>
        )}
        {((edit.error && !error) || mark.error) && <ErrorNote error={(edit.error ?? mark.error)!} />}
        <GuestLinks links={links} />
      </div>
    </Card>
  );
}

/** The host didn't come: for staff who manage every booking, once it has started. */
export function HostAbsence({booking: b}: {booking: BookingAdminDetail}) {
  const queryClient = useQueryClient();
  const mark = useMutation({mutationFn: (missed: boolean) => bookingApi.hostNoShow(b.id, missed), onSuccess: () => queryClient.invalidateQueries({queryKey: ['bookings']})});
  const started = Date.parse(b.startsAt) <= Date.now() && (b.status === 'CONFIRMED' || b.status === 'NO_SHOW');
  const missed = b.hostNoShowAt !== null;
  if (!missed && !(b.canMarkHost && started)) return null;
  return (
    <div className="host-absence">
      {missed && <Badge tone="warning">The host didn’t come</Badge>}
      {b.canMarkHost && (
        <Button variant="ghost" size="sm" pending={mark.isPending} pendingLabel="Saving…" onClick={() => mark.mutate(!missed)}>
          {missed ? 'Undo' : 'The host didn’t come'}
        </Button>
      )}
      {mark.error && <ErrorNote error={mark.error} />}
    </div>
  );
}

/** The signed-in client changes who they bring to their own booking. */
export function MyGuests({booking: b, onClose}: {booking: MyBooking; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState(b.guests.join('\n'));
  const [error, setError] = useState<string>();
  const [links, setLinks] = useState<GuestLink[] | null>(null);
  const save = useMutation({
    mutationFn: (guests: string[]) => bookingApi.saveMyGuests(b.id, guests),
    onSuccess: answer => {
      setLinks(answer.guests);
      setText(answer.guests.map(g => g.email).join('\n'));
      toast.success('Saved.');
      return queryClient.invalidateQueries({queryKey: ['my-bookings']});
    },
    onError: failure => setError(serverMessage(failure, ['guests'])),
  });
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title="Your guests"
      description={`${b.appointment.title}, ${formatWhen(b.startsAt)}`}
      onSubmit={event => {
        event.preventDefault();
        const guests = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
        if (guests.length > L.guests) return setError(`Add at most ${L.guests} guests.`);
        const wrong = guests.find(g => !ANSWER_EMAIL_RE.test(g));
        if (wrong) return setError(`“${wrong.slice(0, 60)}” is not an email address.`);
        setError(undefined);
        save.mutate(guests);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Close
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            Save guests
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="my-guests" label="Email addresses" error={error} hint={`One per line, at most ${L.guests}. Leave it empty for nobody.`}>
          <textarea
            id="my-guests"
            rows={5}
            spellCheck={false}
            value={text}
            onChange={event => {
              setText(event.target.value);
              if (error) setError(undefined);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'my-guests-error' : 'my-guests-hint'}
          />
        </Field>
        {save.error && !error && <ErrorNote error={save.error} />}
        {links && <GuestLinks links={links} />}
      </div>
    </Drawer>
  );
}
