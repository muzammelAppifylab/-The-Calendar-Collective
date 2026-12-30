import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {ListState, WaitingRow} from '../../lib/instant';
import {bookingApi} from '../booking-api';
import {formatDay, formatWhen} from '../booking-shared';
import {meQuery, waitingQuery, waitingServicesQuery} from '../queries';
import {Button, Drawer, EmptyState, ErrorNote, LoadingBlock, Notice, useConfirm, useToast} from '../ui';
import {NewBooking, type WaitingFor} from './staff-booking';
import {keptUntil} from './time-picker';

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {day: 'numeric', month: 'short', timeZone: 'UTC'});
const daysOf = (w: WaitingRow) => (w.from === w.until ? day(w.from) : `${day(w.from)} to ${day(w.until)}`);

/** Why the list gives nobody a time by itself now. */
const UNUSED: Record<Exclude<ListState, 'on'>, {title: string; text: string}> = {
  off: {title: 'The waiting list is off', text: 'Nobody can join it, and no time is offered by email. Turn it on in the appointment, under “Before it is booked”.'},
  draft: {title: 'This service is a draft', text: 'Nobody can join, and no time is offered, until it is live.'},
  paused: {title: 'Bookings are paused', text: 'Nobody can join, and no time is offered, until you resume them.'},
  unused: {title: 'This service doesn’t use its waiting list', text: 'An answer picks the host, or clients choose who joins: we can’t know whose time to keep, so the booking page has no way to join.'},
};

/** Who waits for a time of one service, in the order they are asked (`/site-api/waiting-list`). */
export function WaitingListDrawer({service, onClose}: {service: {id: number; title: string} | null; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const query = useQuery({...waitingQuery(service?.id ?? 0), enabled: service !== null});
  const remove = useMutation({
    mutationFn: (id: number) => bookingApi.removeWaiting(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['bookings', 'attention']});
      return queryClient.invalidateQueries({queryKey: ['waiting']});
    },
  });
  const abilities = useQuery(meQuery).data?.abilities;
  // Their rights over bookings alone: whoever answers the phone may not change the service.
  const canBook = Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  /** Who is being given a time: the booking form is open instead of the list. */
  const [giving, setGiving] = useState<WaitingFor | null>(null);
  const items = query.data?.items ?? [];
  const unused = query.data && query.data.state !== 'on' ? UNUSED[query.data.state] : null;
  const ask = (w: WaitingRow) =>
    void confirm({title: `Take ${w.name} off the list?`, body: 'They are not told. A time kept for them goes to the next person.', confirmLabel: 'Take off the list', pendingLabel: 'Removing…', action: () => remove.mutateAsync(w.id)}).then(
      ok => ok && toast.success(`${w.name} is off the list.`)
    );
  if (service && giving) return <NewBooking open waiting={giving} onClose={() => setGiving(null)} />;
  return (
    <Drawer
      open={service !== null}
      onClose={onClose}
      title="Waiting list"
      description={service ? (unused ? `“${service.title}”` : `“${service.title}”: when a time opens, the first person it suits gets an email and the time is kept for them.`) : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }>
      {query.error ? (
        <ErrorNote error={query.error} />
      ) : query.isPending ? (
        <LoadingBlock rows={3} />
      ) : !items.length ? (
        <EmptyState icon="clock" title={unused?.title ?? 'Nobody is waiting'}>
          {unused?.text ?? 'Clients join from the booking page, under the calendar.'}
        </EmptyState>
      ) : (
        <>
          {unused && (
            <Notice tone="warning" title={unused.title}>
              {unused.text}{query.data.state !== 'draft' && canBook ? ' You can still give each of them a time.' : ''}
            </Notice>
          )}
          <ul className="list correct-list">
            {items.map(w => (
              <li key={w.id} className="list-row">
                <div className="list-row-text">
                  <p className="list-row-title">{w.name}</p>
                  <p className="list-row-sub">{w.email}</p>
                  <p className="list-row-sub">
                    {`Wants ${daysOf(w)} · Joined ${formatDay(w.since)}`}
                  </p>
                  {w.offerStart && w.offerUntil && <p className="list-row-sub">{`${formatWhen(w.offerStart)} is kept for them until ${keptUntil(w.offerUntil)}`}</p>}
                </div>
                {canBook && (
                  <div className="list-row-buttons">
                    {service && query.data.state !== 'draft' && (
                      <Button size="sm" variant="secondary" onClick={() => setGiving({id: w.id, name: w.name, appointmentId: service.id, days: daysOf(w), timezone: w.timezone, suits: {from: w.from, until: w.until, zone: query.data.timezone, offerStart: w.offerStart, offerUntil: w.offerUntil}})} aria-label={`Give ${w.name} a time`}>
                        Give a time
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => ask(w)} aria-label={`Take ${w.name} off the list`}>
                      Remove
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Drawer>
  );
}

/** From Bookings: every service somebody waits for, then its list. With one service, its list at once. */
export function WaitingLists({open, onClose}: {open: boolean; onClose: () => void}) {
  const query = useQuery({...waitingServicesQuery, enabled: open, staleTime: 0});
  const [chosen, setChosen] = useState<{id: number; title: string} | null>(null);
  const items = query.data?.items ?? [];
  const only = items.length === 1 ? items[0]! : null;
  // Kept as chosen: the last person off a list must not close it under them.
  const service = open ? (chosen ?? only) : null;
  const close = () => {
    setChosen(null);
    if (!chosen || items.length < 2) onClose();
  };
  if (service) return <WaitingListDrawer key={service.id} service={service} onClose={close} />;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Waiting lists"
      description="Who waits for a time, by service."
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }>
      {query.error ? (
        <ErrorNote error={query.error} />
      ) : query.isPending ? (
        <LoadingBlock rows={3} />
      ) : !items.length ? (
        <EmptyState icon="clock" title="Nobody is waiting">
          Clients join from the page of a service with a waiting list.
        </EmptyState>
      ) : (
        <ul className="list correct-list">
          {items.map(s => (
            <li key={s.id} className="list-row">
              <div className="list-row-text">
                <p className="list-row-title">{s.title}</p>
                <p className="list-row-sub">{s.people === 1 ? '1 person' : `${s.people} people`}</p>
              </div>
              <div className="list-row-buttons">
                <Button size="sm" variant="secondary" onClick={() => setChosen(s)} aria-label={`Open the waiting list of “${s.title}”`}>
                  Open
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}
