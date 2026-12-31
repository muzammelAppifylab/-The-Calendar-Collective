import {Prisma} from '../generated/prisma/client';
import {CONNECT_LIMITS as L, type ConnectMine, type ConnectPage} from '../lib/instant';
import type {PrismaClient} from '../platform/db';
import {publish} from '../platform/realtime';
import {joinPath, manageLinkToken} from './booking-notices';
import {CAN_HOST} from './host-people';
import {pausedSql} from './paused';
import {refHolds, refId, signedRef} from './signed-ref';
import {textsOf} from '../lib/own-texts';

/**
 * "Connect now" (routes/connect.ts): a client asks to talk to whoever is free. A host says "I'm available now" in the
 * dashboard; it lasts two hours, until they take somebody, or until their dashboard is closed (`seen_at`, renewed by its
 * own question every few seconds). The client waits three minutes at most, on a page that asks too. The first host to answer
 * gets an ordinary booking that starts now, in the site's own room.
 */
export const connectMessage = (id: number) => `connect:${id}`;

/** The channels (docs/agent/realtime.md): one a host, one a request. An event only says "ask again". */
export const hostChannel = (hostId: number) => `private-connect-host.${hostId}`;
export const requestChannel = (id: number) => `private-connect-request.${id}`;
export const CONNECT_EVENT = 'connect.changed';

/** Tells these channels something changed; never fails the request (without a Realtime pack the pages ask by themselves). */
export async function tellChannels(requestUrl: string, channels: string[]): Promise<void> {
  if (!channels.length) return;
  const sent = await publish(requestUrl, {channels, event: CONNECT_EVENT, data: {}}).catch(() => null);
  if (sent && !sent.ok && sent.problem !== 'not_enabled') console.warn(`[connect] realtime: ${sent.problem}`);
}

