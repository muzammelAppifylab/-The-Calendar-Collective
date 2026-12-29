import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useState} from 'react';

import {BOOKING_LIMITS as L, type LocationKind, type MyBooking} from '../../lib/booking';
import WatchRecording from '../../components/booking/WatchRecording';
import {bookingApi} from '../booking-api';
import {BookingStatusBadge, formatDay, formatTimeRange, formatWhen} from '../booking-shared';
import {myBookingsQuery, myPackagesQuery} from '../queries';
import {Badge, Button, buttonClass, Card, Drawer, EmptyState, ErrorNote, Icon, LoadingBlock, LoadMore, Notice, PageHeader, SegmentedControl, Tabs, useConfirm, useToast} from '../ui';
import {MyGuests} from './booking-guests';
import {MoveMyBooking} from './move-my-booking';
import {MyBookingsCalendar} from './my-bookings-calendar';

/** Where, in the booker's words (the dashboard's LOCATION_LABELS are the host's: "you call the guest"). */
const WHERE: Record<LocationKind, string> = {
  IN_PERSON: 'In person',
  PHONE_INVITEE: 'The host calls you',
  PHONE_HOST: 'You call the host',
  LINK: 'Online',
  PLATFORM_MEETING: 'Online meeting',
};

/** Where, with the address or the number once there is one to show. */
const whereOf = (b: MyBooking) => {
  const {kind, value} = b.location;
  if (kind === 'IN_PERSON' && value) return value;
  if (kind === 'PHONE_HOST' && value) return `Call ${value}`;
  if (kind === 'PHONE_INVITEE' && value) return `The host calls you on ${value}`;
  return WHERE[kind];
};

/** Online, confirmed and not over: there is something to join. */
const joinable = (b: MyBooking) => b.status === 'CONFIRMED' && (b.platformMeeting || (b.location.kind === 'LINK' && Boolean(b.location.value))) && new Date(b.endsAt).getTime() > Date.now();

/** Still open for changes: a confirmed one until the service's cutoff (the server says), an unpaid one until its start. */
const cancellable = (b: MyBooking) => b.canCancel || (b.status === 'PENDING_PAYMENT' && new Date(b.startsAt).getTime() > Date.now());
/** Confirmed, still ahead, and too late to change here. */
const closed = (b: MyBooking) => b.status === 'CONFIRMED' && !b.canCancel && !b.canMove && new Date(b.startsAt).getTime() > Date.now();

/** Prepaid visits they still have; nothing at all without any. */
function MyPackages() {
  const {data} = useQuery(myPackagesQuery);
  const open = data?.items.filter(p => p.state === 'open') ?? [];
  if (!open.length) return null;
  return (
    <Notice
      title={open.length === 1 ? 'You have a package' : 'You have packages'}
      action={
        <a className={buttonClass({variant: 'secondary', size: 'sm'})} href="/packages/">
          See them
        </a>
      }>
      {open.map(p => `${p.name}: ${p.left} of ${p.visits} visits left, until ${formatDay(p.expiresAt)}`).join('. ')}. Choose it when you book.
    </Notice>
  );
}

/**
 * `/dashboard/my-bookings`: the signed-in person's own bookings (`GET /site-api/bookings/mine`), the next one first (or
 * the past ones), a page at a time, each with where it is, Join, and Move and Cancel until the service's cutoff.
 * `?view=calendar`: all of them on a month instead.
 */
