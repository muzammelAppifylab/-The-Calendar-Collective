import {Prisma} from '../generated/prisma/client';
import {JobRejected, runsJobsLocally, sendJob} from '../platform/background';
import {sha256Hex} from '../platform/auth/encoding';
import type {PrismaClient} from '../platform/db';
import {baseUrl, bookingPath, type Loaded, locationOf, siteLink, wordsOf} from './booking-notices';
import {enqueueEffects, scheduleNextRun} from './effects';
import {cancelDeleted} from './calendar-cancel';
import {readLink} from './calendar-links';
import {readIcs} from './ics-read';
import {isTimeZone} from './slots';
import {type BusyEvent, calendarKey, CALENDAR_TIMEOUT_MS, type CalendarProblem, deleteEvent, listEvents, LIVE_TIMEOUT_MS, passing, problemOf, putEvent} from './google-calendar';
import {calendarLocation} from './locations';

/**
 * A host's calendars and their bookings, both ways (docs/EVERYDAY-BOOKING-CASES.md, job 16). A host has up to five
 * (`connected_calendars`): Google ones, shared with the owner's own address, and links (`.ics`) that are only read.
 *
 *   IN   what makes them busy in a calendar that `blocks` becomes `busy_blocks` of kind 2, which every slot read, booking,
 *        move and hand-over already refuses to overlap (but for the services that calendar skips, `calendar_skips`). Read
 *        by the `calendar-sync` job (asked for by `booking-cleanup`, every 15 minutes), and once more while a booking is
 *        being made (`freshenBusy`), so a meeting added a minute ago still counts: Google for the exact time, a link when
 *        it wasn't read for a while.
 *   OUT  each of their bookings is an event in the ONE calendar that `adds_bookings`, made, moved and taken out by the
 *        outbox (`calendarStep`, from `effects.ts`), kept in `booking_syncs` (`google_event`, `calendar_id`: where it is).
 *        Never counted as busy when it is read back.
 *   BACK where the host turned it on (`cancel_on_delete`), deleting that event in Google cancels the booking
 *        (src/server/calendar-cancel.ts).
 *
 * A calendar not answering never stops a booking: the times read last still count. One that can't be read any more
 * (no longer shared, the owner's key gone) keeps them too, and its host is told (`connected_calendars.problem`: the
 * dashboard's checklist and the Availability screen).
 */

/** `busy_blocks.kind` of what is in a host's Google calendar. */
export const CALENDAR_BUSY = 2;
export const GOOGLE_EVENT = 'google_event';
export const CALENDAR_LIST = 'calendar-sync';
/** How far ahead the job reads. A booking further ahead is still checked while it is made. */
export const CALENDAR_DAYS = 90;
/** A link is read whole each time, so as far ahead as anybody can book. */
const LINK_DAYS = 367;
/** A calendar is read again this long after its last read. */
const SYNC_EVERY_MS = 10 * 60_000;
/** Not read for this long (the owner's key was away): bookings may have changed without their events. */
const MISSED_AFTER_MS = 60 * 60_000;
const SYNC_BATCH = 20;
const SYNC_CONCURRENCY = 4;
/** A run has 60 s; one read in flight may take a few pages. */
const SYNC_BUDGET_MS = 25_000;
const SYNC_MAX_CONTINUATIONS = 3;
/** Calendars asked at once while a booking is made: five a host, and most pools are small. */
const LIVE_CALENDARS_MAX = 40;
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

/**
 * The events that aren't our own bookings' (those already hold their time here, and a group session has seats left). In a
 * link's file an event of ours is there as Google names it (`<id>@google.com`), or as our own calendar files do
 * (`booking-<id>@<this site>`, src/domain/ics.ts) for a booking this host has.
 */
