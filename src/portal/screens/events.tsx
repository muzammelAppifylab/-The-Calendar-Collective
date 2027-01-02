import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {type EventDetail, eventDay, eventHour, type EventRow, eventWhen, roomOpensAt, seatsText, zoneText} from '../../lib/events';
import {copyText} from '../booking-shared';
import {eventApi, eventQuery, eventsQuery} from '../event-api';
import {useMe} from '../shared';
import {Badge, Button, Card, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, LoadMore, Notice, SegmentedControl, useConfirm, useToast} from '../ui';
import {EventForm} from './event-form';
import {CheckIn, EventPeople} from './event-people';

/**
 * Events (the "Events" tab of Appointments, `/site-api/events/admin`): the list, one event with who comes, and its form.
 * `?event=12&code=K7QM2XRA` is what the QR of a ticket opens.
 */
const isOver = (e: EventRow) => Date.parse(e.endsAt) <= Date.now();
const stateOf = (e: EventRow) =>
  e.status === 'CANCELLED' ? ({tone: 'neutral', text: 'Cancelled'} as const) : isOver(e) ? ({tone: 'neutral', text: 'Over'} as const) : e.status === 'LIVE' ? ({tone: 'success', text: 'Public'} as const) : ({tone: 'info', text: 'Draft'} as const);
const whenText = (e: EventRow) => `${eventWhen(e.startsAt, e.endsAt, e.timezone)} (${zoneText(e.timezone)})`;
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
  return (
    <>
      <div className="toolbar">
        <SegmentedControl
          label="Which events"
          value={past ? 'past' : 'next'}
          onChange={v => setPast(v === 'past')}
          options={[
            {value: 'next', label: 'Coming up'},
            {value: 'past', label: 'Past and cancelled'},
          ]}
        />
      </div>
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

function OneEvent({open, id, code, readOnly, onClose, onEdit}: {open: boolean; id: number; code: string; readOnly: boolean; onClose: () => void; onEdit: () => void}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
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
  const link = e?.path && `${window.location.origin}${e.path}`;
  const state = e && stateOf(e);
  const opens = e && new Date(roomOpensAt(e)).toISOString();

  const askCancel = () =>
    e &&
    void confirm({
      title: `Cancel “${e.title}”?`,
      body: `${e.people ? `${e.people === 1 ? '1 person has a ticket and is' : `${e.people} people have a ticket and are`} told by email. Paid tickets are marked as refund owed: ${me.data?.viewer.platformOwner ? 'you send the money back yourself' : 'the site owner sends the money back'}.` : 'Nobody has a ticket yet.'} This can’t be undone.`,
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
              Change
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
              <ul className="ev-kinds" aria-label="Tickets">
                {e.kinds.map(k => (
                  <li key={k.id}>
                    <span>{k.name}</span>
                    <span className="num muted">{k.seats === null ? k.confirmed : `${k.confirmed} of ${k.seats}`}</span>
                  </li>
                ))}
              </ul>
              {link ? (
                <>
                  <Field id="f-event-link" label="The link of its page">
                    <input id="f-event-link" value={link} readOnly onFocus={x => x.currentTarget.select()} />
                  </Field>
                  <div className="poll-actions">
                    <Button size="sm" variant="secondary" icon="copy" onClick={() => void copyText(link).then(ok => (ok ? toast.success('Link copied.') : toast.danger('Copy did not work. Select the link and copy it.')))}>
                      Copy link
                    </Button>
                    <Button size="sm" variant="ghost" icon="external" onClick={() => void window.open(link, '_blank', 'noopener,noreferrer')}>
                      Open the page
                    </Button>
                  </div>
                </>
              ) : (
                <p className="muted">A draft: only your team sees it. Change it and tick “Public” when it is ready.</p>
              )}
              {e.form.place.kind === 'ROOM' && e.status === 'LIVE' && !isOver(e) && (
                <div>
                  <Button size="sm" variant="secondary" icon="video" disabled={!e.roomOpen || !e.canEdit} pending={room.isPending} pendingLabel="Opening…" onClick={() => room.mutate()}>
                    Open the room
                  </Button>
                  {!e.roomOpen && <p className="muted">{`You can open it from ${eventDay(opens!, e.timezone)}, ${eventHour(opens!, e.timezone)}. People then join from their ticket.`}</p>}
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
