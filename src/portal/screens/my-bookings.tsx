import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useState} from 'react';

import {BOOKING_LIMITS as L, type LocationKind, type MyBooking} from '../../lib/booking';
import {calendarLinks} from '../../lib/booking-calendar';
import {mapsLink} from '../../lib/map-pin';
import type {MyPackage} from '../../lib/sales';
import WatchRecording from '../../components/booking/WatchRecording';
import {bookingApi} from '../booking-api';
import {BookingStatusBadge, formatDay, formatWhen} from '../booking-shared';
import {startOfDay} from '../calendar-dates';
import {browserTimeZone, myBookingsQuery, myPackagesQuery} from '../queries';
import {Badge, Button, buttonClass, Card, Drawer, EmptyState, ErrorNote, Icon, type IconName, LoadingBlock, LoadMore, Menu, type MenuItem, Notice, PageHeader, SegmentedControl, Tabs, Toolbar, useConfirm, useToast} from '../ui';
import {MyGuests} from './booking-guests';
import {MoveMyBooking} from './move-my-booking';
import {MyBookingsCalendar, whenOf} from './my-bookings-calendar';
import {MembershipNotice, slotsLeft} from './my-membership';

/** Where, in the booker's words (the dashboard's LOCATION_LABELS are the host's: "you call the guest"). */
const WHERE: Record<LocationKind, string> = {
  IN_PERSON: 'In person',
  PHONE_INVITEE: 'The host calls you',
  PHONE_HOST: 'You call the host',
  LINK: 'Online',
  PLATFORM_MEETING: 'Online meeting',
};

/** Where, with the address or the number once there is one to show. */
const placeOf = (b: MyBooking) => {
  const {kind, value} = b.location;
  if (kind === 'IN_PERSON' && value) return value;
  if (kind === 'PHONE_HOST' && value) return `Call ${value}`;
  if (kind === 'PHONE_INVITEE' && value) return `The host calls you on ${value}`;
  return WHERE[kind];
};

/** The same, with a way there once the address is given. */
const whereOf = (b: MyBooking) => {
  const {kind, value, pin} = b.location;
  if (kind !== 'IN_PERSON' || !(value || pin) || b.status === 'CANCELLED') return placeOf(b);
  return (
    <>
      {placeOf(b)}{' '}
      <a href={mapsLink(value ?? '', pin)} target="_blank" rel="noopener noreferrer" aria-label={`Open in maps: where ${b.appointment.title} is`}>
        Open in maps
      </a>
    </>
  );
};

/** Online, confirmed and not over: there is something to join. */
const joinable = (b: MyBooking) => b.status === 'CONFIRMED' && (b.platformMeeting || (b.location.kind === 'LINK' && Boolean(b.location.value))) && new Date(b.endsAt).getTime() > Date.now();

/** Still open for changes: a confirmed one until the service's cutoff (the server says), an unpaid one until its start. */
const cancellable = (b: MyBooking) => b.canCancel || (b.status === 'PENDING_PAYMENT' && new Date(b.startsAt).getTime() > Date.now());
/** Confirmed, still ahead, and too late to change here. */
const closed = (b: MyBooking) => b.status === 'CONFIRMED' && !b.canCancel && !b.canMove && new Date(b.startsAt).getTime() > Date.now();

/** Over or cancelled: nothing is left to change, but it can be booked again. */
const finished = (b: MyBooking) => b.status === 'CANCELLED' || b.status === 'NO_SHOW' || new Date(b.endsAt).getTime() <= Date.now();

/** What it costs them, when there is something to say. */
const costOf = (b: MyBooking) => (b.status === 'CANCELLED' ? null : b.fromMembership ? 'Included in your membership' : b.fromPackage ? 'Booked with 1 slot' : b.toPay ? `${b.toPay} to pay at the location` : null);

/** What cancelling gives back. A slot of a month that is over can't be used again. */
const givenBack = (b: MyBooking) => (b.fromMembership ? ' If it used a slot, that goes back to your membership, unless its month is over.' : b.fromPackage ? ' The slot goes back to your package, unless its month is over.' : b.paid ? ' Your payment will be refunded.' : '');

