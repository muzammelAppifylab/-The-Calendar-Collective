import {Prisma} from '../generated/prisma/client';
import type {PopularTimes} from '../lib/popular-times';
import type {PrismaClient} from '../platform/db';
import type {AnalyticsScope} from './analytics';
import {hostOfSql} from './booking-queries';

/**
 * When meetings take place (Analytics, "Popular times"): how many start in each hour of each weekday, for the days
 * `from`..`to`. Days and hours are the service's own (its schedule's zone, or its own): "10:00" is what the clock at the salon says. Only meetings that are on or took place: confirmed and no-show ones, never a
 * request, an unpaid hold or a cancelled one. A group session is one meeting, however many people booked it.
 *
 * ONE statement, at most 168 rows, on `bookings (starts_at, id)` (or `(appointment_id, starts_at)` for one service).
 * Who sees what is the bookings list's rule: everyone's, or the ones the viewer hosts.
 */
export interface PopularTimesQuery {
  from: string;
  to: string;
  appointmentId: number | null;
  hostId: number | null;
  scope: AnalyticsScope;
}

export async function readPopularTimes(db: Pick<PrismaClient, '$queryRaw'>, q: PopularTimesQuery): Promise<PopularTimes> {
  const appointment = q.appointmentId === null ? Prisma.empty : Prisma.sql`AND b."appointment_id" = ${q.appointmentId}`;
  const host =
    q.hostId === null
      ? Prisma.empty
      : Prisma.sql`AND (b."host_id" = ${q.hostId} OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ${q.hostId}))`;
  const scope = q.scope.all ? Prisma.empty : Prisma.sql`AND ${hostOfSql(q.scope.me)}`;
  const rows = await db.$queryRaw<{weekday: number; hour: number; meetings: number; zones: string[]}[]>`
    SELECT extract(dow FROM m."at")::int AS "weekday", extract(hour FROM m."at")::int AS "hour", count(*)::int AS "meetings", array_agg(DISTINCT m."zone") AS "zones"
    FROM (
      SELECT DISTINCT b."appointment_id", b."host_id", z."zone", b."starts_at" AT TIME ZONE z."zone" AS "at"
      FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id" LEFT JOIN "availability_schedules" s ON s."id" = a."schedule_id"
        CROSS JOIN LATERAL (SELECT COALESCE(s."timezone", a."timezone") AS "zone") z
      -- A day either way for the index (no zone is further from UTC), then the service's own days.
      WHERE b."starts_at" >= ((${q.from}::date - 1)::timestamp AT TIME ZONE 'UTC') AND b."starts_at" < ((${q.to}::date + 2)::timestamp AT TIME ZONE 'UTC')
        AND (b."starts_at" AT TIME ZONE z."zone")::date BETWEEN ${q.from}::date AND ${q.to}::date
        AND b."status" IN ('CONFIRMED', 'NO_SHOW') ${appointment} ${host} ${scope}
    ) m
    GROUP BY 1, 2 ORDER BY 1, 2`;
  const zones = new Set(rows.flatMap(r => r.zones));
  return {
    from: q.from,
    to: q.to,
    timezone: zones.size === 1 ? [...zones][0]! : null,
    meetings: rows.reduce((sum, r) => sum + r.meetings, 0),
    times: rows.map(({weekday, hour, meetings}) => ({weekday, hour, meetings})),
  };
}
