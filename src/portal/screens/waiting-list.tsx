import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {WaitingRow} from '../../lib/instant';
import {bookingApi} from '../booking-api';
import {formatTime} from '../booking-shared';
import {meQuery, waitingQuery} from '../queries';
import {Button, Drawer, EmptyState, ErrorNote, LoadingBlock, useConfirm, useToast} from '../ui';
import {NewBooking, type WaitingFor} from './staff-booking';

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {day: 'numeric', month: 'short', timeZone: 'UTC'});
const daysOf = (w: WaitingRow) => (w.from === w.until ? day(w.from) : `${day(w.from)} to ${day(w.until)}`);
const dayTime = (iso: string) => `${new Date(iso).toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'})}, ${formatTime(iso)}`;

/** Who waits for a time of one service, in the order they are asked (`/site-api/waiting-list`). */
export function WaitingListDrawer({service, readOnly, onClose}: {service: {id: number; title: string} | null; readOnly: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const query = useQuery({...waitingQuery(service?.id ?? 0), enabled: service !== null});
  const remove = useMutation({mutationFn: (id: number) => bookingApi.removeWaiting(id), onSuccess: () => queryClient.invalidateQueries({queryKey: ['waiting']})});
  const abilities = useQuery(meQuery).data?.abilities;
  const canBook = !readOnly && Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  /** Who is being given a time: the booking form is open instead of the list. */
  const [giving, setGiving] = useState<WaitingFor | null>(null);
  const items = query.data?.items ?? [];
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
      description={service ? `“${service.title}”: when a time opens, the first person it suits gets an email and the time is kept for them.` : undefined}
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
          Clients join from the booking page, under the calendar.
        </EmptyState>
      ) : (
        <ul className="list">
          {items.map(w => (
            <li key={w.id} className="list-row">
              <div className="list-row-text">
                <p className="list-row-title">{w.name}</p>
                <p className="list-row-sub">{w.email}</p>
                <p className="list-row-sub">
                  {daysOf(w)}
                  {w.offerStart && w.offerUntil && ` · ${dayTime(w.offerStart)} is kept for them until ${formatTime(w.offerUntil)}`}
                </p>
              </div>
              {!readOnly && (
                <div className="list-row-buttons">
                  {canBook && service && (
                    <Button size="sm" variant="secondary" onClick={() => setGiving({id: w.id, name: w.name, appointmentId: service.id, days: daysOf(w), from: w.from})} aria-label={`Give ${w.name} a time`}>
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
      )}
    </Drawer>
  );
}