export function MyBookings() {
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const calendar = useSearch({from: '/my-bookings'}).view === 'calendar';
  const navigate = useNavigate();
  const list = useInfiniteQuery({...myBookingsQuery(tab), enabled: !calendar});
  const rows = list.data?.pages.flatMap(page => page.items);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: ({id, reason}: {id: number; reason: string}) => bookingApi.cancelMyBooking(id, reason),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['my-bookings']}),
  });

  // The meeting's link is made for them when they press Join, and never kept.
  const join = useMutation({mutationFn: (id: number) => bookingApi.joinMyBooking(id), onSuccess: answer => window.location.assign(answer.url)});

  const [moving, setMoving] = useState<MyBooking | null>(null);
  const [guestsOf, setGuestsOf] = useState<MyBooking | null>(null);
  const [watching, setWatching] = useState<MyBooking | null>(null);

  const askCancel = (b: MyBooking) => {
    // Not paid yet: the host never heard of it.
    if (b.status === 'PENDING_PAYMENT' && !b.payUntil) {
      void confirm({
        title: `Let go of ${b.appointment.title}?`,
        body: `${formatWhen(b.startsAt)}. It isn’t paid for yet. The time opens up for others.`,
        confirmLabel: 'Let it go',
        pendingLabel: 'Letting go…',
        action: () => cancel.mutateAsync({id: b.id, reason: ''}),
      }).then(ok => ok && toast.success(`${b.appointment.title} is let go.`));
      return;
    }
    if (b.status === 'PENDING_APPROVAL' || b.payUntil) {
      void confirm({
        title: `Take back your request for ${b.appointment.title}?`,
        body: `${formatWhen(b.startsAt)}. ${b.payUntil ? 'The host is told, and the time opens up for others.' : 'The host is told, and doesn’t have to answer any more.'}`,
        confirmLabel: 'Take it back',
        pendingLabel: 'Taking it back…',
        action: () => cancel.mutateAsync({id: b.id, reason: ''}),
      }).then(ok => ok && toast.success(`Your request for ${b.appointment.title} is taken back.`));
      return;
    }
    let reason = '';
    void confirm({
      title: `Cancel ${b.appointment.title}?`,
      body: (
        <>
          {`${formatWhen(b.startsAt)}. The time opens up for others, and the host is told.`}
          <span className="field">
            <label htmlFor="my-cancel-reason">Reason (optional, the host sees it)</label>
            <textarea id="my-cancel-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
          </span>
        </>
      ),
      confirmLabel: 'Cancel booking',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync({id: b.id, reason: reason.trim()}),
    }).then(ok => ok && toast.success(`Cancelled ${b.appointment.title}.`));
  };

  /** What they can do with one, the same in the list and in the calendar. */
  const actions = (b: MyBooking) => (
    <>
      {closed(b) && <span className="muted">{b.canChange || !(b.allowCancel || b.allowMove) ? 'Contact the host to change it' : 'Too late to change online'}</span>}
      {joinable(b) && (
        <Button size="sm" icon="video" onClick={() => join.mutate(b.id)} pending={join.isPending && join.variables === b.id} pendingLabel="Opening…" aria-label={`Join ${b.appointment.title}`}>
          Join
        </Button>
      )}
      {joinable(b) && b.recorded && <span className="muted">This meeting is recorded</span>}
      {b.canWatch && (
        <Button variant="secondary" size="sm" onClick={() => setWatching(b)} aria-label={`Watch the recording of ${b.appointment.title}`}>
          Watch the recording
        </Button>
      )}
      {b.payUntil && new Date(b.payUntil).getTime() > Date.now() && (
        <>
          <span className="muted">{`Approved. Pay by ${formatWhen(b.payUntil)}`}</span>
          {b.payPath && (
            <a className={buttonClass({size: 'sm'})} href={b.payPath} aria-label={`Pay for ${b.appointment.title}`}>
              Pay
            </a>
          )}
        </>
      )}
      {b.moveAsked && <Badge tone="warning">The host asks for a new time</Badge>}
      {b.canEditGuests && (
        <Button variant="secondary" size="sm" onClick={() => setGuestsOf(b)} aria-label={`Guests of ${b.appointment.title}`}>
          Guests
        </Button>
      )}
      {b.canMove && (
        <Button variant={b.moveAsked ? 'primary' : 'secondary'} size="sm" onClick={() => setMoving(b)} aria-label={`Move ${b.appointment.title}`}>
          {b.moveAsked ? 'Choose a new time' : 'Move'}
        </Button>
      )}
      {cancellable(b) && (
        <Button variant="secondary" size="sm" onClick={() => askCancel(b)} disabled={cancel.isPending && cancel.variables?.id === b.id}>
          {b.status === 'PENDING_APPROVAL' || b.payUntil ? 'Take back' : 'Cancel'}
        </Button>
      )}
    </>
  );
  const row = (b: MyBooking) => (
    <li key={b.id} className="list-row my-booking">
      <span className="list-row-text">
        <span className="list-row-title">{b.appointment.title}</span>
        <span className="list-row-sub num">{`${formatDay(b.startsAt)}, ${formatTimeRange(b.startsAt, b.endsAt)}${b.host ? ` · With ${b.host}` : ''} · ${whereOf(b)}`}</span>
      </span>
      <BookingStatusBadge status={b.status} />
      {actions(b)}
    </li>
  );

  return (
    <>
      <PageHeader title="Your bookings" description="The times you booked while signed in." />
      <MyPackages />
      <div className="my-bookings-layout">
        <SegmentedControl
          label="Show your bookings as"
          value={calendar ? 'calendar' : 'list'}
          onChange={layout => void navigate({to: '/my-bookings', search: layout === 'calendar' ? {view: 'calendar'} : {}, replace: true})}
          options={[
            {value: 'list', label: <><Icon name="list" size={16} /> List</>},
            {value: 'calendar', label: <><Icon name="calendar" size={16} /> Calendar</>},
          ]}
        />
      </div>
      {calendar ? (
        <MyBookingsCalendar row={row} actions={actions} whereOf={whereOf} joinError={join.error} />
      ) : (
      <Tabs
        label="Your bookings"
        items={[
          {value: 'upcoming', label: 'Upcoming'},
          {value: 'past', label: 'Past and cancelled'},
        ]}
        value={tab}
        onChange={setTab}>
      {join.error && <ErrorNote error={join.error} />}
      {list.error && !rows ? (
        <ErrorNote error={list.error} />
      ) : !rows ? (
        <LoadingBlock rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon="calendar"
          title={tab === 'upcoming' ? 'Nothing coming up' : 'No past bookings'}
          action={
            tab === 'upcoming' ? (
              <a className={buttonClass()} href="/services/">
                Book a time
              </a>
            ) : undefined
          }>
          {tab === 'upcoming' ? 'Times you book while signed in show here.' : 'Bookings that are over or cancelled show here.'}
        </EmptyState>
      ) : (
        <Card flush>
          <ul className="list" aria-label="Your bookings">
            {rows.map(row)}
          </ul>
        </Card>
      )}
      {list.error && rows && <ErrorNote error={list.error} />}
      <LoadMore query={list} />
      </Tabs>
      )}
      {moving && <MoveMyBooking key={moving.id} booking={moving} onClose={() => setMoving(null)} />}
      <Drawer open={watching !== null} onClose={() => setWatching(null)} title="Recording" description={watching ? `${watching.appointment.title} · ${formatWhen(watching.startsAt)}` : undefined}>
        {watching && <WatchRecording key={watching.id} path={`/site-api/recordings/mine/${watching.id}`} />}
      </Drawer>
      {guestsOf && <MyGuests key={`guests-${guestsOf.id}`} booking={guestsOf} onClose={() => setGuestsOf(null)} />}
    </>
  );
}
