import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useEffect, useRef, useState} from 'react';

import {BOOKING_LIMITS as L, JOIN_MINUTES, joinOpen, type LocationKind, type MyBooking} from '../../lib/booking';
import {calendarLinks} from '../../lib/booking-calendar';
import {openCheckout} from '../../lib/checkout-session';
import {mapsLink} from '../../lib/map-pin';
import type {MyPackage} from '../../lib/sales';
import WatchRecording from '../../components/booking/WatchRecording';
import {siteFetch} from '../../platform/browser';
import {bookingApi} from '../booking-api';
import {BookingStatusBadge, formatDay, formatMoney, formatWhen} from '../booking-shared';
import {startOfDay} from '../calendar-dates';
import {browserTimeZone, myBookingsQuery, myPackagesQuery} from '../queries';
import {Badge, Button, buttonClass, Card, Drawer, EmptyState, ErrorNote, Icon, type IconName, LoadingBlock, LoadMore, Menu, type MenuItem, Notice, PageHeader, SegmentedControl, Tabs, Toolbar, useConfirm, useToast} from '../ui';
import {MyGuests} from './booking-guests';
import {MoveMyBooking} from './move-my-booking';
import {MyBookingsCalendar, whenOf} from './my-bookings-calendar';
import {MembershipNotice, slotsLeft} from './my-membership';
import {MyTickets} from './my-tickets';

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

/** The time now, once a minute: Join appears by itself. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** Still open for changes: a confirmed one until the service's cutoff (the server says), an unpaid one until its start. */
const cancellable = (b: MyBooking) => b.canCancel || (b.status === 'PENDING_PAYMENT' && new Date(b.startsAt).getTime() > Date.now());
/** Confirmed, still ahead, and too late to change here. */
const closed = (b: MyBooking) => b.status === 'CONFIRMED' && !b.canCancel && !b.canMove && new Date(b.startsAt).getTime() > Date.now();

/** Over or cancelled: nothing is left to change, but it can be booked again. */
const finished = (b: MyBooking) => b.status === 'CANCELLED' || b.status === 'NO_SHOW' || new Date(b.endsAt).getTime() <= Date.now();

/** "$30.00, paid", and what went back of it. */
function chargedText({amount, state, back}: NonNullable<MyBooking['charged']>): string {
  const money = amount && formatMoney(amount.amountMinor, amount.currency);
  if (state === 'refunded') return money ? `${money}, refunded` : 'Refunded';
  const paid = money ? `${money}${back || state === 'owed' ? ' paid' : ', paid'}` : 'Paid';
  const sent = back ? `, ${formatMoney(back.amountMinor, back.currency)} sent back` : '';
  return `${paid}${sent}${state === 'owed' ? (back ? ', the rest to come' : ', refund to come') : ''}`;
}

/** Why it isn't on, when nobody cancelled a booking that was. */
const WHY: Record<NonNullable<MyBooking['why']>, string> = {
  not_paid: 'Not paid for, so it wasn’t booked',
  payment_failed: 'The payment didn’t go through, so it wasn’t booked',
  taken: 'Somebody else booked this time while you paid',
  declined: 'The host couldn’t take it',
  not_answered: 'The host didn’t answer in time',
  withdrawn: 'You took your request back',
};

/** What it costs them, when there is something to say. */
const costOf = (b: MyBooking) => (b.charged ? chargedText(b.charged) : b.status === 'CANCELLED' ? null : b.fromMembership ? 'Included in your membership' : b.fromPackage ? 'Booked with 1 slot' : b.toPay ? `${b.toPay} to pay at the location` : null);

