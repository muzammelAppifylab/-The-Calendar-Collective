import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {enqueueFrom} from './effects';

/**
 * A client asked to be forgotten (docs/EVERYDAY-BOOKING-CASES.md, job 14). Their name, address, phone, answers,
 * notes and reasons leave every booking they made, their guests' addresses with them; their address leaves the
 * bookings they were somebody's guest of, their first name the hosts' Google calendars (the outbox takes those events
 * out), the orders of these bookings and the webhook deliveries kept for them.
 * The bookings themselves stay (time, service, host, status, what was paid) so the numbers still add up.
 *
 * Refused while they have a booking still to come or a refund owed: both need the person. Their ACCOUNT, if they
 * have one, is not ours to delete from here: they delete it themselves in `/account`.
 */
export type EraseOutcome = {done: number} | {refused: 'upcoming' | 'refund_owed'} | null;

/** `who`: the contact's bookings, on the booking aliased `b`. Null when there are none. */
export async function eraseClient(db: PrismaClient, who: Prisma.Sql): Promise<EraseOutcome> {
  return db.$transaction(async tx => {
    // Locked: a cancel, a move or a payment of one of them waits, then sees an erased booking.
    const rows = await tx.$queryRaw<{id: number; upcoming: boolean; needs_refund: boolean; checkout_id: string | null; email: string | null}[]>`
      SELECT b."id", ((b."status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND b."ends_at" > now()) OR b."status" = 'PENDING_APPROVAL') AS upcoming, b."needs_refund", b."checkout_id",
        COALESCE(b."email", (SELECT u."email" FROM "users" u WHERE u."id" = b."user_id")) AS email
      FROM "bookings" b WHERE ${who}
      ORDER BY b."id" FOR UPDATE OF b`;
    if (!rows.length) return null;
    if (rows.some(r => r.upcoming)) return {refused: 'upcoming'};
    if (rows.some(r => r.needs_refund)) return {refused: 'refund_owed'};
    const ids = rows.map(r => r.id);
    const emails = [...new Set(rows.flatMap(r => (r.email ? [r.email.toLowerCase()] : [])))];
    const checkouts = rows.flatMap(r => (r.checkout_id ? [r.checkout_id] : []));
    // A phone number the client gave is emptied, not removed: that kind of place always has a value (CHECK).
    await tx.$executeRaw`
      WITH g AS (DELETE FROM "booking_guests" WHERE "booking_id" = ANY(${ids}::int[]) OR "email" = ANY(${emails}::text[])),
      d AS (
        DELETE FROM "webhook_deliveries"
        WHERE "subscription_id" IN (SELECT "id" FROM "webhook_subscriptions") AND "booking_id" = ANY(${ids}::int[])
      ),
      -- Only bookings of a host who connected one: an erased booking's run does that and nothing else (effects.ts).
      fx AS (${enqueueFrom(Prisma.sql`(
        SELECT b."id", b."version" FROM "bookings" b
        WHERE b."id" IN (SELECT h."booking_id" FROM "booking_hosts" h JOIN "host_calendars" c ON c."host_id" = h."host_id" WHERE h."booking_id" = ANY(${ids}::int[]))
      )`)}),
      o AS (UPDATE "orders" SET "email" = NULL, "user_id" = NULL, "updated_at" = now() WHERE "checkout_id" = ANY(${checkouts}::text[]))
      UPDATE "bookings" SET
        "first_name" = 'Erased', "last_name" = 'client', "email" = NULL, "user_id" = NULL, "answers" = '[]'::jsonb,
        "utm" = NULL, "cancel_note" = NULL, "host_note" = NULL, "manage_token_hash" = NULL,
        "location_value" = CASE WHEN "location_kind" = 'PHONE_INVITEE' THEN '' ELSE "location_value" END,
        "attending_at" = NULL, "erased_at" = now(), "updated_at" = now()
      WHERE "id" = ANY(${ids}::int[])`;
    return {done: ids.length};
  });
}

/**
 * The bookings of a contact handle, every host's. `u<userId>`: the account's, and the ones made with its address
 * without signing in (staff book that way). `g<bookingId>`: that booking and every guest booking with its address; a
 * client staff booked without an address is that one booking.
 */
export const bookingsOf = (handle: {kind: 'u' | 'g'; id: number}): Prisma.Sql =>
  handle.kind === 'u'
    ? Prisma.sql`(b."user_id" = ${handle.id} OR (b."user_id" IS NULL AND b."email" = (SELECT lower(u."email") FROM "users" u WHERE u."id" = ${handle.id})))`
    : Prisma.sql`b."user_id" IS NULL AND b."erased_at" IS NULL AND (b."id" = ${handle.id} OR b."email" = (SELECT x."email" FROM "bookings" x WHERE x."id" = ${handle.id} AND x."user_id" IS NULL))`;
