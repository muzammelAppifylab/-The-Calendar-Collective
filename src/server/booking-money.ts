import {Prisma} from '../generated/prisma/client';
import {formatMoney} from '../lib/format';
import type {Say} from '../lib/i18n/translate';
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
  const catalogue = await sellingCatalogue(db, requestUrl, {need: [priceKey]});
  const price = catalogue.ok ? catalogue.prices.find(p => p.key === priceKey) : undefined;
  return price ? {minor: price.amountCents, currency: price.currency} : null;
}

type DueRow = {dueMinor: number | null; dueCurrency: string | null};
/** Its price key is gone (`confirmUnpaid`): paid to the host outside the site, not something to pay at the visit. */
type PaidRow = DueRow & {duePaidAt: Date | null; priceKey: string | null};

/** "£45.00": what is (or was) to pay at the location; null = it isn't paid there. `tag`: written as that language does. */
export const dueText = (row: DueRow, tag = 'en-GB'): string | null => (row.dueMinor === null || !row.dueCurrency ? null : formatMoney(row.dueMinor, row.dueCurrency, tag));

/** What was paid online for these bookings, by their `checkout_id`: read from the payments, as `moneyLine` does. */
export async function chargesOf(db: Pick<PrismaClient, 'order' | 'providerCheckout'>, checkoutIds: string[]): Promise<Map<string, {amountMinor: number; currency: string}>> {
  const own = checkoutIds.flatMap(id => (/^ppc_\d{1,9}$/.test(id) ? [Number(id.slice(4))] : []));
  const builtIn = checkoutIds.filter(id => !id.startsWith('ppc_'));
  const [orders, checkouts] = await Promise.all([
    builtIn.length ? db.order.findMany({where: {checkoutId: {in: builtIn}}, select: {checkoutId: true, amountCents: true, currency: true}, take: builtIn.length}) : [],
    own.length ? db.providerCheckout.findMany({where: {id: {in: own}}, select: {id: true, price: {select: {amountMinor: true, currency: true}}}, take: own.length}) : [],
  ]);
  return new Map([
    ...orders.map(o => [o.checkoutId, {amountMinor: o.amountCents, currency: o.currency}] as const),
    ...checkouts.map(c => [`ppc_${c.id}`, c.price] as const),
  ]);
}

/** What a booking keeps about its money. */
export type MoneyRow = DueRow & {status: string; checkoutId: string | null; duePaidAt: Date | null; needsRefund: boolean; refundedAt: Date | null; partRefundMinor: number | null; partRefundCurrency: string | null};
/** Where the money of a booking they paid for is now; null = nothing was paid. */
export const chargeState = (row: MoneyRow): 'paid' | 'owed' | 'refunded' | null =>
  row.refundedAt ? 'refunded' : row.needsRefund ? 'owed' : (row.status === 'CONFIRMED' || row.status === 'NO_SHOW') && (row.checkoutId || row.duePaidAt) ? 'paid' : null;
/** What was really paid for it, at the location or online (`charges`: `chargesOf`); null = not known. */
export const paidOf = (row: MoneyRow, charges: Map<string, {amountMinor: number; currency: string}>): {amountMinor: number; currency: string} | null =>
  row.duePaidAt && row.dueMinor !== null && row.dueCurrency ? {amountMinor: row.dueMinor, currency: row.dueCurrency} : ((row.checkoutId && charges.get(row.checkoutId)) || null);

/**
 * What a booking's emails say about money: what was paid, and where. Read from the payment itself (the order, or the
 * checkout at the owner's own provider), never worked out again from today's prices. The same words on every retry of an
 * email: its key is fixed, so its text must be too. Null for a free booking. Read once, said in any language; `toHost`: said to
 * the host, about their client.
 */
export async function moneyLine(db: Pick<PrismaClient, 'order' | 'providerCheckout'>, booking: {checkoutId: string | null; clientPackageId: number | null; membershipUseId: number | null} & PaidRow): Promise<((t: Say, toHost?: boolean) => string) | null> {
  if (dueText(booking) && !booking.priceKey && booking.duePaidAt) return t => t('mail.paid', {amount: dueText(booking, t.tag)!});
  if (dueText(booking)) return t => t('pay.toPay', {amount: dueText(booking, t.tag)!});
  if (booking.clientPackageId) return (t, toHost) => (toHost ? 'Booked with 1 slot from their package.' : t('mail.paidPackage'));
  if (booking.membershipUseId) return (t, toHost) => (toHost ? 'Included in their membership.' : t('mail.membership'));
  if (!booking.checkoutId) return null;
  const own = /^ppc_(\d{1,9})$/.exec(booking.checkoutId);
  if (own) {
    const row = await db.providerCheckout.findUnique({where: {id: Number(own[1])}, select: {price: {select: {amountMinor: true, currency: true}}}});
    return row && (t => t('mail.paid', {amount: formatMoney(row.price.amountMinor, row.price.currency, t.tag)}));
  }
  const order = await db.order.findUnique({where: {checkoutId: booking.checkoutId}, select: {amountCents: true, currency: true}});
  return order && (t => t('mail.paid', {amount: formatMoney(order.amountCents, order.currency, t.tag)}));
}
