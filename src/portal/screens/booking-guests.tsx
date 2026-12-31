import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {ANSWER_EMAIL_RE, type BookingAdminDetail, BOOKING_LIMITS as L, type GuestLink, type MyBooking} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatWhen} from '../booking-shared';
import {Badge, Button, Card, Drawer, ErrorNote, Field, SegmentedControl, useConfirm, useToast} from '../ui';

/** Each guest's own links, to forward: nobody here emails guests, but those who answered a meeting poll (`names`, by place) have theirs. */
export function GuestLinks({links, names}: {links: GuestLink[]; names?: Map<number, string>}) {
  const toast = useToast();
  const copy = async (url: string, what: string) => ((await copyText(url)) ? toast.success(`${what} copied.`) : toast.danger('Copy did not work.'));
  const shown = links.filter(l => l.calendarUrl);
  if (!shown.length) return null;
  const nameOf = (l: GuestLink) => names?.get(l.position) ?? l.email;
  const emailed = shown.filter(l => names?.has(l.position)).length;
  return (
    <div className="guest-links" role="status">
      <p className="muted">
        {!emailed
          ? 'We don’t email guests. Send each one their own link:'
          : emailed === shown.length
            ? 'Everybody finds their own links on the poll’s page, from their email. To send them again:'
            : 'Whoever answered the poll finds their own links on its page, from their email. Send the others theirs:'}
      </p>
      <ul>
        {shown.map(l => (
          <li key={l.position}>
            <span className="answer-text">{nameOf(l)}</span>
            <span className="guest-links-actions">
              <Button variant="secondary" size="sm" icon="copy" onClick={() => void copy(l.calendarUrl!, 'Calendar link')} aria-label={`Copy the calendar link for ${nameOf(l)}`}>
                Calendar link
              </Button>
              {l.joinUrl && (
                <Button variant="secondary" size="sm" icon="copy" onClick={() => void copy(l.joinUrl!, 'Joining link')} aria-label={`Copy the joining link for ${nameOf(l)}`}>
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
  const confirm = useConfirm();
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
  const names = new Map(b.guestList.flatMap(g => (g.name ? [[g.position, g.name] as const] : [])));
  // Somebody who answered the poll can't be put back here: a guest added by hand is never emailed.
  const askRemove = async (position: number, name: string) => {
    const sure = await confirm({title: `Remove ${name}?`, body: 'They get no more emails about this meeting, and nobody tells them: let them know yourself. You can’t put them back as somebody who answered the poll.', confirmLabel: 'Remove'});
    if (sure) edit.mutate({add: [], remove: [position]});
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!ANSWER_EMAIL_RE.test(email.trim())) return setError('Enter an email address like name@example.com.');
    setError(undefined);
    edit.mutate({add: [email.trim()], remove: []});
  };
  return (
    <Card
      title={names.size ? 'People who can come' : 'People they bring'}
      description={names.size ? 'They answered your poll. Everybody who can come is emailed when the time is set, moved or cancelled. Guests you add here are never emailed.' : 'The client’s own guests. They are never emailed.'}>
      <div className="form-stack">
        {b.guestList.length > 0 && (
          <ul className="booking-guests">
            {b.guestList.map(g => (
              <li key={g.position}>
                <span className="answer-text">{g.name ? `${g.name}, ${g.email}` : g.email}</span>
                {edits && (
                  <Button variant="ghost" size="sm" icon="x" disabled={edit.isPending} onClick={() => (g.name ? void askRemove(g.position, g.name) : edit.mutate({add: [], remove: [g.position]}))} aria-label={`Remove ${g.name ?? g.email}`}>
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
                onBlur={() => email.trim() && !ANSWER_EMAIL_RE.test(email.trim()) && setError('Enter an email address like name@example.com.')}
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
        {b.guestList.length > 0 && <GuestLinks links={links.data?.guests ?? []} names={names} />}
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
    ...b.guestList.map(g => ({key: `g${g.position}`, name: g.name ?? g.email, who: 'Guest', came: !g.noShow, may: canManage, set: (came: boolean) => mark.mutate({guest: g.position, missed: !came})})),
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
