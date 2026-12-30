import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {type EventDetail, type EventRow, roomOpensAt, seatsText, zoneText} from '../../lib/events';
import {copyText} from '../booking-shared';
import {eventApi, eventQuery, eventsQuery} from '../event-api';
import {browserTimeZone} from '../queries';
import {useMe} from '../shared';
import {Badge, Button, Card, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, LoadMore, Menu, type MenuItem, Notice, SegmentedControl, Toolbar, useConfirm, useToast} from '../ui';
import {EventForm} from './event-form';
import {CheckIn, EventPeople} from './event-people';

/**
 * Events (the "Events" tab of Appointments, `/site-api/events/admin`): the list, one event with who comes, and its form.
 * `?event=12&code=K7QM2XRA` is what the QR of a ticket opens.
 */
const isOver = (e: EventRow) => Date.parse(e.endsAt) <= Date.now();
const stateOf = (e: EventRow) =>
  e.status === 'CANCELLED' ? ({tone: 'neutral', text: 'Cancelled'} as const) : isOver(e) ? ({tone: 'neutral', text: 'Over'} as const) : e.status === 'LIVE' ? ({tone: 'success', text: 'Live'} as const) : ({tone: 'neutral', text: 'Draft'} as const);
/** `Wed, Dec 30, 5:00–7:00 PM` as Bookings writes it, on the event's own clock; that clock is named when it isn't the reader's. */
const inZone = (iso: string, timeZone: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, {...options, timeZone}).format(new Date(iso));
const dayText = (iso: string, zone: string) => {
  const year = inZone(iso, zone, {year: 'numeric'}) === inZone(new Date().toISOString(), zone, {year: 'numeric'}) ? {} : ({year: 'numeric'} as const);
  return inZone(iso, zone, {weekday: 'short', day: 'numeric', month: 'short', ...year});
};
const hourText = (iso: string, zone: string) => inZone(iso, zone, {hour: 'numeric', minute: '2-digit'});
const whenText = ({startsAt, endsAt, timezone}: EventRow) => {
  const [from, to] = [dayText(startsAt, timezone), dayText(endsAt, timezone)];
  const when = from === to ? `${from}, ${hourText(startsAt, timezone)}–${hourText(endsAt, timezone)}` : `${from}, ${hourText(startsAt, timezone)} – ${to}, ${hourText(endsAt, timezone)}`;
  return timezone === browserTimeZone() ? when : `${when} (${zoneText(timezone)})`;
};
const pageOf = (slug: string) => `${window.location.origin}/events/${encodeURIComponent(slug)}/`;
const openTab = (url: string) => void window.open(url, '_blank', 'noopener,noreferrer');
const takenText = (e: EventRow) => (e.seats === null ? `${seatsText(e.confirmed)} taken` : `${e.confirmed} of ${seatsText(e.seats)} taken`);

