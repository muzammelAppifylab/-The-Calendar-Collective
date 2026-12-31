import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {type BookingAdminRow, BOOKING_LIMITS as L, type BulkAction, type BulkAnswer} from '../../lib/booking';
import {APPROVE_AT_ONCE, bookingsFor, bulkChoices, cancelTellsAll, toldOfCancel} from '../../lib/bulk-bookings';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {Button, Notice, useConfirm, useToast} from '../ui';
import {refundNote} from './booking-pay';
import {CancelAsk} from './cancel-email';

const many = (n: number) => `${n} ${n === 1 ? 'booking' : 'bookings'}`;
const DONE: Record<BulkAction, string> = {cancel: 'Cancelled', no_show: 'Marked as no-show:', approve: 'Approved', decline: 'Declined'};

/**
 * Many bookings at once. `picked`: what is ticked, null while selecting is off. Each button of the bar is
 * for those it fits; the server checks each again and says which it left alone.
 */
export function useBulk<T extends {id: number} = BookingAdminRow>(rows: T[] | undefined) {
  const shown = (rows ?? []).slice(0, L.bulk);
  const [on, setOn] = useState(false);
  const [ids, setIds] = useState<ReadonlySet<number>>(new Set());
  const picked = (rows ?? []).filter(row => ids.has(row.id));
  return {
    on,
    picked,
    start: () => setOn(true),
    stop: () => {
      setOn(false);
      setIds(new Set());
    },
    clear: () => setIds(new Set()),
    /** The rows on the screen, as many as one action takes; null when they are all chosen. */
    all: shown.every(row => ids.has(row.id)) ? null : () => setIds(new Set(shown.map(row => row.id))),
    allText: (rows?.length ?? 0) > L.bulk ? `Select the first ${L.bulk}` : 'Select all shown',
    has: (id: number) => ids.has(id),
    full: picked.length >= L.bulk,
    toggle: (id: number) =>
      setIds(current => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
  };
}
export type Bulk<T extends {id: number} = BookingAdminRow> = ReturnType<typeof useBulk<T>>;

/** "20 of 34 answered", under a dialog whose body is drawn once: `listen` gives it the number so far. */
function Progress({total, listen}: {total: number; listen: (say: (done: number) => void) => void}) {
  const [done, setDone] = useState(0);
  useEffect(() => listen(setDone), [listen]);
  return (
    <span className="cancel-email" role="status">
      {done > 0 && `${done} of ${total} answered.`}
    </span>
  );
}

type Left = {names: Map<number, string>; skipped: BulkAnswer['skipped']} | null;

/** One action on many bookings: asked first, done, and what the server left alone (`left`). */
export function useBulkAction() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [left, setLeft] = useState<Left>(null);
  const run = useMutation({
    mutationFn: (send: () => Promise<void>) => send(),
    onSettled: () => queryClient.invalidateQueries({queryKey: ['bookings']}),
  });
  const ask = (rows: BookingAdminRow[], action: BulkAction, onDone?: () => void) => {
    // A meeting poll's booking: each of the people who can come.
    const voters = action === 'cancel' ? rows.reduce((n, b) => n + (cancelTellsAll(b, Date.now()) ? b.guestCount : 0), 0) : 0;
    const reachable = rows.filter(b => b.invitee.email).length + voters;
    const told = `${reachable === 0 ? 'Nobody has an email address, so nobody is told' : `${reachable} ${reachable === 1 ? 'person' : 'people'} can be told by email`}`;
    let reason = '';
    // Left alone: as each service says (a request that is declined: told).
    let emailClient: boolean | undefined;
    // In the order they came in; those not sent yet stay in `waiting`, so trying again goes on where it stopped.
    let waiting = rows.map(b => b.id).sort((a, b) => a - b);
    const answer: BulkAnswer = {done: 0, skipped: []};
    let progress = (_done: number) => {};
    const listen = (say: (done: number) => void) => void (progress = say);
    const groupOf = action === 'approve' ? APPROVE_AT_ONCE : L.bulk;
    const paid = action === 'cancel' && rows.some(b => !b.toPay && refundNote(b));
    const byDefault = toldOfCancel(rows).length + voters;
    const text: Record<BulkAction, {title: string; body: string; label: string}> = {
      cancel: {title: `Cancel ${many(rows.length)}?`, body: `${reachable ? 'Their times open up for others.' : `${told}.`}${paid ? ' Whoever has paid is owed a refund: send it back the way they paid.' : ''}`, label: `Cancel ${many(rows.length)}`},
      no_show: {title: `Mark ${many(rows.length)} as ${rows.length === 1 ? 'a no-show' : 'no-shows'}?`, body: `${told}, if their appointment sends no-show emails.`, label: 'Mark as no-show'},
      approve: {title: `Approve ${rows.length === 1 ? '1 request' : `${rows.length} requests`}?`, body: `They are booked, or, where the client pays after your yes, once they have paid. ${told}.`, label: 'Approve'},
      decline: {title: `Decline ${rows.length === 1 ? '1 request' : `${rows.length} requests`}?`, body: `Their times are free again.${reachable ? '' : ` ${told}.`}`, label: 'Decline'},
    };
    void confirm({
      title: text[action].title,
      body: (
        <>
          {text[action].body}
          {(action === 'cancel' || action === 'decline') && (
            <CancelAsk
              many
              id="bulk-reason"
              reachable={reachable > 0}
              unseen={voters > 0 && voters === reachable}
              start={action === 'decline' || byDefault > 0}
              hint={action === 'cancel' && byDefault < reachable ? `${byDefault} of ${reachable} are told: the other appointments send no cancellation email. To tell everyone, untick this and tick it again.` : `${told}.`}
              ticked={`${told}.`}
              off="Their appointments send no cancellation email. Your own automations still go out."
              owed={paid ? 'Whoever has paid is owed a refund, and won’t be told. Let them know yourself.' : null}
              onReason={text => (reason = text)}
              onChange={on => (emailClient = on)}
            />
          )}
          {rows.length > groupOf && <Progress total={rows.length} listen={listen} />}
        </>
      ),
      confirmLabel: text[action].label,
      pendingLabel: 'Working…',
      tone: action === 'approve' ? 'primary' : undefined,
      action: () =>
        run.mutateAsync(async () => {
          while (waiting.length) {
            const got = await bookingApi.bulkBookings({ids: waiting.slice(0, groupOf), action, reason: reason.trim(), emailClient});
            waiting = waiting.slice(groupOf);
            answer.done += got.done;
            answer.skipped.push(...got.skipped);
            progress(rows.length - waiting.length);
          }
        }),
    }).then(ok => {
      // Closed after a part of them went through: say what was done.
      if (!ok && waiting.length === rows.length) return;
      if (answer.done) toast.success(`${DONE[action]} ${many(answer.done)}.`);
      setLeft(answer.skipped.length ? {names: new Map(rows.map(b => [b.id, `${b.invitee.name}, ${formatWhen(b.startsAt)}`])), skipped: answer.skipped} : null);
      if (ok) onDone?.();
    });
  };
  return {ask, left, forget: () => setLeft(null)};
}
export type BulkDo = ReturnType<typeof useBulkAction>;

