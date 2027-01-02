import {Prisma} from '../generated/prisma/client';
import {BOOKING_LIMITS as L, type HostPageAppointment, isLocationKind} from '../lib/booking';
import type {PrismaClient} from '../platform/db';
import {isPriced, keepOffered, type LengthPrice} from '../lib/prices';
import {legacyLocation} from './locations';
import {durationsOf} from './routes/appointments';
import {listTexts} from '../lib/own-texts';

type Row = Omit<HostPageAppointment, 'free' | 'durationOptions' | 'locationKinds' | 'texts' | 'priceKeys' | 'lengthPrices'> & PriceRow & {
  texts: Prisma.JsonValue;
  durationOptions: Prisma.JsonValue;
  /** Null when it has none (saved between Migrate and Deploy): `legacy`. */
  locationKinds: string[] | null;
  legacyKind: string;
  legacyUrl: string | null;
};

/** What it asks for, as SQL reads it: null = none. */
export interface PriceRow {
  priceKeys: string[] | null;
  lengthPrices: LengthPrice[] | null;
}

export function pricesIn(row: PriceRow, durationOptions: readonly number[]): Pick<HostPageAppointment, 'priceKeys' | 'lengthPrices' | 'free'> {
  const priceKeys = (row.priceKeys ?? []).slice(0, L.priceKeys);
  const lengthPrices = keepOffered(row.lengthPrices ?? [], durationOptions);
  return {priceKeys, lengthPrices, free: !isPriced({priceKeys, lengthPrices})};
}

/** SQL: the service `a` is on public pages: live, public, standard, and somebody who is still here takes its bookings. */
export const LISTED = Prisma.sql`a."status" = 'LIVE' AND a."visibility" = 'PUBLIC' AND (
  CASE WHEN a."assignment" = 'SINGLE'
    THEN a."host_id" IS NULL OR EXISTS (SELECT 1 FROM "users" lu WHERE lu."id" = a."host_id" AND lu."status" = 'active')
    ELSE EXISTS (SELECT 1 FROM "appointment_hosts" lh JOIN "users" lu ON lu."id" = lh."user_id" AND lu."status" = 'active' WHERE lh."appointment_id" = a."id" AND lh."active")
  END)`;

/** The listed services `which` says (SQL on `a`), as a host page shows them, in the owner's order. ONE query. */
export async function listedServices(db: PrismaClient, which: Prisma.Sql, limit: number): Promise<HostPageAppointment[]> {
  const rows = await db.$queryRaw<Row[]>`
    SELECT a."slug", a."title", a."texts", a."tag", left(a."description", 200) AS "description", a."duration_min" AS "durationMin", a."duration_options" AS "durationOptions",
      a."capacity",
      (SELECT array_agg(l."kind"::text ORDER BY l."position") FROM "appointment_locations" l WHERE l."appointment_id" = a."id") AS "locationKinds",
      a."location_kind" AS "legacyKind", a."meeting_url" AS "legacyUrl",
      (SELECT array_agg(p."price_key"::text ORDER BY p."position") FROM "appointment_prices" p WHERE p."appointment_id" = a."id") AS "priceKeys",
      (SELECT json_agg(json_build_object('minutes', p."duration_min", 'priceKey', p."price_key")) FROM "appointment_length_prices" p WHERE p."appointment_id" = a."id") AS "lengthPrices"
    FROM "appointments" a WHERE ${which} AND ${LISTED} ORDER BY a."position", a."id" LIMIT ${limit}`;
  return rows.map(a => ({
    slug: a.slug,
    title: a.title,
    ...listTexts(a.texts),
    tag: a.tag ?? null,
    description: a.description,
    durationMin: a.durationMin,
    durationOptions: durationsOf(a),
    locationKinds: a.locationKinds?.length ? a.locationKinds.filter(isLocationKind) : [legacyLocation({locationKind: a.legacyKind, locationText: null, meetingUrl: a.legacyUrl}).kind],
    capacity: a.capacity,
    ...pricesIn(a, durationsOf(a)),
  }));
}
