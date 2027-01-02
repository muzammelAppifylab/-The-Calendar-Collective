import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {BookingAdminDetail, BookingAdminRow} from '../../lib/booking';
import {PAID_HOW, PAID_HOW_LABELS, type PaidHow, toPayText} from '../../lib/prices';
import {refundHow} from '../../lib/sales';
import {bookingApi} from '../booking-api';
import {formatMoney, formatWhen} from '../booking-shared';
import {Button, Card, ErrorNote, Field, Select} from '../ui';

/** What a booking cost and how it was paid, in a few words. `priceName`: a price key as an amount. */
export function paymentText(b: BookingAdminRow, priceName: (key: string) => string): string {
  if (b.due) {
    const amount = formatMoney(b.due.amountMinor, b.due.currency);
    return b.due.paidAt ? `${amount}, paid at the location` : b.status === 'CANCELLED' ? `${amount}, not paid` : toPayText(amount);
  }
  if (b.fromPackage) return 'Paid with a package';
  if (!b.priceKey) return 'Free';
  // Staff who book for a client take the money themselves: never shown as if it was paid here.
  return b.staffMade ? `${priceName(b.priceKey)}, not paid online` : priceName(b.priceKey);
}

/** What cancelling it means for the money; null = nothing. `owner`: the reader is the site owner, who can send it back. */
export function refundNote(b: BookingAdminRow, owner = false): string | null {
  if (b.refundedAt) return null;
  if (b.due) return b.due.paidAt ? 'They paid at the location, so you will owe them a refund: give it back the way they paid.' : null;
  return b.priceKey && !b.staffMade ? `They paid online, so you will owe them a refund. ${refundHow(owner)}` : null;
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
    <Card title="Payment at the location">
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
