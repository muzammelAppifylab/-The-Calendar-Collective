import {Prisma} from '../generated/prisma/client';
import type {Viewer} from '../platform/types';
import {memberFrom} from './member-booking';

/**
 * Whose a booking is, for "Your bookings" (`/bookings/mine…`, `/recordings/mine/:id`): booked with the account, or made
 * without one (as a guest, or by staff) with the account's address, only once that address is verified: anybody can type one.
 * Every route that reads or changes "mine" asks here, IN its query. Both halves have an index (`user_id, id`; `email, id`).
 */
export function mineWhere(viewer: Viewer): {OR: Prisma.BookingWhereInput[]} {
  const who = memberFrom(viewer);
  // Nobody signed in: nothing is theirs.
  if (!who) return {OR: []};
  return {OR: [{userId: who.id}, ...(who.email ? [{userId: null, email: who.email, erasedAt: null}] : [])]};
}

/** The same in SQL, on the booking aliased `b`. */
export function mineSql(viewer: Viewer): Prisma.Sql {
  const who = memberFrom(viewer);
  if (!who) return Prisma.sql`false`;
  return who.email ? Prisma.sql`(b."user_id" = ${who.id} OR (b."user_id" IS NULL AND b."email" = ${who.email} AND b."erased_at" IS NULL))` : Prisma.sql`b."user_id" = ${who.id}`;
}
