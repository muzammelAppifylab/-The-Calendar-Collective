import {Prisma} from '../generated/prisma/client';
import {JobRejected, runsJobsLocally, sendJob} from '../platform/background';
import {sha256Hex} from '../platform/auth/encoding';
import type {PrismaClient} from '../platform/db';
import {baseUrl, type Loaded, locationOf, siteLink, wordsOf} from './booking-notices';
import {enqueueEffects, scheduleNextRun} from './effects';
import {type BusyEvent, calendarKey, CALENDAR_TIMEOUT_MS, type CalendarProblem, deleteEvent, listEvents, LIVE_TIMEOUT_MS, passing, problemOf, putEvent} from './google-calendar';
import {calendarLocation} from './locations';

/**
 * A host's Google calendar and their bookings, both ways (docs/EVERYDAY-BOOKING-CASES.md, job 16):
 *
 *   IN   what makes them busy there becomes `busy_blocks` of kind 2, which every slot read, booking, move and
 *        hand-over already refuses to overlap. Read by the `calendar-sync` job (asked for by `booking-cleanup`, every
 *        15 minutes, CALENDAR_DAYS ahead), and once more for the exact time while a booking is being made
 *        (`freshenBusy`), so a meeting added a minute ago still counts.
 *   OUT  each of their bookings is an event in it, made, moved and taken out by the outbox (`calendarStep`, from
 *        `effects.ts`), kept in `booking_syncs` (`google_event`). Never counted as busy when it is read back.
 *
 * Google not answering never stops a booking: the times read last still count. A calendar that can't be read any more
 * (no longer shared, the owner's key gone) keeps them too, and its host is told (`host_calendars.problem`: the
 * dashboard's checklist and the Availability screen).
 */

/** `busy_blocks.kind` of what is in a host's Google calendar. */
export const CALENDAR_BUSY = 2;
export const GOOGLE_EVENT = 'google_event';
export const CALENDAR_LIST = 'calendar-sync';
/** How far ahead the job reads. A booking further ahead is still checked while it is made. */
export const CALENDAR_DAYS = 90;
/** A calendar is read again this long after its last read. */
const SYNC_EVERY_MS = 10 * 60_000;
/** Not read for this long (the owner's key was away): bookings may have changed without their events. */
const MISSED_AFTER_MS = 60 * 60_000;
const SYNC_BATCH = 20;
const SYNC_CONCURRENCY = 4;
/** A run has 60 s; one read in flight may take a few pages. */
const SYNC_BUDGET_MS = 25_000;
const SYNC_MAX_CONTINUATIONS = 3;
/** Hosts asked at once while a booking is made (a pool has at most this many). */
const LIVE_HOSTS_MAX = 20;
/** Bookings still to come that are written into a calendar when it is connected. */
export const BACKFILL_MAX = 200;

type Db = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;
interface Span {
  from: number;
  to: number;
}

/** Busy times joined where they touch or overlap, by start. Pure. */
export function mergeBusy(events: readonly {start: Date; end: Date}[]): Span[] {
  const out: Span[] = [];
  for (const e of [...events].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    const last = out.at(-1);
    if (last && e.start.getTime() <= last.to) last.to = Math.max(last.to, e.end.getTime());
    else out.push({from: e.start.getTime(), to: e.end.getTime()});
  }
  return out;
}

/** The events that aren't our own bookings' (those already hold their time here, and a group session has seats left). */
async function notOurs(db: Db, events: BusyEvent[]): Promise<BusyEvent[]> {
  if (!events.length) return events;
  const rows = await db.$queryRaw<{external_id: string}[]>`
    SELECT DISTINCT "external_id" FROM "booking_syncs"
    WHERE "target" = 'google_event' AND "external_id" = ANY(${[...new Set(events.map(e => e.id))]}::text[])`;
  const ours = new Set(rows.map(r => r.external_id));
  return events.filter(e => !ours.has(e.id));
}

const isoList = (spans: Span[], key: keyof Span) => spans.map(s => new Date(s[key]).toISOString());

export interface HostCalendarRow {
  hostId: number;
  calendarId: string;
}

/* ---------------------------------- in ---------------------------------- */

/**
 * Reads one calendar and makes its host's kind-2 blocks match it, in ONE statement (what is there stays, what is gone
 * goes). Only while the host still has THIS calendar: a sync that was reading while they disconnected writes nothing.
 * Answers what is wrong, `'later'` when Google is only busy, or null.
 */
