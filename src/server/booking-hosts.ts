import type {PrismaClient} from '../platform/db';
import {hostNameFor, joinNames} from './owner-address';

/** Who each of these bookings is with, by name ("Ana and Ben"): one read. */
export async function hostsOfBookings(db: PrismaClient, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await db.$queryRaw<{id: number; names: string[]}[]>`
    SELECT b."id", array_agg(u."name" ORDER BY u."id") AS "names"
    FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
    CROSS JOIN LATERAL (
      SELECT COALESCE(b."host_id", a."host_id") AS "id"
      UNION
      SELECT h."host_id" FROM "booking_hosts" h WHERE h."booking_id" = b."id" AND h."host_id" > 0
    ) k
    JOIN "users" u ON u."id" = k."id" AND u."status" = 'active'
    WHERE b."id" = ANY(${ids}::int[])
    GROUP BY b."id"`;
  return new Map(rows.map(r => [r.id, joinNames(r.names.flatMap(n => hostNameFor(n) ?? []))]));
}
