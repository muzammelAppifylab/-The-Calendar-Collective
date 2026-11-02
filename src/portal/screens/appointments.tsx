import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {type FormEvent, useState} from 'react';

import type {AppointmentAdmin, AppointmentSummary} from '../../lib/booking';
import {type AppointmentFilter, bookingApi} from '../booking-api';
import {bookingUrl, capacityLabel, copyText, formatDuration, LOCATION_LABELS, TYPE_LABELS, TypeTile} from '../booking-shared';
import {appointmentQuery, appointmentsQuery, NO_APPOINTMENT_FILTER} from '../queries';
import {ago, useMe} from '../shared';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  type Column,
  DataTable,
  EmptyState,
  ErrorNote,
  Icon,
  IconButton,
  LoadMore,
  Menu,
  type MenuItem,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Select,
  StatusBadge,
  useConfirm,
  useToast,
} from '../ui';
import {AppointmentDrawer} from './appointment-form';

const STATUS_TONES = {LIVE: 'success', DRAFT: 'neutral'} as const;
const STATUS_LABELS = {LIVE: 'Live', DRAFT: 'Draft'} as const;

/**
 * `/dashboard/appointments`: the bookable types (holders of `manageAppointments`,
 * or `manageOwnAppointments` for the ones they host). Create and edit in the
 * wizard drawer; publish / unpublish / delete from the row menu.
 */
