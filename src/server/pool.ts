import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';

/**
 * Round robin's counts as bookings end (docs/CALENDLY-PARITY-DESIGN.md §4 "Round robin, race-safe", step
 * 2.1). A round-robin booking is counted for its host when it is made (`appointment_hosts.rr_count + 1`,
 * `booking_hosts.counted_at`); a cancellation, however it happens (the invitee, the host, a payment that
 * failed or ran out), takes it back, once, and only when it was counted since the pool's counts last
 * started over (`counts_since`): a meeting from before a reset was never in the new counts.
 */

/**
 * SQL for two CTEs in a statement that cancels the bookings in `source` (a CTE or subquery with "id"):
 *   h   frees their time (`booking_hosts.active = false`) and spends their count (`counted_at = NULL`);
 *   rr  gives each round-robin host the meetings back (`rr_count - n`, never below 0).
 * Both read `booking_hosts` as it was before the statement, so `rr` sees the old `counted_at`.
 */
export function releaseHosts(source: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    h AS (
      UPDATE "booking_hosts" SET "active" = false, "counted_at" = NULL
      WHERE "booking_id" IN (SELECT "id" FROM ${source})
      RETURNING "booking_id"
    ),
    rr AS (
      UPDATE "appointment_hosts" ah SET "rr_count" = GREATEST(ah."rr_count" - g."n", 0)
      FROM (
        SELECT bh."appointment_id", bh."host_id", count(*)::int AS "n"
        FROM "booking_hosts" bh
        JOIN "appointment_hosts" x ON x."appointment_id" = bh."appointment_id" AND x."user_id" = bh."host_id"
        WHERE bh."booking_id" IN (SELECT "id" FROM ${source}) AND bh."counted_at" >= x."counts_since"
        GROUP BY bh."appointment_id", bh."host_id"
      ) g
      WHERE ah."appointment_id" = g."appointment_id" AND ah."user_id" = g."host_id"
      RETURNING ah."user_id"
    )`;
}

/**
 * A round-robin booking that came back (a payment arrived after its hold ran out and it was cancelled):
 * counted again for its host. ONE statement; nothing for any other booking.
 */
export async function recountRevived(db: Pick<PrismaClient, '$executeRaw'>, bookingId: number): Promise<void> {
  await db.$executeRaw`
    WITH c AS (
      UPDATE "booking_hosts" bh SET "counted_at" = now()
      FROM "appointments" a, "bookings" b
      -- Its own host: a fixed one beside them is never counted.
      WHERE bh."booking_id" = ${bookingId} AND b."id" = bh."booking_id" AND b."host_id" = bh."host_id" AND bh."counted_at" IS NULL
        AND a."id" = bh."appointment_id" AND a."assignment" IN ('ROUND_ROBIN', 'FIXED_ROTATING')
      RETURNING bh."appointment_id", bh."host_id"
    )
    UPDATE "appointment_hosts" ah SET "rr_count" = ah."rr_count" + 1, "last_assigned_at" = now()
    FROM c WHERE ah."appointment_id" = c."appointment_id" AND ah."user_id" = c."host_id"`;
}