export async function syncCalendar(db: Db, cal: HostCalendarRow, now = new Date(), timeoutMs = CALENDAR_TIMEOUT_MS): Promise<CalendarProblem | 'later' | null> {
  const read = await listEvents(cal.calendarId, now, new Date(now.getTime() + CALENDAR_DAYS * 86_400_000), timeoutMs);
  const mine = Prisma.sql`"host_id" = ${cal.hostId} AND "calendar_id" = ${cal.calendarId}`;
  if (!read.ok) {
    const problem = problemOf(read);
    // Passing: the same calendar is tried again at the next run.
    await db.$executeRaw`UPDATE "host_calendars" SET "checked_at" = now(), "problem" = COALESCE(${problem}::varchar, "problem") WHERE ${mine}`;
    return problem ?? 'later';
  }
  const spans = mergeBusy(await notOurs(db, read.data.busy));
  const [was] = await db.$queryRaw<{problem: string | null; can_write: boolean; synced_at: Date | null}[]>`
    SELECT "problem", "can_write", "synced_at" FROM "host_calendars" WHERE ${mine}`;
  await db.$executeRaw`
    WITH cal AS (
      UPDATE "host_calendars" SET "checked_at" = now(), "synced_at" = now(), "problem" = NULL, "can_write" = ${read.data.canWrite}
      WHERE ${mine} RETURNING "host_id"
    ),
    want AS (
      SELECT s::timestamptz(3) AS "s", e::timestamptz(3) AS "e"
      FROM unnest(${isoList(spans, 'from')}::text[], ${isoList(spans, 'to')}::text[]) AS w(s, e)
    ),
    gone AS (
      DELETE FROM "busy_blocks" b USING cal
      WHERE b."host_id" = cal."host_id" AND b."kind" = ${CALENDAR_BUSY}
        AND NOT EXISTS (SELECT 1 FROM want w WHERE w."s" = b."starts_at" AND w."e" = b."ends_at")
    )
    INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "updated_at")
    SELECT cal."host_id", ${CALENDAR_BUSY}, w."s", w."e", now() FROM cal CROSS JOIN want w
    WHERE w."e" > w."s" AND NOT EXISTS (
      SELECT 1 FROM "busy_blocks" b
      WHERE b."host_id" = cal."host_id" AND b."kind" = ${CALENDAR_BUSY} AND b."starts_at" = w."s" AND b."ends_at" = w."e")`;
  // It couldn't be written for a while (a problem, looked at only, or no key): what changed meanwhile is written now.
  if (was && read.data.canWrite && (was.problem || !was.can_write || (was.synced_at && now.getTime() - was.synced_at.getTime() > MISSED_AFTER_MS))) {
    const ids = [...new Set([...(await upcomingOf(db, cal.hostId)), ...(await behindOf(db, cal.hostId, was.synced_at))])];
    if (ids.length) {
      await enqueueEffects(db, ids);
      await scheduleNextRun(db, null);
    }
  }
  return null;
}

/**
 * Just before a booking takes [lo, hi) of these hosts: what is in their calendars for that time NOW, added to their
 * busy blocks, so the seat check that follows refuses it. Outside every lock and transaction. Costs nothing where the
 * owner hasn't added a key. Google slow or away: the blocks read last decide. Never throws.
 */
