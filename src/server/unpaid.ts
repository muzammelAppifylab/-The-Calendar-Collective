import {Prisma} from '../generated/prisma/client';
import type {PaidHow} from '../lib/prices';
import type {PrismaClient} from '../platform/db';
import type {Due} from './booking-money';
import {enqueueFrom} from './effects';
import {lockAll} from './host-locks';
import {TO_BE_PAID} from './to-be-paid';

/**
 * What staff do for a client whose request they approved and who has yet to pay (approve-pay.ts): book it without the
 * payment (they paid in cash or by bank transfer), or give them longer. Under the hosts' locks, which a payment that arrives
 * takes too (`settleBookingPayment`), and decided by the booking's own row: of the two, the first wins. `scope`: the bookings
 * this person may act on (`staffScopeSql`, on the alias `b`); null = none of theirs.
 */
export interface UnpaidRow {
  status: string;
  /** Until when it is kept, after this. */
  until: Date | null;
  changed: boolean;
}

/** Approved, not paid, and its time is still kept. */
const WAITS = Prisma.sql`${TO_BE_PAID} AND b."hold_expires_at" > now()`;

async function locked(db: PrismaClient, id: number, scope: Prisma.Sql, statement: Prisma.Sql): Promise<UnpaidRow | null> {
  const hosts = await db.$queryRaw<{host_id: number | null}[]>`
    SELECT h."host_id" FROM "bookings" b LEFT JOIN "booking_hosts" h ON h."booking_id" = b."id" WHERE b."id" = ${id} AND ${scope}`;
  if (!hosts.length) return null;
  return db.$transaction(async tx => {
    const keys = [...new Set(hosts.flatMap(h => h.host_id ?? []))];
    if (keys.length) await tx.$executeRaw(lockAll(keys));
    const [row] = await tx.$queryRaw<UnpaidRow[]>(statement);
    return row ?? null;
  });
}

/**
 * Booked, and nothing is to pay here any more. Its checkout may still be open somewhere: a payment that comes in later finds
 * the booking without it, and is owed back (`settleBookingPayment`). `paid`: what they paid the host outside the site, and who
 * says so; null = they don't pay.
 */
export const confirmUnpaid = (db: PrismaClient, id: number, scope: Prisma.Sql, paid: (Due & {how: PaidHow; by: number}) | null = null): Promise<UnpaidRow | null> =>
  locked(db, id, scope, Prisma.sql`
    WITH c AS (
      UPDATE "bookings" b SET "status" = 'CONFIRMED', "hold_expires_at" = NULL, "approved_at" = now(), "price_key" = NULL,
        "checkout_id" = NULL, "pay_gateway" = NULL,
        ${paid ? Prisma.sql`"due_minor" = ${paid.minor}::int, "due_currency" = ${paid.currency}, "due_paid_at" = now(), "due_paid_how" = ${paid.how}, "due_paid_by_id" = ${paid.by}::int,` : Prisma.empty}
        "version" = b."version" + 1, "updated_at" = now()
      WHERE b."id" = ${id} AND ${WAITS} AND ${scope}
      RETURNING b."id", b."version"
    ),
    hb AS (UPDATE "booking_hosts" SET "active" = true, "hold_until" = NULL WHERE "booking_id" IN (SELECT "id" FROM c) RETURNING "booking_id"),
    fx AS (${enqueueFrom(Prisma.sql`c`)})
    SELECT b."status", b."hold_expires_at" AS until, EXISTS (SELECT 1 FROM c) AS changed FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`);

/** So many hours to pay from now, never past the start and never less than they have. The client is sent the link again, with the new deadline. */
export const giveMoreTime = (db: PrismaClient, id: number, hours: number, scope: Prisma.Sql): Promise<UnpaidRow | null> =>
  locked(db, id, scope, Prisma.sql`
    WITH c AS (
      UPDATE "bookings" b SET "hold_expires_at" = LEAST(now() + make_interval(hours => ${hours}::int), b."starts_at"),
        "pay_asked_at" = now(), "pay_reminded_at" = NULL, "last_notice" = 'requested:again', "version" = b."version" + 1, "updated_at" = now()
      WHERE b."id" = ${id} AND ${WAITS} AND ${scope}
        AND LEAST(now() + make_interval(hours => ${hours}::int), b."starts_at") > b."hold_expires_at" + interval '1 minute'
      RETURNING b."id", b."version", b."hold_expires_at"
    ),
    hb AS (UPDATE "booking_hosts" h SET "hold_until" = c."hold_expires_at" FROM c WHERE h."booking_id" = c."id" RETURNING h."booking_id"),
    fx AS (${enqueueFrom(Prisma.sql`c`)})
    SELECT b."status", COALESCE((SELECT "hold_expires_at" FROM c), b."hold_expires_at") AS until, EXISTS (SELECT 1 FROM c) AS changed
    FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`);
