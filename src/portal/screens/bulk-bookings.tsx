import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {type BookingAdminRow, BOOKING_LIMITS as L, type BulkAction, type BulkAnswer} from '../../lib/booking';
import {bulkChoices} from '../../lib/bulk-bookings';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {Button, Notice, useConfirm, useToast} from '../ui';
import {refundNote} from './booking-pay';

const many = (n: number) => `${n} ${n === 1 ? 'booking' : 'bookings'}`;
const DONE: Record<BulkAction, string> = {cancel: 'Cancelled', no_show: 'Marked', approve: 'Approved', decline: 'Declined'};

/**
 * Many bookings at once. `picked`: what is ticked, null while selecting is off. The bar offers only what fits every one of
 * them; the server checks each again and says which it left alone.
 */
export function useBulk(rows: BookingAdminRow[] | undefined) {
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
export type Bulk = ReturnType<typeof useBulk>;

export function BulkBar({bulk, now}: {bulk: Bulk; now: number}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [left, setLeft] = useState<{names: Map<number, string>; skipped: BulkAnswer['skipped']} | null>(null);
  const run = useMutation({
    mutationFn: (body: {ids: number[]; action: BulkAction; reason: string}) => bookingApi.bulkBookings(body),
    onSettled: () => queryClient.invalidateQueries({queryKey: ['bookings']}),
  });
  const {picked} = bulk;
  const choices = bulkChoices(picked, now);
  const reachable = picked.filter(b => b.invitee.email).length;
  const told = `${reachable === 0 ? 'Nobody has an email address, so nobody is told' : `${reachable} ${reachable === 1 ? 'person' : 'people'} can be told by email`}`;

  const ask = (action: BulkAction) => {
    const rows = picked;
    let reason = '';
    let answer: BulkAnswer | null = null;
    const paid = action === 'cancel' && rows.some(b => refundNote(b));
    const text: Record<BulkAction, {title: string; body: string; label: string}> = {
      cancel: {title: `Cancel ${many(rows.length)}?`, body: `${told}, if their service sends cancellation emails.${paid ? ' Whoever has paid is owed a refund: send it back the way they paid.' : ''}`, label: `Cancel ${many(rows.length)}`},
      no_show: {title: `Mark ${many(rows.length)} as “didn’t come”?`, body: `${told}, if their service sends no-show emails.`, label: 'Mark them'},
      approve: {title: `Approve ${rows.length === 1 ? '1 request' : `${rows.length} requests`}?`, body: `They are booked. ${told}.`, label: 'Approve'},
      decline: {title: `Decline ${rows.length === 1 ? '1 request' : `${rows.length} requests`}?`, body: `Their times are free again. ${told}.`, label: 'Decline'},
    };
    void confirm({
      title: text[action].title,
      body: (
        <>
          {text[action].body}
          {(action === 'cancel' || action === 'decline') && (
            <span className="field">
              <label htmlFor="bulk-reason">Reason (optional, each client sees it)</label>
              <textarea id="bulk-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
            </span>
          )}
        </>
      ),
      confirmLabel: text[action].label,
      pendingLabel: 'Working…',
      tone: action === 'approve' ? 'primary' : undefined,
      action: async () => {
        answer = await run.mutateAsync({ids: rows.map(b => b.id), action, reason: reason.trim()});
      },
    }).then(ok => {
      if (!ok || !answer) return;
      if (answer.done) toast.success(`${DONE[action]} ${many(answer.done)}.`);
      setLeft(answer.skipped.length ? {names: new Map(rows.map(b => [b.id, `${b.invitee.name}, ${formatWhen(b.startsAt)}`])), skipped: answer.skipped} : null);
      bulk.clear();
    });
  };

  return (
    <>
      <div className="bulk-bar" role="group" aria-label="Chosen bookings">
        <p role="status">
          <span className="num">{picked.length}</span> chosen{bulk.full ? `, the most at once` : ''}
        </p>
        {picked.length > 0 && !choices.length && <p className="muted">Nothing fits all of these. Choose bookings of one kind.</p>}
        {choices.includes('approve') && (
          <Button size="sm" onClick={() => ask('approve')}>
            Approve
          </Button>
        )}
        {choices.includes('decline') && (
          <Button size="sm" variant="secondary" onClick={() => ask('decline')}>
            Decline
          </Button>
        )}
        {choices.includes('no_show') && (
          <Button size="sm" variant="secondary" onClick={() => ask('no_show')}>
            Didn’t come
          </Button>
        )}
        {choices.includes('cancel') && (
          <Button size="sm" variant="secondary" onClick={() => ask('cancel')}>
            Cancel bookings
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setLeft(null);
            bulk.stop();
          }}>
          Done
        </Button>
      </div>
      {left && (
        <Notice tone="warning" title={`${many(left.skipped.length)} left as ${left.skipped.length === 1 ? 'it was' : 'they were'}`}>
          <ul className="bulk-left">
            {left.skipped.map(s => (
              <li key={s.id}>
                {left.names.get(s.id) ?? `Booking ${s.id}`}: {s.reason}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </>
  );
}
