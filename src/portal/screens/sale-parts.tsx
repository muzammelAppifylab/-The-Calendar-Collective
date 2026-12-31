import {useMutation, useQuery} from '@tanstack/react-query';
import type {ComponentProps} from 'react';

import {type Money, REFUND_HOW, type SaleItem} from '../../lib/sales';
import {bookingApi} from '../booking-api';
import {formatMoney, formatWhen} from '../booking-shared';
import {salePricesQuery} from '../queries';
import {Badge, Button, ErrorNote, Select, useConfirm} from '../ui';

/** What the tabs of Payments and an event's people share: a day, an amount, the prices for sale, and one thing's payments. */

/** "Dec 30, 2026": a day, in the reader's own way of writing it. */
export const dayText = (iso: string) => new Date(iso).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});
export const moneyText = (m: Money | null) => (m ? formatMoney(m.amountMinor, m.currency) : 'Not for sale now');

/** The prices for sale, as a choice. Takes what `form.field()` gives. `below`: only those lower than each of these prices, in the same money. */
export function PriceSelect({below = [], ...props}: Omit<ComponentProps<typeof Select>, 'options'> & {below?: readonly string[]}) {
  const prices = useQuery(salePricesQuery);
  const all = prices.data?.prices ?? [];
  const usual = all.filter(p => below.includes(p.key));
  const list = all.filter(p => usual.every(u => p.currency === u.currency && p.amountCents < u.amountCents));
  return (
    <Select
      {...props}
      disabled={prices.isPending}
      options={[{value: '', label: prices.isPending ? 'Loading…' : prices.error ? 'The prices could not load' : list.length ? 'Choose a price' : all.length ? 'No lower price yet' : 'No prices yet'}, ...list.map(p => ({value: p.key, label: `${p.name} · ${formatMoney(p.amountCents, p.currency)}`}))]}
    />
  );
}

/** What was paid for a package, and what has to go back. */
export function SalePayments({payments, canManage, onDone}: {payments: SaleItem[]; canManage: boolean; onDone: () => unknown}) {
  const confirm = useConfirm();
  const refunded = useMutation({mutationFn: (id: number) => bookingApi.saleRefunded(id), onSuccess: onDone});
  return (
    <>
      <ul className="list" aria-label="Payments">
        {payments.map(p => (
          <li key={p.id} className="list-row">
            <span className="list-row-text">
              <span className="list-row-title num">{moneyText(p.amount)}</span>
              <span className="list-row-sub">{[p.email, p.paidAt && formatWhen(p.paidAt)].filter(Boolean).join(' · ')}</span>
            </span>
            {p.refundedAt ? (
              <Badge>Refunded</Badge>
            ) : (
              <>
                {p.partRefund && <Badge>{moneyText(p.partRefund)} given back</Badge>}
                {p.needsRefund && <Badge tone="warning">Refund owed</Badge>}
                {canManage && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void confirm({
                        title: 'Mark this payment as refunded?',
                        body: `This only writes it down. ${REFUND_HOW}`,
                        confirmLabel: 'Mark refunded',
                        pendingLabel: 'Saving…',
                        action: () => refunded.mutateAsync(p.id),
                      })
                    }>
                    Mark refunded
                  </Button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {refunded.error && <ErrorNote error={refunded.error} />}
    </>
  );
}
