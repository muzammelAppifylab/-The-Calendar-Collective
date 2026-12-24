import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {BOOKING_LIMITS as L, type BookingAdminDetail} from '../../lib/booking';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {Button, Card, ErrorNote, RadioCards, useConfirm, useToast} from '../ui';

/** A request in the booking's drawer: pick one of the times offered (when there are several), then approve or decline. */
export function AnswerRequest({booking: b, onDone}: {booking: BookingAdminDetail; onDone: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const several = b.offers.length > 1;
  const open = b.offers.filter(start => new Date(start).getTime() > Date.now());
  const [start, setStart] = useState(open[0] ?? '');
  const told = b.invitee.email ? 'They are emailed.' : 'There is no email address, so tell them yourself.';
  const refresh = () => {
    void queryClient.invalidateQueries({queryKey: ['bookings']});
    void queryClient.invalidateQueries({queryKey: ['contacts']});
  };
  const approve = useMutation({
    mutationFn: () => bookingApi.approveRequest(b.id, several ? start : null),
    onSuccess: answer => {
      toast.success(`${b.invitee.name} is booked for ${formatWhen(answer.startsAt)}. ${told}`);
      onDone();
      refresh();
    },
    // The time was taken, or somebody else answered: show the request as it is now.
    onError: refresh,
  });
  const decline = useMutation({mutationFn: (reason: string) => bookingApi.declineRequest(b.id, reason)});
  const askDecline = () => {
    let reason = '';
    void confirm({
      title: `Decline ${b.invitee.name}'s request?`,
      body: (
        <>
          {`${b.appointment.title}. The time opens up for others. ${told}`}
          <span className="field">
            <label htmlFor="decline-reason">Reason (optional, the client sees it)</label>
            <textarea id="decline-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
          </span>
        </>
      ),
      confirmLabel: 'Decline request',
      pendingLabel: 'Declining…',
      action: () => decline.mutateAsync(reason.trim()),
    }).then(ok => {
      if (!ok) return;
      toast.success(`Declined ${b.invitee.name}'s request.`);
      onDone();
      refresh();
    });
  };

  return (
    <Card title="Waiting for your answer" description={b.answerBy ? `Without an answer it is refused by itself on ${formatWhen(b.answerBy)}.` : undefined}>
      <div className="form-stack">
        {several && (
          <RadioCards
            legend="Times they offered"
            name="request-time"
            value={start}
            onChange={setStart}
            options={open.map(at => ({value: at, title: formatWhen(at)}))}
          />
        )}
        {approve.error && <ErrorNote error={approve.error} title="Not approved" />}
        <div className="row-actions">
          <Button onClick={() => approve.mutate()} pending={approve.isPending} pendingLabel="Approving…" disabled={!open.length}>
            Approve
          </Button>
          <Button variant="secondary" onClick={askDecline} disabled={approve.isPending}>
            Decline
          </Button>
        </div>
      </div>
    </Card>
  );
}
