import {Prisma} from '../generated/prisma/client';
import {STATS_TIMEZONE} from '../lib/analytics';
import {type PublicRating, RATING_LIMITS as L, type RatingReport, type RatingSaid} from '../lib/ratings';
import {DontRetry} from '../platform/background';
import {cache} from '../platform/cache';
import type {PrismaClient} from '../platform/db';
import type {AnalyticsScope} from './analytics';
import {hostOfSql} from './booking-queries';
import {bookingPath, formatWhen, sendNotice} from './booking-notices';
import {wantsNotice} from './notice-choices';
import {withOwnerAddress} from './owner-address';
import {peopleOf} from './reach';
import {refHolds, refId, signedRef} from './signed-ref';

/**
 * Ratings: after a visit its client gets one email (the site's own automation, `notification_rules.ask_rating`) with a link
 * to `/rate/<id>.<token>/`. The token is made from the booking's id with the site's secret: nothing is stored for it, it
 * says nothing about the client and can do nothing but rate that visit. One row per booking (`booking_ratings`).
 */
const messageOf = (id: number) => `${id}:rate`;

/** The visit's rating page; null without the site's secret (a bare local run). */
export async function ratePath(id: number): Promise<string | null> {
  const ref = await signedRef(id, messageOf(id));
  return ref && `/rate/${ref}/`;
}

/** The visit a rating link is for, or null. Checked before the database is asked anything. */
export async function ratedBookingId(ref: string): Promise<number | null> {
  const id = refId(ref);
  return id && (await refHolds(ref, messageOf(id))) ? id : null;
}

/* ------------------------------- the site's own email ------------------------------- */

/** Its words; while nobody rewrote them, each client reads them in their own language (`ruleText`, automations.ts). */
export const ASK = {
  subject: 'How was {{event}}?',
  body: 'Hi {{invitee_first_name}},\n\nThank you for coming to {{event}}. How was it?\n\nIt takes a few seconds, and it helps us do better.',
  offsetMin: 60,
};

/**
 * Switches the one rating email on or off with the setting. On: the rule that is there (with the words staff gave it), else
 * a new one. Off: its emails still to go are cancelled. False: there is no room for one more automation.
 */
export async function setRatingEmail(tx: Prisma.TransactionClient, on: boolean, maxRules: number): Promise<boolean> {
  if (!on) {
    await tx.$executeRaw`
      WITH r AS (UPDATE "notification_rules" SET "active" = false, "updated_at" = now() WHERE "ask_rating" RETURNING "id")
      UPDATE "booking_notices" SET "status" = 'cancelled', "claimed_at" = NULL WHERE "rule_id" IN (SELECT "id" FROM r) AND "status" = 'pending'`;
    return true;
  }
  if (await tx.$executeRaw`UPDATE "notification_rules" SET "active" = true, "updated_at" = now() WHERE "ask_rating"`) return true;
  const made = await tx.$executeRaw`
    INSERT INTO "notification_rules" ("trigger", "offset_min", "recipient", "subject", "body", "active", "ask_rating", "position", "updated_at")
    SELECT 'ended', ${ASK.offsetMin}, 'guest', ${ASK.subject}, ${ASK.body}, true, true, LEAST(COALESCE(max("position"), -1) + 1, 9999), now()
    FROM "notification_rules" WHERE "appointment_id" IS NULL HAVING count(*) < ${maxRules}
    ON CONFLICT ("ask_rating") WHERE "ask_rating" DO NOTHING`;
  // Nothing made: no room, or a second press at the same moment made it.
  return made > 0 || Boolean(await tx.notificationRule.findFirst({where: {askRating: true}, select: {id: true}}));
}

/* ------------------------------- saving one ------------------------------- */

/**
 * Saves what a client said. ONE statement, and it decides everything: ratings are on, the visit took place, it is not too
 * late, it is not erased. False: none of it is so any more.
 */
export async function saveRating(db: Pick<PrismaClient, '$executeRaw'>, bookingId: number, stars: number, comment: string): Promise<boolean> {
  const saved = await db.$executeRaw`
    INSERT INTO "booking_ratings" AS r ("booking_id", "appointment_id", "stars", "comment")
    SELECT b."id", b."appointment_id", ${stars}::smallint, ${comment}
    FROM "bookings" b JOIN "platform_settings" p ON p."id" = 1 AND p."ratings_enabled"
    WHERE b."id" = ${bookingId} AND b."status" = 'CONFIRMED' AND b."erased_at" IS NULL AND b."ends_at" <= now()
      AND (b."ends_at" > now() - make_interval(days => ${L.rateDays}::int) OR EXISTS (SELECT 1 FROM "booking_ratings" x WHERE x."booking_id" = b."id"))
    ON CONFLICT ("booking_id") DO UPDATE SET "stars" = EXCLUDED."stars", "comment" = EXCLUDED."comment", "updated_at" = now()
      WHERE r."created_at" > now() - make_interval(days => ${L.changeDays}::int)`;
  return saved > 0;
}

