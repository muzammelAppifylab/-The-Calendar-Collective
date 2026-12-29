import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {BOOKING_LIMITS as L, type BookingAdminDetail} from '../../lib/booking';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {Button, Card, ErrorNote, RadioCards, useConfirm, useToast} from '../ui';

/** Approved, and the client has yet to pay: until when, and a way to call it off. */
export function WaitingToPay({booking: b, onDone}: {booking: BookingAdminDetail; onDone: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const cancel = useMutation({mutationFn: (reason: string) => bookingApi.cancelBooking(b.id, reason)});
  const told = b.invitee.email ? 'They are emailed.' : 'There is no email address, so tell them yourself.';
  const ask = () => {
    let reason = '';
    void confirm({
      title: `Cancel ${b.invitee.name}'s request?`,
      body: (
        <>
          {`${b.appointment.title}. They can’t pay any more and the time opens up for others. ${told} If they are paying right now, that payment shows as a refund you owe.`}
          <span className="field">
            <label htmlFor="unpaid-reason">Reason (optional, the client sees it)</label>
            <textarea id="unpaid-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
          </span>
        </>
      ),
      confirmLabel: 'Cancel request',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync(reason.trim()),
    }).then(ok => {
      if (!ok) return;
      toast.success(`Cancelled ${b.invitee.name}'s request.`);
      onDone();
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
    });
  };
  return (
    <Card title="Waiting for the client to pay" description={b.payUntil ? `You approved it. The time is kept until ${formatWhen(b.payUntil)}, then it opens up for others.` : undefined}>
      <div className="row-actions">
        <Button variant="secondary" onClick={ask}>
          Cancel request
        </Button>
      </div>
    </Card>
  );
}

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
    mutationFn: (free: boolean) => bookingApi.approveRequest(b.id, several ? start : null, free),
    onSuccess: answer => {
      if (answer.payUntil) toast.success(`Approved. ${b.invitee.name} has until ${formatWhen(answer.payUntil)} to pay. ${told}`);
      else toast.success(`${b.invitee.name} is booked for ${formatWhen(answer.startsAt)}. ${told}`);
      onDone();
      refresh();
    },
    // The time was taken, or somebody else answered: show the request as it is now.
    onError: refresh,
  });
  const askFree = () =>
    void confirm({
      title: 'Approve without payment?',
      body: `${b.invitee.name} is booked at once and pays nothing here. ${told}`,
      confirmLabel: 'Approve without payment',
      pendingLabel: 'Approving…',
      action: () => approve.mutateAsync(true),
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
    <Card title="Waiting for your answer" description={[b.asksToPay && 'Approve it and the client gets a link to pay. It is booked once they have paid.', b.answerBy && `Without an answer it is refused by itself on ${formatWhen(b.answerBy)}.`].filter(Boolean).join(' ') || undefined}>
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
          <Button onClick={() => approve.mutate(false)} pending={approve.isPending} pendingLabel="Approving…" disabled={!open.length}>
            Approve
          </Button>
          {b.asksToPay && (
            <Button variant="secondary" onClick={askFree} disabled={approve.isPending || !open.length}>
              Approve without payment
            </Button>
          )}
          <Button variant="secondary" onClick={askDecline} disabled={approve.isPending}>
            Decline
          </Button>
        </div>
      </div>
    </Card>
  );
}
