import type {Context} from 'hono';

import {LINK_TOKEN_RE} from '../lib/booking';
import {LINK_HEADER} from '../lib/one-off-link';
import {sha256Hex} from '../platform/auth/encoding';
import type {PrismaClient} from '../platform/db';

/**
 * A one-off meeting (`appointments.one_off`) is open only to who has its single-use link: its page, times and bookings
 * answer like an unknown address to anybody else. The browser sends the link's token in a header (or in the booking's JSON
 * body), never in an address.
 */

/** The link's token as the browser sent it; null = none, or not one. */
export function linkTokenOf(c: Context): string | null {
  const token = c.req.header(LINK_HEADER) ?? '';
  return LINK_TOKEN_RE.test(token) ? token : null;
}

/**
 * This token is a link of the appointment. `any`: one that was used or ran out counts too (a booking says why itself, and a
 * repeated request must find what the first one made). One read on the unique token hash.
 */
export async function isLinkOf(db: PrismaClient, appointmentId: number, token: string | null, o: {any?: boolean} = {}): Promise<boolean> {
  if (!token) return false;
  const link = await db.oneOffLink.findUnique({where: {tokenHash: await sha256Hex(token)}, select: {appointmentId: true, uses: true, maxUses: true, expiresAt: true}});
  return link !== null && link.appointmentId === appointmentId && (o.any === true || (link.uses < link.maxUses && link.expiresAt.getTime() > Date.now()));
}

/** Anybody may open it, or this visitor has its link. */
export const mayOpen = async (c: Context, db: PrismaClient, a: {id: number; oneOff: boolean}): Promise<boolean> => !a.oneOff || isLinkOf(db, a.id, linkTokenOf(c));