async function notOurs<T extends {id: string}>(db: Db, events: T[], hostId = 0): Promise<T[]> {
  if (!events.length) return events;
  const bare = (id: string) => id.replace(/@google\.com$/, '');
  const site = `@${new URL(baseUrl()).host}`;
  const bookingOf = (id: string) => (id.endsWith(site) ? Number(/^booking-(\d{1,9})$/.exec(id.slice(0, -site.length))?.[1] ?? 0) : 0);
  const ids = [...new Set(events.map(e => bare(e.id)))];
  const bookings = [...new Set(events.map(e => bookingOf(e.id)))].filter(id => id > 0);
  const rows = await db.$queryRaw<{id: string}[]>`
    SELECT DISTINCT "external_id" AS "id" FROM "booking_syncs" WHERE "target" = 'google_event' AND "external_id" = ANY(${ids}::text[])
    UNION ALL
    SELECT 'booking-' || "booking_id" FROM "booking_hosts" WHERE "host_id" = ${hostId} AND "booking_id" = ANY(${bookings}::int[])`;
  const ours = new Set(rows.map(r => r.id));
  return events.filter(e => !ours.has(bare(e.id)) && !ours.has(`booking-${bookingOf(e.id)}`));
}

const isoList = (spans: Span[], key: keyof Span) => spans.map(s => new Date(s[key]).toISOString());

/** A calendar as it is read (`calendarColumns`). */
export interface CalendarRow {
  id: number;
  host_id: number;
  kind: 'GOOGLE' | 'LINK';
  calendar_id: string | null;
  link: string | null;
  blocks: boolean;
}
const calendarColumns = Prisma.sql`c."id", c."host_id", c."kind", c."calendar_id", c."link", c."blocks"`;

export const calendarRow = async (db: Db, id: number): Promise<CalendarRow | null> =>
  (await db.$queryRaw<CalendarRow[]>`SELECT ${calendarColumns} FROM "connected_calendars" c WHERE c."id" = ${id}`)[0] ?? null;

/** Where a file's whole days and times without a zone are read: the zone of the host's own hours. */
async function zoneOfHost(db: Db, hostId: number): Promise<string> {
  const [row] = await db.$queryRaw<{timezone: string}[]>`
    SELECT "timezone" FROM "availability_schedules" WHERE "owner_id" = ${hostId} ORDER BY "is_default" DESC, "id" LIMIT 1`;
  return isTimeZone(row?.timezone) ? row.timezone : 'UTC';
}

/* ---------------------------------- in ---------------------------------- */

/**
 * Makes the kind-2 blocks of ONE calendar match what was read, in ONE statement (what is there stays, what is gone
 * goes). Only while the host still has it: a sync that was reading while they disconnected writes nothing. A block that
 * says no calendar is from the version before there were several, and goes.
 */
async function keepBlocks(db: Db, cal: CalendarRow, spans: Span[], more: {canWrite: boolean; unread: number}): Promise<void> {
  await db.$executeRaw`
    WITH cal AS (
      UPDATE "connected_calendars" SET "checked_at" = now(), "synced_at" = now(), "problem" = NULL, "can_write" = ${more.canWrite}, "unread" = ${more.unread}
      WHERE "id" = ${cal.id} RETURNING "id", "host_id", "blocks"
    ),
    want AS (
      SELECT s::timestamptz(3) AS "s", e::timestamptz(3) AS "e"
      FROM unnest(${isoList(spans, 'from')}::text[], ${isoList(spans, 'to')}::text[]) AS w(s, e), cal WHERE cal."blocks"
    ),
    gone AS (
      DELETE FROM "busy_blocks" b USING cal
      WHERE b."host_id" = cal."host_id" AND b."kind" = ${CALENDAR_BUSY} AND (b."calendar_ref" IS NULL OR (b."calendar_ref" = cal."id"
        AND NOT EXISTS (SELECT 1 FROM want w WHERE w."s" = b."starts_at" AND w."e" = b."ends_at")))
    )
    INSERT INTO "busy_blocks" ("host_id", "kind", "calendar_ref", "starts_at", "ends_at", "updated_at")
    SELECT cal."host_id", ${CALENDAR_BUSY}, cal."id", w."s", w."e", now() FROM cal CROSS JOIN want w
    WHERE w."e" > w."s" AND NOT EXISTS (
      SELECT 1 FROM "busy_blocks" b
      WHERE b."host_id" = cal."host_id" AND b."kind" = ${CALENDAR_BUSY} AND b."calendar_ref" = cal."id" AND b."starts_at" = w."s" AND b."ends_at" = w."e")`;
}

