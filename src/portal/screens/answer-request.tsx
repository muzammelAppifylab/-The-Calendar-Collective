import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {BOOKING_LIMITS as L, type BookingAdminDetail, type BookingAdminRow} from '../../lib/booking';
import {PAID_HOW, PAID_HOW_LABELS, type PaidHow} from '../../lib/prices';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {Button, Card, ErrorNote, RadioCards, useConfirm, useToast} from '../ui';
import {CancelAsk} from './cancel-email';
import {useTakeKept} from './take-kept';

const toldOf = (b: BookingAdminRow) => (b.invitee.email ? 'They are emailed.' : 'There is no email address, so tell them yourself.');

/** Longer than they have now: each choice with the moment it ends, never past the start. */
function longerThan(b: BookingAdminRow): {hours: number; until: string}[] {
  const [now, start, has] = [Date.now(), Date.parse(b.startsAt), Date.parse(b.payUntil ?? b.startsAt)];
  const all = L.payWithinHours.map(hours => ({hours, until: Math.min(now + hours * 3_600_000, start)})).filter(o => o.until > has + 60_000);
  return all.filter((o, i) => o.until < start || i === all.findIndex(x => x.until === start)).map(o => ({hours: o.hours, until: new Date(o.until).toISOString()}));
}

/** What staff do about an approved booking that still has to be paid: from its row's menu and from its drawer. */
export function useUnpaid(onDone: () => void = () => {}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const cancel = useMutation({mutationFn: ({id, reason, emailClient}: {id: number; reason: string; emailClient?: boolean}) => bookingApi.cancelBooking(id, reason, emailClient)});
  const refresh = () => {
    void queryClient.invalidateQueries({queryKey: ['bookings']});
    void queryClient.invalidateQueries({queryKey: ['contacts']});
  };
  const confirmFree = (b: BookingAdminRow) => {
    let paid = false;
    let how: PaidHow | '' = 'cash';
    void confirm({
      title: 'Confirm without payment?',
      body: (
        <>
          {`${b.invitee.name} is booked for ${formatWhen(b.startsAt)} and pays nothing online. ${toldOf(b)} If they are paying online right now, that payment shows as a refund you owe.`}
          <span className="field">
            <label htmlFor="unpaid-how">How they paid you</label>
            <select id="unpaid-how" defaultValue={how} onChange={e => (how = e.target.value as PaidHow | '')}>
              {PAID_HOW.map(value => (
                <option key={value} value={value}>
                  {value === 'other' ? 'Another way, like a bank transfer' : PAID_HOW_LABELS[value]}
                </option>
              ))}
              <option value="">They don’t pay</option>
            </select>
          </span>
        </>
      ),
      confirmLabel: 'Confirm without payment',
      pendingLabel: 'Confirming…',
      tone: 'primary',
      action: async () => {
        paid = !(await bookingApi.confirmUnpaid(b.id, how || null)).changed;
      },
    }).then(ok => {
      if (!ok) return;
      toast.success(paid ? `${b.invitee.name} was booked already.` : `${b.invitee.name} is booked for ${formatWhen(b.startsAt)}.`);
      onDone();
      refresh();
    });
  };
  const moreTime = (b: BookingAdminRow) => {
    const choices = longerThan(b);
    let hours = choices[0]?.hours ?? 0;
    let until = '';
    void confirm({
      title: `Give ${b.invitee.name} more time to pay?`,
      body: (
        <>
          {`${b.payUntil ? `They have until ${formatWhen(b.payUntil)}. ` : ''}${b.invitee.email ? 'They are emailed the link again, with the new deadline.' : toldOf(b)}`}
          <span className="field">
            <label htmlFor="unpaid-until">They can pay until</label>
            <select id="unpaid-until" defaultValue={hours} onChange={e => (hours = Number(e.target.value))}>
              {choices.map(o => (
                <option key={o.hours} value={o.hours}>
                  {o.until === new Date(b.startsAt).toISOString() ? `${formatWhen(o.until)} (when it starts)` : `${formatWhen(o.until)} (${o.hours} hours from now)`}
                </option>
              ))}
            </select>
          </span>
        </>
      ),
      confirmLabel: 'Give more time',
      pendingLabel: 'Saving…',
      tone: 'primary',
      action: async () => {
        until = (await bookingApi.giveMoreTime(b.id, hours)).payUntil;
      },
    }).then(ok => {
      if (!ok) return;
      toast.success(`${b.invitee.name} has until ${formatWhen(until)} to pay.`);
      refresh();
    });
  };
  const cancelRequest = (b: BookingAdminRow) => {
    let reason = '';
    // Left alone: they are told, whatever the service says of its cancellations.
    let emailClient: boolean | undefined;
    void confirm({
      title: `Cancel ${b.invitee.name}'s request?`,
      body: (
        <>
          {`${b.appointment.title}. They can’t pay any more and the time opens up for others.${b.invitee.email ? '' : ' There is no email address, so tell them yourself.'} If they are paying right now, that payment shows as a refund you owe.`}
          <CancelAsk id="unpaid-reason" start owed={null} reachable={Boolean(b.invitee.email)} onReason={text => (reason = text)} onChange={on => (emailClient = on)} />
        </>
      ),
      confirmLabel: 'Cancel request',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync({id: b.id, reason: reason.trim(), emailClient}),
    }).then(ok => {
      if (!ok) return;
      toast.success(`Cancelled ${b.invitee.name}'s request.`);
      onDone();
      refresh();
    });
  };
  return {confirmFree, moreTime, cancelRequest, canExtend: (b: BookingAdminRow) => longerThan(b).length > 0};
}

