import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {BookingAdminDetail, BookingAdminRow} from '../../lib/booking';
import {PAID_HOW, PAID_HOW_LABELS, type PaidHow, paymentWords, toPayText} from '../../lib/prices';
import {type Money, REFUND_WAY} from '../../lib/sales';
import {bookingApi} from '../booking-api';
import {formatMoney, formatWhen} from '../booking-shared';
import {Button, Card, ErrorNote, Field, Select} from '../ui';

/** `paymentWords` (`src/lib/prices.ts`), with the amounts written the reader's way. */
export const paymentText = (b: BookingAdminRow, priceName: (key: string) => string | null, paid?: Money | null): string => paymentWords(b, priceName, paid, formatMoney);

/** A part went back: how much, and what is left to give back while a refund is owed. The amount alone when what they paid isn't known. */
export function partRefundText(b: BookingAdminDetail): string | null {
  if (!b.partRefund) return null;
  const {amountMinor, currency} = b.partRefund;
  const paid = b.due ?? b.paidOnline;
  const left = paid && paid.currency === currency ? paid.amountMinor - amountMinor : 0;
  if (left <= 0) return formatMoney(amountMinor, currency);
  return `${formatMoney(amountMinor, currency)} of ${formatMoney(paid!.amountMinor, currency)}${b.needsRefund ? `. Still to give back: ${formatMoney(left, currency)}` : ''}`;
}

/** What cancelling it means for the money; null = nothing. */
export function refundNote(b: BookingAdminRow): string | null {
  if (b.refundedAt || b.payUntil) return null;
  if (b.due) return b.due.paidAt ? 'They paid you directly, so you will owe them a refund: give it back the way they paid.' : null;
  return b.priceKey && !b.staffMade ? `They paid online, so you will owe them a refund: send the money back yourself once this is cancelled. ${REFUND_WAY}` : null;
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
