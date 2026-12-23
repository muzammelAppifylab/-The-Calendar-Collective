import {formatMoney} from '../lib/format';
import type {PrismaClient} from '../platform/db';

/**
 * What a booking's emails say about money: what was paid, and where. Read from the payment itself (the order, or the
 * checkout at the owner's own provider), never worked out again from today's prices. The same words on every retry of an
 * email: its key is fixed, so its text must be too. Null for a free booking.
 */
export async function moneyLine(db: Pick<PrismaClient, 'order' | 'providerCheckout'>, booking: {checkoutId: string | null}): Promise<string | null> {
  if (!booking.checkoutId) return null;
  const own = /^ppc_(\d{1,9})$/.exec(booking.checkoutId);
  if (own) {
    const row = await db.providerCheckout.findUnique({where: {id: Number(own[1])}, select: {price: {select: {amountMinor: true, currency: true}}}});
    return row && `Paid: ${formatMoney(row.price.amountMinor, row.price.currency, 'en-GB')}`;
  }
  const order = await db.order.findUnique({where: {checkoutId: booking.checkoutId}, select: {amountCents: true, currency: true}});
  return order && `Paid: ${formatMoney(order.amountCents, order.currency, 'en-GB')}`;
}