/** Looked, and it didn't work: what is wrong is kept, a passing trouble (null) changes nothing; it is tried again. */
const noted = (db: Db, id: number, problem: string | null) =>
  db.$executeRaw`UPDATE "connected_calendars" SET "checked_at" = now(), "problem" = COALESCE(${problem}::varchar, "problem") WHERE "id" = ${id}`;

export type AnyProblem = CalendarProblem | 'link_gone' | 'link_bad' | 'link_big';

/** Reads one calendar and keeps what it says. Answers what is wrong, `'later'` when it is only busy or away, or null. */
export async function syncCalendar(db: PrismaClient, cal: CalendarRow, now = new Date(), timeoutMs = CALENDAR_TIMEOUT_MS): Promise<AnyProblem | 'later' | null> {
  if (cal.kind === 'LINK') return syncLink(db, cal, now, timeoutMs);
  const until = new Date(now.getTime() + CALENDAR_DAYS * 86_400_000);
  const read = await listEvents(cal.calendar_id!, now, until, timeoutMs);
  if (!read.ok) {
    const problem = problemOf(read);
    await noted(db, cal.id, problem);
    return problem ?? 'later';
  }
  const spans = cal.blocks ? mergeBusy(await notOurs(db, read.data.busy)) : [];
  const [was] = await db.$queryRaw<{problem: string | null; can_write: boolean; synced_at: Date | null}[]>`
    SELECT "problem", "can_write", "synced_at" FROM "connected_calendars" WHERE "id" = ${cal.id}`;
  await keepBlocks(db, cal, spans, {canWrite: read.data.canWrite, unread: 0});
  // It couldn't be written for a while (a problem, looked at only, or no key): what changed meanwhile is written now.
  if (was && read.data.canWrite && (was.problem || !was.can_write || (was.synced_at && now.getTime() - was.synced_at.getTime() > MISSED_AFTER_MS))) {
    const ids = [...new Set([...(await upcomingOf(db, cal.host_id)), ...(await behindOf(db, cal.host_id, was.synced_at))])];
    if (ids.length) {
      await enqueueEffects(db, ids);
      await scheduleNextRun(db, null);
    }
  }
  if (read.data.complete) await cancelDeleted(db, cal, read.data.ids, now, until);
  return null;
}

async function syncLink(db: PrismaClient, cal: CalendarRow, now: Date, timeoutMs: number): Promise<AnyProblem | 'later' | null> {
  const got = await readLink(cal.link!, timeoutMs);
  if (!got.ok) {
    await noted(db, cal.id, got.problem);
    return got.problem ?? 'later';
  }
  const read = readIcs(got.text, now, new Date(now.getTime() + LINK_DAYS * 86_400_000), await zoneOfHost(db, cal.host_id));
  if (!read.ok) {
    // Cut off on the way: what was read before still counts, and it is tried again.
    const problem = read.why === 'cut_off' ? null : read.why === 'too_big' ? 'link_big' : 'link_bad';
    await noted(db, cal.id, problem);
    return problem ?? 'later';
  }
  const theirs = await notOurs(db, read.events.map(e => ({...e, id: e.uid})), cal.host_id);
  await keepBlocks(db, cal, cal.blocks ? mergeBusy(theirs) : [], {canWrite: false, unread: read.unread});
  return null;
}

