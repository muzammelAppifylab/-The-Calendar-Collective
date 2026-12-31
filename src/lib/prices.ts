/**
 * What a service costs, from its price keys. A price for a length (`lengthPrices`) replaces the service's own prices
 * for a booking of that length. Every place that shows or charges a price asks here; the amount itself is always the
 * catalogue's. Browser-safe and pure.
 */
import type {BookingAdminRow} from './booking';
import {formatMoney} from './format';
import type {BrowserSay} from './i18n/translate';
import type {Money} from './sales';

/** The one price of a length (one of the service's `durationOptions`). */
export interface LengthPrice {
  minutes: number;
  priceKey: string;
}

export interface Priced {
  priceKeys: readonly string[];
  lengthPrices: readonly LengthPrice[];
}

/** The prices a booking of `minutes` may be charged: that length's own, else the service's; [] = that length is free. */
export function pricesOf(a: Priced, minutes: number): string[] {
  const own = a.lengthPrices.find(p => p.minutes === minutes);
  return own ? [own.priceKey] : [...a.priceKeys];
}

/** It asks for money for at least one of its lengths. */
export const isPriced = (a: Priced): boolean => a.priceKeys.length > 0 || a.lengthPrices.length > 0;

/** Every price key any of its lengths can charge, each once (what a "from" price is the lowest of). */
export const allPrices = (a: Priced, lengths: readonly number[]): string[] => [...new Set(lengths.flatMap(minutes => pricesOf(a, minutes)))];

/** Whether some of its lengths cost nothing while others do. */
export const partlyFree = (a: Priced, lengths: readonly number[]): boolean => isPriced(a) && lengths.some(minutes => !pricesOf(a, minutes).length);

/** Only prices of lengths it offers, and only while there is a choice of lengths. */
export const keepOffered = (list: readonly LengthPrice[], lengths: readonly number[]): LengthPrice[] =>
  lengths.length > 1 ? lengths.flatMap(minutes => list.find(p => p.minutes === minutes) ?? []) : [];

/** A price as the catalogue gives it. */
export interface ShownPrice {
  key: string;
  name: string;
  amountCents: number;
  currency: string;
}

/** What these prices come to: "£45.00", "From £30.00", "Free" for none; null when the catalogue can't be read right now. */
function fromText(keys: readonly string[], byKey: ReadonlyMap<string, ShownPrice>, t?: BrowserSay): string | null {
  if (!keys.length) return t ? t('price.free') : 'Free';
  const lowest = lowestOf(keys, byKey, t);
  return lowest && (lowest.several ? (t ? t('price.from', {price: lowest.price}) : `From ${lowest.price}`) : lowest.price);
}

function lowestOf(keys: readonly string[], byKey: ReadonlyMap<string, ShownPrice>, t?: BrowserSay): {price: string; several: boolean} | null {
  const shown = keys.flatMap(key => byKey.get(key) ?? []);
  const cheapest = [...shown].sort((x, y) => x.amountCents - y.amountCents)[0];
  return cheapest ? {price: formatMoney(cheapest.amountCents, cheapest.currency, t?.tag || 'en-GB'), several: shown.length > 1} : null;
}

/** A service's price in a few words: "Free", "£45.00", "From £30.00", "Free or from £30.00", "Paid" when it can't be read. */
export function priceText(a: Priced, lengths: readonly number[], byKey: ReadonlyMap<string, ShownPrice>, t?: BrowserSay): string {
  if (t) {
    if (!partlyFree(a, lengths)) return fromText(allPrices(a, lengths), byKey, t) ?? t('price.paid');
    const lowest = lowestOf(allPrices(a, lengths), byKey, t);
    return !lowest ? t('price.freeOrPaid') : lowest.several ? t('price.freeOrFrom', {price: lowest.price}) : t('price.freeOr', {price: lowest.price});
  }
  const text = fromText(allPrices(a, lengths), byKey) ?? 'Paid';
  return partlyFree(a, lengths) ? `Free or ${text === 'Paid' ? 'paid' : text.replace(/^From/, 'from')}` : text;
}

/** What one length costs, for the booking page's script. */
export interface LengthCost {
  minutes: number;
  /** "Free", "£45.00", "From £30.00" or "Paid". */
  text: string;
  /** Its price keys: [] = free, several = the client picks one. */
  keys: string[];
}