/** Who is there for this service now. */
export async function hostsThere(db: Pick<PrismaClient, '$queryRaw'>, appointmentId: number): Promise<number[]> {
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT p."host_id" AS id FROM "host_presence" p JOIN "appointments" a ON a."id" = ${appointmentId}
    WHERE p."until" > now() AND ${ANSWERS(Prisma.sql`p."host_id"`)} ORDER BY p."host_id" LIMIT 50`;
  return rows.map(r => r.id);
}

const GONE = Prisma.sql`now() - make_interval(secs => ${L.goneSec}::int)`;
const HOST_GONE = Prisma.sql`now() - make_interval(secs => ${L.hostGoneSec}::int)`;
const WAITED = Prisma.sql`now() - make_interval(secs => ${L.waitSec}::int)`;

/** SQL: person `h` answers for service `a` (its host, or in its round-robin pool), and it takes such requests. */
const ANSWERS = (h: Prisma.Sql) => Prisma.sql`a."connect_now" AND a."status" = 'LIVE' AND (
    (a."assignment" = 'SINGLE' AND a."host_id" = ${h})
    OR (a."assignment" = 'ROUND_ROBIN' AND EXISTS (SELECT 1 FROM "appointment_hosts" ph WHERE ph."appointment_id" = a."id" AND ph."user_id" = ${h} AND ph."active")))`;

/** Somebody is there for the service now: available, their dashboard open, an active account, and not in a meeting. One read. */
export async function anybodyThere(db: Pick<PrismaClient, '$queryRaw'>, appointmentId: number): Promise<boolean> {
  const [row] = await db.$queryRaw<{there: boolean}[]>`
    SELECT EXISTS (
      SELECT 1 FROM "host_presence" p JOIN "users" u ON u."id" = p."host_id" AND u."status" = 'active' AND ${CAN_HOST} JOIN "appointments" a ON a."id" = ${appointmentId}
      WHERE p."until" > now() AND p."seen_at" > ${HOST_GONE} AND ${ANSWERS(Prisma.sql`p."host_id"`)}
        AND NOT EXISTS (
          SELECT 1 FROM "booking_hosts" bh WHERE bh."host_id" = p."host_id" AND bh."active" AND (bh."hold_until" IS NULL OR bh."hold_until" > now())
            AND tstzrange(bh."blocked_from", bh."blocked_to") @> now())
        AND NOT EXISTS (SELECT 1 FROM "busy_blocks" bb WHERE bb."host_id" = p."host_id" AND tstzrange(bb."starts_at", bb."ends_at") @> now())
    ) AS there`;
  return row?.there === true;
}

/** The host's own view, which also says their dashboard is open. A paused service gets no new requests, so it isn't counted; one that waits already can be answered. One statement for the presence, one for the requests. */
export async function connectMine(db: PrismaClient, hostId: number): Promise<ConnectMine> {
  const [state] = await db.$queryRaw<{services: number; until: Date | null}[]>`
    WITH p AS (UPDATE "host_presence" SET "seen_at" = now() WHERE "host_id" = ${hostId} AND "until" > now() RETURNING "until")
    SELECT (SELECT count(*) FROM "appointments" a WHERE ${ANSWERS(Prisma.sql`${hostId}::int`)} AND NOT ${pausedSql(Prisma.sql`a`)})::int AS services, (SELECT "until" FROM p) AS until`;
  const until = state?.until ?? null;
  const rows = until
    ? await db.$queryRaw<{id: number; name: string; title: string; duration_min: number; created_at: Date}[]>`
        SELECT r."id", r."name", a."title", a."duration_min", r."created_at"
        FROM "connect_requests" r JOIN "appointments" a ON a."id" = r."appointment_id"
        WHERE r."status" = 'waiting' AND r."created_at" > ${WAITED} AND r."seen_at" > ${GONE} AND ${ANSWERS(Prisma.sql`${hostId}::int`)}
        ORDER BY r."id" LIMIT 20`
    : [];
  return {
    services: state?.services ?? 0,
    until: until?.toISOString() ?? null,
    requests: rows.map(r => ({id: r.id, name: r.name, title: r.title, durationMin: r.duration_min, since: r.created_at.toISOString()})),
  };
}

/** On for two hours, or off. */
export async function setPresence(db: Pick<PrismaClient, '$executeRaw'>, hostId: number, on: boolean): Promise<void> {
  if (!on) {
    await db.$executeRaw`DELETE FROM "host_presence" WHERE "host_id" = ${hostId}`;
    return;
  }
  await db.$executeRaw`
    INSERT INTO "host_presence" ("host_id", "until", "seen_at") VALUES (${hostId}, now() + make_interval(mins => ${L.hostMin}::int), now())
    ON CONFLICT ("host_id") DO UPDATE SET "until" = EXCLUDED."until", "seen_at" = EXCLUDED."seen_at"`;
}

/**
 * Asks. An address that waits already (a second window, another service) waits once, for the newest: the older one stops, and
 * its page never leads into the newer one's meeting (nobody proved the address is theirs). Null: asked twice in this moment.
 */
export async function askNow(db: PrismaClient, r: {appointmentId: number; name: string; email: string; timezone: string; locale?: string | null}): Promise<number | null> {
  return db.$transaction(async tx => {
    await tx.connectRequest.updateMany({where: {email: r.email, status: 'waiting'}, data: {status: 'left'}});
    const [row] = await tx.$queryRaw<{id: number}[]>`
      INSERT INTO "connect_requests" ("appointment_id", "name", "email", "timezone", "locale") VALUES (${r.appointmentId}, ${r.name}, ${r.email}, ${r.timezone}, ${r.locale ?? null})
      ON CONFLICT ("email") WHERE "status" = 'waiting' DO NOTHING RETURNING "id"`;
    return row?.id ?? null;
  });
}

/** The request a waiting page's link is for. */
export async function requestIdOf(ref: string): Promise<number | null> {
  const id = refId(ref);
  return id && (await refHolds(ref, connectMessage(id))) ? id : null;
}

export async function connectPath(id: number): Promise<string | null> {
  const ref = await signedRef(id, connectMessage(id));
  return ref && `/connect/${ref}/`;
}

/** The waiting page; asking keeps it alive. Null: no such request. */
export async function connectPage(db: PrismaClient, id: number): Promise<ConnectPage | null> {
  await db.$executeRaw`UPDATE "connect_requests" SET "seen_at" = now() WHERE "id" = ${id} AND "status" = 'waiting' AND "created_at" > ${WAITED}`;
  const r = await db.connectRequest.findUnique({where: {id}, select: {status: true, bookingId: true, createdAt: true, locale: true, appointment: {select: {title: true, texts: true, slug: true, recordMeeting: true}}}});
  if (!r) return null;
  const until = new Date(r.createdAt.getTime() + L.waitSec * 1000);
  const page = {title: r.appointment.title, ...textsOf(r.appointment.texts, ['title']), slug: r.appointment.slug, until: until.toISOString(), ...(r.appointment.recordMeeting ? {recorded: true} : {}), ...(r.locale ? {language: r.locale} : {})};
  if (r.status === 'taken' && r.bookingId) {
    const b = await db.booking.findUnique({where: {id: r.bookingId}, select: {id: true, version: true, status: true, manageTokenHash: true}});
    const token = b?.status === 'CONFIRMED' ? await manageLinkToken(db, b) : null;
    // Called off a moment later: nobody is there after all.
    return {...page, state: token ? 'taken' : 'nobody', joinPath: token && joinPath(token)};
  }
  return {...page, state: r.status === 'waiting' && until > new Date() ? 'waiting' : 'nobody', joinPath: null};
}

/** The request, locked, while it can still be answered by this person; null = somebody was first, or the client left. */
export async function lockRequest(tx: Prisma.TransactionClient, id: number, hostId: number): Promise<{slug: string; name: string; email: string; timezone: string; locale: string | null} | null> {
  const [row] = await tx.$queryRaw<{slug: string; name: string; email: string; timezone: string; locale: string | null}[]>`
    SELECT a."slug", r."name", r."email", r."timezone", r."locale" FROM "connect_requests" r JOIN "appointments" a ON a."id" = r."appointment_id"
    WHERE r."id" = ${id} AND r."status" = 'waiting' AND r."created_at" > ${WAITED} AND r."seen_at" > ${GONE} AND ${ANSWERS(Prisma.sql`${hostId}::int`)}
    FOR UPDATE OF r`;
  return row ?? null;
}

/** Requests are not kept: the ones that became a booking are that booking. */
export async function connectCleanup(db: PrismaClient): Promise<void> {
  await db.$executeRaw`DELETE FROM "connect_requests" WHERE "created_at" < now() - interval '1 day'`;
  await db.$executeRaw`DELETE FROM "host_presence" WHERE "until" < now()`;
}