/** Into their own calendar: a page of Google's or Outlook's, or a file for any other. */
function calendarItems(b: MyBooking): MenuItem[] {
  if (!b.calendar) return [];
  const {title, text} = b.calendar;
  const add = (to: 'google' | 'outlook' | 'ics') => {
    const links = calendarLinks({
      title,
      start: b.startsAt,
      end: b.endsAt,
      location: b.location.kind === 'LINK' && b.location.value ? b.location.value : placeOf(b),
      details: [text, b.host ? `With ${b.host}` : '', `Join, move or cancel it: ${window.location.origin}/dashboard/my-bookings`].filter(Boolean).join('\n\n'),
    });
    if (to === 'ics') {
      const file = document.createElement('a');
      file.href = links.ics;
      file.download = 'booking.ics';
      file.click();
    } else window.open(links[to], '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(links.ics), 10_000);
  };
  return [
    {label: 'Add to Google Calendar', icon: 'calendar', onSelect: () => add('google')},
    {label: 'Add to Outlook', icon: 'calendar', onSelect: () => add('outlook')},
    {label: 'Download for another calendar', icon: 'download', onSelect: () => add('ics')},
  ];
}

/** "Yoga: 2 of 4 slots left, new ones on 15 Feb". Bought once: no date, they don't end. */
const packageLine = (p: MyPackage): string =>
  `${p.name}: ${slotsLeft(p.left, p.visits)}${p.nextAt ? `, new ones on ${formatDay(p.nextAt)}` : p.expiresAt ? `, until ${formatDay(p.expiresAt)}` : ''}.`;

/** The slots they have, or get soon; nothing at all without any. */
function MyPackages() {
  const {data} = useQuery(myPackagesQuery);
  const open = data?.items.filter(p => p.state === 'open' || (p.state === 'used' && p.nextAt)) ?? [];
  if (!open.length) return null;
  return (
    <Notice
      title={open.length === 1 ? 'You have a package' : 'You have packages'}
      action={
        <a className={buttonClass({variant: 'secondary', size: 'sm'})} href="/packages/">
          See them
        </a>
      }>
      {open.map(packageLine).join(' ')}
      {open.some(p => p.left > 0) && ' Use one when you book.'}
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

  // The calendar's day, kept while the list is open.
  const [chosen, setChosen] = useState(() => startOfDay(new Date()));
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
        body: `${formatWhen(b.startsAt)}. ${b.payUntil ? 'The host is told, and the time opens up for others.' : 'The host is told, and doesn’t have to answer any more.'}${givenBack(b)}`,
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
          {`${formatWhen(b.startsAt)}. The time opens up for others, and the host is told.${givenBack(b)}`}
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

  /** The changes they can make: in the row's menu, and as buttons in the calendar's drawer. */
  const changesOf = (b: MyBooking) => [
    ...(b.canMove && !b.moveAsked ? [{label: 'Move', icon: 'clock' as IconName, onSelect: () => setMoving(b)}] : []),
    ...(b.canEditGuests ? [{label: 'Guests', icon: 'user-plus' as IconName, onSelect: () => setGuestsOf(b)}] : []),
  ];
  const cancelOf = (b: MyBooking) =>
    cancellable(b)
      ? {label: b.status === 'PENDING_APPROVAL' || b.payUntil ? 'Take back your request' : b.status === 'PENDING_PAYMENT' ? 'Let it go' : 'Cancel booking', icon: 'x' as IconName, danger: true, disabled: cancel.isPending && cancel.variables?.id === b.id, onSelect: () => askCancel(b)}
      : null;

  /** A row's menu: change it, put it in a calendar, and cancel last. */
  const menuOf = (b: MyBooking) => {
    const end = cancelOf(b);
    const items: MenuItem[] = [...changesOf(b), ...calendarItems(b)];
    if (end) items.push(...(items.length ? (['separator'] as const) : []), end);
    return items.length > 0 && <Menu label={`Actions for ${b.appointment.title}, ${formatWhen(b.startsAt)}`} items={items} />;
  };
  /** The same in the calendar's drawer, where there is room to say it. */
  const buttonsOf = (b: MyBooking) => {
    const end = cancelOf(b);
    const calendars = calendarItems(b);
    return (
      <>
        {changesOf(b).map(({label, onSelect}) => (
          <Button key={label} variant="secondary" size="sm" onClick={onSelect}>
            {label}
          </Button>
        ))}
        {end && (
          <Button variant="secondary" size="sm" onClick={end.onSelect} disabled={end.disabled}>
            {end.label}
          </Button>
        )}
        {calendars.length > 0 && <Menu label="Add to your calendar" icon="calendar" items={calendars} />}
      </>
    );
  };

  /** What it needs from them now, the same in the list and in the calendar. */
  const nextStep = (b: MyBooking) => (
    <>
      {closed(b) && <span className="muted">{b.canChange || !(b.allowCancel || b.allowMove) ? 'Contact the host to change it' : 'Too late to change online'}</span>}
      {b.status === 'PENDING_PAYMENT' && !b.payUntil && (
        <span className="muted">Not paid. {b.appointment.bookAgain ? <a href={`/book/${encodeURIComponent(b.appointment.slug)}/`}>Book again to finish</a> : 'Book again to finish'}</span>
      )}
      {joinable(b) && (
        <Button size="sm" icon="video" onClick={() => join.mutate(b.id)} pending={join.isPending && join.variables === b.id} pendingLabel="Opening…" aria-label={`Join ${b.appointment.title}`}>
          Join
        </Button>
      )}
      {joinable(b) && b.recorded && <span className="muted">This meeting is recorded</span>}
      {b.watch === 'later' && <span className="muted">You can watch the recording here once it is ready</span>}
      {b.watch === 'gone' && <span className="muted">The recording is no longer available</span>}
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
      {b.canMove && b.moveAsked && (
        <Button size="sm" onClick={() => setMoving(b)} aria-label={`Choose a new time for ${b.appointment.title}`}>
          Choose a new time
        </Button>
      )}
      {b.rate && (
        <a className={buttonClass({variant: 'secondary', size: 'sm'})} href={b.rate.path} aria-label={`${b.rate.stars ? 'Change your rating of' : 'Rate'} ${b.appointment.title}`}>
          {b.rate.stars ? 'Change your rating' : 'Rate'}
        </a>
      )}
      {finished(b) && b.appointment.bookAgain && (
        <a className={buttonClass({variant: 'secondary', size: 'sm'})} href={`/book/${encodeURIComponent(b.appointment.slug)}/`} aria-label={`Book ${b.appointment.title} again`}>
          Book again
        </a>
      )}
    </>
  );
  const row = (b: MyBooking) => (
    <li key={b.id} className="list-row my-booking">
      <span className="list-row-text">
        <span className="list-row-title">{b.appointment.title}</span>
        <span className="list-row-sub num">
          {`${whenOf(b)}${b.host ? ` · With ${b.host}` : ''} · `}
          {whereOf(b)}
          {costOf(b) && ` · ${costOf(b)}`}
        </span>
      </span>
      <BookingStatusBadge status={b.status} />
      {nextStep(b)}
      {menuOf(b)}
    </li>
  );

  const layouts = (
    <SegmentedControl
      label="Show your bookings as"
      value={calendar ? 'calendar' : 'list'}
      onChange={layout => void navigate({to: '/my-bookings', search: layout === 'calendar' ? {view: 'calendar'} : {}, replace: true})}
      options={[
        {value: 'list', label: <><Icon name="list" size={16} /> List</>},
        {value: 'calendar', label: <><Icon name="calendar" size={16} /> Calendar</>},
      ]}
    />
  );
  const zone = `Times in ${browserTimeZone().replaceAll('_', ' ')}`;

  return (
    <div className="app-page screen-my-bookings">
      <PageHeader
        title="Your bookings"
        description="What you have booked here, to join, move or cancel."
        actions={
          <a className={buttonClass()} href="/services/">
            <Icon name="plus" size={18} /> Book a time
          </a>
        }
      />
      <MyPackages />
      <MembershipNotice />
      {calendar ? (
        <MyBookingsCalendar chosen={chosen} setChosen={setChosen} row={row} actions={b => <>{nextStep(b)}{buttonsOf(b)}</>} whereOf={whereOf} costOf={costOf} joinError={join.error} layouts={layouts} />
      ) : (
      <Tabs
        label="Your bookings"
        items={[
          {value: 'upcoming', label: 'Upcoming'},
          {value: 'past', label: 'Past and cancelled'},
        ]}
        value={tab}
        onChange={setTab}>
      <div className="my-bookings-list">
      <Toolbar label="View" end={layouts}>
        <span className="cal-hint">{zone}</span>
      </Toolbar>
      {join.error && <ErrorNote error={join.error} />}
      {list.error && !rows ? (
        <ErrorNote error={list.error} />
      ) : !rows ? (
        <LoadingBlock rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon="calendar"
          title={tab === 'upcoming' ? 'Nothing coming up' : 'No past bookings'}>
          {tab === 'upcoming' ? 'Times you book show here.' : 'Bookings that are over or cancelled show here.'}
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
      </div>
      </Tabs>
      )}
      <p className="cal-hint">
        {calendar && `${zone}. `}Booked with another email address? <a href="/book/manage/">Find it by email</a>
      </p>
      {moving && <MoveMyBooking key={moving.id} booking={moving} onClose={() => setMoving(null)} onMoved={start => setChosen(startOfDay(new Date(start)))} />}
      <Drawer open={watching !== null} onClose={() => setWatching(null)} title="Recording" description={watching ? `${watching.appointment.title} · ${formatWhen(watching.startsAt)}` : undefined}>
        {watching && <WatchRecording key={watching.id} path={`/site-api/recordings/mine/${watching.id}`} />}
      </Drawer>
      {guestsOf && <MyGuests key={`guests-${guestsOf.id}`} booking={guestsOf} onClose={() => setGuestsOf(null)} />}
    </div>
  );
}