export const lengthCosts = (a: Priced, lengths: readonly number[], byKey: ReadonlyMap<string, ShownPrice>, t?: BrowserSay): LengthCost[] =>
  lengths.map(minutes => {
    const keys = pricesOf(a, minutes);
    return {minutes, text: fromText(keys, byKey, t) ?? (t ? t('price.paid') : 'Paid'), keys};
  });

/** The booking form's button for a price: it says the amount when there is only one. `later`: they pay at the location. */
export function payLabel(cost: Pick<LengthCost, 'text' | 'keys'>, later = false, t?: BrowserSay): string {
  const known = cost.keys.length === 1 && cost.text !== (t ? t('price.paid') : 'Paid');
  if (!cost.keys.length || later) return t ? t('book.confirm') : 'Confirm booking';
  if (!t) return known ? `Continue to payment · ${cost.text}` : 'Continue to payment';
  return known ? t('book.payAmount', {amount: cost.text}) : t('book.pay');
}

/** Where a priced service is paid: on the site when booking, at the visit, or as the client picks (`appointments.pay_where`). */
export const PAY_WHERE = ['ONLINE', 'LOCATION', 'CHOICE'] as const;
export type PayWhere = (typeof PAY_WHERE)[number];

/** How a payment at the location was made. */
export const PAID_HOW = ['cash', 'card', 'other'] as const;
export type PaidHow = (typeof PAID_HOW)[number];
export const PAID_HOW_LABELS: Record<PaidHow, string> = {cash: 'Cash', card: 'Card', other: 'Another way'};

/** "Always the same words": the page, the emails and the dashboard say it alike. */
export const toPayText = (amount: string) => `To pay at the location: ${amount}`;

type PaidBooking = Pick<BookingAdminRow, 'priceKey' | 'status' | 'cancelReason' | 'needsRefund' | 'refundedAt' | 'fromPackage' | 'fromMembership' | 'staffMade'> & {
  due: Pick<NonNullable<BookingAdminRow['due']>, 'amountMinor' | 'currency' | 'paidAt'> | null;
};

/** Cancelled for one of these: it was never confirmed, so nothing was paid. */
const UNPAID = ['payment_failed', 'payment_timeout', 'declined', 'withdrawn', 'not_answered'];

/**
 * What a booking cost and how it was paid, in a few words. `priceName`: a price key as an amount, by today's prices; null when it
 * can't be read. `paid`: what was really paid online (in the drawer and the CSV); null = not known, and then no amount is said.
 */
export function paymentWords(b: PaidBooking, priceName: (key: string) => string | null, paid: Money | null | undefined, money: (amountMinor: number, currency: string) => string): string {
  if (b.due) {
    const amount = money(b.due.amountMinor, b.due.currency);
    return b.due.paidAt ? `${amount}, ${b.priceKey ? 'paid at the location' : 'paid outside the site'}` : b.status === 'CANCELLED' ? `${amount}, not paid` : toPayText(amount);
  }
  if (b.fromPackage) return 'Paid with a slot from a package';
  if (b.fromMembership) return 'Included in membership';
  // Without a price, but paid online: staff had confirmed it without the payment that came in after all.
  const took = paid && money(paid.amountMinor, paid.currency);
  if (!b.priceKey) return b.needsRefund ? (took ? `${took}, paid online` : 'Paid online') : b.refundedAt ? (took ? `${took}, refunded` : 'Refunded') : 'Free';
  const amount = priceName(b.priceKey);
  const charged = paid === undefined ? amount : took;
  // Never paid: still waiting, or called off before it was.
  if (b.status === 'PENDING_PAYMENT' || b.status === 'PENDING_APPROVAL') return amount ? `${amount}, not paid yet` : 'Not paid yet';
  if (b.cancelReason && UNPAID.includes(b.cancelReason) && !b.needsRefund && !b.refundedAt) return amount ? `${amount}, not paid` : 'Not paid';
  // Staff who book for a client take the money themselves: never shown as if it was paid here.
  if (b.staffMade) return amount ? `${amount}, not paid online` : 'Not paid online';
  if (b.refundedAt) return charged ? `${charged}, refunded` : 'Refunded';
  // Cancelled with nothing owed: it was never paid.
  if (b.status === 'CANCELLED' && !b.needsRefund) return amount ?? 'Not paid online';
  return charged ? `${charged}, paid online` : 'Paid online';
}
