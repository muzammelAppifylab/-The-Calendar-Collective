import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, useEffect, useState} from 'react';

import {type BookingAdminRow, DATE_RE, type LocationKind} from '../../lib/booking';
import {bookingApi} from '../booking-api';
import {
  BOOKING_STATUS,
  BookingStatusBadge,
  formatDay,
  formatDuration,
  formatMoney,
  formatTimeRange,
  formatWhen,
  LOCATION_ICONS,
  LOCATION_LABELS,
  localDateKey,
  tagClass,
  whenChip,
} from '../booking-shared';
import {
  type BookingDate,
  bookingFilterOf,
  bookingQuery,
  bookingsQuery,
  BOOKING_TABS,
  type BookingTab,
  type BookingView,
  defaultBookingView,
  pricesQuery,
} from '../queries';
import {useMe, when} from '../shared';
import {
  Button,
  Card,
  DefinitionList,
  Drawer,
  EmptyState,
  ErrorNote,
  Icon,
  IconButton,
  LoadingBlock,
  LoadMore,
  Menu,
  type MenuItem,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  Tabs,
  useConfirm,
  useToast,
} from '../ui';

const DATE_OPTIONS: {value: BookingDate; label: string}[] = [
  {value: 'any', label: 'Any time'},
  {value: 'today', label: 'Today'},
  {value: 'week', label: 'This week'},
  {value: 'month', label: 'This month'},
  {value: 'range', label: 'Range'},
];

const CANCEL_REASONS: Record<string, string> = {
  invitee: 'Cancelled by the guest',
  host: 'Cancelled by the host',
  payment_failed: 'The payment failed',
  payment_timeout: 'The payment was not finished in time',
};

const EMPTY_TITLES: Record<BookingTab, string> = {
  upcoming: 'No upcoming bookings',
  pending: 'No bookings waiting for payment',
  past: 'No past bookings',
  cancelled: 'No cancelled bookings',
};
const EMPTY_TEXT: Record<BookingTab, string> = {
  upcoming: 'Bookings show here, by day, as people book your appointments.',
  pending: 'Paid bookings wait here until the guest finishes paying (30 minutes at most).',
  past: 'Bookings move here once their time has passed.',
  cancelled: 'Bookings cancelled by a guest, a host or an unfinished payment show here.',
};

/**
 * A row may carry the appointment's place and a short answers excerpt when the list route
 * sends them (TODO(backend): `appointment.locationKind` / `meetingUrl` and `answersExcerpt`
 * on `BookingAdminRow`); until then the row shows the length and the guest's email instead.
 */
type Row = BookingAdminRow & {
  appointment: BookingAdminRow['appointment'] & {locationKind?: LocationKind; locationText?: string | null; meetingUrl?: string | null};
  answersExcerpt?: string | null;
};

/** The time now, updated once a minute: the "Now / In 25 min" chips. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * `/dashboard/bookings`: the agenda (DESIGN-SYSTEM 6.10, MOBBIN-REFERENCES §4). Status tabs
 * (`?tab=`), then one toolbar: the date window, the type and search. Grouped by day with
 * sticky day heads; each row: time + place | title, guest, answers | status + actions.
 * Filters are in the query key; keyset pages. Cancel and no-show for holders of
 * `manageBookings` (`manageOwnBookings`: the ones they host; the server decides which).
 */
