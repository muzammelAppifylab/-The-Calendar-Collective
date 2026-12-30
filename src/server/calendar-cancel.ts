import {Prisma} from '../generated/prisma/client';
import {audit} from '../platform/auth';
import type {PrismaClient} from '../platform/db';
import {TO_BE_PAID} from './to-be-paid';
import {refundOwed} from './booking-money';
import {enqueueFrom, scheduleNextRun} from './effects';
import {eventGone, eventThere} from './google-calendar';
import {linkUsesBack} from './link-uses';
import {visitsBack} from './packages';
import {releaseHosts} from './pool';

/**
 * Deleting a booking's entry in Google cancels the booking, for a calendar whose host turned that on
 * (`connected_calendars.cancel_on_delete`, off unless they do). Called after a read of the WHOLE window that worked
 * (src/server/calendar-sync.ts), never after one that failed or stopped halfway. Every step is careful, because a client
 * is told:
 *
 *   - looked at: entries WE wrote for the booking as it is now (`applied_version`), still to come, that the read no longer
 *     has. One we took out or moved ourselves is not among them: its row says so before Google does;
 *   - more than VANISHED_MAX gone at once is an accident or a calendar being emptied: nothing is cancelled, the tick goes
 *     off and the host is told (`vanished`);
 *   - each is asked for by its id: only Google's own "cancelled" counts, and not when it is in another calendar the host
 *     connected here (they moved it);
 *   - then the booking is cancelled as its host would, with the same refund, mails and webhooks.
 */
export const VANISHED_MAX = 5;

interface Ref {
  id: number;
  host_id: number;
  calendar_id: string | null;
}

/** Entries of ours in this calendar that should be there. Shared by the look and by the cancelling itself. */
const ours = (ref: number, readAt: Date, until: Date) => Prisma.sql`
  s."target" = 'google_event' AND s."calendar_id" = ${ref} AND s."status" = 'active' AND s."applied_version" = b."version" AND s."updated_at" < ${readAt}::timestamptz
  AND b."status" = 'CONFIRMED' AND b."starts_at" > now() AND b."starts_at" < ${until}::timestamptz
  AND EXISTS (SELECT 1 FROM "connected_calendars" c JOIN "users" u ON u."id" = c."host_id" WHERE c."id" = ${ref} AND c."cancel_on_delete" AND u."status" = 'active')`;

export async function cancelDeleted(db: PrismaClient, cal: Ref, there: ReadonlySet<string>, readAt: Date, until: Date): Promise<number> {
  const rows = await db.$queryRaw<{external_id: string}[]>`
    SELECT DISTINCT s."external_id" FROM "booking_syncs" s JOIN "bookings" b ON b."id" = s."booking_id"
    WHERE s."host_id" = ${cal.host_id} AND ${ours(cal.id, readAt, until)}`;
  const missing = rows.map(r => r.external_id).filter(id => !there.has(id));
  if (!missing.length) return 0;
  if (missing.length > VANISHED_MAX) {
    const stopped = await db.$executeRaw`
      UPDATE "connected_calendars" SET "cancel_on_delete" = false, "vanished" = ${missing.length} WHERE "id" = ${cal.id} AND "cancel_on_delete"`;
    if (stopped) await audit(db, {actorUserId: cal.host_id, action: 'calendar_cancel_stopped', target: ['user', cal.host_id], meta: {missing: missing.length}});
    return 0;
  }
  const others = await db.connectedCalendar.findMany({where: {hostId: cal.host_id, kind: 'GOOGLE', id: {not: cal.id}}, select: {id: true, calendarId: true}, orderBy: {id: 'asc'}, take: 10});
  let cancelled = 0;
  for (const eventId of missing) {
    if (!(await eventGone(cal.calendar_id!, eventId))) continue;
    let moved = false;
    for (const other of others) {
      if (!(await eventThere(other.calendarId!, eventId))) continue;
      moved = true;
      break;
    }
    if (!moved) cancelled += await cancelOf(db, cal, eventId, readAt, until);
  }
  if (cancelled) await scheduleNextRun(db, null);
  return cancelled;
}

/**
 * The booking of one entry, or everyone in the group session it stands for (whoever is still paying too, as "cancel the
 * session" does). ONE statement: what changed since the entry was looked at (moved, cancelled, the tick taken off) is
 * left alone.
 */
async function cancelOf(db: PrismaClient, cal: Ref, eventId: string, readAt: Date, until: Date): Promise<number> {
  const rows = await db.$queryRaw<{id: number}[]>`
    WITH one AS (
      SELECT b."id", b."appointment_id", b."starts_at", b."ends_at", a."capacity" > 1 AS "session"
      FROM "booking_syncs" s JOIN "bookings" b ON b."id" = s."booking_id" JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE s."host_id" = ${cal.host_id} AND s."external_id" = ${eventId} AND ${ours(cal.id, readAt, until)}
    ),
    t AS (
      SELECT b."id", b."status" FROM "bookings" b
      WHERE (b."id" IN (SELECT "id" FROM one) AND b."status" = 'CONFIRMED')
        OR (b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')
          AND (b."appointment_id", b."starts_at", b."ends_at") IN (SELECT "appointment_id", "starts_at", "ends_at" FROM one WHERE "session")
          AND EXISTS (SELECT 1 FROM "booking_hosts" h WHERE h."booking_id" = b."id" AND h."host_id" = ${cal.host_id}))
      FOR UPDATE OF b
    ),
    c AS (
      UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = CASE WHEN t."status" = 'PENDING_APPROVAL' OR ${TO_BE_PAID} THEN 'declined' ELSE 'host' END,
        "cancelled_at" = now(), "hold_expires_at" = NULL,
        "needs_refund" = b."needs_refund" OR (t."status" = 'CONFIRMED' AND ${refundOwed}), "version" = b."version" + 1, "updated_at" = now()
      FROM t WHERE b."id" = t."id"
      RETURNING b."id", b."version"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    ${visitsBack(Prisma.sql`c`, true)},
    held AS (SELECT "id" FROM t WHERE "status" <> 'CONFIRMED'),
    ${linkUsesBack(Prisma.sql`held`)},
    fx AS (${enqueueFrom(Prisma.sql`c`)})
    SELECT "id" FROM c ORDER BY "id"`;
  if (rows.length) await audit(db, {actorUserId: cal.host_id, action: 'booking_cancelled', target: ['booking', rows[0]!.id], meta: {via: 'calendar', bookings: rows.length}});
  return rows.length;
}
