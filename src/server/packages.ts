import {Prisma} from '../generated/prisma/client';
import {formatDate} from '../lib/format';
import type {Say} from '../lib/i18n/translate';
import type {PrismaClient} from '../platform/db';
import {english} from './client-language';
import {LASTS, type Member, memberVisitsBack, OPEN} from './member-booking';
import {giveSlots, NEXT_MONTH} from './slots-monthly';

/**
 * Slots (docs/API.md "Packages"): `visits` in the database and the code, bought once or new each month (slots-monthly.ts). `client_packages.visits_left` is only ever changed in the statement that writes its
 * `package_entries` line, on the row as it is at that moment: two bookings at once queue on the row, so the last visit goes to
 * one of them, and the lines always add up to what is left.
 */

/**
 * SQL: slots of `userId` that can be used now on this service. A month's are for booking in that month, also a later day, while its
 * subscription still runs then.
 */
const usable = (userId: number, appointment: Prisma.Sql, start: Date) => Prisma.sql`"user_id" = ${userId} AND "refunded_at" IS NULL AND "visits_left" > 0 AND ("expires_at" IS NULL OR "expires_at" > now()) AND ${appointment} = ANY ("appointment_ids")
  AND ("membership_id" IS NULL OR EXISTS (SELECT 1 FROM "memberships" m JOIN "packages" p ON p."price_key" = m."price_key" WHERE m."id" = "client_packages"."membership_id" AND p."id" = "client_packages"."package_id" AND ${OPEN} AND ${LASTS(start)}))`;

/**
 * CTEs for the statement that books: `pk` takes one visit, only while `free` holds (its seat is free), `pe` (after the CTE `b`
 * that inserts the booking) writes it down. The booking needs `pk`, so without a visit nothing is booked.
 */
export const takeVisit = (id: number, userId: number, appointmentId: number, start: Date, free: Prisma.Sql) => ({
  cte: Prisma.sql`pk AS (
        UPDATE "client_packages" SET "visits_left" = "visits_left" - 1, "updated_at" = now()
        WHERE "id" = ${id} AND ${usable(userId, Prisma.sql`${appointmentId}::int`, start)} AND ${free}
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
 * from a package goes back to it, once. Not for a no-show, and not into a package whose payment went back. A slot of a month that is
 * over goes with it, but when it wasn't the client who cancelled (`byHost`) it goes into the month of now, or the next one when none is open. `mub`: the same for
 * a visit a membership included.
 */
export const visitsBack = (source: Prisma.Sql, byHost = false): Prisma.Sql => Prisma.sql`
    pkb AS (
      INSERT INTO "package_entries" ("client_package_id", "kind", "delta", "booking_id", "note")
      SELECT ${byHost ? Prisma.sql`COALESCE(n."id", cp."id"), 'BACK', 1, b."id", CASE WHEN n."expires_at" <= now() THEN ${NEXT_MONTH} END` : Prisma.sql`cp."id", 'BACK', 1, b."id", NULL`}
      FROM "bookings" b JOIN "client_packages" cp ON cp."id" = b."client_package_id" AND cp."refunded_at" IS NULL
      ${byHost ? Prisma.sql`LEFT JOIN LATERAL (SELECT x."id", x."expires_at" FROM "client_packages" x WHERE x."membership_id" = cp."membership_id" AND x."package_id" = cp."package_id" ORDER BY x."expires_at" DESC LIMIT 1) n ON true` : Prisma.empty}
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

/** Cancelled: its slot went back to their package, and can be used there (of a month that is over it can't; into the next month it can). */
export async function slotIsBack(db: Pick<PrismaClient, '$queryRaw'>, booking: {id: number; clientPackageId: number | null; cancelledAt: Date | null}): Promise<boolean> {
  if (!booking.clientPackageId) return false;
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT e."id" FROM "package_entries" e JOIN "client_packages" c ON c."id" = e."client_package_id"
    WHERE e."booking_id" = ${booking.id} AND e."kind" = 'BACK' AND c."refunded_at" IS NULL
      AND (c."expires_at" IS NULL OR c."expires_at" > ${booking.cancelledAt ?? new Date()}::timestamptz OR e."note" = ${NEXT_MONTH})
      AND (c."membership_id" IS NULL OR EXISTS (SELECT 1 FROM "memberships" m WHERE m."id" = c."membership_id" AND ${OPEN}))
    LIMIT 1`;
  return rows.length > 0;
}

export interface MyVisits {
  id: number;
  name: string;
  left: number;
  /** When a month's slots end; null = bought once, no end. */
  expiresAt: string | null;
}

/** What a client may book this service with, the one that runs out first before the others. */
export async function packagesFor(db: PrismaClient, who: Member, slug: string): Promise<MyVisits[]> {
  await giveSlots(db, {who});
  const rows = await db.$queryRaw<{id: number; name: string; visits_left: number; expires_at: Date | null}[]>`
    SELECT "id", "name", "visits_left", "expires_at" FROM "client_packages"
    WHERE ${usable(who.id, Prisma.sql`(SELECT a."id" FROM "appointments" a WHERE a."slug" = ${slug})`, new Date())}
    ORDER BY "expires_at" NULLS LAST, "id" LIMIT 10`;
  return rows.map(r => ({id: r.id, name: r.name, left: Number(r.visits_left), expiresAt: r.expires_at?.toISOString() ?? null}));
}

/** Why a package could not pay for this visit, in words; null = nothing is wrong with it now. */
export async function packageProblem(db: PrismaClient, id: number, userId: number, appointmentId: number, start: Date, t: Say = english): Promise<string | null> {
  const p = await db.clientPackage.findFirst({where: {id, userId}, select: {name: true, appointmentIds: true, visitsLeft: true, expiresAt: true, refundedAt: true, membershipId: true, package: {select: {priceKey: true}}}});
  if (!p) return t('err.pkgMissing');
  if (p.refundedAt) return t('err.pkgRefunded', {name: p.name});
  if (!p.appointmentIds.includes(appointmentId)) return t('err.pkgOther', {name: p.name});
  if (p.expiresAt && p.expiresAt <= new Date()) return !p.membershipId ? t('err.pkgEmpty', {name: p.name}) : t('err.pkgOver', {name: p.name, date: formatDate(p.expiresAt.toISOString(), t.tag)});
  if (p.membershipId) {
    const m = await db.membership.findUnique({where: {id: p.membershipId}, select: {status: true, accessEndsAt: true, priceKey: true}});
    if (!m || m.priceKey !== p.package.priceKey || (!['active', 'trialing', 'past_due'].includes(m.status) && !(m.accessEndsAt && m.accessEndsAt > new Date()))) return t('err.pkgStopped', {name: p.name});
    if (m.accessEndsAt && m.accessEndsAt <= start) return t('err.pkgEarly', {name: p.name, date: formatDate(m.accessEndsAt.toISOString(), t.tag)});
  }
  if (p.visitsLeft < 1) return t('err.pkgEmpty', {name: p.name});
  return null;
}
