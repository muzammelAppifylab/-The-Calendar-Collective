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
