import {Prisma} from '../generated/prisma/client';

/**
 * The advisory locks that queue everything that takes a host's time (a booking, a move, a paid hold
 * confirmed late). A calendar key > 0 is a host's user id; < 0 is another calendar. Shared by the booking
 * routes and the payment hooks so both wait on the SAME lock for the same host.
 */
export const lockArgs = (key: number): [number, number] => (key > 0 ? [1, key] : [2, -key]);

/** One client's bookings of one appointment that takes only so many (`max_upcoming`): always locked BEFORE any host. */
export const CLIENT_LOCK = 5;

/**
 * SQL: blocking locks on these calendars, in ascending order, in ONE statement (`unnest` yields the
 * array in order). Collective bookings lock every host this way and a one-host booking holds one lock,
 * so no two of them can each wait for the other: no deadlock.
 */
export function lockAll(keys: readonly number[]): Prisma.Sql {
  if (keys.length === 1) {
    const [k1, k2] = lockArgs(keys[0]!);
    return Prisma.sql`SELECT pg_advisory_xact_lock(${k1}::int, ${k2}::int)`;
  }
  const sorted = [...keys].sort((x, y) => x - y);
  return Prisma.sql`SELECT count(pg_advisory_xact_lock(1, k."host")) FROM unnest(${sorted}::int[]) AS k("host")`;
}

/**
 * SQL: as `lockAll`, for calendar keys of either kind (a host's, or an appointment without a host, < 0),
 * each on the lock `lockArgs` gives it, in ascending order, in ONE statement. Hosts alone lock exactly
 * what `lockAll` does, in the same order.
 */
export function lockCalendars(keys: readonly number[]): Prisma.Sql {
  const sorted = [...new Set(keys)].sort((x, y) => x - y);
  return Prisma.sql`
    SELECT count(pg_advisory_xact_lock(CASE WHEN k."key" > 0 THEN 1 ELSE 2 END, abs(k."key")))
    FROM unnest(${sorted}::int[]) AS k("key")`;
}