export function Bookings() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const canManage = Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const now = useNow();
  const navigate = useNavigate();
  const params = useSearch({from: '/bookings'});
  const tab: BookingTab = params.tab ?? 'upcoming';

  const [view, setView] = useState<BookingView>(() => defaultBookingView(tab));
  // The tab lives in the URL; the rest of the view follows it.
  if (view.tab !== tab) setView(current => ({...current, tab}));
  const pickTab = (next: BookingTab) => void navigate({to: '/bookings', search: next === 'upcoming' ? {} : {tab: next}, replace: true});

  const filter = bookingFilterOf(view);
  const [search, setSearch] = useState('');
  const [range, setRange] = useState({from: '', to: ''});
  const [rangeError, setRangeError] = useState<string | null>(null);
  const list = useInfiniteQuery({...bookingsQuery(filter), enabled: filter.when !== 'range' || Boolean(filter.from && filter.to)});
  const rows = list.data?.pages.flatMap(page => page.items) as Row[] | undefined;
  const prices = useQuery({...pricesQuery, enabled: Boolean(rows?.some(row => row.priceKey))});
  const priceName = (key: string) => {
    const price = prices.data?.prices.find(p => p.key === key);
    return price ? formatMoney(price.amountCents, price.currency) : 'Paid';
  };

  const [viewing, setViewing] = useState<number | null>(null);
  const details = useQuery({...bookingQuery(viewing ?? 0), enabled: viewing !== null});

  const refresh = () => queryClient.invalidateQueries({queryKey: ['bookings']});
  const cancel = useMutation({mutationFn: (id: number) => bookingApi.cancelBooking(id), onSuccess: refresh});
  const noShow = useMutation({mutationFn: (id: number) => bookingApi.markNoShow(id), onSuccess: refresh});
  const busyKey = (cancel.isPending && cancel.variables) || (noShow.isPending && noShow.variables) || null;

  const askCancel = (b: Row) =>
    void confirm({
      title: `Cancel ${b.invitee.name}'s booking?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. The time opens up for others, and the guest is told if cancellation emails are on.`,
      confirmLabel: 'Cancel booking',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`Cancelled ${b.invitee.name}'s booking.`));

  const askNoShow = (b: Row) =>
    void confirm({
      title: `Mark ${b.invitee.name} as a no-show?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. The guest is told if no-show emails are on.`,
      confirmLabel: 'Mark as no-show',
      pendingLabel: 'Saving…',
      action: () => noShow.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`Marked ${b.invitee.name} as a no-show.`));

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setView(current => ({...current, search: search.trim()}));
  };
  const applyRange = (event: FormEvent) => {
    event.preventDefault();
    if (!DATE_RE.test(range.from) || !DATE_RE.test(range.to)) return setRangeError('Choose both dates.');
    if (range.from > range.to) return setRangeError('The first date must be on or before the last.');
    // The server's limit: a range of at most a year (366 days after the start).
    if ((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 > 366) return setRangeError('Choose an end date within a year after the start.');
    setRangeError(null);
    setView(current => ({...current, date: 'range', from: range.from, to: range.to}));
  };
  const clearFilters = () => {
    setSearch('');
    setRange({from: '', to: ''});
    setRangeError(null);
    setView(defaultBookingView(tab));
  };

  // Group the loaded rows by the admin's local day, in order.
  const days: {key: string; label: string; today: boolean; rows: Row[]}[] = [];
  const todayKey = localDateKey(new Date(now));
  for (const row of rows ?? []) {
    const key = localDateKey(row.startsAt);
    let day = days.at(-1);
    if (!day || day.key !== key) {
      day = {key, label: formatDay(row.startsAt), today: key === todayKey, rows: []};
      days.push(day);
    }
    day.rows.push(row);
  }

  const filtered = Boolean(view.search || view.type || view.date !== 'any');
  const rowError = cancel.error ?? noShow.error;

  const actionsFor = (b: Row) => {
    if (busyKey === b.id) return <IconButton icon="more" label={`Working on ${b.invitee.name}'s booking`} size="sm" pending />;
    if (!canManage) return <IconButton icon="eye" size="sm" label={`View ${b.invitee.name}'s booking`} onClick={() => setViewing(b.id)} />;
    const started = new Date(b.startsAt).getTime() <= now;
    const cancellable = (b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT') && new Date(b.endsAt).getTime() > now;
    const items: MenuItem[] = [
      {label: 'View details', icon: 'eye', onSelect: () => setViewing(b.id)},
      {label: 'Mark no-show', icon: 'user-x', onSelect: () => askNoShow(b), disabled: b.status !== 'CONFIRMED' || !started},
      'separator',
      {label: 'Cancel booking', icon: 'x', danger: true, onSelect: () => askCancel(b), disabled: !cancellable},
    ];
    return (
      <>
        {cancellable && !started && (
          <Button variant="ghost" size="sm" className="hide-mobile" onClick={() => askCancel(b)} disabled={busyKey !== null} aria-label={`Cancel ${b.invitee.name}'s booking`}>
            Cancel
          </Button>
        )}
        <Menu label={`Actions for ${b.invitee.name}'s booking`} disabled={busyKey !== null} items={items} />
      </>
    );
  };

  /** Under the time: the join link / address when the row has them, else the length. */
  const placeOf = (b: Row) => {
    const kind = b.appointment.locationKind;
    if (kind === 'ONLINE' && b.appointment.meetingUrl && b.status === 'CONFIRMED') {
      return (
        <a className="bk-join" href={b.appointment.meetingUrl} target="_blank" rel="noopener noreferrer">
          <Icon name="video" size={14} />
          Join
          <span className="visually-hidden"> {b.invitee.name}'s meeting (opens in a new tab)</span>
        </a>
      );
    }
    if (kind) {
      return (
        <span className="bk-place">
          <Icon name={LOCATION_ICONS[kind]} size={14} />
          <span className="bk-place-text">{kind === 'IN_PERSON' && b.appointment.locationText ? b.appointment.locationText : LOCATION_LABELS[kind]}</span>
        </span>
      );
    }
    const minutes = Math.round((new Date(b.endsAt).getTime() - new Date(b.startsAt).getTime()) / 60_000);
    return (
      <span className="bk-place">
        <Icon name="clock" size={14} />
        {formatDuration(minutes)}
      </span>
    );
  };

  const body = list.error && !rows?.length ? (
    <div className="card-body">
      <ErrorNote error={list.error} />
    </div>
  ) : filter.when === 'range' && !(filter.from && filter.to) ? (
    <EmptyState icon="calendar" title="Choose the dates">
      Pick the first and last day above, then Show.
    </EmptyState>
  ) : list.isPending ? (
    <div className="agenda" aria-hidden="true">
      <div className="agenda-day">
        <Skeleton width="third" />
      </div>
      <ul className="agenda-rows">
        {Array.from({length: 5}, (_, i) => (
          <li key={i} className="bk-row">
            <div className="bk-when">
              <Skeleton />
            </div>
            <div className="bk-main">
              <Skeleton width="half" />
              <Skeleton width="third" />
            </div>
            <span />
          </li>
        ))}
      </ul>
      <span className="visually-hidden" role="status">
        Loading…
      </span>
    </div>
  ) : !rows?.length ? (
    filtered ? (
      <EmptyState
        icon="search"
        title="No bookings match"
        action={
          <Button variant="secondary" onClick={clearFilters}>
            Clear filters
          </Button>
        }>
        Try another name, date range or type.
      </EmptyState>
    ) : (
      <EmptyState icon="calendar-check" title={EMPTY_TITLES[tab]}>
        {EMPTY_TEXT[tab]}
      </EmptyState>
    )
  ) : (
    <section className="agenda" aria-label="Bookings by day">
      {days.map(day => (
        <div key={day.key} className="agenda-group">
          <h3 className={`agenda-day${day.today ? ' is-today' : ''}`}>
            {day.today ? `Today · ${day.label}` : day.label} · <span className="num">{day.rows.length}</span> booking{day.rows.length === 1 ? '' : 's'}
          </h3>
          <ul className="agenda-rows">
            {day.rows.map(b => {
              const chip = b.status === 'CONFIRMED' ? whenChip(b.startsAt, b.endsAt, now) : null;
              const guestDetail = b.answersExcerpt || b.invitee.email || (b.invitee.kind === 'guest' ? 'Guest, no account' : null);
              return (
                <li key={b.id} className="bk-row" data-status={BOOKING_STATUS[b.status]?.data} aria-busy={busyKey === b.id || undefined}>
                  <div className="bk-when">
                    <time className="bk-time" dateTime={b.startsAt}>
                      {formatTimeRange(b.startsAt, b.endsAt)}
                    </time>
                    <span className="bk-when-sub">
                      {chip && <span className={`when-chip${chip.now ? ' is-now' : ''}`}>{chip.label}</span>}
                      {placeOf(b)}
                    </span>
                  </div>
                  <div className="bk-main">
                    <p className={`bk-title ${tagClass(b.appointment)}`}>
                      <i className="type-dot" aria-hidden="true" />
                      <button type="button" className="link-button bk-title-text" onClick={() => setViewing(b.id)}>
                        {b.appointment.title}
                      </button>
                    </p>
                    <p className="bk-guest">
                      with <strong>{b.invitee.name}</strong>
                      {guestDetail && <span className="bk-detail"> · {guestDetail}</span>}
                    </p>
                  </div>
                  <div className="bk-end">
                    <span className={`bk-paid${b.priceKey ? '' : ' is-free'}`}>{b.priceKey ? priceName(b.priceKey) : 'Free'}</span>
                    <BookingStatusBadge status={b.status} />
                    <div className="bk-actions">{actionsFor(b)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );

  const d = details.data?.booking;

  return (
    <div className="app-page screen-bookings density-dense">
      <PageHeader title="Bookings" description={`Every booking, by day, in your time (${filter.tz.replaceAll('_', ' ')}).`} />

      <Tabs label="Booking status" items={BOOKING_TABS} value={tab} onChange={pickTab}>
        <div className="bk-panel">
          <div className="toolbar bk-toolbar">
            <div className="toolbar-group">
              <SegmentedControl
                label="When"
                value={view.date}
                onChange={value =>
                  value === 'range'
                    ? setView(current => ({...current, date: 'range', from: range.from, to: range.to}))
                    : setView(current => ({...current, date: value, from: '', to: ''}))
                }
                options={DATE_OPTIONS}
              />
              <Select
                aria-label="Appointment type"
                value={view.type}
                onChange={event => setView(current => ({...current, type: event.target.value as BookingView['type']}))}
                options={[
                  {value: '', label: 'All types'},
                  {value: 'STANDARD', label: 'Standard'},
                  {value: 'MAGIC_SLOT', label: 'Magic Slot'},
                ]}
              />
            </div>
            <form className="toolbar-group" role="search" onSubmit={onSearch} noValidate>
              <SearchInput
                label={abilities?.seeBookingEmails ? 'Search bookings by guest name or email' : 'Search bookings by guest name'}
                placeholder={abilities?.seeBookingEmails ? 'Name or email' : 'Search by name'}
                value={search}
                maxLength={80}
                onChange={event => setSearch(event.target.value)}
              />
              <Button type="submit" variant="secondary">
                Search
              </Button>
            </form>
          </div>

          {view.date === 'range' && (
            <form className="toolbar-group range-form" onSubmit={applyRange} noValidate aria-label="Date range">
              <div className="field" data-invalid={rangeError ? '' : undefined}>
                <label htmlFor="range-from" className="visually-hidden">
                  From
                </label>
                <input id="range-from" type="date" value={range.from} onChange={e => setRange(r => ({...r, from: e.target.value}))} aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} />
              </div>
              <span aria-hidden="true">–</span>
              <div className="field" data-invalid={rangeError ? '' : undefined}>
                <label htmlFor="range-to" className="visually-hidden">
                  To
                </label>
                <input id="range-to" type="date" value={range.to} onChange={e => setRange(r => ({...r, to: e.target.value}))} aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} />
              </div>
              <Button type="submit" variant="secondary">
                Show
              </Button>
              {rangeError && (
                <p className="field-error" id="range-error" role="alert">
                  {rangeError}
                </p>
              )}
            </form>
          )}

          {rowError && <ErrorNote error={rowError} />}

          <Card flush>{body}</Card>
          <LoadMore query={list} />
        </div>
      </Tabs>

      <Drawer
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title="Booking"
        description={d ? `${d.appointment.title} · ${formatWhen(d.startsAt)}` : undefined}
        footer={
          <Button variant="secondary" onClick={() => setViewing(null)}>
            Close
          </Button>
        }>
        {details.error ? (
          <ErrorNote error={details.error} />
        ) : !d ? (
          <LoadingBlock rows={4} />
        ) : (
          <div className="form-stack">
            <DefinitionList
              items={[
                {label: 'Guest', value: d.invitee.name},
                // The full address only reaches holders of `site:booking:emails` (masked otherwise, by the server).
                ...(d.invitee.email ? [{label: 'Email', value: d.invitee.email}] : []),
                {label: 'Booked as', value: d.invitee.kind === 'guest' ? 'Guest (no account)' : 'Signed-in account'},
                {label: 'When', value: <span className="num">{`${formatDay(d.startsAt)}, ${formatTimeRange(d.startsAt, d.endsAt)}`}</span>},
                {label: 'Guest time zone', value: d.timezone.replaceAll('_', ' ')},
                {
                  label: 'Appointment',
                  value: (
                    <span className={`agenda-appt ${tagClass(d.appointment)}`}>
                      <i className="type-dot" aria-hidden="true" />
                      {d.appointment.title}
                    </span>
                  ),
                },
                {label: 'Status', value: <BookingStatusBadge status={d.status} />},
                {label: 'Payment', value: d.priceKey ? priceName(d.priceKey) : 'Free'},
                ...(d.cancelReason ? [{label: 'Why cancelled', value: CANCEL_REASONS[d.cancelReason] ?? d.cancelReason}] : []),
                ...(d.cancelledAt ? [{label: 'Cancelled', value: when(d.cancelledAt)}] : []),
                ...(d.noShowAt ? [{label: 'Marked no-show', value: when(d.noShowAt)}] : []),
                {label: 'Booked on', value: when(d.createdAt)},
              ]}
            />
            <Card title="Answers">
              {d.answers.length ? (
                <DefinitionList items={d.answers.map(a => ({label: a.label, value: a.value || <span className="muted">No answer</span>}))} />
              ) : (
                <p className="muted">No questions were asked.</p>
              )}
            </Card>
          </div>
        )}
      </Drawer>
    </div>
  );
}
