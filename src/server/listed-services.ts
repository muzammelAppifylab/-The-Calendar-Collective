import {Prisma} from '../generated/prisma/client';
import {type HostPageAppointment, isLocationKind} from '../lib/booking';
import type {PrismaClient} from '../platform/db';
import {legacyLocation} from './locations';
import {pausedSql} from './paused';
import {durationsOf} from './routes/appointments';
import {listTexts} from '../lib/own-texts';
import {plainText} from '../lib/rich-text';

type Row = Omit<HostPageAppointment, 'free' | 'durationOptions' | 'locationKinds' | 'texts'> & {
  paid: boolean;
  texts: Prisma.JsonValue;
  durationOptions: Prisma.JsonValue;
  /** Null when it has none (saved between Migrate and Deploy): `legacy`. */
  locationKinds: string[] | null;
  legacyKind: string;
  legacyUrl: string | null;
};

/** SQL: the service `a` is on public pages: live, public, standard, and somebody who is still here takes its bookings. */
export const LISTED = Prisma.sql`a."status" = 'LIVE' AND a."visibility" = 'PUBLIC' AND (
  CASE WHEN a."assignment" = 'SINGLE'
    THEN a."host_id" IS NULL OR EXISTS (SELECT 1 FROM "users" lu WHERE lu."id" = a."host_id" AND lu."status" = 'active')
    ELSE EXISTS (SELECT 1 FROM "appointment_hosts" lh JOIN "users" lu ON lu."id" = lh."user_id" AND lu."status" = 'active' WHERE lh."appointment_id" = a."id" AND lh."active")
  END)`;

/** What a list shows of a description, in characters. */
export const ABOUT_LENGTH = 200;
/**
 * SQL: what a list needs of the description of `a`, for `plainText(…, ABOUT_LENGTH)`. One that may be formatted (rich-text.ts) comes
 * whole (at most 5000 characters): cut in the database, a link would lose its end.
 */
export const ABOUT = Prisma.sql`CASE WHEN a."description" ~ '[*[]|(^|\\n) *(-|1[.])[ \\t]' THEN a."description" ELSE left(a."description", ${ABOUT_LENGTH}::int) END`;

/** The listed services `which` says (SQL on `a`), as a host page shows them, in the owner's order. ONE query. */
export async function listedServices(db: PrismaClient, which: Prisma.Sql, limit: number): Promise<HostPageAppointment[]> {
  const rows = await db.$queryRaw<Row[]>`
    SELECT a."slug", a."title", a."texts", a."tag", ${ABOUT} AS "description", a."duration_min" AS "durationMin", a."duration_options" AS "durationOptions",
      a."capacity", ${pausedSql(Prisma.sql`a`)} AS "paused", a."members_only" AS "membersOnly",
      (SELECT array_agg(l."kind"::text ORDER BY l."position") FROM "appointment_locations" l WHERE l."appointment_id" = a."id") AS "locationKinds",
      a."location_kind" AS "legacyKind", a."meeting_url" AS "legacyUrl",
      EXISTS (SELECT 1 FROM "appointment_prices" p WHERE p."appointment_id" = a."id") AS "paid"
    FROM "appointments" a WHERE ${which} AND ${LISTED} ORDER BY a."position", a."id" LIMIT ${limit}`;
  return rows.map(a => ({
    slug: a.slug,
    title: a.title,
    ...listTexts(a.texts),
    tag: a.tag ?? null,
    description: plainText(a.description, ABOUT_LENGTH),
    durationMin: a.durationMin,
    durationOptions: durationsOf(a),
    locationKinds: a.locationKinds?.length ? a.locationKinds.filter(isLocationKind) : [legacyLocation({locationKind: a.legacyKind, locationText: null, meetingUrl: a.legacyUrl}).kind],
    capacity: a.capacity,
    free: !a.paid,
    paused: a.paused,
    membersOnly: a.membersOnly,
  }));
}
