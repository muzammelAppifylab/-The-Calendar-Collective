import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, type ReactNode, useEffect, useRef, useState} from 'react';

import {type AppointmentAdmin, type AppointmentSummary, isRotating} from '../../lib/booking';
import {EXTRAS} from '../../lib/extras';
import {allPrices, isPriced} from '../../lib/prices';
import {LENGTH_RANGES, PLACE_FILTERS} from '../../lib/service-filters';
import {type AppointmentFilter, bookingApi} from '../booking-api';
import {ASSIGNMENT_LABELS, bookingUrl, copyText, formatDuration, formatMoney, LOCATION_ICONS, LOCATION_LABELS, TypeTile} from '../booking-shared';
import {appointmentQuery, appointmentsQuery, extrasQuery, pricesQuery} from '../queries';
import {filterOfSearch, readServiceSearch, type ServiceSearch} from '../service-list-filters';
import {useMe} from '../shared';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  Icon,
  type IconName,
  IconButton,
  LoadMore,
  Menu,
  type MenuItem,
  PageHeader,
  ReadOnlyBadge,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  Switch,
  Tabs,
  useConfirm,
  useToast,
} from '../ui';
import {AppointmentDrawer} from './appointment-form';
import {ServicesBar, ServicesLeft, useServiceAction} from './bulk-services';
import {useBulk} from './bulk-bookings';
import {HostLimitsDrawer} from './host-limits';
import {MatchHostsDrawer} from './match-hosts';
import {EmailTimesDrawer} from './email-times';
import {EmbedDrawer} from './embeds';
import {Events} from './events';
import {OneOffLinksDrawer} from './one-off-links';
import {OneOffMeetingDrawer} from './one-off-meeting';
import {PollsDrawer} from './polls';
import {WaitingListDrawer} from './waiting-list';
import {RoutingForms} from './routing';
import {Templates} from './templates';
import {myGroupsQuery, useHostChoices} from '../team-api';

type Row = AppointmentSummary;

const LENGTH_OPTIONS = [{value: '', label: 'Any length'}, ...Object.entries(LENGTH_RANGES).map(([value, {label}]) => ({value, label}))];
const PLACE_OPTIONS = [{value: '', label: 'Any place'}, ...Object.entries(PLACE_FILTERS).map(([value, {label}]) => ({value, label}))];

/** One meta item: icon + words (never an icon alone). */
function Chip({icon, children}: {icon: IconName; children: ReactNode}) {
  return (
    <li className="appt-chip">
      <Icon name={icon} size={14} />
      {children}
    </li>
  );
}

/**
 * `/dashboard/appointments`: the bookable types (holders of `manageAppointments`,
 * or `manageOwnAppointments` for the ones they host), laid out like Zapier's Zaps
 * list: a big title with the primary action, ONE toolbar row (status segments and
 * type on the left, search on the right), then a plain list with column heads:
 * Name (colour tile, title, meta), Booking page (path + copy), Status (the Live
 * switch) and the row's open / ⋯ actions. Create and edit in the wizard drawer;
 * `?new=1` (the sidebar's "+ Create" menu) opens the create drawer once. A viewer with only `seeSetup`
 * (the store demo) sees every appointment read-only: no create, edit, live switch or delete. Who only has bookings gets the
 * Events tab alone: who comes, and the door.
 */
