import type {Say} from './i18n/translate';
import type {OwnTexts} from './own-texts';

/** Packages, and the payments of packages and tickets: what the pages, the dashboard and the Site API share. Browser-safe. */

export const SALE_LIMITS = {
  title: 120,
  packages: 50,
  packageServices: 50,
  description: 500,
  visits: 100,
  reason: 200,
} as const;

export interface Money {
  amountMinor: number;
  currency: string;
}

export type SaleStatus = 'open' | 'paid' | 'failed' | 'refunded';

/** The payment of a package. */
export interface SaleItem {
  id: number;
  amount: Money;
  email: string | null;
  paidAt: string | null;
  needsRefund: boolean;
  refundedAt: string | null;
  /** Only a part of it went back so far; null = nothing, or all of it. */
  partRefund: Money | null;
}

/** Where staff send money back: nothing is refunded from this dashboard. */
export const REFUND_WAY = 'Paid with EzyStudio payments: in EzyStudio, open Payments, pick the payment and press Refund. Paid with your own Stripe, PayPal or Ezypay: do it there.';
/** Before a refund is marked as made. */
export const REFUND_HOW = `Send the money back first. ${REFUND_WAY}`;

/* ------------------------------- packages ------------------------------- */

/** A price that renews: every `count` months or years. The slots of its package come new each month either way. */
export interface Renews {
  every: 'month' | 'year';
  count: number;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "4 slots", "4 slots every month". */
export const slotsText = (n: number, monthly: boolean, t?: Say) => t?.(monthly ? 'packs.slotsMonthly' : 'packs.slots', {count: n}) ?? `${count(n, 'slot', 'slots')}${monthly ? ' every month' : ''}`;
/** "6 months". */
export const monthsText = (n: number, t: Say) => t('span.months', {count: n});
/** "£30.00", "£30.00 a month", "£80.00 every 3 months", in the dashboard. */
export const renewsText = (amount: string, renews: Renews | null): string => (!renews ? amount : renews.count > 1 ? `${amount} every ${renews.count} ${renews.every}s` : `${amount} a ${renews.every}`);

/** What an open checkout pays for (`GET /site-api/checkout/:id`), when that is no booking. */
export interface Bought {
  title: string;
  /** A package's slots; null = something else. */
  slots: number | null;
  renews: (Renews & {amountCents: number; trialDays: number}) | null;
}

/** A package anybody can see on `/packages/` (`GET /site-api/packages`). */
export interface PackageOffer {
  id: number;
  name: string;
  description: string;
  /** Its slots: once, or each month when it `renews`. */
  visits: number;
  price: Money;
  /** A subscription, paid with the site's own checkout for `priceKey`; null = paid once. */
  renews: Renews | null;
  /** Days free before the first payment; 0 = none. */
  trialDays: number;
  priceKey: string;
  /** The live services it covers, at least one of them taking bookings now (`paused`: not this one); `slug` null = only with its own link. */
  services: {title: string; texts?: OwnTexts; slug: string | null; paused: boolean}[];
  /** Every one of them is only for members: of which memberships (names, and keys to join with). */
  members?: {plans: string[]; keys: string[]};
}

/** One of the viewer's own packages. */
export interface MyPackage {
  id: number;
  name: string;
  visits: number;
  left: number;
  state: PackageState;
  /** New slots each month: this is the month of now, or the last one there was. */
  monthly: boolean;
  /** When a month's slots end; null = bought once, no end. */
  expiresAt: string | null;
  /** New slots come on this day; null = none come (bought once, cancelled, or a payment is late). */
  nextAt: string | null;
  /** Its subscription was cancelled: its slots go on until the paid time ends. */
  cancelled: boolean;
}

/** `late`: a payment is due, and no new slots come until it is paid. */
export type PackageState = 'open' | 'used' | 'late' | 'ended' | 'refunded';
export const PACKAGE_WORDS: Record<PackageState, string> = {open: 'In use', used: 'All used', late: 'Waiting for payment', ended: 'Ended', refunded: 'Refunded'};

/** Pure. `membership`: the subscription a month's slots are of. */
export function packageState(p: {visitsLeft: number; expiresAt: Date | string | null; refundedAt: Date | string | null; membership?: {status: string; accessEndsAt: Date | string | null} | null}, now = Date.now()): PackageState {
  if (p.refundedAt) return 'refunded';
  const m = p.membership;
  if (m && !['active', 'trialing', 'past_due'].includes(m.status) && !(m.accessEndsAt && new Date(m.accessEndsAt).getTime() > now)) return 'ended';
  // A month is over and the next one hasn't come: its payment hasn't either.
  if (p.expiresAt && new Date(p.expiresAt).getTime() <= now) return m ? 'late' : 'ended';
  return p.visitsLeft < 1 ? 'used' : 'open';
}

/** What staff save. */
export interface PackageInput {
  name: string;
  description: string;
  visits: number;
  priceKey: string;
  serviceIds: number[];
  onSale: boolean;
}

/** `GET /site-api/packages/admin`. */
export interface PackageAdmin extends PackageInput {
  id: number;
  price: Money | null;
  /** A subscription: `visits` are its slots each month. */
  renews: Renews | null;
  services: {id: number; title: string}[];
  /** False: the built-in payments, which a subscription needs, can't take one yet, so it isn't shown. */
  ready: boolean;
  /** None of its services takes bookings now (paused, or a draft): it isn't shown or sold until one does. */
  closed: boolean;
  /** How many were bought (and not refunded), or are subscribed to it now. */
  sold: number;
  /**
   * `price`: people subscribe with this price, so it stays; other changes count from their next month. `all`: somebody bought it once, or
   * is paying for it: its price's kind, slots and services stay. Null = nothing is held.
   */
  locked: 'price' | 'all' | null;
}

/** One that a client bought, as staff see it. */
export interface BoughtPackage extends MyPackage {
  client: {name: string; email: string | null};
  boughtAt: string;
}

export type EntryKind = 'BOUGHT' | 'MONTHLY' | 'VISIT' | 'BACK' | 'STAFF' | 'REFUNDED';
export const ENTRY_WORDS: Record<EntryKind, string> = {BOUGHT: 'Bought', MONTHLY: 'New slots', VISIT: 'Used a slot', BACK: 'Slot given back', STAFF: 'Changed by staff', REFUNDED: 'Refunded'};

export interface PackageEntryItem {
  id: number;
  kind: EntryKind;
  delta: number;
  bookingId: number | null;
  note: string | null;
  /** Who did it, for `STAFF` and `REFUNDED`. */
  by: string | null;
  at: string;
}

/** `GET /site-api/packages/admin/bought/:id`. */
export interface BoughtDetail {
  bought: BoughtPackage;
  /** Of a subscription: of all its months. */
  entries: PackageEntryItem[];
  /** Null = a subscription, whose payments are with the provider. */
  payment: SaleItem | null;
}