/**
 * Just before a booking takes [lo, hi) of these hosts: what is in their calendars for that time NOW, added to their
 * busy blocks, so the seat check that follows refuses it. Outside every lock and transaction. Costs one small read where
 * nobody connected one. A calendar slow or away: the blocks read last decide. Never throws.
 */
export async function freshenBusy(db: PrismaClient, hostIds: readonly (number | null)[], lo: Date, hi: Date): Promise<void> {
  const ids = [...new Set(hostIds)].filter((id): id is number => typeof id === 'number' && id > 0).slice(0, LIVE_HOSTS_MAX);
  if (!ids.length) return;
  try {
    const ready = calendarKey().state === 'ready';
    // A link is read here only when its last read is old, by whoever stamps it first.
    const cals = await db.$queryRaw<CalendarRow[]>`
      WITH old AS (
        UPDATE "connected_calendars" c SET "checked_at" = now()
        WHERE c."host_id" = ANY(${ids}::int[]) AND c."kind" = 'LINK' AND c."blocks" AND c."problem" IS NULL AND c."checked_at" < ${new Date(Date.now() - SYNC_EVERY_MS)}
        RETURNING ${calendarColumns}
      )
      SELECT * FROM old
      UNION ALL
      SELECT ${calendarColumns} FROM "connected_calendars" c
      WHERE ${ready} AND c."host_id" = ANY(${ids}::int[]) AND c."kind" = 'GOOGLE' AND c."blocks" AND c."problem" IS NULL
      LIMIT ${LIVE_CALENDARS_MAX}`;
    if (!cals.length) return;
    const found = await Promise.all(
      cals.map(async cal => {
        if (cal.kind === 'LINK') {
          await syncLink(db, cal, new Date(), LIVE_TIMEOUT_MS);
          return [];
        }
        const read = await listEvents(cal.calendar_id!, lo, hi, LIVE_TIMEOUT_MS);
        return read.ok ? read.data.busy.map(e => ({...e, cal: cal.id})) : [];
      })
    );
    const theirs = await notOurs(db, found.flat());
    const rows = cals.flatMap(cal => mergeBusy(theirs.filter(e => e.cal === cal.id)).map(span => ({...span, cal: cal.id})));
    if (!rows.length) return;
    await db.$executeRaw`
      INSERT INTO "busy_blocks" ("host_id", "kind", "calendar_ref", "starts_at", "ends_at", "updated_at")
      SELECT c."host_id", ${CALENDAR_BUSY}, c."id", w."s"::timestamptz(3), w."e"::timestamptz(3), now()
      FROM unnest(${rows.map(r => r.cal)}::int[], ${isoList(rows, 'from')}::text[], ${isoList(rows, 'to')}::text[]) AS w("cal", "s", "e")
      JOIN "connected_calendars" c ON c."id" = w."cal" AND c."blocks"
      WHERE NOT EXISTS (
        SELECT 1 FROM "busy_blocks" b
        WHERE b."host_id" = c."host_id" AND b."kind" = ${CALENDAR_BUSY} AND b."calendar_ref" = c."id"
          AND b."starts_at" <= w."s"::timestamptz(3) AND b."ends_at" >= w."e"::timestamptz(3))`;
  } catch (error) {
    console.warn(`[calendar] not checked before a booking: ${(error as Error).message.slice(0, 120)}`);
  }
}

/** Which calendars can be read now: without the owner's key, the links. */
const readable = () => (calendarKey().state === 'missing' ? Prisma.sql`"kind" = 'LINK'` : Prisma.sql`TRUE`);

