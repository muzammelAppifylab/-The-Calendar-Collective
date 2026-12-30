import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {type Handle, lockContacts} from './contact-store';
import {enqueueFrom} from './effects';

/**
 * A client asked to be forgotten (docs/EVERYDAY-BOOKING-CASES.md, job 14). Their name, address, phone, answers,
 * notes and reasons leave every booking they made, their guests' addresses with them; their address leaves the
 * bookings they were somebody's guest of, their first name the hosts' Google calendars (the outbox takes those events
 * out), the orders of these bookings, the webhook deliveries and the text reminders kept for them.
 * What staff kept about them (`contacts`: name, number, company, own fields, notes, lists, reminders, favourites, deals)
 * is deleted, for somebody who never booked too.
 * The bookings themselves stay (time, service, host, status, what was paid) so the numbers still add up.
 *
 * What they paid for packages and tickets (`sales`) keeps its amount and loses the person; what they wrote about a visit goes.
 *
 * Asked for from their contact, or from their row among the people of an event (`t<sign-up>`): somebody who only ever got a
 * ticket isn't in Contacts.
 *
 * Refused while they have a booking or an event's ticket still to come, a refund owed or prepaid visits left: all three need the person. Their ACCOUNT, if they
 * have one, is not ours to delete from here: they delete it themselves in `/account`.
 */
export type EraseOutcome = {done: number} | {refused: 'upcoming' | 'refund_owed' | 'prepaid'} | null;

/** A contact, or whoever signed up for an event (`event_signups.id`). */
export type EraseHandle = Handle | {kind: 't'; id: number};

