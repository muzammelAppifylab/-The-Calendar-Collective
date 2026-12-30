import {keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactNode, useEffect, useRef, useState} from 'react';

import {type AppointmentAdmin, type AppointmentSummary, isRotating, type NotCopied} from '../../lib/booking';
import {EXTRAS} from '../../lib/extras';
import {allPrices, isPriced} from '../../lib/prices';
import {LENGTH_RANGES, PLACE_FILTERS} from '../../lib/service-filters';
import {type AppointmentFilter, bookingApi} from '../booking-api';
import {ASSIGNMENT_LABELS, bookingUrl, copyText, formatDuration, formatMoney, LOCATION_ICONS, LOCATION_LABELS, TypeTile} from '../booking-shared';
import {appointmentQuery, appointmentsQuery, extrasQuery, pricesQuery, serviceHostsQuery, waitingServicesQuery} from '../queries';
import {filterOfSearch, readServiceSearch, type ServiceSearch} from '../service-list-filters';
import {useMe} from '../shared';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNote,
  FilterSelect,
  Icon,
  type IconName,
  IconButton,
  LoadMore,
  Menu,
  type MenuItem,
  Notice,
  PageHeader,
  ReadOnlyBadge,
  SearchBox,
  Skeleton,
  Switch,
  Tabs,
  Toolbar,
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
import {PauseDialog, pausedWords} from './pause-dialog';
import {PollsDrawer} from './polls';
import {WaitingListDrawer} from './waiting-list';
import {RoutingForms} from './routing';
import {Templates} from './templates';
import {myGroupsQuery} from '../team-api';

type Row = AppointmentSummary;

const LENGTH_OPTIONS = [{value: '', label: 'Any'}, ...Object.entries(LENGTH_RANGES).map(([value, {label}]) => ({value, label}))];
const PLACE_OPTIONS = [{value: '', label: 'Any'}, ...Object.entries(PLACE_FILTERS).map(([value, {label}]) => ({value, label}))];