/* ------------------------------- telling the hosts ------------------------------- */

/** Emails one cleanup run starts. */
const PER_RUN = 20;

/**
 * Tells a visit's hosts of a low rating, once (`told_at`), never with the comment: that stays behind the sign-in. Not a host
 * who turned these off (Your account › Emails). Claimed
 * before it is sent, so the request and the cleanup never both tell. `bookingId`: just now; without it, the ones that did
 * not go out before.
 */
export async function tellLowRatings(db: PrismaClient, bookingId?: number): Promise<void> {
  const which = bookingId
    ? Prisma.sql`"booking_id" = ${bookingId}`
    : Prisma.sql`"created_at" > now() - interval '10 days' AND "updated_at" < now() - interval '5 minutes'`;
  const claimed = await db.$queryRaw<{booking_id: number; stars: number}[]>`
    UPDATE "booking_ratings" SET "told_at" = now()
    WHERE "booking_id" IN (SELECT "booking_id" FROM "booking_ratings" WHERE ${which} AND "stars" <= ${L.low} AND "told_at" IS NULL LIMIT ${PER_RUN})
      AND "told_at" IS NULL
    RETURNING "booking_id", "stars"`;
  if (!claimed.length) return;
  const bookings = await db.booking.findMany({
    where: {id: {in: claimed.map(r => r.booking_id)}, status: 'CONFIRMED', erasedAt: null},
    select: {id: true, startsAt: true, hostId: true, appointment: {select: {title: true, timezone: true, hostId: true}}, hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, take: 20}},
    take: claimed.length,
  });
  const hostIdsOf = (b: (typeof bookings)[number]) => [...new Set([b.hostId ?? b.appointment.hostId, ...b.hosts.map(h => h.hostId)])].filter((id): id is number => typeof id === 'number' && id > 0);
  const ids = [...new Set(bookings.flatMap(hostIdsOf))];
  const [wants, users, settings] = await Promise.all([
    wantsNotice(db, ids),
    ids.length ? db.user.findMany({where: {id: {in: ids}, status: 'active'}, select: {id: true, email: true}, take: ids.length}) : [],
    db.platformSetting.findUnique({where: {id: 1}, select: {ownerEmail: true, contactEmail: true}}),
  ]);
  const address = new Map((await withOwnerAddress(db, users)).map(u => [u.id, u.email]));
  const stars = new Map(claimed.map(r => [r.booking_id, r.stars]));
  for (const b of bookings) {
    const hosts = hostIdsOf(b).flatMap(id => (address.get(id) ? [{id, to: address.get(id)!}] : []));
    // No host to reach: the business.
    const people = hosts.length ? hosts.filter(h => wants(h.id, 'lowRating')) : [{id: 0, to: settings?.ownerEmail ?? settings?.contactEmail ?? ''}];
    try {
      for (const p of people) {
        await sendNotice({
          to: p.to,
          subject: 'A low rating: {{event}}',
          key: `booking-${b.id}-low-rating-${p.id}`,
          text: 'A client rated {{event}} on {{when}}: {{stars}} of 5.\n\nWhat they said, if anything, is on the booking. Only your team sees it.',
          path: bookingPath(b.id),
          template: {ref: 'low-rating', variables: {event: b.appointment.title, when: formatWhen(b.startsAt, b.appointment.timezone), stars: String(stars.get(b.id))}},
        });
      }
    } catch (error) {
      console.warn(`[ratings] booking ${b.id}: ${(error as Error).message}`);
      // It can go later (busy, today's limit): the next cleanup tries again. Each email's key sends it once.
      if (!(error instanceof DontRetry)) await db.$executeRaw`UPDATE "booking_ratings" SET "told_at" = NULL WHERE "booking_id" = ${b.id}`;
    }
  }
}

/* ------------------------------- averages ------------------------------- */

const publicKey = (appointmentId: number) => `appointment:${appointmentId}:rating:v1`;
export const clearPublicRating = (appointmentId: number) => cache.del(publicKey(appointmentId));

/**
 * A service's average for its booking page: null until `publicFrom` different clients rated it (one who comes back and rates
 * again is one client; an erased one is nobody any more). Visits that still count, and never a comment.
 */
export async function publicRating(db: Pick<PrismaClient, '$queryRaw'>, appointmentId: number): Promise<PublicRating | null> {
  const {rating} = await cache.getOrSet(publicKey(appointmentId), 3600, async () => {
    const [row] = await db.$queryRaw<{average: number | null; count: number; clients: number}[]>`
      SELECT round(avg(r."stars"), 1)::float8 AS "average", count(*)::int AS "count",
        count(DISTINCT COALESCE(b."email", lower(u."email"), b."user_id"::text))::int AS "clients"
      FROM "booking_ratings" r JOIN "bookings" b ON b."id" = r."booking_id" AND b."status" = 'CONFIRMED' LEFT JOIN "users" u ON u."id" = b."user_id"
      WHERE r."appointment_id" = ${appointmentId}`;
    return {rating: row && row.average !== null && row.clients >= L.publicFrom ? {average: row.average, count: row.count} : null};
  });
  return rating;
}