export function Appointments() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const readOnly = Boolean(abilities && !abilities.manageAppointments && !abilities.manageOwnAppointments);
  const eventsOnly = readOnly && !abilities?.seeSetup;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const params = useSearch({from: '/appointments'});
  const confirm = useConfirm();
  const toast = useToast();

  // Templates: whoever manages every service, and a team's admins. Everyone else sees the list alone, as before.
  const mine = useQuery({...myGroupsQuery, enabled: Boolean(abilities?.manageOwnAppointments && !abilities.manageAppointments)});
  const seesTemplates = Boolean(abilities?.manageAppointments || abilities?.seeSetup || mine.data?.items.length);
  /** Forms send to any service: only for whoever manages them all. */
  const seesForms = Boolean(abilities?.manageAppointments || abilities?.seeSetup);
  // In the address, so a refresh or a link stays on the tab.
  const view = params.tab === 'templates' && seesTemplates ? 'templates' : params.tab === 'forms' && seesForms ? 'forms' : 'services';
  // The bigger tools show once the owner turned them on. A link to one opens it all the same (a ticket's code at the door).
  const extras = useQuery(extrasQuery).data?.on ?? [];

  // The filters live in the address too. `kept`: the ones to come back to from another tab.
  const filter = filterOfSearch(params);
  const [kept, setKept] = useState<ServiceSearch>({});
  const setFilter = (next: Partial<AppointmentFilter>) => void navigate({to: '/appointments', search: readServiceSearch({...filter, ...next}), replace: true});
  const [search, setSearch] = useState(filter.search);
  const [appliedSearch, setAppliedSearch] = useState(filter.search);
  if (appliedSearch !== filter.search) {
    // The address changed under us (Clear filters, the back button): the box follows it.
    setAppliedSearch(filter.search);
    setSearch(filter.search);
  }
  // Hosts to choose from: everybody, or the people of the viewer's teams. Whoever sees only their own has none.
  const hosts = useHostChoices(Boolean((abilities?.manageAppointments || abilities?.seeSetup) && abilities.manageUsers), !eventsOnly);
  const hostOptions = (hosts.data?.users ?? []).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
  // A link may name a host who has left since: shown, so it can be changed.
  if (filter.hostId && !hostOptions.some(o => o.value === filter.hostId)) hostOptions.push({value: filter.hostId, label: `User ${filter.hostId}`});
  const list = useInfiniteQuery({...appointmentsQuery(filter), enabled: !eventsOnly});
  const rows = list.data?.pages.flatMap(page => page.items);
  const prices = useQuery({...pricesQuery, enabled: Boolean(rows?.some(isPriced))});

  // The drawer: 'new', or the id being edited (its full record loads on open).
  const [drawer, setDrawer] = useState<'new' | number | null>(null);
  const [limitsOpen, setLimitsOpen] = useState(false);
  // The appointment whose single-use links are open (its ⋯ menu).
  const [linksFor, setLinksFor] = useState<Row | null>(null);
  const [embedFor, setEmbedFor] = useState<Row | null>(null);
  const [timesFor, setTimesFor] = useState<Row | null>(null);
  const [matchFor, setMatchFor] = useState<Row | null>(null);
  const [oneOffOpen, setOneOffOpen] = useState(false);
  const [pollsOpen, setPollsOpen] = useState(false);
  const onEvents = eventsOnly || params.tab === 'events';
  const [newEvent, setNewEvent] = useState(false);
  const editingId = typeof drawer === 'number' ? drawer : null;
  const editing = useQuery({...appointmentQuery(editingId ?? 0), enabled: editingId !== null});
  // Always read again: the form fills once, and saving an older copy would undo what another drawer or screen changed.
  const openService = (id: number) => {
    queryClient.removeQueries({queryKey: appointmentQuery(id).queryKey});
    setDrawer(id);
  };

  // "+ Create" → New appointment: everyone who reaches this screen may create (the
  // button below is always shown). Open the drawer, then drop the param so a reload
  // or Back does not open it again.
  useEffect(() => {
    if (params.new !== 1 && !params.edit && !params.limits) return;
    if (params.edit) openService(params.edit);
    else if (params.limits) setLimitsOpen(true);
    else if (!readOnly) setDrawer('new');
    void navigate({to: '/appointments', search: readServiceSearch({...params}), replace: true});
  }, [params.new, params.edit, params.limits, navigate, readOnly]);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['appointments']});
  const setStatus = useMutation({
    mutationFn: ({id, status}: {id: number; status: 'LIVE' | 'DRAFT'; title: string}) => bookingApi.updateAppointment(id, {status}),
    onSuccess: (_data, {status, title}) => {
      toast.success(status === 'LIVE' ? `“${title}” is live.` : `“${title}” is a draft now: nobody can book it.`);
      return refresh();
    },
  });
  const setPaused = useMutation({
    mutationFn: ({id, paused}: {id: number; paused: boolean; title: string}) => bookingApi.updateAppointment(id, {paused}),
    onSuccess: (_data, {paused, title}) => {
      toast.success(paused ? `Bookings of “${title}” are paused.` : `“${title}” takes bookings again.`);
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => bookingApi.deleteAppointment(id),
    onSuccess: refresh,
  });
  // One key a copy: kept until it is made, so a second try after a lost answer never makes two.
  const copyKey = useRef<{id: number; key: string} | null>(null);
  const duplicate = useMutation({
    mutationFn: (a: Row) => {
      if (copyKey.current?.id !== a.id) copyKey.current = {id: a.id, key: crypto.randomUUID()};
      return bookingApi.duplicateAppointment(a.id, copyKey.current.key);
    },
    onSuccess: made => {
      copyKey.current = null;
      toast.success(`“${made.title}” is ready, as a draft.${made.emailsLeftOut ? ' Some of its automations were left out: only somebody with more rights can add those.' : ''}`);
      openService(made.id);
      return refresh();
    },
  });
  const [waitingFor, setWaitingFor] = useState<Row | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const bulk = useBulk(rows);
  const act = useServiceAction();

  const busyKey = (setStatus.isPending && setStatus.variables?.id) || (setPaused.isPending && setPaused.variables?.id) || (remove.isPending && remove.variables) || (duplicate.isPending && duplicate.variables.id) || null;

  const copyLink = async (a: Row) => {
    const ok = await copyText(bookingUrl(a.slug));
    if (ok) {
      setCopiedId(a.id);
      toast.success('Booking link copied.');
    } else toast.danger('Copy did not work. Open the booking page and copy its address.');
  };

  const askDelete = (a: Row) =>
    void confirm({
      title: `Delete “${a.title}”?`,
      body:
        a.status === 'LIVE'
          ? 'Its booking page stops working at once. An appointment with bookings cannot be deleted: set it to Draft to hide it and keep its history.'
          : 'It is removed for good. An appointment with bookings cannot be deleted: keep it as a draft instead.',
      confirmLabel: 'Delete appointment',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(a.id),
    }).then(ok => ok && toast.success(`Deleted “${a.title}”.`));

  const askDuplicate = (a: Row) => {
    setStatus.reset();
    duplicate.mutate(a);
  };

  /** Live → Draft closes a public page: confirm first. Draft → Live applies at once. */
  const toggleLive = (a: Row, live: boolean) => {
    setStatus.reset();
    duplicate.reset();
    if (live) return setStatus.mutate({id: a.id, status: 'LIVE', title: a.title});
    void confirm({
      title: `Set “${a.title}” to Draft?`,
      body: 'Its booking page closes and nobody can book it. Bookings already made stay as they are.',
      confirmLabel: 'Set to Draft',
      pendingLabel: 'Saving…',
      tone: 'primary',
      action: () => setStatus.mutateAsync({id: a.id, status: 'DRAFT', title: a.title}),
    });
  };

  /** Pausing closes the calendar of a public page: asked first. Resuming applies at once. */
  const togglePaused = (a: Row) => {
    setPaused.reset();
    if (a.paused) return setPaused.mutate({id: a.id, paused: false, title: a.title});
    void confirm({
      title: `Pause bookings of “${a.title}”?`,
      body: 'Its page stays up and says you are not taking bookings right now. Bookings already made stay, and you can still book for a client. To add your own words, edit the appointment.',
      confirmLabel: 'Pause bookings',
      pendingLabel: 'Pausing…',
      tone: 'primary',
      action: () => setPaused.mutateAsync({id: a.id, paused: true, title: a.title}),
    });
  };

  const priceChip = (a: Row) => {
    if (!isPriced(a)) return <Chip icon="credit-card">Free</Chip>;
    const keys = allPrices(a, a.durationOptions);
    const price = prices.data?.prices.filter(p => keys.includes(p.key)).sort((x, y) => x.amountCents - y.amountCents)[0];
    const amount = price ? formatMoney(price.amountCents, price.currency) : 'Paid';
    return <Chip icon="credit-card">{keys.length > 1 ? `From ${amount}` : amount}</Chip>;
  };

  const row = (a: Row) => {
    const busy = busyKey === a.id;
    const otherBusy = busyKey !== null && !busy;
    const live = a.status === 'LIVE';
    const items: MenuItem[] = [
      readOnly
        ? {label: 'View', icon: 'eye', onSelect: () => openService(a.id)}
        : {label: 'Edit', icon: 'pencil', onSelect: () => openService(a.id)},
      // Made for one meeting: there is nothing to use again.
      ...(readOnly || a.oneOff ? [] : [{label: 'Duplicate', icon: 'copy', onSelect: () => askDuplicate(a)} as MenuItem]),
      {label: 'Link for one client', icon: 'link', onSelect: () => setLinksFor(a)},
      // A one-off meeting's times open only through its link: they are copied where the link is made.
      ...(live && !a.oneOff ? [{label: 'Copy times for an email', icon: 'mail', onSelect: () => setTimesFor(a)} as MenuItem] : []),
      ...(a.waitMin > 0 ? [{label: 'Waiting list', icon: 'clock', onSelect: () => setWaitingFor(a)} as MenuItem] : []),
      ...(isRotating(a.assignment) ? [{label: 'Match clients to hosts', icon: 'users', onSelect: () => setMatchFor(a)} as MenuItem] : []),
      ...(live && !a.oneOff ? [{label: 'Embed code', icon: 'code', onSelect: () => setEmbedFor(a)} as MenuItem] : []),
      ...(!readOnly && (live || a.paused) ? [{label: a.paused ? 'Resume bookings' : 'Pause bookings', icon: a.paused ? 'calendar-check' : 'ban', onSelect: () => togglePaused(a)} as MenuItem] : []),
      ...(readOnly ? [] : (['separator', {label: 'Delete', icon: 'trash', danger: true, onSelect: () => askDelete(a)}] satisfies MenuItem[])),
    ];
    return (
      <li key={a.id} className="appt-row" aria-busy={busy || undefined}>
        <div className="appt-name">
          {bulk.on && <input type="checkbox" className="bk-pick" checked={bulk.has(a.id)} disabled={bulk.full && !bulk.has(a.id)} onChange={() => bulk.toggle(a.id)} aria-label={`Choose “${a.title}”`} />}
          <TypeTile appointment={a} />
          <div className="appt-main">
            <div className="appt-title-line">
              <button type="button" className="appt-title link-button" onClick={() => openService(a.id)} disabled={busyKey !== null}>
                {a.title}
              </button>
              {a.paused && (
                <Badge tone="warning" icon="ban">
                  Paused
                </Badge>
              )}
              {a.oneOff && (
                <Badge tone="neutral" icon="user">
                  One-off
                </Badge>
              )}
              {a.visibility === 'UNLISTED' && !a.oneOff && (
                <Badge tone="neutral" icon="link">
                  Unlisted
                </Badge>
              )}
            </div>
            <ul className="appt-chips" aria-label="Details">
              <Chip icon="clock">{a.durationOptions.length > 1 ? a.durationOptions.map(formatDuration).join(' · ') : formatDuration(a.durationMin)}</Chip>
              {a.locationKinds.length === 1 ? (
                <Chip icon={LOCATION_ICONS[a.locationKinds[0]!]}>{LOCATION_LABELS[a.locationKinds[0]!]}</Chip>
              ) : (
                <Chip icon="map-pin">{`${a.locationKinds.length} locations`}</Chip>
              )}
              <Chip icon={a.capacity > 1 ? 'users' : 'user'}>{a.capacity > 1 ? `Group · ${a.capacity}` : '1:1'}</Chip>
              {priceChip(a)}
              {a.assignment !== 'SINGLE' && <Chip icon="users">{ASSIGNMENT_LABELS[a.assignment]}</Chip>}
              {a.host && <Chip icon="user">{a.assignment === 'SINGLE' ? a.host.name : `Owner: ${a.host.name}`}</Chip>}
              {a.visibility === 'PUBLIC' && <Chip icon="list">Place {a.position}</Chip>}
            </ul>
          </div>
        </div>

        <div className="appt-page">
          <span className="appt-col-label" aria-hidden="true">
            Booking page
          </span>
          <div className="appt-link">
            <Icon name="link" size={14} />
            <span className="appt-slug">/book/{a.slug}</span>
            <IconButton
              icon={copiedId === a.id ? 'check' : 'copy'}
              size="sm"
              variant="ghost"
              className="appt-copy"
              label={a.oneOff ? `“${a.title}” opens only with its link for one client: make one in the ⋯ menu` : live ? (copiedId === a.id ? `Copied the booking link of “${a.title}”` : `Copy the booking link of “${a.title}”`) : 'Go live first: a draft has no public link'}
              disabled={busyKey !== null || !live || a.oneOff}
              onClick={() => void copyLink(a)}
            />
          </div>
        </div>

        <div className="appt-status">
          <span className="appt-col-label" aria-hidden="true">
            Status
          </span>
          <div className="appt-live">
            <Switch
              label={
                <>
                  <span aria-hidden="true">{live ? 'Live' : 'Draft'}</span>
                  <span className="visually-hidden">Live: “{a.title}”</span>
                </>
              }
              checked={live}
              pending={busy && setStatus.isPending}
              disabled={readOnly || otherBusy || (busy && !setStatus.isPending)}
              onChange={on => toggleLive(a, on)}
            />
          </div>
        </div>

        <div className="appt-actions">
          <IconButton
            icon="external"
            size="sm"
            variant="ghost"
            label={a.oneOff ? `“${a.title}” opens only with its link for one client` : live ? `Open the booking page of “${a.title}” in a new tab` : 'Go live first: a draft has no booking page'}
            disabled={busyKey !== null || !live || a.oneOff}
            onClick={() => void window.open(bookingUrl(a.slug), '_blank', 'noopener,noreferrer')}
          />
          {busy && remove.isPending ? (
            <IconButton icon="more" label={`Deleting “${a.title}”`} size="sm" pending />
          ) : busy && duplicate.isPending ? (
            <IconButton icon="more" label={`Duplicating “${a.title}”`} size="sm" pending />
          ) : (
            <Menu label={`More actions for “${a.title}”`} disabled={busyKey !== null} items={items} />
          )}
        </div>
      </li>
    );
  };

  const filtered = Object.values(filter).some(Boolean);
  const clearFilters = () => {
    setSearch('');
    void navigate({to: '/appointments', search: {}, replace: true});
  };
  const rowError = setStatus.error ?? setPaused.error ?? duplicate.error;
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setFilter({search: search.trim()});
  };

  const head = (
    <div className="appt-head" aria-hidden="true">
      <span>Name</span>
      <span>Booking page</span>
      <span>Status</span>
      <span className="visually-hidden">Actions</span>
    </div>
  );

  const body = list.error && !rows?.length ? (
    <div className="card-body">
      <ErrorNote error={list.error} />
    </div>
  ) : list.isPending ? (
    <>
      {head}
      <ul className="appt-list" aria-hidden="true">
        {Array.from({length: 4}, (_, i) => (
          <li key={i} className="appt-row is-skeleton">
            <div className="appt-name">
              <span className="type-tile" />
              <div className="appt-main">
                <Skeleton width="third" />
                <Skeleton width="half" />
              </div>
            </div>
            <span className="appt-skeleton-actions" />
          </li>
        ))}
        <li className="visually-hidden" role="status">
          Loading…
        </li>
      </ul>
    </>
  ) : !rows?.length ? (
    filtered ? (
      <EmptyState
        icon="search"
        title="No appointments match"
        action={
          <Button variant="secondary" onClick={clearFilters}>
            Clear filters
          </Button>
        }>
        Nothing fits all the filters you chose. Change one, or clear them.
      </EmptyState>
    ) : (
      <EmptyState
        icon="calendar"
        title="No appointments yet"
        action={
          readOnly ? undefined : (
            <Button icon="plus" onClick={() => setDrawer('new')}>
              New appointment
            </Button>
          )
        }>
        Create one, set your hours, and share its booking link.
      </EmptyState>
    )
  ) : (
    <>
      {head}
      <ul className="appt-list" aria-label="Appointments">
        {rows.map(row)}
      </ul>
    </>
  );

  const services = (
    <>
      <div className="toolbar appt-toolbar">
        <div className="toolbar-group appt-filters">
          <SegmentedControl
            label="Status"
            value={filter.status}
            onChange={status => setFilter({status})}
            options={[
              {value: '', label: 'All'},
              {value: 'LIVE', label: 'Live'},
              {value: 'DRAFT', label: 'Draft'},
            ]}
          />
          <Select
            aria-label="Type"
            value={filter.type}
            onChange={event => setFilter({type: event.target.value as AppointmentFilter['type']})}
            options={[
              {value: '', label: 'Services'},
              {value: 'ONE_OFF', label: 'One-off meetings'},
            ]}
          />
          {hosts.canPick && (hostOptions.length > 1 || filter.hostId) && (
            <Select aria-label="Host" value={filter.hostId} onChange={event => setFilter({hostId: event.target.value})} options={[{value: '', label: 'Any host'}, ...hostOptions]} />
          )}
          <Select aria-label="Length" value={filter.length} onChange={event => setFilter({length: event.target.value as AppointmentFilter['length']})} options={LENGTH_OPTIONS} />
          <Select aria-label="Place" value={filter.place} onChange={event => setFilter({place: event.target.value as AppointmentFilter['place']})} options={PLACE_OPTIONS} />
          {filtered && (
            <button type="button" className="link-button" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        {!readOnly && !bulk.on && Boolean(rows?.length) && (
          <Button variant="ghost" onClick={bulk.start}>
            Select
          </Button>
        )}
        <form className="toolbar-group appt-search" role="search" onSubmit={onSearch} noValidate>
          <SearchInput label="Search appointments by title" placeholder="Search by title" value={search} maxLength={80} onChange={event => setSearch(event.target.value)} />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      </div>

      {rowError && <ErrorNote error={rowError} />}

      {bulk.on && <ServicesBar bulk={bulk} act={act} />}
      <ServicesLeft left={act.left} />
      <Card flush>{body}</Card>
      <div className="appt-foot">
        {rows && rows.length > 0 && (
          <p className="appt-count num">
            {rows.length}
            {list.hasNextPage ? '+' : ''} {rows.length === 1 && !list.hasNextPage ? 'appointment' : 'appointments'}
          </p>
        )}
        <LoadMore query={list} />
      </div>
    </>
  );

  return (
    <div className="app-page screen-appointments">
      <PageHeader
        title={eventsOnly ? 'Events' : 'Appointments'}
        description={eventsOnly ? 'Who comes to each event, and letting them in.' : 'What people can book: each one has its own booking page, hours and questions.'}
        actions={
          onEvents ? (
            eventsOnly ? undefined : readOnly ? (
              <ReadOnlyBadge />
            ) : (
              <Button icon="plus" onClick={() => setNewEvent(true)}>
                New event
              </Button>
            )
          ) : (
            <>
              {readOnly && <ReadOnlyBadge />}
              <Menu
                label="More"
                items={[
                  ...(readOnly ? [] : [{label: 'One-off meeting', icon: 'link', onSelect: () => setOneOffOpen(true)} as MenuItem]),
                  {label: 'Meeting limits', icon: 'clock', onSelect: () => setLimitsOpen(true)},
                  ...(abilities?.manageBookingSettings && extras.length < EXTRAS.length
                    ? ['separator', {label: 'More tools: events, teams…', icon: 'plus', onSelect: () => void navigate({to: '/booking-settings', hash: 'more-tools'})}] as MenuItem[]
                    : []),
                ]}
              />
              {view === 'services' && extras.includes('polls') && (
                <Button variant="secondary" icon="calendar-check" onClick={() => setPollsOpen(true)}>
                  Meeting polls
                </Button>
              )}
              {!readOnly && view === 'services' && (
                <Button icon="plus" onClick={() => setDrawer('new')}>
                  New appointment
                </Button>
              )}
            </>
          )
        }
      />
      <Tabs
        label="What to see"
        value={onEvents ? 'events' : view}
        onChange={tab => {
          if (!onEvents && view === 'services') setKept(readServiceSearch({...params}));
          void navigate({to: '/appointments', search: tab === 'services' ? kept : {tab}});
        }}
        items={[
          ...(eventsOnly ? [] : [{value: 'services', label: 'Services'} as const]),
          ...(onEvents || extras.includes('events') ? [{value: 'events', label: 'Events'} as const] : []),
          ...(!eventsOnly && seesTemplates && (view === 'templates' || extras.includes('templates')) ? [{value: 'templates', label: 'Templates'} as const] : []),
          ...(!eventsOnly && seesForms && (view === 'forms' || extras.includes('routing')) ? [{value: 'forms', label: 'Forms'} as const] : []),
        ]}>
        {onEvents ? (
          <Events
            readOnly={readOnly}
            eventId={params.event ?? null}
            code={params.code ?? ''}
            creating={newEvent}
            onCreating={setNewEvent}
            onOpen={event => void navigate({to: '/appointments', search: {tab: 'events', ...(event ? {event} : {})}})}
          />
        ) : view === 'templates' ? (
          <Templates readOnly={readOnly} teams={mine.data?.items ?? []} />
        ) : view === 'forms' ? (
          <RoutingForms readOnly={readOnly} />
        ) : (
          services
        )}
      </Tabs>

      <AppointmentDrawer
        open={drawer !== null}
        mode={drawer === 'new' ? 'new' : 'edit'}
        readOnly={readOnly}
        editing={editingId !== null ? ((editing.data?.appointment as AppointmentAdmin | undefined) ?? null) : null}
        loading={editingId !== null && editing.isPending}
        loadError={editingId !== null ? editing.error : null}
        onClose={() => setDrawer(null)}
        onSaved={() => setDrawer(null)}
      />
      <HostLimitsDrawer open={limitsOpen} onClose={() => setLimitsOpen(false)} readOnly={readOnly} />
      <OneOffLinksDrawer appointment={linksFor} onClose={() => setLinksFor(null)} readOnly={readOnly} />
      <MatchHostsDrawer service={matchFor} onClose={() => setMatchFor(null)} readOnly={readOnly} />
      <EmbedDrawer service={embedFor} onClose={() => setEmbedFor(null)} />
      <EmailTimesDrawer service={timesFor} onClose={() => setTimesFor(null)} />
      <WaitingListDrawer service={waitingFor} readOnly={readOnly} onClose={() => setWaitingFor(null)} />
      <PollsDrawer open={pollsOpen} readOnly={readOnly} onClose={() => setPollsOpen(false)} />
      {!readOnly && <OneOffMeetingDrawer open={oneOffOpen} onClose={() => setOneOffOpen(false)} />}
    </div>
  );
}
