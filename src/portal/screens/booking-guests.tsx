import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {ANSWER_EMAIL_RE, type BookingAdminDetail, BOOKING_LIMITS as L, type GuestLink, type MyBooking} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatWhen} from '../booking-shared';
import {Badge, Button, Card, Drawer, ErrorNote, Field, SegmentedControl, useToast} from '../ui';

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

/** In a booking's details: who the client brings; add and remove. */
export function BookingGuests({booking: b, canManage}: {booking: BookingAdminDetail; canManage: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const refresh = () => queryClient.invalidateQueries({queryKey: ['bookings']});
  const upcoming = b.status === 'CONFIRMED' && Date.parse(b.endsAt) > Date.now();
  const linksKey = ['bookings', 'guest-links', b.id];
  const links = useQuery({queryKey: linksKey, queryFn: () => bookingApi.guestLinks(b.id), enabled: canManage && upcoming && b.guestList.length > 0, staleTime: 0, gcTime: 0});
  const edit = useMutation({
    mutationFn: (body: {add: string[]; remove: number[]}) => bookingApi.editGuests(b.id, body),
    onSuccess: (answer, body) => {
      queryClient.setQueryData(linksKey, answer);
      setEmail('');
      toast.success(body.add.length ? 'Guest added.' : 'Guest removed.');
      return refresh();
    },
    onError: failure => {
      setError(serverMessage(failure, ['add', 'guests']));
      if (failure instanceof ApiError && failure.status === 409) void refresh();
    },
  });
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
        {edit.error && !error && <ErrorNote error={edit.error} />}
        {b.guestList.length > 0 && <GuestLinks links={links.data?.guests ?? []} />}
        {links.error && <ErrorNote error={links.error} />}
      </div>
    </Card>
  );
}

const CAME = [
  {value: 'yes' as const, label: 'Came'},
  {value: 'no' as const, label: 'Didn’t come'},
];

/**
 * Once it has started: who came, one line each for the client, their guests and the host. Everybody counts as having
 * come until somebody says otherwise. The client's mark can email them, so the screen asks first (`onClient`).
 */
export function WhoCame({booking: b, canManage, onClient}: {booking: BookingAdminDetail; canManage: boolean; onClient: (came: boolean) => void}) {
  const queryClient = useQueryClient();
  const mark = useMutation({
    mutationFn: ({guest, missed}: {guest: number | null; missed: boolean}) => (guest === null ? bookingApi.hostNoShow(b.id, missed) : bookingApi.guestNoShow(b.id, guest, missed)),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['bookings']}),
  });
  if (Date.parse(b.startsAt) > Date.now() || (b.status !== 'CONFIRMED' && b.status !== 'NO_SHOW')) return null;
  const lines = [
    {key: 'client', name: b.invitee.name, who: 'Client', came: b.status !== 'NO_SHOW', may: canManage, set: onClient},
    ...b.guestList.map(g => ({key: `g${g.position}`, name: g.email, who: 'Guest', came: !g.noShow, may: canManage, set: (came: boolean) => mark.mutate({guest: g.position, missed: !came})})),
    {key: 'host', name: b.hosts.map(h => h.name).join(', ') || 'The host', who: b.hosts.length > 1 ? 'Hosts' : 'Host', came: b.hostNoShowAt === null, may: b.canMarkHost, set: (came: boolean) => mark.mutate({guest: null, missed: !came})},
  ];
  return (
    <Card title="Who came?" description={lines.some(l => l.may) ? 'Everybody counts as there until you say they didn’t come.' : undefined}>
      <div className="form-stack">
        <ul className="booking-guests">
          {lines.map(l => (
            <li key={l.key}>
              <span>
                <span className="answer-text">{l.name}</span> <span className="muted">{l.who}</span>
              </span>
              {l.may ? (
                <SegmentedControl label={`Did ${l.name} come?`} options={CAME} value={l.came ? 'yes' : 'no'} onChange={next => (next === 'yes') !== l.came && !mark.isPending && l.set(next === 'yes')} />
              ) : (
                <Badge tone={l.came ? 'neutral' : 'warning'}>{l.came ? 'Came' : 'Didn’t come'}</Badge>
              )}
            </li>
          ))}
        </ul>
        {mark.error && <ErrorNote error={mark.error} />}
      </div>
    </Card>
  );
}

