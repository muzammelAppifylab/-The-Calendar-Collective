import {Prisma} from '../generated/prisma/client';
import {STATS_TIMEZONE} from '../lib/analytics';
import type {PopularTimes} from '../lib/popular-times';
import type {PrismaClient} from '../platform/db';
import type {AnalyticsScope} from './analytics';
import {hostOfSql} from './booking-queries';

/**
 * When meetings take place (Analytics, "Popular times"): how many start in each hour of each weekday, for the days
 * `from`..`to` in the analytics zone. Only meetings that are on or took place: confirmed and no-show ones, never a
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

const tz = STATS_TIMEZONE;

export async function readPopularTimes(db: Pick<PrismaClient, '$queryRaw'>, q: PopularTimesQuery): Promise<PopularTimes> {
  const appointment = q.appointmentId === null ? Prisma.empty : Prisma.sql`AND b."appointment_id" = ${q.appointmentId}`;
  const host =
    q.hostId === null
      ? Prisma.empty
      : Prisma.sql`AND (b."host_id" = ${q.hostId} OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ${q.hostId}))`;
  const scope = q.scope.all ? Prisma.empty : Prisma.sql`AND ${hostOfSql(q.scope.me)}`;
  const rows = await db.$queryRaw<{weekday: number; hour: number; meetings: number}[]>`
    SELECT extract(dow FROM m."at")::int AS "weekday", extract(hour FROM m."at")::int AS "hour", count(*)::int AS "meetings"
    FROM (
      SELECT DISTINCT b."appointment_id", b."host_id", b."starts_at" AT TIME ZONE ${tz} AS "at"
      FROM "bookings" b
      WHERE b."starts_at" >= ((${q.from}::date)::timestamp AT TIME ZONE ${tz}) AND b."starts_at" < ((${q.to}::date + 1)::timestamp AT TIME ZONE ${tz})
        AND b."status" IN ('CONFIRMED', 'NO_SHOW') ${appointment} ${host} ${scope}
    ) m
    GROUP BY 1, 2 ORDER BY 1, 2`;
  return {from: q.from, to: q.to, timezone: tz, meetings: rows.reduce((sum, r) => sum + r.meetings, 0), times: rows};
}