export async function freshenBusy(db: Db, hostIds: readonly (number | null)[], lo: Date, hi: Date): Promise<void> {
  const ids = [...new Set(hostIds)].filter((id): id is number => typeof id === 'number' && id > 0).slice(0, LIVE_HOSTS_MAX);
  if (!ids.length || calendarKey().state !== 'ready') return;
  try {
    const cals = await db.$queryRaw<{host_id: number; calendar_id: string}[]>`
      SELECT "host_id", "calendar_id" FROM "host_calendars" WHERE "host_id" = ANY(${ids}::int[]) AND "problem" IS NULL`;
    const found = await Promise.all(
      cals.map(async cal => {
        const read = await listEvents(cal.calendar_id, lo, hi, LIVE_TIMEOUT_MS);
        return read.ok ? read.data.busy.map(e => ({...e, hostId: cal.host_id})) : [];
      })
    );
    const theirs = (await notOurs(db, found.flat())) as (BusyEvent & {hostId: number})[];
    const rows = cals.flatMap(cal => mergeBusy(theirs.filter(e => e.hostId === cal.host_id)).map(span => ({...span, hostId: cal.host_id})));
    if (!rows.length) return;
    await db.$executeRaw`
      INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "updated_at")
      SELECT w."host", ${CALENDAR_BUSY}, w."s"::timestamptz(3), w."e"::timestamptz(3), now()
      FROM unnest(${rows.map(r => r.hostId)}::int[], ${isoList(rows, 'from')}::text[], ${isoList(rows, 'to')}::text[]) AS w("host", "s", "e")
      WHERE EXISTS (SELECT 1 FROM "host_calendars" c WHERE c."host_id" = w."host")
        AND NOT EXISTS (
          SELECT 1 FROM "busy_blocks" b
          WHERE b."host_id" = w."host" AND b."kind" = ${CALENDAR_BUSY}
            AND b."starts_at" <= w."s"::timestamptz(3) AND b."ends_at" >= w."e"::timestamptz(3))`;
  } catch (error) {
    console.warn(`[calendar] not checked before a booking: ${(error as Error).message.slice(0, 120)}`);
  }
}

/** Asks for a run when a calendar is due (from `booking-cleanup`, so no schedule of its own). Never throws. */
export async function askForCalendarSync(db: Db, k = 0): Promise<void> {
  if (calendarKey().state === 'missing') return;
  try {
    const [due] = await db.$queryRaw<{due: boolean}[]>`
      SELECT EXISTS (SELECT 1 FROM "host_calendars" WHERE "checked_at" < ${new Date(Date.now() - SYNC_EVERY_MS)}) AS "due"`;
    if (!due?.due) return;
    await sendJob(baseUrl(), CALENDAR_LIST, {k}, runsJobsLocally() ? {label: 'Read Google calendars'} : {key: `cal-${Math.floor(Date.now() / 60_000)}-${k}`, label: 'Read Google calendars'});
  } catch (error) {
    if (!(error instanceof JobRejected)) console.warn(`[calendar] sync not asked for: ${(error as Error).message.slice(0, 120)}`);
  }
}

/** The `calendar-sync` job: the calendars read longest ago first, a few at a time, within its budget. */
export async function runCalendarSync(db: PrismaClient, data: unknown, opts: {now?: () => number} = {}): Promise<{read: number; failed: number}> {
  const now = opts.now ?? Date.now;
  const until = now() + SYNC_BUDGET_MS;
  const out = {read: 0, failed: 0};
  let more = true;
  while (more && now() < until) {
    // Taken and stamped in one statement: two runs never read the same calendar.
    const batch = await db.$queryRaw<{host_id: number; calendar_id: string}[]>`
      UPDATE "host_calendars" SET "checked_at" = now() WHERE "host_id" IN (
        SELECT "host_id" FROM "host_calendars" WHERE "checked_at" < ${new Date(now() - SYNC_EVERY_MS)}
        ORDER BY "checked_at" LIMIT ${SYNC_BATCH} FOR UPDATE SKIP LOCKED
      ) RETURNING "host_id", "calendar_id"`;
    more = batch.length === SYNC_BATCH;
    const queue = [...batch];
    const worker = async () => {
      for (let cal = queue.shift(); cal && now() < until; cal = queue.shift()) {
        const problem = await syncCalendar(db, {hostId: cal.host_id, calendarId: cal.calendar_id}, new Date(now()));
        if (problem) out.failed++;
        else out.read++;
      }
    };
    await Promise.all(Array.from({length: SYNC_CONCURRENCY}, worker));
  }
  const k = Number((data as {k?: unknown} | null)?.k ?? 0);
  if (more && !runsJobsLocally() && Number.isSafeInteger(k) && k < SYNC_MAX_CONTINUATIONS) await askForCalendarSync(db, k + 1);
  return out;
}

/* ---------------------------------- out ---------------------------------- */

/**
 * The event's id in Google: ours, the same however often it is written (lower-case hex, which Google takes). One per
 * booking; one per TIME for a group session, so twenty people make one event.
 */
const eventIdOf = async (hostId: number, b: {id: number; appointmentId: number; startsAt: Date}, group: boolean) =>
  (await sha256Hex(`${new URL(baseUrl()).origin}|${hostId}|${group ? `seat-${b.appointmentId}` : `booking-${b.id}`}|${b.startsAt.getTime()}`)).slice(0, 48);

