import type {Say} from './i18n/translate';
import type {OwnTexts} from './own-texts';

/** Payment links and packages: what the pages, the dashboard and the Site API share. Browser-safe. */

export const SALE_LIMITS = {
  title: 120,
  /** Days a payment link may stay valid. */
  linkDays: 730,
  packages: 50,
  packageServices: 50,
  description: 500,
  visits: 100,
  /** A package lasts this many days or months at most. */
  validFor: 730,
  reason: 200,
} as const;

/** What a payment link says about itself. One for many payments is never `paid`. */
export type PayLinkState = 'open' | 'paid' | 'refunded' | 'stopped' | 'expired';

export const PAY_LINK_WORDS: Record<PayLinkState, string> = {open: 'Not paid yet', paid: 'Paid', refunded: 'Refunded', stopped: 'Stopped', expired: 'Ran out'};

/** Pure. A payment counts whenever it came: a paid link stays paid after its last day. */
export function payLinkState(link: {reusable: boolean; closedAt: Date | string | null; validUntil: Date | string | null; paid: number; refunded: number}, now = Date.now()): PayLinkState {
  if (!link.reusable && link.paid > 0) return 'paid';
  if (!link.reusable && link.refunded > 0) return 'refunded';
  if (link.closedAt) return 'stopped';
  if (link.validUntil && new Date(link.validUntil).getTime() <= now) return 'expired';
  return 'open';
}

export interface Money {
  amountMinor: number;
  currency: string;
}

export type SaleStatus = 'open' | 'paid' | 'failed' | 'refunded';

/** `GET /site-api/pay/:token`. */
export interface PayPage {
  title: string;
  state: PayLinkState;
  reusable: boolean;
  /** What it costs now; null = its price isn't for sale right now. */
  price: Money | null;
  validUntil: string | null;
  /** The payment this browser came back from (`?checkout=`). */
  payment: {status: SaleStatus; amount: Money} | null;
}

/** A row of the payment links (`GET /site-api/pay-links`). */
export interface PayLinkRow {
  id: number;
  title: string;
  priceKey: string;
  /** What it costs now; null = not for sale. */
  price: Money | null;
  state: PayLinkState;
  reusable: boolean;
  /** In full only for holders of `site:booking:emails`; masked otherwise. */
  email: string | null;
  validUntil: string | null;
  sentAt: string | null;
  createdAt: string;
  /** Payments that came through and weren't sent back. */
  paid: number;
  /** A payment of it has to go back (paid twice). */
  refundOwed: boolean;
  /** Its page; only for who may change payments. */
  path: string | null;
}

/** One payment of a link or a package. */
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
export const REFUND_HOW = 'Send the money back in the dashboard where you manage this site: open Payments, pick the payment, press Refund. A full refund is then marked here by itself. Paid through your own Stripe, PayPal or Ezypay? Send it back there.';

/** The same for everybody else who works here: they can't open those payments, so they ask. Also in the hosts' emails. */
export const REFUND_ASK = 'Only the site owner can send the money back, so ask them. They do it in the dashboard where they manage this site: Payments, pick the payment, Refund. A full refund is then marked here by itself.';
export const refundHow = (owner: boolean | undefined) => (owner ? REFUND_HOW : REFUND_ASK);

export const PAY_LINK_FILTERS = ['open', 'paid', 'refund'] as const;
export type PayLinkFilter = (typeof PAY_LINK_FILTERS)[number];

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
  /** The services it covers that can be booked now; `slug` null = only with its own link. */
  services: {title: string; texts?: OwnTexts; slug: string | null}[];
}

/** One of the viewer's own packages. */
export interface MyPackage {
  id: number;
  name: string;
  visits: number;
  left: number;
  expiresAt: string;
  state: PackageState;
  /** The client's own list, while it can be used: what it is good for. */
  services?: PackageOffer['services'];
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
