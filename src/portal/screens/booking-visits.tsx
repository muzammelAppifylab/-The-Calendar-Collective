import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {type BookingAdminRow, BOOKING_LIMITS as L} from '../../lib/booking';
import {EVERY_LABELS} from '../../lib/series';
import {bookingApi} from '../booking-api';
import {BookingStatusBadge, formatWhen} from '../booking-shared';
import {bookingVisitsQuery} from '../queries';
import {Button, Card, ErrorNote, Field, LoadingBlock, useToast} from '../ui';

/** In a booking's drawer: the others it was booked with in one go (a repeat, several services), and "Cancel the rest". */
export function BookingVisits({booking: b, canManage}: {booking: BookingAdminRow; canManage: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const {data, error, isPending} = useQuery(bookingVisitsQuery(b.id));
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const cancel = useMutation({
    mutationFn: () => bookingApi.cancelVisits(b.id, reason.trim()),
    onSuccess: ({cancelled}) => {
      setAsking(false);
      toast.success(`Cancelled ${cancelled} booking${cancelled === 1 ? '' : 's'}. ${b.invitee.name} gets one email about it.`);
      return queryClient.invalidateQueries({queryKey: ['bookings']});
    },
  });
  const chain = data?.kind === 'CHAIN';
  return (
    <Card title={chain ? 'Booked together' : 'Repeats'}>
      {error ? (
        <ErrorNote error={error} />
      ) : isPending ? (
        <LoadingBlock rows={3} />
      ) : (
        <div className="form-stack">
          <p className="muted">{chain ? 'One after the other. Moving one moves them all.' : data.every ? `${EVERY_LABELS[data.every]}, booked in one go.` : 'Booked in one go.'}</p>
          <ol className="visit-list">
            {data.visits.map(v => (
              <li key={v.id} aria-current={v.id === b.id ? 'true' : undefined}>
                <span className="num">{`${chain ? `${v.title}, ` : ''}${formatWhen(v.startsAt)}`}</span>
                {v.id === b.id ? <span className="muted">This one</span> : <BookingStatusBadge status={v.status} endsAt={v.endsAt} />}
              </li>
            ))}
          </ol>
          {canManage && data.left > 1 && !asking && (
            <div>
              <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
                {`Cancel the ${data.left} that are left`}
              </Button>
            </div>
          )}
          {asking && (
            <div className="form-stack" role="group" aria-label="Cancel the rest">
              <Field id="visits-reason" label="Reason" optional hint="The client reads it in their email.">
                <textarea id="visits-reason" rows={2} maxLength={L.cancelNote} value={reason} onChange={event => setReason(event.target.value)} aria-describedby="visits-reason-hint" />
              </Field>
              {cancel.error && <ErrorNote error={cancel.error} />}
              <div className="form-actions">
                <Button variant="secondary" size="sm" disabled={cancel.isPending} onClick={() => setAsking(false)}>
                  Keep them
                </Button>
                <Button variant="danger" size="sm" pending={cancel.isPending} pendingLabel="Cancelling…" onClick={() => cancel.mutate()}>
                  {`Cancel all ${data.left}`}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