/** Approved, and the client has yet to pay: until when, what helps them pay, and a way to book it without or call it off. */
export function WaitingToPay({booking: b, onDone, onCorrect}: {booking: BookingAdminDetail; onDone: () => void; onCorrect: () => void}) {
  const toast = useToast();
  const unpaid = useUnpaid(onDone);
  const resend = useMutation({mutationFn: () => bookingApi.resendLink(b.id), onSuccess: () => toast.success(`Sent ${b.invitee.name} the link to pay.`)});
  const open = b.payUntil !== null && Date.parse(b.payUntil) > Date.now();
  return (
    <Card
      title="Waiting for the client to pay"
      description={!b.payUntil ? undefined : open ? `You approved it. The time is kept until ${formatWhen(b.payUntil)}, then it opens up for others.` : 'The time to pay is over. It opens up for others in a few minutes.'}>
      <div className="form-stack">
        {resend.error && <ErrorNote error={resend.error} title="Not sent" />}
        <div className="row-actions">
          {b.invitee.email && (
            <Button onClick={() => resend.mutate()} pending={resend.isPending} pendingLabel="Sending…" disabled={!open}>
              Send the pay link again
            </Button>
          )}
          {b.invitee.kind === 'guest' && (
            <Button variant="secondary" onClick={onCorrect} disabled={!open || resend.isPending}>
              {b.invitee.email ? 'Correct the email' : 'Add an email'}
            </Button>
          )}
          <Button variant="secondary" onClick={() => unpaid.moreTime(b)} disabled={!open || resend.isPending || !unpaid.canExtend(b)}>
            Give more time
          </Button>
          <Button variant="secondary" onClick={() => unpaid.confirmFree(b)} disabled={!open || resend.isPending}>
            Confirm without payment
          </Button>
          <Button variant="danger" onClick={() => unpaid.cancelRequest(b)} disabled={resend.isPending}>
            Cancel request
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** A request in the booking's drawer: pick one of the times offered (when there are several), then approve or decline. */
export function AnswerRequest({booking: b, onDone}: {booking: BookingAdminDetail; onDone: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const takeKept = useTakeKept();
  const several = b.offers.length > 1;
  const open = b.offers.filter(start => new Date(start).getTime() > Date.now());
  const [start, setStart] = useState(open[0] ?? '');
  const told = b.invitee.email ? 'They are emailed.' : 'There is no email address, so tell them yourself.';
  const refresh = () => {
    void queryClient.invalidateQueries({queryKey: ['bookings']});
    void queryClient.invalidateQueries({queryKey: ['contacts']});
  };
  const approve = useMutation({
    // A time they offered may be kept for somebody on a waiting list by now: asked first.
    mutationFn: (free: boolean) => takeKept(take => bookingApi.approveRequest(b.id, several ? start : null, free, take)),
    onSuccess: answer => {
      if (!answer) return;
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
      tone: 'primary',
    }).then(ok => ok && approve.mutate(true));
  const decline = useMutation({mutationFn: ({reason, emailClient}: {reason: string; emailClient?: boolean}) => bookingApi.declineRequest(b.id, reason, emailClient)});
  const askDecline = () => {
    let reason = '';
    let emailClient: boolean | undefined;
    void confirm({
      title: `Decline ${b.invitee.name}'s request?`,
      body: (
        <>
          {`${b.appointment.title}. The time opens up for others.${b.invitee.email ? '' : ' There is no email address, so tell them yourself.'}`}
          <CancelAsk id="decline-reason" start owed={null} reachable={Boolean(b.invitee.email)} onReason={text => (reason = text)} onChange={on => (emailClient = on)} />
        </>
      ),
      confirmLabel: 'Decline request',
      pendingLabel: 'Declining…',
      action: () => decline.mutateAsync({reason: reason.trim(), emailClient}),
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
        {!open.length && <p className="muted">{several ? 'The times they offered have passed' : 'Its time has passed'}, so it can’t be approved any more.</p>}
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