/** The signed-in client: who comes along to their own booking, and the link to send each one. A change is saved at once. */
export function MyGuests({booking: b, onClose}: {booking: MyBooking; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const linksKey = ['my-guest-links', b.id];
  const links = useQuery({queryKey: linksKey, queryFn: () => bookingApi.myGuestLinks(b.id), enabled: b.guests.length > 0, staleTime: 0, gcTime: 0});
  const guests: Pick<GuestLink, 'email' | 'calendarUrl' | 'joinUrl'>[] = links.data?.guests ?? b.guests.map(address => ({email: address, calendarUrl: null, joinUrl: null}));
  const save = useMutation({
    mutationFn: ({list}: {list: string[]; added: boolean}) => bookingApi.saveMyGuests(b.id, list),
    onSuccess: (answer, {added}) => {
      queryClient.setQueryData(linksKey, answer);
      if (added) setEmail('');
      toast.success(added ? 'Added. Now send them their link.' : 'Removed.');
      return queryClient.invalidateQueries({queryKey: ['my-bookings']});
    },
    onError: failure => setError(serverMessage(failure, ['guests'])),
  });
  const copy = async (url: string, what: string) => ((await copyText(url)) ? toast.success(`${what} copied. Send it to them.`) : toast.danger('Copy did not work.'));
  const busy = save.isPending || links.isFetching;
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      unsaved={email.trim() !== ''}
      title="Bring someone with you"
      description={`${b.appointment.title}, ${formatWhen(b.startsAt)}`}
      onSubmit={event => {
        event.preventDefault();
        const address = email.trim().toLowerCase();
        if (!ANSWER_EMAIL_RE.test(address)) return setError('Enter one email address, like name@example.com.');
        if (guests.some(g => g.email === address)) return setError('They are on the list already.');
        setError(undefined);
        save.mutate({list: [...guests.map(g => g.email), address], added: true});
      }}
      footer={
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
          Close
        </Button>
      }>
      <div className="form-stack">
        <p className="muted">Is a friend or colleague coming too? Add their email, then copy their link and send it to them. It puts the meeting in their calendar. We don’t email them, and they can’t change your booking.</p>
        {guests.length < L.guests ? (
          <div className="guest-add">
            <Field id="my-guest" label="Their email" error={error}>
              <input
                id="my-guest"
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
                aria-describedby={error ? 'my-guest-error' : undefined}
              />
            </Field>
            <Button type="submit" pending={save.isPending && save.variables.added} pendingLabel="Adding…" disabled={busy}>
              Add
            </Button>
          </div>
        ) : (
          <p className="muted">{`That is everybody: a booking takes at most ${L.guests} people more.`}</p>
        )}
        {save.error && !error && <ErrorNote error={save.error} />}
        {links.error && <ErrorNote error={links.error} />}
        {guests.length > 0 && (
          <section className="guest-links" aria-label="Coming with you">
            <h3>Coming with you</h3>
            <ul>
              {guests.map(g => (
                <li key={g.email}>
                  <span className="answer-text">{g.email}</span>
                  <span className="guest-links-actions">
                    {g.calendarUrl && (
                      <Button variant="secondary" size="sm" icon="copy" onClick={() => void copy(g.calendarUrl!, 'Calendar link')} aria-label={`Copy the calendar link for ${g.email}`}>
                        Copy calendar link
                      </Button>
                    )}
                    {g.joinUrl && (
                      <Button variant="secondary" size="sm" icon="copy" onClick={() => void copy(g.joinUrl!, 'Joining link')} aria-label={`Copy the joining link for ${g.email}`}>
                        Copy joining link
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" icon="x" disabled={busy} onClick={() => save.mutate({list: guests.filter(o => o.email !== g.email).map(o => o.email), added: false})} aria-label={`Remove ${g.email}`}>
                      Remove
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Drawer>
  );
}