/** Null when there is no such contact. */
export async function eraseClient(db: PrismaClient, handle: EraseHandle): Promise<EraseOutcome> {
  const who = bookingsOf(handle);
  return db.$transaction(async tx => {
    // A first note, or an import, of the same person in this moment: before (deleted below) or after (finds nobody).
    await lockContacts(tx);
    // Locked: a cancel, a move or a payment of one of them waits, then sees an erased booking.
    const rows = await tx.$queryRaw<{id: number; upcoming: boolean; needs_refund: boolean; checkout_id: string | null; user_id: number | null; email: string | null}[]>`
      SELECT b."id", ((b."status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND b."ends_at" > now()) OR b."status" = 'PENDING_APPROVAL') AS upcoming, b."needs_refund", b."checkout_id", b."user_id",
        COALESCE(b."email", (SELECT u."email" FROM "users" u WHERE u."id" = b."user_id")) AS email
      FROM "bookings" b WHERE ${who}
      ORDER BY b."id" FOR UPDATE OF b`;
    // Somebody staff added, or with a ticket, booked or not: their own row's account and address.
    const saved =
      handle.kind === 'c'
        ? await tx.contact.findUnique({where: {id: handle.id}, select: {userId: true, email: true}})
        : handle.kind === 't'
        ? await tx.eventSignup.findFirst({where: {id: handle.id, erasedAt: null}, select: {userId: true, email: true}})
        : null;
    if (!rows.length && !saved) return null;
    if (rows.some(r => r.upcoming)) return {refused: 'upcoming'};
    if (rows.some(r => r.needs_refund)) return {refused: 'refund_owed'};
    const ids = rows.map(r => r.id);
    const emails = [...new Set([...rows, ...(saved ? [saved] : [])].flatMap(r => (r.email ? [r.email.toLowerCase()] : [])))];
    const accounts = [...new Set([...rows.map(r => r.user_id), saved?.userId ?? null])].filter((id): id is number => id !== null);
    // Their tickets, before their payments (events.ts takes them in this order).
    const tickets = await tx.$queryRaw<{id: number; upcoming: boolean}[]>`
      SELECT s."id", (e."status" = 'LIVE' AND e."ends_at" > now() AND (s."status" = 'CONFIRMED' OR (s."status" = 'HELD' AND s."hold_expires_at" > now()))) AS upcoming
      FROM "event_signups" s JOIN "events" e ON e."id" = s."event_id"
      WHERE s."user_id" = ANY(${accounts}::int[]) OR s."email" = ANY(${emails}::text[]) ORDER BY s."id" FOR UPDATE OF s`;
    if (tickets.some(t => t.upcoming)) return {refused: 'upcoming'};
    // Locked too: a payment that arrives in this moment is for somebody who is gone (a refund is owed: sales.ts).
    const sales = await tx.$queryRaw<{id: number; checkout_id: string | null; needs_refund: boolean}[]>`
      SELECT "id", "checkout_id", "needs_refund" FROM "sales" WHERE "user_id" = ANY(${accounts}::int[]) OR "email" = ANY(${emails}::text[]) ORDER BY "id" FOR UPDATE`;
    if (sales.some(s => s.needs_refund)) return {refused: 'refund_owed'};
    const bought = await tx.$queryRaw<{id: number; prepaid: boolean}[]>`
      SELECT "id", ("visits_left" > 0 AND ("expires_at" IS NULL OR "expires_at" > now()) AND "refunded_at" IS NULL) AS prepaid FROM "client_packages" WHERE "user_id" = ANY(${accounts}::int[]) ORDER BY "id" FOR UPDATE`;
    if (bought.some(p => p.prepaid)) return {refused: 'prepaid'};
    const saleIds = sales.map(s => s.id);
    const packages = bought.map(p => p.id);
    const checkouts = [...rows, ...sales].flatMap(r => (r.checkout_id ? [r.checkout_id] : []));
    // A phone number the client gave is emptied, not removed: that kind of place always has a value (CHECK).
    await tx.$executeRaw`
      WITH ct AS (
        DELETE FROM "contacts" WHERE "user_id" = ANY(${accounts}::int[]) OR "email" = ANY(${emails}::text[])
          OR "user_id" IN (SELECT "id" FROM "users" WHERE "email" = ANY(${emails}::text[]))
      ),
      sl AS (UPDATE "sales" SET "email" = NULL, "user_id" = NULL, "erased_at" = now(), "updated_at" = now() WHERE "id" = ANY(${saleIds}::int[])),
      -- The seat stays counted, without the person; an email that was still due has nobody to go to.
      es AS (
        UPDATE "event_signups" SET "name" = 'Erased client', "email" = NULL, "user_id" = NULL, "locale" = NULL, "tell" = NULL, "tell_at" = NULL, "erased_at" = now(), "updated_at" = now()
        WHERE "id" = ANY(${tickets.map(t => t.id)}::int[])
      ),
      pc AS (UPDATE "provider_checkouts" SET "user_id" = NULL WHERE "sale_id" = ANY(${saleIds}::int[])),
      cp AS (UPDATE "client_packages" SET "user_id" = NULL, "updated_at" = now() WHERE "id" = ANY(${packages}::int[])),
      pe AS (UPDATE "package_entries" SET "note" = NULL WHERE "client_package_id" = ANY(${packages}::int[]) AND "note" IS NOT NULL),
      rt AS (UPDATE "booking_ratings" SET "comment" = '', "updated_at" = now() WHERE "booking_id" = ANY(${ids}::int[])),
      g AS (DELETE FROM "booking_guests" WHERE "booking_id" = ANY(${ids}::int[]) OR "email" = ANY(${emails}::text[])),
      d AS (
        DELETE FROM "webhook_deliveries"
        WHERE "subscription_id" IN (SELECT "id" FROM "webhook_subscriptions") AND "booking_id" = ANY(${ids}::int[])
      ),
      tx AS (DELETE FROM "booking_texts" WHERE "booking_id" = ANY(${ids}::int[])),
      -- Only bookings of a host who connected one: an erased booking's run does that and nothing else (effects.ts).
      fx AS (${enqueueFrom(Prisma.sql`(
        SELECT b."id", b."version" FROM "bookings" b
        WHERE b."id" IN (SELECT h."booking_id" FROM "booking_hosts" h JOIN "connected_calendars" c ON c."host_id" = h."host_id" AND c."kind" = 'GOOGLE' WHERE h."booking_id" = ANY(${ids}::int[]))
      )`)}),
      -- What they answered in a meeting poll; the name a poll's booking has is erased with the booking.
      pv AS (DELETE FROM "poll_votes" WHERE "email" = ANY(${emails}::text[])),
      wl AS (DELETE FROM "waitlist_entries" WHERE "email" = ANY(${emails}::text[])),
      cq AS (DELETE FROM "connect_requests" WHERE "email" = ANY(${emails}::text[])),
      -- Their yeses, what they didn't finish, and the emails sent to them.
      ec AS (DELETE FROM "email_consents" WHERE "email" = ANY(${emails}::text[])),
      ub AS (DELETE FROM "unfinished_bookings" WHERE "email" = ANY(${emails}::text[])),
      cr AS (
        UPDATE "campaign_recipients" SET "email" = NULL, "first_name" = '', "status" = CASE WHEN "status" = 'waiting' THEN 'left_out' ELSE "status" END
        WHERE "email" = ANY(${emails}::text[])
      ),
      o AS (UPDATE "orders" SET "email" = NULL, "user_id" = NULL, "updated_at" = now() WHERE "checkout_id" = ANY(${checkouts}::text[]))
      UPDATE "bookings" SET
        "first_name" = 'Erased', "last_name" = 'client', "email" = NULL, "user_id" = NULL, "answers" = '[]'::jsonb,
        "utm" = NULL, "news_wording" = NULL, "locale" = NULL, "cancel_note" = NULL, "host_note" = NULL, "manage_token_hash" = NULL,
        "location_value" = CASE WHEN "location_kind" = 'PHONE_INVITEE' THEN '' ELSE "location_value" END,
        "attending_at" = NULL, "membership_use_id" = NULL, "text_phone" = NULL, "text_yes_at" = NULL, "erased_at" = now(), "updated_at" = now()
      WHERE "id" = ANY(${ids}::int[])`;
    // A site that took money with the old payment links kept them (migration remove_payment_links), addresses too.
    const [kept] = await tx.$queryRaw<{there: boolean}[]>`SELECT to_regclass('pay_links') IS NOT NULL AS "there"`;
    if (kept?.there) await tx.$executeRaw`UPDATE "pay_links" SET "email" = NULL, "updated_at" = now() WHERE "email" = ANY(${emails}::text[])`;
    return {done: ids.length};
  });
}

