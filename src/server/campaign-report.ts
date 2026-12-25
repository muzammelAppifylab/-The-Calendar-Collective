import {Prisma} from '../generated/prisma/client';
import {CAMPAIGN_ROWS, type CampaignReport, type CampaignRow} from '../lib/campaign-report';
import type {PrismaClient} from '../platform/db';
import {hostOfSql} from './booking-queries';
import {STATS_TIMEZONE} from '../lib/analytics';
import type {PopularTimesQuery} from './popular-times';

/**
 * Bookings made in the days `from`..`to` through a link with campaign tags, by source and campaign (Analytics). A booking
 * counts as "Booked" does there (src/server/analytics.ts): never an unpaid hold that ran out, nor a request nobody said yes to.
 *
 * ONE statement on `bookings (created_at)`. Who sees what is the bookings list's rule: everyone's, or the ones the viewer hosts.
 */
export async function readCampaigns(db: Pick<PrismaClient, '$queryRaw'>, q: PopularTimesQuery): Promise<CampaignReport> {
  const dayStart = (day: string, plus = 0) => Prisma.sql`((${day}::date + ${plus}::int)::timestamp AT TIME ZONE ${STATS_TIMEZONE})`;
  const appointment = q.appointmentId === null ? Prisma.empty : Prisma.sql`AND b."appointment_id" = ${q.appointmentId}`;
  const host =
    q.hostId === null
      ? Prisma.empty
      : Prisma.sql`AND (b."host_id" = ${q.hostId} OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ${q.hostId}))`;
  const scope = q.scope.all ? Prisma.empty : Prisma.sql`AND ${hostOfSql(q.scope.me)}`;
  const rows = await db.$queryRaw<CampaignRow[]>`
    SELECT b."utm"->>'source' AS "source", b."utm"->>'campaign' AS "campaign", count(*)::int AS "bookings"
    FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
    WHERE b."created_at" >= ${dayStart(q.from)} AND b."created_at" < ${dayStart(q.to, 1)}
      AND b."utm" IS NOT NULL AND b."status" NOT IN ('PENDING_APPROVAL', 'PENDING_PAYMENT')
      AND NOT (b."status" = 'CANCELLED' AND COALESCE(b."cancel_reason", '') IN ('payment_failed', 'payment_timeout', 'paid_slot_taken', 'declined', 'withdrawn', 'not_answered'))
      ${appointment} ${host} ${scope}
    GROUP BY 1, 2 ORDER BY 3 DESC, 1, 2 LIMIT ${CAMPAIGN_ROWS + 1}`;
  return {from: q.from, to: q.to, items: rows.slice(0, CAMPAIGN_ROWS), more: rows.length > CAMPAIGN_ROWS};
}