/** Asks for a run when a calendar is due (from `booking-cleanup`, so no schedule of its own). Never throws. */
export async function askForCalendarSync(db: Db, k = 0): Promise<void> {
  try {
    const [due] = await db.$queryRaw<{due: boolean}[]>`
      SELECT EXISTS (SELECT 1 FROM "connected_calendars" WHERE "checked_at" < ${new Date(Date.now() - SYNC_EVERY_MS)} AND ${readable()}) AS "due"`;
    if (!due?.due) return;
    await sendJob(baseUrl(), CALENDAR_LIST, {k}, runsJobsLocally() ? {label: 'Read calendars'} : {key: `cal-${Math.floor(Date.now() / 60_000)}-${k}`, label: 'Read calendars'});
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
    const batch = await db.$queryRaw<CalendarRow[]>`
      UPDATE "connected_calendars" c SET "checked_at" = now() WHERE c."id" IN (
        SELECT "id" FROM "connected_calendars" WHERE "checked_at" < ${new Date(now() - SYNC_EVERY_MS)} AND ${readable()}
        ORDER BY "checked_at" LIMIT ${SYNC_BATCH} FOR UPDATE SKIP LOCKED
      ) RETURNING ${calendarColumns}`;
    more = batch.length === SYNC_BATCH;
    const queue = [...batch];
    const worker = async () => {
      for (let cal = queue.shift(); cal && now() < until; cal = queue.shift()) {
        const problem = await syncCalendar(db, cal, new Date(now()));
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

/** Where a host's event for this booking is, and where it belongs. */
interface EventRow {
  host_id: number;
  /** The calendar that takes their bookings now; with none, the one the event is in already keeps it. */
  to_ref: number | null;
  to_calendar: string | null;
  to_writes: boolean | null;
  to_problem: string | null;
  at_ref: number | null;
  at_calendar: string | null;
  at_problem: string | null;
  external_id: string | null;
  applied_version: number | null;
  status: string | null;
  capacity: number;
}

/**
 * The booking's events, made to match it: one in the calendar each host adds bookings to, none once it is cancelled, its
 * client erased, or it went to somebody else; moved over when the host chose another calendar for bookings. Called by the
 * outbox after the emails: Google being slow holds nobody's confirmation up. Throws to be tried again only for what
 * passes; a calendar that refuses us is marked, never a loop. The client's first name goes in the title or the owner's
 * own text, nothing else about them.
 */
export async function calendarStep(db: PrismaClient, loaded: Loaded): Promise<void> {
  if (calendarKey().state !== 'ready') return;
  const b = loaded.booking;
  const hostIds = b.hosts.map(h => h.hostId);
  const words = wordsOf(loaded, b.appointment.capacity > 1 || !b.firstName ? undefined : `${b.appointment.title} · ${b.firstName}`);
  const rows = await db.$queryRaw<EventRow[]>`
    SELECT h."host_id", COALESCE(t."id", o."id") AS "to_ref", COALESCE(t."calendar_id", o."calendar_id") AS "to_calendar",
      CASE WHEN t."id" IS NULL THEN o."can_write" ELSE t."can_write" END AS "to_writes", CASE WHEN t."id" IS NULL THEN o."problem" ELSE t."problem" END AS "to_problem",
      o."id" AS "at_ref", o."calendar_id" AS "at_calendar", o."problem" AS "at_problem", s."external_id", s."applied_version", s."status", a."capacity"
    FROM (
      SELECT unnest(${hostIds}::int[]) AS "host_id" UNION SELECT "host_id" FROM "booking_syncs" WHERE "booking_id" = ${b.id} AND "target" = 'google_event'
    ) h
    CROSS JOIN (SELECT "capacity" FROM "appointments" WHERE "id" = ${b.appointmentId}) a
    LEFT JOIN "connected_calendars" t ON t."host_id" = h."host_id" AND t."adds_bookings"
    LEFT JOIN "booking_syncs" s ON s."booking_id" = ${b.id} AND s."host_id" = h."host_id" AND s."target" = 'google_event'
    LEFT JOIN "connected_calendars" o ON o."host_id" = h."host_id" AND o."id" = COALESCE(s."calendar_id", t."id") AND s."status" = 'active'
    WHERE t."id" IS NOT NULL OR o."id" IS NOT NULL`;
  let later = false;
  for (const cal of rows) {
    const group = cal.capacity > 1;
    const erased = b.erasedAt !== null;
    // A group's event names nobody.
    if (erased && group) continue;
    if (erased && cal.status === null) {
      // Its client was erased after the row was purged (90 days, `runBookingCleanup`): out of whichever calendar it was put in.
      if (await eraseEverywhere(db, cal.host_id, await eventIdOf(cal.host_id, b, false))) later = true;
      continue;
    }
    const active = cal.status === 'active' && cal.at_ref !== null ? cal.external_id : null;
    const wanted = b.status === 'CONFIRMED' && !erased && hostIds.includes(cal.host_id);
    // Marked a no-show: it took their time, so the event stays.
    if (!wanted && b.status === 'NO_SHOW' && !erased && hostIds.includes(cal.host_id)) continue;
    const eventId = wanted ? await eventIdOf(cal.host_id, b, group) : null;
    // Only what is still to come moves to another calendar; what was stays where it is.
    const to = cal.to_ref !== cal.at_ref && active && b.endsAt.getTime() < Date.now() ? {ref: cal.at_ref, calendar: cal.at_calendar, writes: true, problem: cal.at_problem} : {ref: cal.to_ref, calendar: cal.to_calendar, writes: cal.to_writes === true, problem: cal.to_problem};
    const there = active !== null && active === eventId && cal.at_ref === to.ref;
    if (there && cal.applied_version === b.version) continue;

    if (active && !there) {
      if (cal.at_problem) continue;
      // It goes to a calendar that can't take it now: it stays where it is until that is put right.
      if (eventId && (to.problem || !to.writes) && to.ref !== cal.at_ref) continue;
      // A group's event stays while somebody else is booked at that time.
      const [other] = group
        ? await db.$queryRaw<{used: boolean}[]>`
            SELECT EXISTS (
              SELECT 1 FROM "booking_syncs" s JOIN "bookings" x ON x."id" = s."booking_id"
              WHERE s."target" = 'google_event' AND s."external_id" = ${active} AND s."status" = 'active' AND s."booking_id" <> ${b.id} AND x."status" = 'CONFIRMED'
                AND (s."calendar_id" IS NULL OR s."calendar_id" = ${cal.at_ref})
            ) AS "used"`
        : [];
      const gone = other?.used ? {ok: true as const} : await deleteEvent(cal.at_calendar!, active);
      if (!gone.ok) {
        if (passing(gone)) later = true;
        else await refused(db, cal.at_ref!, gone);
        continue;
      }
      if (!eventId) await record(db, b, cal.host_id, cal.at_ref!, 'cancelled', active, b.version);
    }
    if (!eventId || !to.writes || to.problem) continue;
    // Noted first: a calendar read meanwhile already knows the event as ours. Version 0 until Google has it.
    await record(db, b, cal.host_id, to.ref!, 'active', eventId, 0);
    const where = locationOf(b);
    const put = await putEvent(to.calendar!, eventId, {
      summary: words.title,
      description: `${words.text ? `${words.text}\n\n` : ''}Booked on your booking page. To move or cancel it, open ${siteLink(bookingPath(b.id))}: a change made here in Google Calendar doesn’t reach the client${await cancelsHere(db, to.ref!) ? ', except deleting this event, which cancels the booking' : ''}.`,
      // The client's own number stays here, not in Google.
      location: where.kind === 'PHONE_INVITEE' ? 'Phone call: their number is on the booking' : calendarLocation(where, null),
      start: b.startsAt,
      end: b.endsAt,
    });
    if (put.ok) await record(db, b, cal.host_id, to.ref!, 'active', eventId, b.version);
    else if (passing(put)) later = true;
    else await refused(db, to.ref!, put);
  }
  if (later) throw new Error(`Google Calendar did not take booking ${b.id} yet.`);
}

const record = (db: Db, b: {id: number}, hostId: number, ref: number, status: 'active' | 'cancelled', externalId: string, version: number) => db.$executeRaw`
  INSERT INTO "booking_syncs" ("booking_id", "host_id", "target", "calendar_id", "external_id", "applied_version", "status", "updated_at")
  VALUES (${b.id}, ${hostId}, 'google_event', ${ref}, ${externalId}, ${version}, ${status}, now())
  ON CONFLICT ("booking_id", "host_id", "target") DO UPDATE SET "calendar_id" = EXCLUDED."calendar_id",
    "external_id" = EXCLUDED."external_id", "applied_version" = EXCLUDED."applied_version", "status" = EXCLUDED."status", "updated_at" = now()`;

const cancelsHere = async (db: Db, ref: number) =>
  (await db.$queryRaw<{on: boolean}[]>`SELECT "cancel_on_delete" AS "on" FROM "connected_calendars" WHERE "id" = ${ref}`)[0]?.on === true;

/** The event out of every Google calendar of the host; true = one of them has to be asked again. */
async function eraseEverywhere(db: Db, hostId: number, eventId: string): Promise<boolean> {
  const cals = await db.$queryRaw<{calendar_id: string}[]>`
    SELECT "calendar_id" FROM "connected_calendars" WHERE "host_id" = ${hostId} AND "kind" = 'GOOGLE' AND "can_write" AND "problem" IS NULL ORDER BY "id"`;
  let later = false;
  for (const cal of cals) {
    const gone = await deleteEvent(cal.calendar_id, eventId);
    if (!gone.ok && passing(gone)) later = true;
  }
  return later;
}

/**
 * Google refused a write for good. The owner's key is off: said so. Otherwise we may no longer write in this calendar:
 * its next read finds out whether it can still be read at all.
 */
async function refused(db: Db, ref: number, r: {status: number; code: string}): Promise<void> {
  const problem = problemOf(r);
  if (problem === 'key' || problem === 'api_off') await db.$executeRaw`UPDATE "connected_calendars" SET "problem" = ${problem} WHERE "id" = ${ref}`;
  else await db.$executeRaw`UPDATE "connected_calendars" SET "can_write" = false, "checked_at" = 'epoch' WHERE "id" = ${ref}`;
}

/** The host's bookings still to come, queued so the outbox writes them into the calendar just connected (nobody is emailed again). */
export async function upcomingOf(db: Db, hostId: number, max = BACKFILL_MAX): Promise<number[]> {
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT b."id" FROM "booking_hosts" h JOIN "bookings" b ON b."id" = h."booking_id"
    WHERE h."host_id" = ${hostId} AND h."active" AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(now(), NULL)
      AND b."status" = 'CONFIRMED' AND b."ends_at" > now()
    ORDER BY b."starts_at" LIMIT ${max}`;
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
export async function forgetCalendar(tx: Db, hostId: number, id: number): Promise<boolean> {
  const [row] = await tx.$queryRaw<{gone: boolean}[]>`
    WITH c AS (DELETE FROM "connected_calendars" WHERE "id" = ${id} AND "host_id" = ${hostId} RETURNING "id", "host_id", "adds_bookings"),
    x AS (DELETE FROM "busy_blocks" b USING c WHERE b."host_id" = c."host_id" AND b."kind" = ${CALENDAR_BUSY} AND (b."calendar_ref" = c."id" OR b."calendar_ref" IS NULL)),
    s AS (
      DELETE FROM "booking_syncs" s USING "booking_hosts" h, c
      WHERE h."host_id" = c."host_id" AND s."booking_id" = h."booking_id" AND s."host_id" = h."host_id" AND s."target" = 'google_event'
        AND (s."calendar_id" = c."id" OR (s."calendar_id" IS NULL AND c."adds_bookings"))
    )
    SELECT EXISTS (SELECT 1 FROM c) AS "gone"`;
  return row?.gone === true;
}
