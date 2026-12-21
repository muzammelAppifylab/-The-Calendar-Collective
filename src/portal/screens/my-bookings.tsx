import {useInfiniteQuery, useMutation, useQueryClient} from '@tanstack/react-query';

import {BOOKING_LIMITS as L, type LocationKind, type MyBooking} from '../../lib/booking';
import {bookingApi} from '../booking-api';
import {BookingStatusBadge, formatDay, formatTimeRange, formatWhen} from '../booking-shared';
import {myBookingsQuery} from '../queries';
import {Button, Card, EmptyState, ErrorNote, LoadingBlock, LoadMore, PageHeader, useConfirm, useToast} from '../ui';

/** Where, in the booker's words (the dashboard's LOCATION_LABELS are the host's: "you call the guest"). */
const WHERE: Record<LocationKind, string> = {
  IN_PERSON: 'In person',
  PHONE_INVITEE: 'The host calls you',
  PHONE_HOST: 'You call the host',
  LINK: 'Online (link in your email)',
  PLATFORM_MEETING: 'Online meeting',
};

/** Still ahead and holding a time: the person may cancel it (the server checks the appointment's cutoff). */
const cancellable = (b: MyBooking) => (b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT') && new Date(b.startsAt).getTime() > Date.now();

/**
 * `/dashboard/my-bookings`: the signed-in person's own bookings (`GET /site-api/bookings/mine`), newest first, a
 * page at a time, each with Cancel while it is still ahead. Moving one is the "Reschedule" link in its email.
 */
export function MyBookings() {
  const list = useInfiniteQuery(myBookingsQuery);
  const rows = list.data?.pages.flatMap(page => page.items);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: ({id, reason}: {id: number; reason: string}) => bookingApi.cancelMyBooking(id, reason),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['my-bookings']}),
  });

  const askCancel = (b: MyBooking) => {
    let reason = '';
    void confirm({
      title: `Cancel ${b.appointment.title}?`,
      body: (
        <>
          {`${formatWhen(b.startsAt)}. The time opens up for others, and the host is told.`}
          <span className="field">
            <label htmlFor="my-cancel-reason">Reason (optional, the host sees it)</label>
            <textarea id="my-cancel-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
          </span>
        </>
      ),
      confirmLabel: 'Cancel booking',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync({id: b.id, reason: reason.trim()}),
    }).then(ok => ok && toast.success(`Cancelled ${b.appointment.title}.`));
  };

  return (
    <>
      <PageHeader title="Your bookings" description="The times you booked while signed in. To move one, use the link in its confirmation email." />
      {list.error && !rows ? (
        <ErrorNote error={list.error} />
      ) : !rows ? (
        <LoadingBlock rows={4} />
      ) : rows.length === 0 ? (
        <EmptyState icon="calendar" title="No bookings yet">
          Times you book while signed in show here.
        </EmptyState>
      ) : (
        <Card flush>
          <ul className="list" aria-label="Your bookings">
            {rows.map(b => (
              <li key={b.id} className="list-row">
                <span className="list-row-text">
                  <span className="list-row-title">{b.appointment.title}</span>
                  <span className="list-row-sub num">{`${formatDay(b.startsAt)}, ${formatTimeRange(b.startsAt, b.endsAt)} · ${WHERE[b.location.kind]}`}</span>
                </span>
                <BookingStatusBadge status={b.status} />
                {cancellable(b) && (
                  <Button variant="secondary" size="sm" onClick={() => askCancel(b)} disabled={cancel.isPending && cancel.variables?.id === b.id}>
                    Cancel
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {list.error && rows && <ErrorNote error={list.error} />}
      <LoadMore query={list} />
    </>
  );
}
