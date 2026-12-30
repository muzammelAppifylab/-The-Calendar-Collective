import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {BookingAdminDetail, BookingAdminRow} from '../../lib/booking';
import {PAID_HOW, PAID_HOW_LABELS, type PaidHow, toPayText} from '../../lib/prices';
import {REFUND_HOW} from '../../lib/sales';
import {bookingApi} from '../booking-api';
import {formatMoney, formatWhen} from '../booking-shared';
import {Button, Card, ErrorNote, Field, Select} from '../ui';

/** Cancelled for one of these: it was never confirmed, so nothing was paid. */
const UNPAID = ['payment_failed', 'payment_timeout', 'declined', 'withdrawn', 'not_answered'];

/** What a booking cost and how it was paid, in a few words. `priceName`: a price key as an amount; null when it can't be read. */
export function paymentText(b: BookingAdminRow, priceName: (key: string) => string | null): string {
  if (b.due) {
    const amount = formatMoney(b.due.amountMinor, b.due.currency);
    return b.due.paidAt ? `${amount}, ${b.priceKey ? 'paid at the location' : 'paid outside the site'}` : b.status === 'CANCELLED' ? `${amount}, not paid` : toPayText(amount);
  }
  if (b.fromPackage) return 'Paid with a slot from a package';
  if (b.fromMembership) return 'Included in membership';
  if (!b.priceKey) return 'Free';
  const amount = priceName(b.priceKey);
  // Never paid: still waiting, or called off before it was.
  if (b.status === 'PENDING_PAYMENT' || b.status === 'PENDING_APPROVAL') return amount ? `${amount}, not paid yet` : 'Not paid yet';
  if (b.cancelReason && UNPAID.includes(b.cancelReason) && !b.needsRefund && !b.refundedAt) return amount ? `${amount}, not paid` : 'Not paid';
  // Staff who book for a client take the money themselves: never shown as if it was paid here.
  if (b.staffMade) return amount ? `${amount}, not paid online` : 'Not paid online';
  return amount ?? 'Paid';
}

/** What cancelling it means for the money; null = nothing. */
export function refundNote(b: BookingAdminRow): string | null {
  if (b.refundedAt || b.payUntil) return null;
  if (b.due) return b.due.paidAt ? 'They paid you directly, so you will owe them a refund: give it back the way they paid.' : null;
  return b.priceKey && !b.staffMade ? `They paid online, so you will owe them a refund. ${REFUND_HOW}` : null;
}

/** In a booking's drawer: a payment at the location, marked as made (or taken back). */
export function PayAtLocation({booking: b, canManage}: {booking: BookingAdminDetail; canManage: boolean}) {
  const queryClient = useQueryClient();
  const [how, setHow] = useState<PaidHow>('cash');
  const save = useMutation({
    mutationFn: (value: PaidHow | null) => bookingApi.markPaid(b.id, value),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['bookings']}),
  });
  if (!b.due) return null;
  const amount = formatMoney(b.due.amountMinor, b.due.currency);
  const open = b.status === 'CONFIRMED' || b.status === 'NO_SHOW';
  if (!b.due.paidAt && !open) return null;
  return (
    <Card title={b.priceKey ? 'Payment at the location' : 'Payment outside the site'}>
      <div className="form-stack">
        {b.due.paidAt ? (
          <>
            <p>{`${amount} paid${b.due.how ? ` (${PAID_HOW_LABELS[b.due.how].toLowerCase()})` : ''}, marked ${formatWhen(b.due.paidAt)}${b.paidBy ? ` by ${b.paidBy}` : ''}.`}</p>
            {canManage && open && (
              <div>
                <Button variant="ghost" size="sm" pending={save.isPending} onClick={() => save.mutate(null)}>
                  Not paid after all
                </Button>
              </div>
            )}
          </>
        ) : (
          <>
            <p>{toPayText(amount)}</p>
            {canManage && (
              <>
                <Field id="paid-how" label="How they paid">
                  <Select id="paid-how" value={how} onChange={event => setHow(event.target.value as PaidHow)} options={PAID_HOW.map(value => ({value, label: PAID_HOW_LABELS[value]}))} />
                </Field>
                <div>
                  <Button variant="secondary" size="sm" pending={save.isPending} onClick={() => save.mutate(how)}>
                    Mark as paid
                  </Button>
                </div>
              </>
            )}
          </>
        )}
        {save.error && <ErrorNote error={save.error} />}
      </div>
    </Card>
  );
}
