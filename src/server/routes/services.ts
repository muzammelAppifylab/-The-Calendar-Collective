import {Hono} from 'hono';

import {type Assignment, BOOKING_LIMITS as L, isLocationKind} from '../../lib/booking';
import {isPriced, keepOffered, type LengthPrice} from '../../lib/prices';
import {type ServiceListItem, SERVICES_MAX} from '../../lib/services';
import {Prisma} from '../../generated/prisma/client';
import {withDb} from '../../platform/guards';
import {CAN_HOST, takesBookings} from '../host-people';
import {legacyLocation} from '../locations';
import {hostNameFor} from '../owner-address';
import {ABOUT, ABOUT_LENGTH} from '../listed-services';
import {pausedSql} from '../paused';
import {durationsOf} from './appointments';
import {listTexts} from '../../lib/own-texts';
import {plainText} from '../../lib/rich-text';

/**
 * What a client can book here, for the public `/services/` page (docs/API.md).
 *
 *   GET /site-api/services     public, the same for everyone: every LIVE, PUBLIC, STANDARD appointment
 *                              with someone to take it, at most SERVICES_MAX
 *
 * "Someone to take it" is an ACTIVE user with a role that hosts (`host-people.ts`): a single service's host (one without a host is nobody's in particular,
 * and still books), or (round robin, collective) at least one
 * active member of its pool. A draft and an UNLISTED one are never listed.
 *
 * ONE query and no cache: suspending a host must take their services off at once, and nothing about a
 * suspension could clear a cached list. Indexes: appointments(status, id), users_pkey, and the
 * appointment's own rows by its id (appointment_hosts, appointment_locations, appointment_prices, appointment_length_prices).
 */

type ServiceRow = {
  slug: string;
  title: string;
  texts: Prisma.JsonValue;
  tag: number | null;
  description: string;
  durationMin: number;
  durationOptions: Prisma.JsonValue;
  capacity: number;
  assignment: Assignment;
  hosts: string[] | null;
  priceKeys: string[] | null;
  lengthPrices: LengthPrice[] | null;
  /** Its locations' kinds in order; null when it has none (saved between Migrate and Deploy): `legacy`. */
  locationKinds: string[] | null;
  legacyKind: string;
  legacyUrl: string | null;
  paused: boolean;
  membersOnly: boolean;
};

export const serviceRoutes = new Hono().get('/', withDb, async c => {
  const rows = await c.var.db.$queryRaw<ServiceRow[]>`
    SELECT a."slug", a."title", a."texts", a."tag", ${ABOUT} AS "description",
      a."duration_min" AS "durationMin", a."duration_options" AS "durationOptions", a."capacity", a."assignment", ${pausedSql(Prisma.sql`a`)} AS "paused", a."members_only" AS "membersOnly",
      CASE a."assignment"
        WHEN 'SINGLE' THEN CASE WHEN h."id" IS NOT NULL THEN ARRAY[h."name"::text] END
        WHEN 'COLLECTIVE' THEN pool."names"
        WHEN 'FIXED_ROTATING' THEN pool."fixed"
      END AS "hosts",
      (SELECT array_agg(p."price_key"::text ORDER BY p."position") FROM "appointment_prices" p WHERE p."appointment_id" = a."id") AS "priceKeys",
      (SELECT json_agg(json_build_object('minutes', p."duration_min", 'priceKey', p."price_key")) FROM "appointment_length_prices" p WHERE p."appointment_id" = a."id") AS "lengthPrices",
      (SELECT array_agg(l."kind"::text ORDER BY l."position") FROM "appointment_locations" l WHERE l."appointment_id" = a."id") AS "locationKinds",
      a."location_kind" AS "legacyKind", a."meeting_url" AS "legacyUrl"
    FROM "appointments" a
    LEFT JOIN "users" h ON h."id" = a."host_id" AND ${takesBookings(Prisma.sql`h."id"`)}
    LEFT JOIN LATERAL (
      SELECT array_agg(u."name"::text ORDER BY u."id") AS "names", array_agg(u."name"::text ORDER BY u."id") FILTER (WHERE ah."fixed") AS "fixed"
      FROM "appointment_hosts" ah
      JOIN "users" u ON u."id" = ah."user_id" AND u."status" = 'active' AND ${CAN_HOST}
      WHERE ah."appointment_id" = a."id" AND ah."active"
    ) pool ON a."assignment" <> 'SINGLE'
    WHERE a."status" = 'LIVE' AND a."visibility" = 'PUBLIC'
      AND CASE WHEN a."assignment" = 'SINGLE' THEN a."host_id" IS NULL OR h."id" IS NOT NULL ELSE pool."names" IS NOT NULL END
    ORDER BY a."position", a."id"
    LIMIT ${SERVICES_MAX}`;
  const services = rows.map((a): ServiceListItem => {
    const priceKeys = (a.priceKeys ?? []).slice(0, L.priceKeys);
    const durationOptions = durationsOf(a);
    const lengthPrices = keepOffered(a.lengthPrices ?? [], durationOptions);
    return {
      slug: a.slug,
      title: a.title,
      ...listTexts(a.texts),
      tag: a.tag ?? null,
      description: plainText(a.description, ABOUT_LENGTH),
      durationOptions,
      locationKinds: a.locationKinds?.length
        ? a.locationKinds.filter(isLocationKind)
        : [legacyLocation({locationKind: a.legacyKind, locationText: null, meetingUrl: a.legacyUrl}).kind],
      capacity: a.capacity,
      assignment: a.assignment,
      hosts: (a.hosts ?? []).filter(name => hostNameFor(name)),
      priceKeys,
      lengthPrices,
      free: !isPriced({priceKeys, lengthPrices}),
      paused: a.paused,
      membersOnly: a.membersOnly,
    };
  });
  return c.json({services});
});