export function Appointments() {
  const me = useMe();
  const canMagic = Boolean(me.data?.abilities.manageMagicSlots);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();

  const [filter, setFilter] = useState<AppointmentFilter>(NO_APPOINTMENT_FILTER);
  const [search, setSearch] = useState('');
  const list = useInfiniteQuery(appointmentsQuery(filter));
  const rows = list.data?.pages.flatMap(page => page.items);

  // The drawer: 'new', or the id being edited (its full record loads on open).
  const [drawer, setDrawer] = useState<'new' | number | null>(null);
  const editingId = typeof drawer === 'number' ? drawer : null;
  const editing = useQuery({...appointmentQuery(editingId ?? 0), enabled: editingId !== null});

  const refresh = () => queryClient.invalidateQueries({queryKey: ['appointments']});
  const setStatus = useMutation({
    mutationFn: ({id, status}: {id: number; status: 'LIVE' | 'DRAFT'; title: string}) => bookingApi.updateAppointment(id, {status}),
    onSuccess: (_data, {status, title}) => {
      toast.success(status === 'LIVE' ? `“${title}” is live.` : `“${title}” is a draft now: nobody can book it.`);
      return refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: number) => bookingApi.deleteAppointment(id),
    onSuccess: refresh,
  });
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const busyKey = (setStatus.isPending && setStatus.variables?.id) || (remove.isPending && remove.variables) || null;

  const copyLink = async (a: AppointmentSummary) => {
    const ok = await copyText(bookingUrl(a.slug));
    if (ok) {
      setCopiedId(a.id);
      toast.success('Booking link copied.');
    } else toast.danger('Copy did not work. Open the booking page and copy its address.');
  };

  const askDelete = (a: AppointmentSummary) =>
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

  const askUnpublish = (a: AppointmentSummary) =>
    void confirm({
      title: `Set “${a.title}” to Draft?`,
      body: 'Its booking page closes and nobody can book it. Bookings already made stay as they are.',
      confirmLabel: 'Set to Draft',
      pendingLabel: 'Saving…',
      tone: 'primary',
      action: () => setStatus.mutateAsync({id: a.id, status: 'DRAFT', title: a.title}),
    });

  const columns: Column<AppointmentSummary>[] = [
    {
      key: 'title',
      header: 'Appointment',
      cell: a => (
        <div className="appt-cell">
          <TypeTile appointment={a} small />
          <span className="appt-cell-text">
            <button type="button" className="cell-title link-button" onClick={() => setDrawer(a.id)} disabled={busyKey !== null}>
              {a.title}
            </button>
            <span className="cell-sub num">
              {formatDuration(a.durationMin)} · {LOCATION_LABELS[a.locationKind]} · {capacityLabel(a.capacity)}
            </span>
          </span>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      width: 'shrink',
      cell: a => (a.type === 'MAGIC_SLOT' ? <Badge tone="brand" icon="sparkles">Magic Slot</Badge> : <span className="muted">{TYPE_LABELS.STANDARD}</span>),
    },
    {key: 'status', header: 'Status', width: 'shrink', cell: a => <StatusBadge tone={STATUS_TONES[a.status]}>{STATUS_LABELS[a.status]}</StatusBadge>},
    {key: 'host', header: 'Host', hideOnMobile: true, cell: a => a.host?.name ?? <span className="muted">No host</span>},
    {key: 'updated', header: 'Updated', width: 'shrink', hideOnMobile: true, cell: a => ago(a.updatedAt)},
    {
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: a => {
        if (busyKey === a.id) return <IconButton icon="more" label={`Working on “${a.title}”`} size="sm" pending />;
        const locked = a.type === 'MAGIC_SLOT' && !canMagic;
        const items: MenuItem[] = [
          {label: 'Edit', icon: 'pencil', onSelect: () => setDrawer(a.id), disabled: locked},
          a.status === 'LIVE'
            ? {label: 'Set to Draft', icon: 'ban', onSelect: () => askUnpublish(a), disabled: locked}
            : {label: 'Go live', icon: 'zap', onSelect: () => setStatus.mutate({id: a.id, status: 'LIVE', title: a.title}), disabled: locked},
          {label: 'Open booking page', icon: 'external', onSelect: () => void window.open(bookingUrl(a.slug), '_blank', 'noopener'), disabled: a.status !== 'LIVE'},
          'separator',
          {label: 'Delete', icon: 'trash', danger: true, onSelect: () => askDelete(a), disabled: locked},
        ];
        return (
          <div className="row-actions">
            {a.type === 'MAGIC_SLOT' && canMagic && (
              <Link className={buttonClass({variant: 'ghost', size: 'sm'})} to="/embeds" search={{id: a.id}}>
                <Icon name="code" size={16} />
                <span className="hide-mobile">Embed</span>
              </Link>
            )}
            <Button variant="ghost" size="sm" icon={copiedId === a.id ? 'check' : 'link'} onClick={() => void copyLink(a)} disabled={busyKey !== null || a.status !== 'LIVE'} title={a.status !== 'LIVE' ? 'Go live first: a draft has no public link.' : undefined}>
              {copiedId === a.id ? 'Copied' : 'Copy link'}
            </Button>
            <Menu label={`Actions for “${a.title}”`} disabled={busyKey !== null} items={items} />
          </div>
        );
      },
    },
  ];

  const filtered = Boolean(filter.status || filter.type || filter.search);
  const rowError = setStatus.error;
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setFilter(current => ({...current, search: search.trim()}));
  };

  return (
    <div className="app-page screen-appointments">
      <PageHeader
        title="Appointments"
        description="What people can book: each one has its own booking page, hours and questions."
        actions={
          <Button icon="plus" onClick={() => setDrawer('new')}>
            New appointment
          </Button>
        }
      />

      <div className="toolbar">
        <div className="toolbar-group">
          <SegmentedControl
            label="Status"
            value={filter.status}
            onChange={status => setFilter(current => ({...current, status}))}
            options={[
              {value: '', label: 'All'},
              {value: 'LIVE', label: 'Live'},
              {value: 'DRAFT', label: 'Draft'},
            ]}
          />
          <Select
            aria-label="Type"
            value={filter.type}
            onChange={event => setFilter(current => ({...current, type: event.target.value as AppointmentFilter['type']}))}
            options={[
              {value: '', label: 'All types'},
              {value: 'STANDARD', label: 'Standard'},
              {value: 'MAGIC_SLOT', label: 'Magic Slot'},
            ]}
          />
        </div>
        <form className="toolbar-group" role="search" onSubmit={onSearch} noValidate>
          <SearchInput label="Search appointments by title" placeholder="Search by title" value={search} maxLength={80} onChange={event => setSearch(event.target.value)} />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      </div>

      {rowError && <ErrorNote error={rowError} />}

      <Card flush>
        <DataTable
          caption="Appointments"
          columns={columns}
          rows={rows}
          rowKey={a => a.id}
          loading={list.isPending}
          error={list.error}
          busyKey={busyKey}
          empty={
            filtered ? (
              <EmptyState
                icon="search"
                title="No appointments match"
                action={
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setSearch('');
                      setFilter(NO_APPOINTMENT_FILTER);
                    }}>
                    Clear filters
                  </Button>
                }>
                Try another title, or show every status and type.
              </EmptyState>
            ) : (
              <EmptyState
                icon="calendar"
                title="No appointments yet"
                action={
                  <Button variant="secondary" icon="plus" onClick={() => setDrawer('new')}>
                    New appointment
                  </Button>
                }>
                Create one, set your hours, and share its booking link.
              </EmptyState>
            )
          }
        />
      </Card>
      <LoadMore query={list} />

      <AppointmentDrawer
        open={drawer !== null}
        mode={drawer === 'new' ? 'new' : 'edit'}
        editing={editingId !== null ? ((editing.data?.appointment as AppointmentAdmin | undefined) ?? null) : null}
        loading={editingId !== null && editing.isPending}
        loadError={editingId !== null ? editing.error : null}
        onClose={() => setDrawer(null)}
        onSaved={() => setDrawer(null)}
      />
    </div>
  );
}
