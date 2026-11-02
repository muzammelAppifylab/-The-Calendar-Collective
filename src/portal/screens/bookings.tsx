import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useEffect, useState} from 'react';

import {type BookingAdminRow, type BookingStatus, BOOKING_STATUSES, DATE_RE} from '../../lib/booking';
import {bookingApi, type BookingFilter} from '../booking-api';
import {
  BOOKING_STATUS,
  BookingStatusBadge,
  formatDay,
  formatMoney,
  formatTimeRange,
  formatWhen,
  localDateKey,
  tagClass,
  whenChip,
} from '../booking-shared';
import {bookingQuery, bookingsQuery, defaultBookingFilter, pricesQuery} from '../queries';
import {useMe, when} from '../shared';
import {
  Button,
  Card,
  DefinitionList,
  Drawer,
  EmptyState,
  ErrorNote,
  IconButton,
  LoadingBlock,
  LoadMore,
  Menu,
  type MenuItem,
  PageHeader,
  Person,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  useConfirm,
  useToast,
} from '../ui';

const WHEN_OPTIONS: {value: BookingFilter['when']; label: string}[] = [
  {value: 'upcoming', label: 'Upcoming'},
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
 * `/dashboard/bookings`: the agenda (DESIGN-SYSTEM 6.10). Grouped by day with
 * sticky day heads, dense rows, a "Now / In 25 min" chip, filters in the query
 * key, keyset pages. Cancel and no-show for holders of `manageBookings`
 * (`manageOwnBookings`: the ones they host; the server decides which).
 */
export function Bookings() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const canManage = Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const now = useNow();

  const [filter, setFilter] = useState<BookingFilter>(defaultBookingFilter);
  const [search, setSearch] = useState('');
  const [range, setRange] = useState({from: '', to: ''});
  const [rangeError, setRangeError] = useState<string | null>(null);
  const list = useInfiniteQuery({...bookingsQuery(filter), enabled: filter.when !== 'range' || Boolean(filter.from && filter.to)});
  const rows = list.data?.pages.flatMap(page => page.items);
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

  const askCancel = (b: BookingAdminRow) =>
    void confirm({
      title: `Cancel ${b.invitee.name}'s booking?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. The time opens up for others, and the guest is told if cancellation emails are on.`,
      confirmLabel: 'Cancel booking',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`Cancelled ${b.invitee.name}'s booking.`));

  const askNoShow = (b: BookingAdminRow) =>
    void confirm({
      title: `Mark ${b.invitee.name} as a no-show?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. The guest is told if no-show emails are on.`,
      confirmLabel: 'Mark as no-show',
      pendingLabel: 'Saving…',
      action: () => noShow.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`Marked ${b.invitee.name} as a no-show.`));

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setFilter(current => ({...current, search: search.trim()}));
  };
  const applyRange = (event: FormEvent) => {
    event.preventDefault();
    if (!DATE_RE.test(range.from) || !DATE_RE.test(range.to)) return setRangeError('Choose both dates.');
    if (range.from > range.to) return setRangeError('The first date must be on or before the last.');
    // The server's limit: a range of at most a year (366 days after the start).
    if ((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 > 366) return setRangeError('Choose an end date within a year after the start.');
    setRangeError(null);
    setFilter(current => ({...current, when: 'range', from: range.from, to: range.to}));
  };

  // Group the loaded rows by the admin's local day, in order.
  const days: {key: string; label: string; today: boolean; rows: BookingAdminRow[]}[] = [];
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

  const filtered = Boolean(filter.search || filter.type || filter.status || filter.when !== 'upcoming');
  const rowError = cancel.error ?? noShow.error;

  const actionsFor = (b: BookingAdminRow) => {
    if (busyKey === b.id) return <IconButton icon="more" label={`Working on ${b.invitee.name}'s booking`} size="sm" pending />;
    if (!canManage) return <IconButton icon="eye" size="sm" label={`View ${b.invitee.name}'s booking`} onClick={() => setViewing(b.id)} />;
    const started = new Date(b.startsAt).getTime() <= now;
    const active = b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT';
    const items: MenuItem[] = [
      {label: 'View details', icon: 'eye', onSelect: () => setViewing(b.id)},
      {label: 'Mark no-show', icon: 'user-x', onSelect: () => askNoShow(b), disabled: b.status !== 'CONFIRMED' || !started},
      'separator',
      {label: 'Cancel booking', icon: 'x', danger: true, onSelect: () => askCancel(b), disabled: !active || new Date(b.endsAt).getTime() <= now},
    ];
    return <Menu label={`Actions for ${b.invitee.name}'s booking`} disabled={busyKey !== null} items={items} />;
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
          <li key={i} className="agenda-row">
            <Skeleton width="half" />
            <Skeleton />
            <Skeleton />
            <Skeleton width="half" />
            <Skeleton width="half" />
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
          <Button
            variant="secondary"
            onClick={() => {
              setSearch('');
              setRange({from: '', to: ''});
              setFilter(defaultBookingFilter());
            }}>
            Show all upcoming
          </Button>
        }>
        Try another name, date range or status.
      </EmptyState>
    ) : (
      <EmptyState icon="calendar-check" title="No upcoming bookings">
        Bookings show here, by day, as people book your appointments.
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
              return (
                <li key={b.id} className="agenda-row" data-status={BOOKING_STATUS[b.status]?.data} aria-busy={busyKey === b.id || undefined}>
                  <div className="agenda-when">
                    <time className="agenda-time" dateTime={b.startsAt}>
                      {formatTimeRange(b.startsAt, b.endsAt)}
                    </time>
                    {chip && <span className={`when-chip${chip.now ? ' is-now' : ''}`}>{chip.label}</span>}
                  </div>
                  <div className="agenda-guest">
                    <Person name={b.invitee.name} detail={b.invitee.email ?? (b.invitee.kind === 'guest' ? 'Guest' : 'Account')} />
                  </div>
                  <div className={`agenda-appt ${tagClass(b.appointment)}`}>
                    <i className="type-dot" aria-hidden="true" />
                    <span className="agenda-appt-title">{b.appointment.title}</span>
                  </div>
                  <div className="agenda-status">
                    <BookingStatusBadge status={b.status} />
                  </div>
                  <div className={`agenda-paid${b.priceKey ? '' : ' is-free'}`}>{b.priceKey ? priceName(b.priceKey) : 'Free'}</div>
                  <div className="agenda-actions">{actionsFor(b)}</div>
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

      <div className="toolbar">
        <div className="toolbar-group">
          <SegmentedControl
            label="When"
            value={filter.when}
            onChange={value =>
              value === 'range'
                ? setFilter(current => ({...current, when: 'range', from: range.from, to: range.to}))
                : setFilter(current => ({...current, when: value, from: '', to: ''}))
            }
            options={WHEN_OPTIONS}
          />
        </div>
        <form className="toolbar-group" role="search" onSubmit={onSearch} noValidate>
          <SearchInput label={abilities?.seeBookingEmails ? 'Search bookings by guest name or email' : 'Search bookings by guest name'} placeholder={abilities?.seeBookingEmails ? 'Name or email' : 'Search by name'} value={search} maxLength={80} onChange={event => setSearch(event.target.value)} />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      </div>

      <div className="toolbar">
        <div className="toolbar-group">
          <Select
            aria-label="Appointment type"
            value={filter.type}
            onChange={event => setFilter(current => ({...current, type: event.target.value as BookingFilter['type']}))}
            options={[
              {value: '', label: 'All types'},
              {value: 'STANDARD', label: 'Standard'},
              {value: 'MAGIC_SLOT', label: 'Magic Slot'},
            ]}
          />
          <Select
            aria-label="Status"
            value={filter.status}
            onChange={event => setFilter(current => ({...current, status: event.target.value as BookingStatus | ''}))}
            options={[{value: '', label: 'All statuses'}, ...BOOKING_STATUSES.map(s => ({value: s, label: BOOKING_STATUS[s].label}))]}
          />
        </div>
        {filter.when === 'range' && (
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
      </div>

      {rowError && <ErrorNote error={rowError} />}

      <Card flush>{body}</Card>
      <LoadMore query={list} />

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