/**
 * The booking's events, made to match it: one in the calendar of each host who connected one we may write in, none once
 * it is cancelled, its client erased, or it went to somebody else. Called by the outbox after the emails: Google being
 * slow holds nobody's confirmation up. Throws to be tried again only for what passes; a calendar that refuses us is
 * marked, never a loop. The client's first name goes in the title or the owner's own text, nothing else about them.
 */
export async function calendarStep(db: PrismaClient, loaded: Loaded): Promise<void> {
  if (calendarKey().state !== 'ready') return;
  const b = loaded.booking;
  const hostIds = b.hosts.map(h => h.hostId);
  const words = wordsOf(loaded, b.appointment.capacity > 1 || !b.firstName ? undefined : `${b.appointment.title} · ${b.firstName}`);
  const rows = await db.$queryRaw<{host_id: number; calendar_id: string; can_write: boolean; problem: string | null; external_id: string | null; applied_version: number | null; status: string | null; capacity: number}[]>`
    SELECT c."host_id", c."calendar_id", c."can_write", c."problem", s."external_id", s."applied_version", s."status", a."capacity"
    FROM "host_calendars" c
    CROSS JOIN (SELECT "capacity" FROM "appointments" WHERE "id" = ${b.appointmentId}) a
    LEFT JOIN "booking_syncs" s ON s."booking_id" = ${b.id} AND s."host_id" = c."host_id" AND s."target" = 'google_event'
    WHERE c."host_id" = ANY(${hostIds}::int[])
      OR c."host_id" IN (SELECT "host_id" FROM "booking_syncs" WHERE "booking_id" = ${b.id} AND "target" = 'google_event')`;
  let later = false;
  for (const cal of rows) {
    if (cal.problem) continue;
    const group = cal.capacity > 1;
    const erased = b.erasedAt !== null;
    // A group's event names nobody.
    if (erased && group) continue;
    // Its client was erased: the event goes, also one whose row was purged since (90 days, `runBookingCleanup`).
    const active = cal.status === 'active' ? cal.external_id : erased && cal.status === null ? await eventIdOf(cal.host_id, b, group) : null;
    const wanted = b.status === 'CONFIRMED' && !erased && hostIds.includes(cal.host_id);
    // Marked a no-show: it took their time, so the event stays.
    if (!wanted && b.status === 'NO_SHOW' && !erased && hostIds.includes(cal.host_id)) continue;
    const eventId = wanted ? await eventIdOf(cal.host_id, b, group) : null;
    if (wanted && active === eventId && cal.applied_version === b.version) continue;

    const record = (status: 'active' | 'cancelled', externalId: string) => db.$executeRaw`
      INSERT INTO "booking_syncs" ("booking_id", "host_id", "target", "external_id", "applied_version", "status", "updated_at")
      VALUES (${b.id}, ${cal.host_id}, 'google_event', ${externalId}, ${b.version}, ${status}, now())
      ON CONFLICT ("booking_id", "host_id", "target") DO UPDATE SET
        "external_id" = EXCLUDED."external_id", "applied_version" = EXCLUDED."applied_version", "status" = EXCLUDED."status", "updated_at" = now()`;

    if (active && active !== eventId) {
      // A group's event stays while somebody else is booked at that time.
      const [other] = group
        ? await db.$queryRaw<{used: boolean}[]>`
            SELECT EXISTS (
              SELECT 1 FROM "booking_syncs" s JOIN "bookings" x ON x."id" = s."booking_id"
              WHERE s."target" = 'google_event' AND s."external_id" = ${active} AND s."status" = 'active' AND s."booking_id" <> ${b.id} AND x."status" = 'CONFIRMED'
            ) AS "used"`
        : [];
      const gone = other?.used ? {ok: true as const} : await deleteEvent(cal.calendar_id, active);
      if (!gone.ok) {
        if (passing(gone)) later = true;
        else await refused(db, cal, gone);
        continue;
      }
      if (!eventId) await record('cancelled', active);
    }
    if (!eventId || !cal.can_write) continue;
    // Noted first: a calendar read meanwhile already knows the event as ours. Version 0 until Google has it.
    await db.$executeRaw`
      INSERT INTO "booking_syncs" ("booking_id", "host_id", "target", "external_id", "applied_version", "status", "updated_at")
      VALUES (${b.id}, ${cal.host_id}, 'google_event', ${eventId}, 0, 'active', now())
      ON CONFLICT ("booking_id", "host_id", "target") DO UPDATE SET "external_id" = EXCLUDED."external_id", "applied_version" = 0, "status" = 'active', "updated_at" = now()`;
    const where = locationOf(b);
    const put = await putEvent(cal.calendar_id, eventId, {
      summary: words.title,
      description: `${words.text ? `${words.text}\n\n` : ''}Booked on your booking page. To move or cancel it, open ${siteLink('/dashboard/bookings')}: a change made here in Google Calendar doesn’t reach the client.`,
      // The client's own number stays here, not in Google.
      location: where.kind === 'PHONE_INVITEE' ? 'Phone call: their number is on the booking' : calendarLocation(where, null),
      start: b.startsAt,
      end: b.endsAt,
    });
    if (put.ok) await record('active', eventId);
    else if (passing(put)) later = true;
    else await refused(db, cal, put);
  }
  if (later) throw new Error(`Google Calendar did not take booking ${b.id} yet.`);
}