/** Rows of each table of the report, and how many clients' words. */
const ROWS = 50;
const SAID = 5;

/**
 * Analytics, "Ratings": of the visits that took place `from`..`to` (analytics zone). ONE statement. A visit with several
 * hosts counts for each; with `_own` the viewer's own visits and their teams', and only themselves and their teams' people among the hosts. What clients
 * wrote is what the booking itself shows the same viewer.
 */
export async function readRatings(
  db: Pick<PrismaClient, '$queryRaw'>,
  q: {from: string; to: string; appointmentId: number | null; hostId: number | null; scope: AnalyticsScope}
): Promise<RatingReport> {
  const appointment = q.appointmentId === null ? Prisma.empty : Prisma.sql`AND b."appointment_id" = ${q.appointmentId}`;
  const host =
    q.hostId === null
      ? Prisma.empty
      : Prisma.sql`AND (b."host_id" = ${q.hostId} OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ${q.hostId}))`;
  const scope = q.scope.all ? Prisma.empty : Prisma.sql`AND ${hostOfSql(q.scope.me)}`;
  const only = q.scope.all ? Prisma.empty : Prisma.sql`WHERE h."host_id" = ANY(${peopleOf(q.scope.me)}::int[])`;
  const rows = await db.$queryRaw<{kind: 'all' | 'service' | 'host'; id: number | null; name: string | null; average: number | null; count: number; low: number; said: RatingSaid[] | null}[]>`
    WITH r AS (
      SELECT b."id", b."starts_at", COALESCE(NULLIF(concat_ws(' ', NULLIF(b."first_name", ''), NULLIF(b."last_name", '')), ''), c."name") AS "client", s."comment", b."appointment_id", COALESCE(b."host_id", a."host_id") AS "host_id", a."title", s."stars"
      FROM "bookings" b JOIN "booking_ratings" s ON s."booking_id" = b."id" JOIN "appointments" a ON a."id" = b."appointment_id" LEFT JOIN "users" c ON c."id" = b."user_id"
      WHERE b."starts_at" >= ((${q.from}::date)::timestamp AT TIME ZONE ${STATS_TIMEZONE}) AND b."starts_at" < ((${q.to}::date + 1)::timestamp AT TIME ZONE ${STATS_TIMEZONE})
        AND b."status" = 'CONFIRMED' ${appointment} ${host} ${scope}
    ),
    h AS (
      SELECT "id", "host_id", "stars" FROM r WHERE "host_id" IS NOT NULL
      UNION
      SELECT r."id", bh."host_id", r."stars" FROM r JOIN "booking_hosts" bh ON bh."booking_id" = r."id" AND bh."host_id" > 0
    )
    SELECT 'all' AS "kind", NULL::int AS "id", NULL::text AS "name", avg("stars")::float8 AS "average", count(*)::int AS "count", (count(*) FILTER (WHERE "stars" <= ${L.low}))::int AS "low",
      (SELECT json_agg(json_build_object('id', w."id", 'stars', w."stars", 'comment', w."comment", 'startsAt', to_char(w."starts_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'service', w."title", 'client', w."client") ORDER BY w."starts_at" DESC, w."id" DESC)
        FROM (SELECT * FROM r WHERE r."comment" <> '' ORDER BY r."starts_at" DESC, r."id" DESC LIMIT ${SAID}) w) AS "said" FROM r
    UNION ALL
    (SELECT 'service', "appointment_id", max("title"), avg("stars")::float8, count(*)::int, 0, NULL::json FROM r GROUP BY "appointment_id" ORDER BY 5 DESC, 2 LIMIT ${ROWS})
    UNION ALL
    (SELECT 'host', h."host_id", max(u."name"), avg(h."stars")::float8, count(*)::int, 0, NULL::json FROM h LEFT JOIN "users" u ON u."id" = h."host_id" ${only} GROUP BY h."host_id" ORDER BY 5 DESC, 2 LIMIT ${ROWS})`;
  const all = rows.find(r => r.kind === 'all');
  const list = (kind: 'service' | 'host') => rows.filter(r => r.kind === kind).map(r => ({id: r.id!, name: r.name, average: r.average!, count: r.count}));
  return {from: q.from, to: q.to, average: all?.average ?? null, count: all?.count ?? 0, low: all?.low ?? 0, services: list('service'), hosts: list('host'), said: all?.said ?? []};
}