/** What a copy doesn't have, in the owner's words, and where to add it. */
const NOT_COPIED: Record<NotCopied, string> = {
  picture: 'The picture. Add one below.',
  coupons: 'Its coupons. They work for the original only.',
  packages: 'Its place in packages. Add the copy to a package yourself; one somebody already bought can’t change.',
  emails: 'Automations for chosen appointments only. The original is one of those, the copy is not: add it in Emails.',
  calendars: 'Calendars the original ignores. They block times of the copy until you change that under Calendars in Availability.',
  limits: 'Meeting limits it shares with other appointments. Add the copy under Meeting limits, in the ⋯ menu at the top.',
};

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
 * list: a big title with the primary action, ONE toolbar row (search, status, host;
 * the rarer filters behind "More filters"), then a plain list with column heads:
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
  /** The rarer filters, folded away; open from the start when the address uses one. */
  const folded = [filter.type, filter.length, filter.place].filter(Boolean).length;
  const [moreFilters, setMoreFilters] = useState(folded > 0);
  // Hosts to choose from: whoever has a service in the viewer's list, somebody who left too. Whoever sees only their own finds themselves alone.
  const hosts = useQuery({...serviceHostsQuery, enabled: !eventsOnly});
  const hostOptions = (hosts.data?.items ?? []).map(u => ({value: String(u.id), label: `${u.name || `User ${u.id}`}${u.active ? '' : ' (suspended)'}`}));
  const manyHosts = hostOptions.length > 1;
  // A link may name a host with no service now: shown, so it can be changed.
  if (filter.hostId && !hostOptions.some(o => o.value === filter.hostId)) hostOptions.push({value: filter.hostId, label: `User ${filter.hostId}`});
  // The rows stay while the next ones load, so the list doesn't flash at every letter typed.
  const list = useInfiniteQuery({...appointmentsQuery(filter), enabled: !eventsOnly, placeholderData: keepPreviousData});
  const rows = list.data?.pages.flatMap(page => page.items);
  const prices = useQuery({...pricesQuery, enabled: Boolean(rows?.some(isPriced))});

  // The drawer: 'new', or the id being edited (its full record loads on open).
  const [drawer, setDrawer] = useState<'new' | number | null>(null);
  // A copy just made: what it doesn't have, said in its drawer until that closes.
  const [copied, setCopied] = useState<{of: string; lines: string[]} | null>(null);
  const closeDrawer = () => {
    setDrawer(null);
    setCopied(null);
  };
  const [limitsOpen, setLimitsOpen] = useState(false);
  // The appointment whose single-use links are open (its ⋯ menu).
  const [linksFor, setLinksFor] = useState<Row | null>(null);
  const [embedFor, setEmbedFor] = useState<Row | null>(null);
  const [timesFor, setTimesFor] = useState<Row | null>(null);
  const [matchFor, setMatchFor] = useState<Row | null>(null);
  const [oneOffOpen, setOneOffOpen] = useState(false);
  const [pollsOpen, setPollsOpen] = useState(false);
  // The poll an email links to: shown whether or not the tool is switched on.
  const [pollId, setPollId] = useState<number | null>(null);
  const onEvents = eventsOnly || params.tab === 'events';
  const [newEvent, setNewEvent] = useState(false);
  const [newTemplate, setNewTemplate] = useState(false);
  const [newForm, setNewForm] = useState(false);
  const editingId = typeof drawer === 'number' ? drawer : null;
  const editing = useQuery({...appointmentQuery(editingId ?? 0), enabled: editingId !== null});
  // Always read again: the form fills once, and saving an older copy would undo what another drawer or screen changed.
  const openService = (id: number) => {
    queryClient.removeQueries({queryKey: appointmentQuery(id).queryKey});
    setCopied(null);
    setDrawer(id);
  };

  // "+ Create" → New appointment: everyone who reaches this screen may create (the
  // button below is always shown). Open the drawer, then drop the param so a reload
  // or Back does not open it again.
  useEffect(() => {
    if (params.new !== 1 && !params.edit && !params.limits && !params.poll) return;
    if (params.edit) openService(params.edit);
    else if (params.limits) setLimitsOpen(true);
    else if (params.poll) {
      setPollId(params.poll);
      setPollsOpen(true);
    } else if (!readOnly) setDrawer('new');
    void navigate({to: '/appointments', search: readServiceSearch({...params}), replace: true});
  }, [params.new, params.edit, params.limits, params.poll, navigate, readOnly]);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['appointments']});
  const setStatus = useMutation({
    mutationFn: ({id, status}: {id: number; status: 'LIVE' | 'DRAFT'; title: string}) => bookingApi.updateAppointment(id, {status}),
    onSuccess: ({appointment}, {status, title}) => {
      toast.success(status === 'LIVE' ? `“${title}” is live.${appointment.paused ? ' Its bookings are still paused.' : ''}` : `“${title}” is a draft now: nobody can book it.`);
      return refresh();
    },
  });
  // Being paused, in its dialog.
  const [pauseFor, setPauseFor] = useState<Row | null>(null);
  const resume = useMutation({
    mutationFn: ({id}: {id: number; title: string}) => bookingApi.updateAppointment(id, {paused: false}),
    onSuccess: (_data, {title}) => {
      toast.success(`“${title}” takes bookings again.`);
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
    onSuccess: (made, a) => {
      copyKey.current = null;
      toast.success(`“${made.title}” is ready, as a draft.`);
      openService(made.id);
      const lines = [...made.notCopied.map(part => NOT_COPIED[part]), ...(made.emailsLeftOut ? ['Some of its automations: only somebody with more rights can add those.'] : [])];
      setCopied(lines.length ? {of: a.title, lines} : null);
      return refresh();
    },
  });
  const [waitingFor, setWaitingFor] = useState<Row | null>(null);
  // Who waits is part of the bookings: seen by whoever sees those.
  const seesWaiting = Boolean(abilities?.seeBookings || abilities?.seeOwnBookings);
  const waiting = useQuery({...waitingServicesQuery, enabled: seesWaiting && !eventsOnly});
  const waitingAt = (id: number) => waiting.data?.items.find(s => s.id === id)?.people ?? 0;
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const bulk = useBulk(rows);
  const act = useServiceAction(() => forgetErrors());

  const busyKey = (setStatus.isPending && setStatus.variables?.id) || (resume.isPending && resume.variables?.id) || (remove.isPending && remove.variables) || (duplicate.isPending && duplicate.variables.id) || null;

  const copyLink = async (a: Row) => {
    const ok = await copyText(bookingUrl(a.slug));
    if (ok) {
      setCopiedId(a.id);
      window.setTimeout(() => setCopiedId(now => (now === a.id ? null : now)), 2000);
      toast.success('Booking link copied.');
    } else toast.danger('Copy did not work. Open the booking page and copy its address.');
  };

  /** An action starts: what the last one said is over. */
  const forgetErrors = () => {
    setStatus.reset();
    resume.reset();
    duplicate.reset();
  };

  const askDelete = (a: Row) => {
    forgetErrors();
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
  };

  const askDuplicate = (a: Row) => {
    forgetErrors();
    duplicate.mutate(a);
  };

  /** Live → Draft closes a public page: confirm first. Draft → Live applies at once. */
  const toggleLive = (a: Row, live: boolean) => {
    forgetErrors();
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

  /** Pausing closes the calendar of a public page: asked first, with what clients read. Resuming applies at once. */
  const togglePaused = (a: Row) => {
    forgetErrors();
    if (a.paused) return resume.mutate({id: a.id, title: a.title});
    // Read again: the words it shows are the ones saved now.
    queryClient.removeQueries({queryKey: appointmentQuery(a.id).queryKey});
    setPauseFor(a);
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
    const running: MenuItem[] = [
      // Switched off, people may still be on it.
      ...(seesWaiting && (a.waitMin > 0 || waitingAt(a.id) > 0) ? [{label: 'Waiting list', icon: 'clock', onSelect: () => setWaitingFor(a)} as MenuItem] : []),
      ...(isRotating(a.assignment) ? [{label: 'Match clients to hosts', icon: 'users', onSelect: () => setMatchFor(a)} as MenuItem] : []),
      ...(!readOnly && (live || a.paused) ? [{label: a.paused ? 'Resume bookings' : 'Pause bookings', icon: a.paused ? 'calendar-check' : 'ban', onSelect: () => togglePaused(a)} as MenuItem] : []),
    ];
    const items: MenuItem[] = [
      readOnly
        ? {label: 'View', icon: 'eye', onSelect: () => openService(a.id)}
        : {label: 'Edit', icon: 'pencil', onSelect: () => openService(a.id)},
      // Made for one meeting: there is nothing to use again.
      ...(readOnly || a.oneOff ? [] : [{label: 'Duplicate', icon: 'copy', onSelect: () => askDuplicate(a)} as MenuItem]),
      'separator',
      {label: 'Link for one client', icon: 'link', onSelect: () => setLinksFor(a)},
      // A one-off meeting's times open only through its link: they are copied where the link is made.
      ...(live && !a.oneOff ? [{label: 'Copy times for an email', icon: 'mail', onSelect: () => setTimesFor(a)} as MenuItem] : []),
      ...(live && !a.oneOff ? [{label: 'Embed code', icon: 'code', onSelect: () => setEmbedFor(a)} as MenuItem] : []),
      ...(running.length ? ['separator' as const, ...running] : []),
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
                  {pausedWords(a.pausedUntil)}
                </Badge>
              )}
              {a.membersOnly && (
                <Badge tone="neutral" icon="users">
                  Members
                </Badge>
              )}
              {a.approval !== 'OFF' && (
                <Badge tone="neutral" icon="check">
                  {a.approval === 'ALWAYS' ? 'Approve first' : 'Approve some first'}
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
              {a.host && (manyHosts || a.host.id !== me.data?.viewer.id) && <Chip icon="user">{a.assignment === 'SINGLE' ? a.host.name : `Owner: ${a.host.name}`}</Chip>}
              {waitingAt(a.id) > 0 && (
                <Chip icon="clock">
                  <button type="button" className="link-button" onClick={() => setWaitingFor(a)}>
                    {waitingAt(a.id)} waiting<span className="visually-hidden"> for “{a.title}”: open the waiting list</span>
                  </button>
                </Chip>
              )}
            </ul>
          </div>
        </div>

        <div className="appt-page">
          <span className="appt-col-label" aria-hidden="true">
            Booking page
          </span>
          {a.oneOff ? (
            <span className="appt-own-link">Opens only with its own link</span>
          ) : (
            <div className="appt-link">
              <Icon name="link" size={14} />
              <span className="appt-slug" title={`/book/${a.slug}`}>
                /book/{a.slug}
              </span>
              <IconButton
                icon={copiedId === a.id ? 'check' : 'copy'}
                size="sm"
                variant="ghost"
                className="appt-copy"
                label={live ? (copiedId === a.id ? `Copied the booking link of “${a.title}”` : `Copy the booking link of “${a.title}”`) : 'Go live first: a draft has no public link'}
                disabled={busyKey !== null || !live}
                onClick={() => void copyLink(a)}
              />
            </div>
          )}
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
          {!a.oneOff && (
            <IconButton
              icon="external"
              size="sm"
              variant="ghost"
              label={live ? `Open the booking page of “${a.title}” in a new tab` : 'Go live first: a draft has no booking page'}
              disabled={busyKey !== null || !live}
              onClick={() => void window.open(bookingUrl(a.slug), '_blank', 'noopener,noreferrer')}
            />
          )}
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
  const noun = (n: number) => `${filter.type === 'ONE_OFF' ? 'One-off meeting' : 'Appointment'}${n === 1 ? '' : 's'}`;
  /** Only the kind is chosen, and there is none of it: nothing to clear, one to make. */
  const noOneOffs = filter.type === 'ONE_OFF' && Object.values(filter).filter(Boolean).length === 1;
  const clearFilters = () => void navigate({to: '/appointments', search: {}, replace: true});
  const rowError = setStatus.error ?? resume.error ?? duplicate.error;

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
    noOneOffs ? (
      <EmptyState
        icon="calendar"
        title="No one-off meetings yet"
        action={
          readOnly ? undefined : (
            <Button icon="plus" onClick={() => setOneOffOpen(true)}>
              One-off meeting
            </Button>
          )
        }>
        A meeting for one person, booked through a link of its own.
      </EmptyState>
    ) : filtered ? (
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
      <ul className="appt-list" aria-label={noun(2)} aria-busy={list.isPlaceholderData || undefined}>
        {rows.map(row)}
      </ul>
    </>
  );

  const services = (
    <>
      <Toolbar
        filtered={filtered}
        onClear={clearFilters}
        end={
          !readOnly && !bulk.on && Boolean(rows?.length) ? (
            <Button variant="ghost" onClick={bulk.start}>
              Select
            </Button>
          ) : undefined
        }>
        <SearchBox label="Search appointments by title" placeholder="Search by title" value={filter.search} onSearch={words => setFilter({search: words})} />
        <FilterSelect
          label="Status"
          value={filter.status}
          onChange={status => setFilter({status: status as AppointmentFilter['status']})}
          options={[
            {value: '', label: 'All'},
            {value: 'LIVE', label: 'Live'},
            {value: 'DRAFT', label: 'Draft'},
            {value: 'PAUSED', label: 'Paused'},
          ]}
        />
        {(manyHosts || filter.hostId) && <FilterSelect label="Host" value={filter.hostId} onChange={hostId => setFilter({hostId})} options={[{value: '', label: 'All'}, ...hostOptions]} />}
        <Button variant="ghost" iconEnd="chevron-down" className="more-filters" aria-expanded={moreFilters} onClick={() => setMoreFilters(open => !open)}>
          {!moreFilters && folded ? `More filters (${folded})` : 'More filters'}
        </Button>
        {moreFilters && (
          <div className="appt-folded">
            <FilterSelect
              label="Kind"
              value={filter.type}
              onChange={type => setFilter({type: type as AppointmentFilter['type']})}
              options={[
                {value: '', label: 'Appointments'},
                {value: 'ONE_OFF', label: 'One-off meetings'},
              ]}
            />
            <FilterSelect label="Length" value={filter.length} onChange={length => setFilter({length: length as AppointmentFilter['length']})} options={LENGTH_OPTIONS} />
            <FilterSelect label="Place" value={filter.place} onChange={place => setFilter({place: place as AppointmentFilter['place']})} options={PLACE_OPTIONS} />
          </div>
        )}
      </Toolbar>

      {rowError && <ErrorNote error={rowError} />}

      {bulk.on && <ServicesBar bulk={bulk} act={act} />}
      <ServicesLeft left={act.left} onDismiss={act.forget} />
      <Card flush>{body}</Card>
      <div className="appt-foot">
        {rows && rows.length > 0 && (
          <p className="appt-count num">
            {rows.length}
            {list.hasNextPage ? '+' : ''} {noun(list.hasNextPage ? 2 : rows.length).toLowerCase()}
          </p>
        )}
        <LoadMore query={list} />
      </div>
    </>
  );

  // One tab is no choice: then its screen shows alone.
  const tabs = [
    ...(eventsOnly ? [] : [{value: 'services', label: 'Appointments'} as const]),
    ...(onEvents || extras.includes('events') ? [{value: 'events', label: 'Events'} as const] : []),
    ...(!eventsOnly && seesTemplates && (view === 'templates' || extras.includes('templates')) ? [{value: 'templates', label: 'Templates'} as const] : []),
    ...(!eventsOnly && seesForms && (view === 'forms' || extras.includes('routing')) ? [{value: 'forms', label: 'Forms'} as const] : []),
  ];
  const panel = onEvents ? (
    <Events
      readOnly={readOnly}
      eventId={params.event ?? null}
      code={params.code ?? ''}
      creating={newEvent}
      onCreating={setNewEvent}
      onOpen={event => void navigate({to: '/appointments', search: {tab: 'events', ...(event ? {event} : {})}})}
    />
  ) : view === 'templates' ? (
    <Templates readOnly={readOnly} teams={mine.data?.items ?? []} creating={newTemplate} onCreating={setNewTemplate} />
  ) : view === 'forms' ? (
    <RoutingForms readOnly={readOnly} creating={newForm} onCreating={setNewForm} />
  ) : (
    services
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
              {view === 'services' && (
                <Menu
                  label="More"
                  items={[
                    ...(readOnly ? [] : [{label: 'One-off meeting', icon: 'link', onSelect: () => setOneOffOpen(true)} as MenuItem]),
                    {label: 'Meeting limits', icon: 'clock', onSelect: () => setLimitsOpen(true)},
                    ...(abilities?.manageBookingSettings && extras.length < EXTRAS.length
                      ? (['separator', {label: 'More tools', icon: 'plus', onSelect: () => void navigate({to: '/booking-settings', hash: 'more-tools'})}] as MenuItem[])
                      : []),
                  ]}
                />
              )}
              {view === 'services' && extras.includes('polls') && (
                <Button variant="secondary" icon="calendar-check" onClick={() => {
                    setPollId(null);
                    setPollsOpen(true);
                  }}>
                  Meeting polls
                </Button>
              )}
              {!readOnly && (
                <Button icon="plus" onClick={() => (view === 'templates' ? setNewTemplate(true) : view === 'forms' ? setNewForm(true) : setDrawer('new'))}>
                  {view === 'templates' ? 'New template' : view === 'forms' ? 'New form' : 'New appointment'}
                </Button>
              )}
            </>
          )
        }
      />
      {tabs.length > 1 ? (
        <Tabs
          label="What to see"
          value={onEvents ? 'events' : view}
          onChange={tab => {
            // The open tab again: nothing to change, and its filters stay.
            if (tab === (onEvents ? 'events' : view)) return;
            if (!onEvents && view === 'services') setKept(readServiceSearch({...params}));
            void navigate({to: '/appointments', search: tab === 'services' ? kept : {tab}});
          }}
          items={tabs}>
          {panel}
        </Tabs>
      ) : (
        <div className="tab-panel">{panel}</div>
      )}

      <AppointmentDrawer
        open={drawer !== null}
        mode={drawer === 'new' ? 'new' : 'edit'}
        readOnly={readOnly}
        editing={editingId !== null ? ((editing.data?.appointment as AppointmentAdmin | undefined) ?? null) : null}
        loading={editingId !== null && editing.isPending}
        loadError={editingId !== null ? editing.error : null}
        note={
          copied && (
            <Notice title={`Not copied from “${copied.of}”`}>
              <ul className="bulk-left">
                {copied.lines.map(line => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Notice>
          )
        }
        onClose={closeDrawer}
        onSaved={closeDrawer}
      />
      <HostLimitsDrawer open={limitsOpen} onClose={() => setLimitsOpen(false)} readOnly={readOnly} />
      <OneOffLinksDrawer appointment={linksFor} onClose={() => setLinksFor(null)} readOnly={readOnly} />
      <MatchHostsDrawer service={matchFor} onClose={() => setMatchFor(null)} readOnly={readOnly} />
      <EmbedDrawer service={embedFor} onClose={() => setEmbedFor(null)} />
      <PauseDialog
        service={pauseFor}
        onClose={() => setPauseFor(null)}
        onPaused={title => {
          setPauseFor(null);
          toast.success(`Bookings of “${title}” are paused.`);
          void refresh();
        }}
      />
      <EmailTimesDrawer service={timesFor} onClose={() => setTimesFor(null)} />
      <WaitingListDrawer service={waitingFor} onClose={() => setWaitingFor(null)} />
      <PollsDrawer open={pollsOpen} pollId={pollId} readOnly={readOnly} onClose={() => setPollsOpen(false)} />
      {!readOnly && <OneOffMeetingDrawer open={oneOffOpen} onClose={() => setOneOffOpen(false)} />}
    </div>
  );
}
