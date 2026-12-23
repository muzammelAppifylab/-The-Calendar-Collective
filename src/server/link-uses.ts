import {Prisma} from '../generated/prisma/client';

/**
 * SQL for a CTE `lu`, in a statement that cancels the unpaid holds in `source` (a CTE or subquery with "id"):
 * each single-use link they were booked through gets their uses back (nothing was booked). Counted per
 * link, so several holds of one link in one statement each give theirs back. Reads `bookings` as it was
 * before the statement (the link id never changes).
 */
export function linkUsesBack(source: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    lu AS (
      UPDATE "one_off_links" l SET "uses" = GREATEST(l."uses" - g."n", 0)
      FROM (
        SELECT "one_off_link_id" AS "id", count(*)::int AS "n" FROM "bookings"
        WHERE "id" IN (SELECT "id" FROM ${source}) AND "one_off_link_id" IS NOT NULL
        GROUP BY "one_off_link_id"
      ) g
      WHERE l."id" = g."id"
      RETURNING l."id"
    )`;
}
