import {Prisma} from '../generated/prisma/client';
import {BOOKING_LIMITS as L, type GuestLink} from '../lib/booking';
import type {PrismaClient} from '../platform/db';
import {guestConfirmationToken, icsPath, joinPath, PLATFORM_MEETING, siteLink} from './booking-notices';
import {enqueueFrom} from './effects';

/**
 * The people a client brings, changed after booking. Guests are never emailed (`email.md`): each one has links of their own
 * (calendar file, joining), which the client forwards. A guest who stays keeps their place and their links.
 */

/** The versions a guest's links may have been made at, newest first (as `manageLinkToken`). */
const TRIES = 30;

export interface GuestBooking {
  id: number;
  version: number;
  startsAt: Date;
  guests: {position: number; email: string}[];
}

/** Places for `add` new guests: free ones first, so a link once given is never made again for somebody else. */
export function guestPlaces(taken: readonly number[], removed: readonly number[], add: number): number[] | null {
  const all = Array.from({length: L.guests}, (_, i) => i);
  const free = [...all.filter(p => !taken.includes(p)), ...all.filter(p => removed.includes(p))];
  return free.length < add ? null : free.slice(0, add);
}

/**
 * ONE statement, from the booking as it was read (its version): guests out, guests in, a new version, and the outbox (the
 * hosts' calendars and the meeting follow; nobody is emailed, since the time is the same). `rule`: who may still change it.
 * False: it was changed, moved or cancelled meanwhile. The meeting is made again only when it must hold more people.
 */
export async function saveGuests(db: PrismaClient, b: GuestBooking, remove: readonly number[], add: {position: number; email: string}[], rule: Prisma.Sql): Promise<boolean> {
  const keepsRoom = b.startsAt.getTime() <= Date.now() || add.length <= remove.length;
  const rows = await db.$queryRaw<{id: number}[]>`
    WITH b AS (
      UPDATE "bookings" b SET "version" = b."version" + 1, "guests_changed" = true, "updated_at" = now()
      FROM "appointments" ap
      WHERE b."id" = ${b.id} AND b."version" = ${b.version} AND b."status" = 'CONFIRMED' AND b."erased_at" IS NULL
        AND ap."id" = b."appointment_id" AND ap."allow_guests" AND ap."capacity" = 1 AND ${rule}
      RETURNING b."id", b."version"
    ),
    d AS (DELETE FROM "booking_guests" WHERE "booking_id" IN (SELECT "id" FROM b) AND "position" = ANY(${[...remove]}::int[]) RETURNING 1),
    -- Counted first: whoever left is gone before somebody else takes their place or address.
    i AS (
      INSERT INTO "booking_guests" ("booking_id", "position", "email")
      SELECT b."id", u."position", u."email"
      FROM b CROSS JOIN (SELECT count(*) AS n FROM d) gone CROSS JOIN unnest(${add.map(g => g.position)}::int[], ${add.map(g => g.email)}::text[]) AS u("position", "email")
      WHERE gone.n >= 0
      RETURNING 1
    ),
    s AS (
      UPDATE "booking_syncs" y SET "applied_version" = b."version" FROM b
      WHERE ${keepsRoom} AND y."booking_id" = b."id" AND y."target" = ${PLATFORM_MEETING} AND y."status" = 'active' AND y."applied_version" = b."version" - 1
      RETURNING 1
    ),
    fx AS (${enqueueFrom(Prisma.sql`b`)})
    SELECT "id" FROM b`;
  return rows.length === 1;
}

/**
 * Each guest's own links, to copy and forward. The ones given before are found again (only their hash is kept: they are made
 * from the booking, a version and the guest's place); a guest who has none yet, or whose can't be found, gets new ones.
 */
export async function guestLinks(db: PrismaClient, bookingId: number, shown: (email: string) => string = email => email): Promise<GuestLink[]> {
  const b = await db.booking.findUnique({
    where: {id: bookingId},
    select: {
      id: true,
      version: true,
      status: true,
      guests: {select: {position: true, email: true, tokenHash: true}, orderBy: {position: 'asc'}, take: L.guests},
      syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {id: true}, take: 1},
    },
  });
  if (!b || b.status !== 'CONFIRMED' || !b.guests.length) return [];
  const made: {position: number; hash: string; was: string | null}[] = [];
  const links: GuestLink[] = [];
  for (const g of b.guests) {
    let token: string | null = null;
    for (let v = b.version; g.tokenHash && !token && v >= 1 && v > b.version - TRIES; v--) {
      const at = await guestConfirmationToken(b.id, v, g.position);
      if (at.hash === g.tokenHash) token = at.token;
    }
    if (!token) {
      const fresh = await guestConfirmationToken(b.id, b.version, g.position);
      token = fresh.token;
      made.push({position: g.position, hash: fresh.hash, was: g.tokenHash});
    }
    links.push({position: g.position, email: shown(g.email), calendarUrl: siteLink(icsPath(token)), joinUrl: b.syncs.length ? siteLink(joinPath(token)) : null});
  }
  if (!made.length) return links;
  // Only where nobody changed it meanwhile (the confirmation gives them links too): those are not shown, never a dead link.
  const kept = await db.$queryRaw<{position: number}[]>`
    UPDATE "booking_guests" g SET "token_hash" = u."hash"
    FROM unnest(${made.map(m => m.position)}::int[], ${made.map(m => m.hash)}::text[], ${made.map(m => m.was)}::text[]) AS u("position", "hash", "was")
    WHERE g."booking_id" = ${b.id} AND g."position" = u."position" AND g."token_hash" IS NOT DISTINCT FROM u."was"
    RETURNING g."position"`;
  const ok = new Set(kept.map(k => Number(k.position)));
  return links.map(l => (made.some(m => m.position === l.position) && !ok.has(l.position) ? {...l, calendarUrl: null, joinUrl: null} : l));
}
