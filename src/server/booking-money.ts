import {Prisma} from '../generated/prisma/client';
import {formatMoney} from '../lib/format';
import {toPayText} from '../lib/prices';
import type {PrismaClient} from '../platform/db';
import {sellingCatalogue} from './payments/settings';

/** SQL, on the booking aliased `b`: cancelling it owes its money back (paid online, or marked paid at the location, and not sent back yet). */
export const refundOwed = Prisma.sql`((b."checkout_id" IS NOT NULL OR b."due_paid_at" IS NOT NULL) AND b."refunded_at" IS NULL)`;

export interface Due {
  minor: number;
  currency: string;
}

/** What a booking to be paid at the location costs, from the catalogue the owner sells from now; null = that price isn't for sale. */
export async function dueOf(db: Pick<PrismaClient, 'providerSettings' | 'providerPrice'>, requestUrl: string, priceKey: string): Promise<Due | null> {
  const catalogue = await sellingCatalogue(db, requestUrl);
  const price = catalogue.ok ? catalogue.prices.find(p => p.key === priceKey) : undefined;
  return price ? {minor: price.amountCents, currency: price.currency} : null;
}

type DueRow = {dueMinor: number | null; dueCurrency: string | null};

/** "£45.00": what is (or was) to pay at the location; null = it isn't paid there. */
export const dueText = (row: DueRow): string | null => (row.dueMinor === null || !row.dueCurrency ? null : formatMoney(row.dueMinor, row.dueCurrency, 'en-GB'));

/**
 * What a booking's emails say about money: what was paid, and where. Read from the payment itself (the order, or the
 * checkout at the owner's own provider), never worked out again from today's prices. The same words on every retry of an
 * email: its key is fixed, so its text must be too. Null for a free booking.
 */
export async function moneyLine(db: Pick<PrismaClient, 'order' | 'providerCheckout'>, booking: {checkoutId: string | null; clientPackageId: number | null} & DueRow): Promise<string | null> {
  const due = dueText(booking);
  if (due) return toPayText(due);
  if (booking.clientPackageId) return 'Paid with a visit from a package.';
  if (!booking.checkoutId) return null;
  const own = /^ppc_(\d{1,9})$/.exec(booking.checkoutId);
  if (own) {
    const row = await db.providerCheckout.findUnique({where: {id: Number(own[1])}, select: {price: {select: {amountMinor: true, currency: true}}}});
    return row && `Paid: ${formatMoney(row.price.amountMinor, row.price.currency, 'en-GB')}`;
  }
  const order = await db.order.findUnique({where: {checkoutId: booking.checkoutId}, select: {amountCents: true, currency: true}});
  return order && `Paid: ${formatMoney(order.amountCents, order.currency, 'en-GB')}`;
}
