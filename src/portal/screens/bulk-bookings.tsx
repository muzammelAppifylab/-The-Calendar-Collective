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
export type Bulk = ReturnType<typeof useBulk>;

type Left = {names: Map<number, string>; skipped: BulkAnswer['skipped']} | null;

/** One action on many bookings: asked first, done, and what the server left alone (`left`). */
export function useBulkAction() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [left, setLeft] = useState<Left>(null);
  const run = useMutation({
    mutationFn: (body: {ids: number[]; action: BulkAction; reason: string}) => bookingApi.bulkBookings(body),
    onSettled: () => queryClient.invalidateQueries({queryKey: ['bookings']}),
  });
  const ask = (rows: BookingAdminRow[], action: BulkAction, onDone?: () => void) => {
    const reachable = rows.filter(b => (action === 'cancel' ? b.tells.cancelled : action === 'no_show' ? b.tells.noShow : b.invitee.email)).length;
    const told = `${reachable === rows.length ? (reachable === 1 ? 'They are told by email' : 'All of them are told by email') : reachable === 0 ? 'No email goes to them: tell them yourself' : `${reachable} of ${rows.length} are told by email: tell the others yourself`}`;
    let reason = '';
    let answer: BulkAnswer | null = null;
    const paid = action === 'cancel' && rows.some(b => refundNote(b));
    const text: Record<BulkAction, {title: string; body: string; label: string}> = {
      cancel: {title: `Cancel ${many(rows.length)}?`, body: `${told}.${paid ? ' Whoever has paid is owed a refund: it goes back the way they paid.' : ''}`, label: `Cancel ${many(rows.length)}`},
      no_show: {title: `Mark ${many(rows.length)} as “didn’t come”?`, body: `${told}.`, label: 'Mark them'},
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
      cancelLabel: action === 'cancel' ? 'Keep them' : undefined,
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
      onDone?.();
    });
  };
  return {ask, left, forget: () => setLeft(null)};
}
export type BulkDo = ReturnType<typeof useBulkAction>;

export function BulkBar({bulk, act, now}: {bulk: Bulk; act: BulkDo; now: number}) {
  const {picked} = bulk;
  const choices = bulkChoices(picked, now);
  const ask = (action: BulkAction) => act.ask(picked, action, bulk.clear);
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
            act.forget();
            bulk.stop();
          }}>
          Done
        </Button>
      </div>
  );
}

/** What the last action left alone, and why. */
export function BulkLeft({left}: {left: Left}) {
  if (!left) return null;
  return (
    <Notice tone="warning" title={`${many(left.skipped.length)} left as ${left.skipped.length === 1 ? 'it was' : 'they were'}`}>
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