/** What cancelling gives back. A slot of a month that is over can't be used again. */
const givenBack = (b: MyBooking) => (b.fromMembership ? ' If it used a slot, that goes back to your membership, unless its month is over.' : b.fromPackage ? ' The slot goes back to your package if you can still use it.' : b.paid ? ' Your payment will be refunded.' : '');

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
  const now = useNow();
  const cancel = useMutation({
    mutationFn: ({id, reason, unpaidOnly}: {id: number; reason: string; unpaidOnly?: boolean}) => bookingApi.cancelMyBooking(id, reason, unpaidOnly),
    onSuccess: () => {
      // A slot may have come back.
      void queryClient.invalidateQueries({queryKey: ['my-packages']});
      void queryClient.invalidateQueries({queryKey: ['my-memberships']});
      return queryClient.invalidateQueries({queryKey: ['my-bookings']});
    },
  });

  // The meeting's link is made for them when they press Join, and never kept.
  const join = useMutation({mutationFn: (id: number) => bookingApi.joinMyBooking(id), onSuccess: answer => window.location.assign(answer.url)});

  // The payment they left, at the owner's own provider: the same one opens again, and only the server says it is paid.
  const stopWaiting = useRef<(() => void) | null>(null);
  useEffect(() => () => stopWaiting.current?.(), []);
  const pay = useMutation({
    mutationFn: async (id: number) => {
      const {paid, checkout} = await bookingApi.payMyBooking(id);
      if (paid || !checkout) return null;
      stopWaiting.current?.();
      stopWaiting.current = null;
      const opened = await openCheckout(checkout, {
        onWindow: (_window, stop) => (stopWaiting.current = stop),
        getStatus: async () => {
          const res = await siteFetch(`/site-api/provider-checkout/${checkout.ref}/status`);
          return res.ok ? ((await res.json()) as {status: string}).status : null;
        },
        onPaid: () => window.location.assign(`/thanks-provider/?ref=${checkout.ref}`),
        onDismiss: reason => {
          toast.info(reason === 'failed' ? 'The payment didn’t go through, so the time was released. Book again to try once more.' : 'Not paid yet. Press “Finish paying” to open the payment again.');
          void queryClient.invalidateQueries({queryKey: ['my-bookings']});
        },
      });
      if (opened === 'element') throw new Error('This payment can’t be opened here. Let the booking go and book it again.');
      return opened;
    },
    onSuccess: opened => {
      if (opened === 'window') toast.info('Finish paying in the payment window.');
      if (opened) return;
      toast.success('It is paid already.');
      void queryClient.invalidateQueries({queryKey: ['my-bookings']});
    },
    onError: () => void queryClient.invalidateQueries({queryKey: ['my-bookings']}),
  });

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
        // Paid meanwhile, in another tab: it stays, and they read so.
        action: () => cancel.mutateAsync({id: b.id, reason: '', unpaidOnly: true}),
      }).then(ok => ok && toast.success(`${b.appointment.title} is let go.`));
      return;
    }
    if (b.status === 'PENDING_APPROVAL' || b.payUntil) {
      void confirm({
        title: `Take back your request for ${b.appointment.title}?`,
        body: `${formatWhen(b.startsAt)}. ${b.payUntil ? 'The host is told, and the time opens up for others.' : 'The host is told, and doesn’t have to answer any more.'}${givenBack(b)}`,
        confirmLabel: 'Take it back',
        pendingLabel: 'Taking it back…',
        action: () => cancel.mutateAsync({id: b.id, reason: '', unpaidOnly: Boolean(b.payUntil)}),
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
      {b.why && <span className="muted">{WHY[b.why]}</span>}
      {b.finish && Date.parse(b.finish.until) > now ? (
        <>
          <span className="muted">{`Not paid. Kept for you until ${formatWhen(b.finish.until)}${b.finish.path || b.finish.again ? '' : '. To pay, let it go and book it again'}`}</span>
          {b.finish.path && (
            <a className={buttonClass({size: 'sm'})} href={b.finish.path} aria-label={`Finish paying for ${b.appointment.title}`}>
              Finish paying
            </a>
          )}
          {b.finish.again && (
            <Button size="sm" onClick={() => pay.mutate(b.id)} disabled={pay.isPending} pending={pay.isPending && pay.variables === b.id} pendingLabel="Opening…" aria-label={`Finish paying for ${b.appointment.title}`}>
              Finish paying
            </Button>
          )}
        </>
      ) : b.status === 'PENDING_PAYMENT' && !b.payUntil && (
        <span className="muted">Not paid. {b.appointment.bookAgain ? <a href={`/book/${encodeURIComponent(b.appointment.slug)}/`}>Book again to finish</a> : 'Book again to finish'}</span>
      )}
      {joinable(b) && !joinOpen(b, now) && <span className="muted">{`Join opens ${JOIN_MINUTES} minutes before`}</span>}
      {joinable(b) && joinOpen(b, now) && (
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
        <MyBookingsCalendar chosen={chosen} setChosen={setChosen} row={row} actions={b => <>{nextStep(b)}{buttonsOf(b)}</>} whereOf={whereOf} costOf={costOf} joinError={join.error ?? pay.error} layouts={layouts} />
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
      {pay.error && <ErrorNote error={pay.error} />}
      {list.error && !rows ? (
        <ErrorNote error={list.error} />
      ) : !rows ? (
        <LoadingBlock rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon="calendar"
          title={tab === 'upcoming' ? 'No bookings coming up' : 'No past bookings'}>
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
      <MyTickets past={tab === 'past'} />
      </div>
      </Tabs>
      )}
      {calendar && <MyTickets past={false} />}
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
