import type {Say} from './i18n/translate';
import type {OwnTexts} from './own-texts';

/** Packages, and the payments of packages and tickets: what the pages, the dashboard and the Site API share. Browser-safe. */

export const SALE_LIMITS = {
  title: 120,
  packages: 50,
  packageServices: 50,
  description: 500,
  visits: 100,
  /** A package lasts this many days or months at most. */
  validFor: 730,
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
export const REFUND_HOW = 'Send the money back first. Paid with EzyStudio payments: in EzyStudio, open Payments, pick the payment and press Refund. Paid with your own Stripe, PayPal or Ezypay: do it there.';

/* ------------------------------- packages ------------------------------- */

export const VALID_UNITS = ['DAYS', 'MONTHS'] as const;
export type ValidUnit = (typeof VALID_UNITS)[number];

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const visitsText = (n: number, t?: Say) => t?.('packs.visits', {count: n}) ?? count(n, 'visit', 'visits');
/** "Good for 6 months from the day you buy it" is made of this. */
export const validText = (n: number, unit: ValidUnit, t?: Say) => t?.(unit === 'MONTHS' ? 'span.months' : 'span.days', {count: n}) ?? (unit === 'MONTHS' ? count(n, 'month', 'months') : count(n, 'day', 'days'));

/** A package anybody can see on `/packages/` (`GET /site-api/packages`). */
export interface PackageOffer {
  id: number;
  name: string;
  description: string;
  visits: number;
  validFor: number;
  validUnit: ValidUnit;
  price: Money;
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
  expiresAt: string;
  state: PackageState;
}

export type PackageState = 'open' | 'used' | 'expired' | 'refunded';
export const PACKAGE_WORDS: Record<PackageState, string> = {open: 'In use', used: 'All used', expired: 'Ran out', refunded: 'Refunded'};

/** Pure. */
export function packageState(p: {visitsLeft: number; expiresAt: Date | string; refundedAt: Date | string | null}, now = Date.now()): PackageState {
  if (p.refundedAt) return 'refunded';
  if (p.visitsLeft < 1) return 'used';
  return new Date(p.expiresAt).getTime() <= now ? 'expired' : 'open';
}

/** What staff save. */
export interface PackageInput {
  name: string;
  description: string;
  visits: number;
  priceKey: string;
  validFor: number;
  validUnit: ValidUnit;
  serviceIds: number[];
  onSale: boolean;
}

/** `GET /site-api/packages/admin`. */
export interface PackageAdmin extends PackageInput {
  id: number;
  price: Money | null;
  services: {id: number; title: string}[];
  /** None of its services takes bookings now (paused, or a draft): it isn't shown or sold until one does. */
  closed: boolean;
  /** How many were bought (and not refunded). */
  sold: number;
  /** Somebody bought it, or is paying for it: what it holds stays as it is. */
  locked: boolean;
}

/** One that a client bought, as staff see it. */
export interface BoughtPackage extends MyPackage {
  client: {name: string; email: string | null};
  boughtAt: string;
}

export type EntryKind = 'BOUGHT' | 'VISIT' | 'BACK' | 'STAFF' | 'REFUNDED';
export const ENTRY_WORDS: Record<EntryKind, string> = {BOUGHT: 'Bought', VISIT: 'Booked a visit', BACK: 'Visit given back', STAFF: 'Changed by staff', REFUNDED: 'Refunded'};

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
  entries: PackageEntryItem[];
  payment: SaleItem;
}