export function Events({
  readOnly,
  eventId,
  code,
  creating,
  onCreating,
  onOpen,
}: {
  readOnly: boolean;
  /** The one that is open. */
  eventId: number | null;
  code: string;
  creating: boolean;
  onCreating: (on: boolean) => void;
  onOpen: (id: number | null) => void;
}) {
  const [past, setPast] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const query = useInfiniteQuery(eventsQuery(past));
  const rows = query.data?.pages.flatMap(p => p.items);
  const form = creating || editing !== null;
  const copyLink = useCopyLink();
  /** The page with all of them is there while one is live and still to come. */
  const allPage = !past && rows?.some(e => e.status === 'LIVE' && !isOver(e));
  const actions = (e: EventRow): MenuItem[] => [
    {label: 'Open', icon: 'eye', onSelect: () => onOpen(e.id)},
    ...(e.status === 'DRAFT'
      ? []
      : ([
          {label: 'Copy link', icon: 'link', onSelect: () => copyLink(pageOf(e.slug))},
          {label: 'See its page', icon: 'external', onSelect: () => openTab(pageOf(e.slug))},
        ] satisfies MenuItem[])),
  ];
  return (
    <>
      <Toolbar
        label="Which events"
        end={
          allPage && (
            <Button variant="ghost" icon="external" onClick={() => openTab(`${window.location.origin}/events/`)}>
              See the events page
            </Button>
          )
        }>
        <SegmentedControl
          label="Which events"
          value={past ? 'past' : 'next'}
          onChange={v => setPast(v === 'past')}
          options={[
            {value: 'next', label: 'Coming up'},
            {value: 'past', label: 'Past and cancelled'},
          ]}
        />
      </Toolbar>
      <Card flush>
        {query.error && !rows ? (
          <div className="card-body">
            <ErrorNote error={query.error} />
          </div>
        ) : !rows ? (
          <div className="card-body">
            <LoadingBlock rows={4} />
          </div>
        ) : !rows.length ? (
          <EmptyState
            icon="users"
            title={past ? 'No past events' : 'No events coming up'}
            action={
              past || readOnly ? undefined : (
                <Button icon="plus" onClick={() => onCreating(true)}>
                  New event
                </Button>
              )
            }>
            {past ? undefined : 'An open day, a class or a webinar: a page of its own, where people get their tickets.'}
          </EmptyState>
        ) : (
          <ul className="list" aria-label="Events">
            {rows.map(e => {
              const state = stateOf(e);
              return (
                <li key={e.id} className="list-row ev-event">
                  <span className="list-row-text">
                    <button type="button" className="link-button list-row-title" onClick={() => onOpen(e.id)}>
                      {e.title}
                    </button>
                    <span className="list-row-sub">{whenText(e)}</span>
                    <span className="list-row-sub num">{takenText(e)}</span>
                  </span>
                  {e.refunds > 0 && <Badge tone="warning">{e.refunds === 1 ? '1 refund owed' : `${e.refunds} refunds owed`}</Badge>}
                  <Badge tone={state.tone}>{state.text}</Badge>
                  <Menu label={`Actions for ${e.title}`} items={actions(e)} />
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <LoadMore query={query} />

      <OneEvent open={eventId !== null && !form} id={eventId ?? 0} code={code} readOnly={readOnly} onClose={() => onOpen(null)} onEdit={() => setEditing(eventId)} />
      {!readOnly && (
        <EventForm
          open={form}
          id={editing}
          onClose={() => {
            setEditing(null);
            onCreating(false);
          }}
          onSaved={id => {
            setEditing(null);
            onCreating(false);
            onOpen(id);
          }}
        />
      )}
    </>
  );
}

function useCopyLink() {
  const toast = useToast();
  return (link: string) => void copyText(link).then(ok => (ok ? toast.success('Link copied.') : toast.danger('Copy did not work. Open the page and copy its address.')));
}

function OneEvent({open, id, code, readOnly, onClose, onEdit}: {open: boolean; id: number; code: string; readOnly: boolean; onClose: () => void; onEdit: () => void}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const copyLink = useCopyLink();
  const query = useQuery({...eventQuery(id), enabled: open});
  const e = query.data?.event;
  // An email on its way: how far it is.
  const sending = e?.notice?.status === 'sending';
  const {refetch} = query;
  useEffect(() => {
    if (!open || !sending) return;
    const timer = window.setInterval(() => void refetch(), 5000);
    return () => window.clearInterval(timer);
  }, [open, sending, refetch]);

  const saved = (answer: {event: EventDetail}) => {
    queryClient.setQueryData(eventQuery(id).queryKey, answer);
    void queryClient.invalidateQueries({queryKey: ['events', 'people', id]});
    return queryClient.invalidateQueries({queryKey: ['events', 'list']});
  };
  const cancel = useMutation({mutationFn: () => eventApi.cancel(id), onSuccess: saved});
  const again = useMutation({mutationFn: () => eventApi.sendAgain(id), onSuccess: saved});
  const room = useMutation({mutationFn: () => eventApi.openRoom(id), onSuccess: ({url}) => window.location.assign(url)});
  const remove = useMutation({
    mutationFn: () => eventApi.remove(id),
    onSuccess: () => {
      onClose();
      queryClient.removeQueries({queryKey: eventQuery(id).queryKey});
      return queryClient.invalidateQueries({queryKey: ['events', 'list']});
    },
  });
  const seePeople = Boolean(abilities?.seeBookings || abilities?.seeOwnBookings);
  const atDoor = Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  const link = e?.path && pageOf(e.slug);
  /** With one ticket the title says it all, unless that ticket has an end of its own. */
  const kindsShown = e && (e.kinds.length > 1 || e.kinds.some(k => k.seats !== null && k.seats !== e.seats));
  const state = e && stateOf(e);
  const opens = e && new Date(roomOpensAt(e)).toISOString();

  const askCancel = () =>
    e &&
    void confirm({
      title: `Cancel “${e.title}”?`,
      body: `${e.people ? `${e.people === 1 ? '1 person has a ticket and is' : `${e.people} people have a ticket and are`} told by email${e.kinds.some(k => k.priceKey) ? ', and paid tickets are marked as refund owed: you send the money back yourself' : ''}.` : 'Nobody has a ticket yet.'} This can’t be undone.`,
      confirmLabel: 'Cancel the event',
      cancelLabel: 'Keep it',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync(),
    }).then(ok => ok && toast.success('The event is cancelled.'));

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={e?.title ?? 'Event'}
      description={e ? whenText(e) : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {e?.canEdit && (
            <Button icon="pencil" onClick={onEdit}>
              Edit
            </Button>
          )}
        </>
      }>
      {query.error && !e ? (
        <ErrorNote error={query.error} />
      ) : !e ? (
        <LoadingBlock rows={5} />
      ) : (
        <div className="booking-detail">
          {e.notice && (
            <Notice
              tone={e.notice.status === 'stopped' ? 'warning' : e.notice.status === 'sent' ? 'success' : 'info'}
              title={e.notice.kind === 'reminder' ? 'Reminder' : e.notice.kind === 'moved' ? 'Email about the new time or place' : 'Email that it is off'}
              action={
                e.notice.status === 'stopped' && !readOnly ? (
                  <Button size="sm" variant="secondary" pending={again.isPending} pendingLabel="Sending…" onClick={() => again.mutate()}>
                    Send the rest
                  </Button>
                ) : undefined
              }>
              {`${e.notice.sent} of ${e.notice.total} sent.`}
              {e.notice.problem && ` ${e.notice.problem}`}
            </Notice>
          )}
          {again.error && <ErrorNote error={again.error} />}
          {e.hostBookings > 0 && (
            <Notice tone="warning" title={e.hostBookings === 1 ? 'Its host has a booking at that time' : `Its host has ${e.hostBookings} bookings at that time`}>
              They were made before, so they stay. Move or cancel them in Bookings.
            </Notice>
          )}
          <Card title={takenText(e)} description={e.held ? `${seatsText(e.held)} more kept while people pay` : undefined} actions={<Badge tone={state!.tone}>{state!.text}</Badge>}>
            <div className="form-stack">
              {kindsShown && (
                <ul className="ev-kinds" aria-label="Tickets">
                  {e.kinds.map(k => (
                    <li key={k.id}>
                      <span>{k.name}</span>
                      <span className="num muted">{k.seats === null ? k.confirmed : `${k.confirmed} of ${k.seats}`}</span>
                    </li>
                  ))}
                </ul>
              )}
              {link ? (
                <>
                  <Field id="f-event-link" label="Link to its page">
                    <input id="f-event-link" value={link} readOnly onFocus={x => x.currentTarget.select()} />
                  </Field>
                  <div className="poll-actions">
                    <Button size="sm" variant="secondary" icon="copy" onClick={() => copyLink(link)}>
                      Copy link
                    </Button>
                    <Button size="sm" variant="ghost" icon="external" onClick={() => openTab(link)}>
                      See its page
                    </Button>
                  </div>
                </>
              ) : (
                <p className="muted">A draft: only your team sees it. {e.canEdit && 'Edit it and tick “Live” when it is ready.'}</p>
              )}
              {e.form.place.kind === 'ROOM' && e.status === 'LIVE' && !isOver(e) && (
                <div>
                  <Button size="sm" variant="secondary" icon="video" disabled={!e.roomOpen || !e.canEdit} pending={room.isPending} pendingLabel="Opening…" onClick={() => room.mutate()}>
                    Open the room
                  </Button>
                  {!e.roomOpen && <p className="muted">{`You can open it from ${dayText(opens!, e.timezone)}, ${hourText(opens!, e.timezone)}. People then join from their ticket.`}</p>}
                </div>
              )}
              {room.error && <ErrorNote error={room.error} />}
            </div>
          </Card>
          {atDoor && e.status === 'LIVE' && !isOver(e) && <CheckIn event={e} first={code} />}
          {/* Another state is another list: after calling it off, who had a ticket. */}
          {seePeople && <EventPeople key={`${e.id}-${e.status}`} event={e} />}
          {!readOnly && (e.canEdit || abilities?.manageAppointments) && (
            <div className="poll-actions">
              {e.status !== 'CANCELLED' && (e.status === 'LIVE' || e.used) && !isOver(e) && (
                <Button size="sm" variant="secondary" onClick={askCancel}>
                  Cancel the event
                </Button>
              )}
              {/* Nobody ever signed up: it may go for good. */}
              {!e.used && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="trash"
                  onClick={() => void confirm({title: `Delete “${e.title}”?`, body: 'Its page and everything you wrote are gone for good.', confirmLabel: 'Delete event', pendingLabel: 'Deleting…', action: () => remove.mutateAsync()}).then(ok => ok && toast.success('Event deleted.'))}>
                  Delete
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </Drawer>
  );
}
