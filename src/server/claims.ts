import type {Context} from 'hono';

import {config} from '../platform/config';
import {signedToken} from './booking-notices';

/**
 * A guest who pays has no account to find their booking by. The browser that made the unpaid booking keeps a claim to it:
 * an http-only cookie `<booking id>.<signature>`, made only by the booking route. It shows that booking on the thanks page
 * and lets the same browser leave the checkout and book again. It never opens the manage page: that is the emailed link's.
 */
const NAME = 'bk_claim';
const HOUR = 3600;

const messageOf = (bookingId: number) => `${bookingId}:claim`;

/** The `Set-Cookie` for this booking; null without the site's secret (a local run: the thanks page then says less). */
export async function claimCookie(requestUrl: string, bookingId: number): Promise<string | null> {
  if (!config.jwtSecret) return null;
  const {token} = await signedToken(messageOf(bookingId));
  const secure = new URL(requestUrl).protocol === 'https:' ? '; Secure' : '';
  return `${NAME}=${bookingId}.${token}; Path=/; Max-Age=${2 * HOUR}; HttpOnly; SameSite=Lax${secure}`;
}

/**
 * The way back from the payment of an approved booking (approve-pay.ts). Its page's address is a secret, so a provider is
 * given `backPath`, and the browser that pressed Pay on that page keeps the link itself, in an http-only cookie sent there only.
 */
const BACK = 'bk_back';
export const backPath = (bookingId: number) => `/site-api/bookings/pay-back/${bookingId}`;
export const backCookie = (requestUrl: string, bookingId: number, token: string) =>
  `${BACK}=${bookingId}.${token}; Path=/site-api/bookings/pay-back; Max-Age=${4 * HOUR}; HttpOnly; SameSite=Lax${new URL(requestUrl).protocol === 'https:' ? '; Secure' : ''}`;
/** The link this browser kept for that booking, or null. */
export function keptBack(c: Context, bookingId: number): string | null {
  const match = new RegExp(`(?:^|;\\s*)${BACK}=(\\d{1,10})\\.([A-Za-z0-9_-]{43})(?:;|$)`).exec(c.req.header('cookie') ?? '');
  return match && Number(match[1]) === bookingId ? match[2]! : null;
}

/** The booking this browser may claim, or null. */
export async function claimedBooking(c: Context): Promise<number | null> {
  if (!config.jwtSecret) return null;
  const match = new RegExp(`(?:^|;\\s*)${NAME}=(\\d{1,10})\\.([A-Za-z0-9_-]{43})(?:;|$)`).exec(c.req.header('cookie') ?? '');
  const id = Number(match?.[1]);
  if (!match || !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return null;
  const {token} = await signedToken(messageOf(id));
  // Same length always (43 characters): compared without stopping at the first difference.
  let different = 0;
  for (let i = 0; i < token.length; i++) different |= token.charCodeAt(i) ^ match[2]!.charCodeAt(i);
  return different === 0 ? id : null;
}
