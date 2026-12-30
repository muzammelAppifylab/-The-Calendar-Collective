import {Prisma} from '../generated/prisma/client';
import {formatDate} from '../lib/format';
import type {Say} from '../lib/i18n/translate';
import type {PrismaClient} from '../platform/db';
import {english} from './client-language';
import {memberVisitsBack} from './member-booking';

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
 * from a package goes back to it, once. Not for a no-show, and not into a package whose payment went back. `mub`: the same for
 * a visit a membership included; `byHost`: it wasn't the client who cancelled.
 */
export const visitsBack = (source: Prisma.Sql, byHost = false): Prisma.Sql => Prisma.sql`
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
    ),${memberVisitsBack(source, byHost)}`;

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
export async function packageProblem(db: PrismaClient, id: number, userId: number, appointmentId: number, start: Date, t: Say = english): Promise<string | null> {
  const p = await db.clientPackage.findFirst({where: {id, userId}, select: {name: true, appointmentIds: true, visitsLeft: true, expiresAt: true, refundedAt: true}});
  if (!p) return t('err.pkgMissing');
  if (p.refundedAt) return t('err.pkgRefunded', {name: p.name});
  if (!p.appointmentIds.includes(appointmentId)) return t('err.pkgOther', {name: p.name});
  if (p.expiresAt <= new Date()) return t('err.pkgOver', {name: p.name, date: formatDate(p.expiresAt.toISOString(), t.tag)});
  if (p.expiresAt <= start) return t('err.pkgEarly', {name: p.name, date: formatDate(p.expiresAt.toISOString(), t.tag)});
  if (p.visitsLeft < 1) return t('err.pkgEmpty', {name: p.name});
  return null;
}