/**
 * Somebody deleted their own account (`/account`; app.ts): their name and address leave their event tickets and the payments
 * for them. Seats, numbers and amounts stay; a payment that still has to go back keeps the address until it did.
 * `email`: only one they confirmed was theirs, or they could clear somebody else's tickets.
 */
export async function forgetTickets(db: Pick<PrismaClient, '$executeRaw'>, {id, email}: {id: number; email: string | null}): Promise<void> {
  await db.$executeRaw`
    WITH es AS (
      UPDATE "event_signups" SET "name" = 'Erased client', "email" = NULL, "user_id" = NULL, "locale" = NULL, "tell" = NULL, "tell_at" = NULL, "erased_at" = now(), "updated_at" = now()
      WHERE "erased_at" IS NULL AND ("user_id" = ${id} OR "email" = ${email}::text)
      RETURNING "id", "event_id"
    ),
    sl AS (
      UPDATE "sales" SET "email" = NULL, "user_id" = NULL, "erased_at" = now(), "updated_at" = now()
      WHERE "event_signup_id" IN (SELECT "id" FROM es) AND NOT "needs_refund"
      RETURNING "id"
    ),
    pc AS (UPDATE "provider_checkouts" SET "user_id" = NULL WHERE "sale_id" IN (SELECT "id" FROM sl))
    UPDATE "campaign_recipients" SET "email" = NULL, "first_name" = '', "status" = CASE WHEN "status" = 'waiting' THEN 'left_out' ELSE "status" END
    WHERE "campaign_id" IN (SELECT ca."id" FROM "campaigns" ca JOIN es ON es."event_id" = ca."event_id") AND "signup_id" IN (SELECT "id" FROM es)`;
}

/**
 * The bookings of a contact handle, every host's. `u<userId>`: the account's, and the ones made with its address
 * without signing in (staff book that way). `g<bookingId>`: that booking, every guest booking with its address, and those
 * of the account that has this address; a
 * client staff booked without an address is that one booking. `c<contactId>`: every booking of that person's account
 * or address (none, usually). `t<signUpId>`: every booking of the account or address that ticket is for.
 */
const bookingsOf = (handle: EraseHandle): Prisma.Sql =>
  handle.kind === 't'
    ? Prisma.sql`(b."user_id" IN (SELECT s."user_id" FROM "event_signups" s WHERE s."id" = ${handle.id} UNION SELECT u."id" FROM "event_signups" s JOIN "users" u ON u."email" = s."email" WHERE s."id" = ${handle.id})
        OR (b."user_id" IS NULL AND b."email" IN (SELECT s."email" FROM "event_signups" s WHERE s."id" = ${handle.id} UNION SELECT u."email" FROM "event_signups" s JOIN "users" u ON u."id" = s."user_id" WHERE s."id" = ${handle.id})))`
    : handle.kind === 'c'
    ? Prisma.sql`(b."user_id" IN (SELECT COALESCE(ct."user_id", u."id") FROM "contacts" ct LEFT JOIN "users" u ON u."email" = ct."email" WHERE ct."id" = ${handle.id})
        OR (b."user_id" IS NULL AND b."email" IN (SELECT COALESCE(ct."email", u."email") FROM "contacts" ct LEFT JOIN "users" u ON u."id" = ct."user_id" WHERE ct."id" = ${handle.id})))`
    : handle.kind === 'u'
    ? Prisma.sql`(b."user_id" = ${handle.id} OR (b."user_id" IS NULL AND b."email" = (SELECT lower(u."email") FROM "users" u WHERE u."id" = ${handle.id})))`
    : Prisma.sql`((b."user_id" IS NULL AND b."erased_at" IS NULL AND (b."id" = ${handle.id} OR b."email" = (SELECT x."email" FROM "bookings" x WHERE x."id" = ${handle.id} AND x."user_id" IS NULL)))
        OR b."user_id" = (SELECT u."id" FROM "bookings" x JOIN "users" u ON u."email" = x."email" WHERE x."id" = ${handle.id} AND x."user_id" IS NULL AND x."erased_at" IS NULL))`;