export function BulkBar({bulk, act, now}: {bulk: Bulk; act: BulkDo; now: number}) {
  const {picked} = bulk;
  const choices = bulkChoices(picked, now);
  const button = (action: BulkAction, label: string, variant?: 'secondary') => {
    const rows = bookingsFor(picked, action, now);
    return rows.length ? (
      <Button size="sm" variant={variant} onClick={() => act.ask(rows, action, bulk.clear)}>
        {rows.length < picked.length ? `${label} (${rows.length})` : label}
      </Button>
    ) : null;
  };
  return (
      <div className="bulk-bar" role="group" aria-label="Chosen bookings">
        <p role="status">
          <span className="num">{picked.length}</span> chosen{bulk.full ? `, the most at once` : ''}
        </p>
        {bulk.all && (
          <Button size="sm" variant="ghost" onClick={bulk.all}>
            {bulk.allText}
          </Button>
        )}
        {picked.length > 0 && !choices.length && <p className="muted">Nothing can be done to these any more.</p>}
        {button('approve', 'Approve')}
        {button('decline', 'Decline', 'secondary')}
        {button('no_show', 'Mark as no-show', 'secondary')}
        {button('cancel', 'Cancel bookings', 'secondary')}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            act.forget();
            bulk.stop();
          }}>
          Done
        </Button>
      </div>
  );
}

/** What the last action left alone, and why. */
export function BulkLeft({left, onDismiss}: {left: Left; onDismiss: () => void}) {
  if (!left) return null;
  return (
    <Notice tone="warning" title={`${many(left.skipped.length)} left as ${left.skipped.length === 1 ? 'it was' : 'they were'}`} action={<Button size="sm" variant="secondary" onClick={onDismiss}>Dismiss</Button>}>
      <ul className="bulk-left">
        {left.skipped.map(s => (
          <li key={s.id}>
            {left.names.get(s.id) ?? `Booking ${s.id}`}: {s.reason}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
