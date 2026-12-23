import {Prisma} from '../generated/prisma/client';
import {formatDate} from '../lib/format';
import type {PrismaClient} from '../platform/db';

/**
 * Prepaid visits (docs/API.md "Packages"). `client_packages.visits_left` is only ever changed in the statement that writes its
 * `package_entries` line, on the row as it is at that moment: two bookings at once queue on the row, so the last visit goes to
 * one of them, and the lines always add up to what is left.
 */

/** SQL: a package of `userId` that covers this service and is still good at `start`. */
const usable = (userId: number, appointmentId: number, start: Prisma.Sql) => Prisma.sql`"user_id" = ${userId} AND "refunded_at" IS NULL AND "visits_left" > 0 AND "expires_at" > ${start} AND ${appointmentId} = ANY ("appointment_ids")`;

/**
 * CTEs for the statement that books: `pk` takes one visit, only while `free` holds (its seat is free), `pe` (after the CTE `b`
 * that inserts the booking) writes it down. The booking needs `pk`, so without a visit nothing is booked.
 */
export const takeVisit = (id: number, userId: number, appointmentId: number, start: Date, free: Prisma.Sql) => ({
  cte: Prisma.sql`pk AS (
        UPDATE "client_packages" SET "visits_left" = "visits_left" - 1, "updated_at" = now()
        WHERE "id" = ${id} AND ${usable(userId, appointmentId, Prisma.sql`${start}::timestamptz`)} AND ${free}
        RETURNING "id"
      ),`,
  gate: Prisma.sql`AND EXISTS (SELECT 1 FROM pk)`,
  entry: Prisma.sql`
      pe AS (
        INSERT INTO "package_entries" ("client_package_id", "kind", "delta", "booking_id")
        SELECT pk."id", 'VISIT', -1, b."id" FROM b CROSS JOIN pk
        RETURNING "id"
      ),`,
});

/**
 * CTEs `pkb` and `pku` for a statement that cancels the bookings in `source` (a CTE or subquery with "id"): each visit taken
 * from a package goes back to it, once. Not for a no-show, and not into a package whose payment went back.
 */
export const visitsBack = (source: Prisma.Sql): Prisma.Sql => Prisma.sql`
    pkb AS (
      INSERT INTO "package_entries" ("client_package_id", "kind", "delta", "booking_id")
      SELECT cp."id", 'BACK', 1, b."id" FROM "bookings" b JOIN "client_packages" cp ON cp."id" = b."client_package_id" AND cp."refunded_at" IS NULL
      WHERE b."id" IN (SELECT "id" FROM ${source})
      ON CONFLICT DO NOTHING
      RETURNING "client_package_id"
    ),
    pku AS (
      UPDATE "client_packages" p SET "visits_left" = p."visits_left" + g."n", "updated_at" = now()
      FROM (SELECT "client_package_id" AS "id", count(*)::int AS "n" FROM pkb GROUP BY 1) g
      WHERE p."id" = g."id"
      RETURNING p."id"
    )`;

export interface MyVisits {
  id: number;
  name: string;
  left: number;
  expiresAt: string;
}

/** What a client may book this service with, the one that runs out first before the others. */
export async function packagesFor(db: PrismaClient, userId: number, slug: string): Promise<MyVisits[]> {
  const rows = await db.$queryRaw<{id: number; name: string; visits_left: number; expires_at: Date}[]>`
    SELECT "id", "name", "visits_left", "expires_at" FROM "client_packages"
    WHERE "user_id" = ${userId} AND "refunded_at" IS NULL AND "visits_left" > 0 AND "expires_at" > now()
      AND (SELECT a."id" FROM "appointments" a WHERE a."slug" = ${slug}) = ANY ("appointment_ids")
    ORDER BY "expires_at", "id" LIMIT 10`;
  return rows.map(r => ({id: r.id, name: r.name, left: Number(r.visits_left), expiresAt: r.expires_at.toISOString()}));
}

/** Why a package could not pay for this visit, in words; null = nothing is wrong with it now. */
export async function packageProblem(db: PrismaClient, id: number, userId: number, appointmentId: number, start: Date): Promise<string | null> {
  const p = await db.clientPackage.findFirst({where: {id, userId}, select: {name: true, appointmentIds: true, visitsLeft: true, expiresAt: true, refundedAt: true}});
  if (!p) return 'We can’t find that package. Reload the page.';
  if (p.refundedAt) return `Your package “${p.name}” was refunded, so it can’t be used any more.`;
  if (!p.appointmentIds.includes(appointmentId)) return `Your package “${p.name}” doesn’t cover this.`;
  if (p.expiresAt <= new Date()) return `Your package “${p.name}” ran out on ${formatDate(p.expiresAt.toISOString())}. Book without it, or contact us.`;
  if (p.expiresAt <= start) return `Your package “${p.name}” is good until ${formatDate(p.expiresAt.toISOString())}. Choose an earlier time, or book without it.`;
  if (p.visitsLeft < 1) return `Your package “${p.name}” has no visits left. Book without it.`;
  return null;
}
