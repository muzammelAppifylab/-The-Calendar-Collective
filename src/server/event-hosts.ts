import {Prisma} from '../generated/prisma/client';

/**
 * A public event takes its host's time (`busy_blocks` of kind 3): the free times and the booking check already leave out
 * what is there. In the transaction that changes the event, after it: one row as the event is now, or none.
 */
export async function blockHost(tx: Pick<Prisma.TransactionClient, '$executeRaw'>, eventId: number): Promise<void> {
  await tx.$executeRaw`DELETE FROM "busy_blocks" WHERE "event_id" = ${eventId}`;
  await tx.$executeRaw`
    INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "event_id", "updated_at")
    SELECT "host_id", 3, "starts_at", "ends_at", "id", now() FROM "events" WHERE "id" = ${eventId} AND "status" = 'LIVE' AND "host_id" IS NOT NULL`;
}

/** Bookings the host has at that time already: the event doesn't move them, so whoever set it up is told. */
export async function bookingsMeanwhile(db: Pick<Prisma.TransactionClient, '$queryRaw'>, e: {hostId: number | null; startsAt: Date; endsAt: Date}): Promise<number> {
  if (!e.hostId || e.endsAt <= new Date()) return 0;
  const [row] = await db.$queryRaw<{n: number}[]>`
    SELECT count(*)::int AS n FROM "booking_hosts" h JOIN "bookings" b ON b."id" = h."booking_id"
    WHERE h."host_id" = ${e.hostId} AND h."active" AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${e.startsAt}, ${e.endsAt})
      AND b."status" = 'CONFIRMED' AND b."starts_at" < ${e.endsAt} AND b."ends_at" > ${e.startsAt}`;
  return row?.n ?? 0;
}