/**
 * Google refused a write for good. The owner's key is off: said so. Otherwise we may no longer write in this calendar:
 * its next read finds out whether it can still be read at all.
 */
async function refused(db: Db, cal: {host_id: number; calendar_id: string}, r: {status: number; code: string}): Promise<void> {
  const problem = problemOf(r);
  const mine = Prisma.sql`"host_id" = ${cal.host_id} AND "calendar_id" = ${cal.calendar_id}`;
  if (problem === 'key' || problem === 'api_off') await db.$executeRaw`UPDATE "host_calendars" SET "problem" = ${problem} WHERE ${mine}`;
  else await db.$executeRaw`UPDATE "host_calendars" SET "can_write" = false, "checked_at" = 'epoch' WHERE ${mine}`;
}

/** The host's bookings still to come, queued so the outbox writes them into the calendar just connected (nobody is emailed again). */
export async function upcomingOf(db: Db, hostId: number): Promise<number[]> {
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT b."id" FROM "booking_hosts" h JOIN "bookings" b ON b."id" = h."booking_id"
    WHERE h."host_id" = ${hostId} AND h."active" AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(now(), NULL)
      AND b."status" = 'CONFIRMED' AND b."ends_at" > now()
    ORDER BY b."starts_at" LIMIT ${BACKFILL_MAX}`;
  return rows.map(r => r.id);
}

/**
 * Events of ours in the host's calendar that no longer match their booking (it was cancelled, moved or handed over while
 * the calendar couldn't be written), and the bookings erased since it was last read.
 */
export async function behindOf(db: Db, hostId: number, since: Date | null): Promise<number[]> {
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT s."booking_id" AS "id" FROM "booking_syncs" s JOIN "bookings" b ON b."id" = s."booking_id"
    WHERE s."target" = 'google_event' AND s."host_id" = ${hostId} AND s."status" = 'active'
      AND (b."erased_at" IS NOT NULL OR (s."applied_version" < b."version" AND b."status" <> 'NO_SHOW'))
    UNION
    SELECT b."id" FROM "booking_hosts" h JOIN "bookings" b ON b."id" = h."booking_id"
    WHERE h."host_id" = ${hostId} AND b."erased_at" >= ${since ?? new Date()}::timestamptz
    LIMIT ${BACKFILL_MAX}`;
  return rows.map(r => r.id);
}

/** The calendar is let go: its busy times stop counting, and the events in it are no longer ours to change. */
export async function forgetCalendar(tx: Db, hostId: number): Promise<boolean> {
  const [row] = await tx.$queryRaw<{gone: boolean}[]>`
    WITH c AS (DELETE FROM "host_calendars" WHERE "host_id" = ${hostId} RETURNING "host_id"),
    x AS (DELETE FROM "busy_blocks" WHERE "host_id" = ${hostId} AND "kind" = ${CALENDAR_BUSY}),
    s AS (
      DELETE FROM "booking_syncs" s USING "booking_hosts" h
      WHERE h."host_id" = ${hostId} AND s."booking_id" = h."booking_id" AND s."host_id" = h."host_id" AND s."target" = 'google_event'
    )
    SELECT EXISTS (SELECT 1 FROM c) AS "gone"`;
  return row?.gone === true;
}
