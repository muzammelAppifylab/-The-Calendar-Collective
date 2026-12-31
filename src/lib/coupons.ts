/** Coupons (`/site-api/coupons`): what the booking page, the dashboard and the Site API share. Browser-safe and pure. */

export const COUPON_LIMITS = {
  code: 32,
  /** Bookings one coupon may be good for, when it has a limit. */
  uses: 10_000,
  /** Coupons that work at the same time, on the whole site. */
  open: 100,
  /** Days ahead its last day may be. */
  days: 3 * 366,
} as const;

/** As it is stored: capital letters, digits, - and _. */
export const COUPON_RE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

/** A code as somebody typed it, the way it is stored: "summer 25" is SUMMER25. */
export const couponCode = (typed: string): string => typed.replace(/\s+/g, '').toUpperCase();

/** `GET /site-api/coupons`. */
export interface CouponItem {
  id: number;
  code: string;
  service: string;
  minutes: number;
  /** The price it opens; `amount` null = that price isn't for sale now. */
  priceKey: string;
  price: {name: string; amountCents: number; currency: string} | null;
  uses: number;
  maxUses: number | null;
  expiresAt: string | null;
}

/** A service that costs something, with the lengths a coupon can be for. */
export interface CouponService {
  id: number;
  title: string;
  lengths: number[];
  /** Its own price keys at each of those lengths: a coupon's price is lower. */
  prices: Record<number, string[]>;
}

export interface CouponInput {
  code: string;
  appointmentId: number;
  minutes: number;
  priceKey: string;
  maxUses: number | null;
  expiresAt: string | null;
}

/** Whether a client can still book with it. */
export const couponState = (c: {uses: number; maxUses: number | null; expiresAt: string | null}, now = Date.now()): 'open' | 'used' | 'ended' =>
  c.expiresAt && new Date(c.expiresAt).getTime() <= now ? 'ended' : c.maxUses !== null && c.uses >= c.maxUses ? 'used' : 'open';
