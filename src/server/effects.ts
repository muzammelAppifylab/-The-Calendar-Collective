import {Prisma} from '../generated/prisma/client';
import {SiteKeyMissing} from '../platform/api';
import {DontRetry, JobRejected, runsJobsLocally, sendJob} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {cancelMeeting, createMeeting, MAX_MEETING_MINUTES, type MeetingResult} from '../platform/meetings';
import {drainNotices, NOTICE_BUDGET_MS, type NoticeDrainResult, syncNotices} from './automations';
import {baseUrl, loadForEmail, type Loaded, locationOf, minutesOf, PLATFORM_MEETING, sendBookingNotices} from './booking-notices';
import {calendarStep} from './calendar-sync';
import {isPlatformMeeting} from './locations';
import {tellVoters} from './polls';
import {freshRecording} from './recordings';
import {waitlistStep} from './waitlist';
import {drainTexts, TEXT_BUDGET_MS, TEXT_TIMEOUT_MS, type TextDrainResult} from './texts';
import {drainWebhooks, WEBHOOK_BUDGET_MS, WEBHOOK_TIMEOUT_MS, type WebhookDrainResult, webhookStep} from './webhooks/deliver';

/**
 * The booking outbox (docs/CALENDLY-PARITY-DESIGN.md §4 "External writes", step 1.3). What a booking
 * change does outside the database (its platform meeting, the emails, its automations) never runs in
 * the visitor's request and never depends on a job being accepted:
 *
 *   1. The booking's OWN statement upserts its `booking_fx_queue` row (`enqueueFrom`, a CTE in the book,
 *      reschedule, cancel and no-show statements): the change and its "to do" commit together.
 *   2. After the commit, ONE keyed kick (`kickEffects`): `sendJob('booking-effects', {}, {key: fx-<minute>})`,
 *      so at most one job is added a minute however many bookings arrive (Event `jobs/outbox.ts`). A kick
 *      the platform refuses loses nothing: the row is there.
 *   3. No schedule polls the table (`background-jobs.md` › Never): every run ends by sending ONE job for
 *      the minute the next row is due (`scheduleNextRun`: the outbox's back-off, the next automation email,
 *      the next webhook retry), keyed `fx-<minute>` like the kick, so it collapses with them. The 15-minute
 *      `booking-cleanup` calls it too: the backstop for a kick or a wake the platform refused.
 *   4. A run (`drainEffects`, as IntelForm `notify/queue.ts`) CLAIMS due rows in one statement
 *      (`next_at <= now()`, `FOR UPDATE SKIP LOCKED`) and pushes their `next_at` out by the back-off for
 *      the attempt (2, 5, 15, 60 minutes) in the same statement: two runs at once never take the same
 *      row, and a run that dies leaves its rows to be taken again after that. FX_CONCURRENCY bookings are
 *      worked at once; finished rows are deleted in groups and `bookings.effects_version` set. A row is
 *      let go after FX_MAX_ATTEMPTS (logged). When more are due than a run could take, it sends a keyed
 *      continuation (`fx-<minute>-c<k>`, at most FX_MAX_CONTINUATIONS a minute).
 *
 * Per booking (`runBookingEffects`), from its CURRENT state, each step safe to repeat:
 *   - platform meeting (`meetings.md`): a booking whose chosen location is `PLATFORM_MEETING` (step 2.4;
 *     booked before it: its appointment's first location) gets one meeting per booking version (`externalRef` = `booking-<id>-v<version>`: a retried create answers the
 *     same meeting), kept in `booking_syncs`; a reschedule cancels it and makes the next, a cancel cancels
 *     it. No meetings package / minutes used up / no Site Key: skipped and logged (`status = skipped`),
 *     never a failure loop. The platform not answering: the row is tried again.
 *   - automations (`automations.ts`, step 2.2): its `booking_notices` armed, moved or cancelled to
 *     match its state, in ONE statement (`syncNotices`), before the emails.
 *   - webhooks (`webhooks/deliver.ts`, step 2.6): the event this change is, queued once per subscription
 *     that wants it (`webhook_deliveries`), in ONE statement; nothing when no webhook is set up.
 *   - emails (`booking-notices.ts`): what the booking is owed, each once.
 *   - Google Calendar (`calendar-sync.ts`): its event in the calendar of each host who connected one. Last: Google
 *     being slow holds no email up.
 * After the outbox, the same run sends the automation emails that are due (`drainNotices`) and the texts that go with them (`drainTexts`), then posts
 * the webhook deliveries that are due (`drainWebhooks`), each stage within what is left of the run.
 * A row queued for an older version than the booking's is worked at the booking's version: never lost.
 */

export const EFFECTS_LIST = 'booking-effects';

/** Rows claimed per statement. */
export const FX_BATCH = 25;
/** Bookings worked at once: a Worker keeps ~6 outside connections open; a booking makes 1–4 calls in a row. */
export const FX_CONCURRENCY = 4;
/** Claims per row before it is let go (the first try and seven retries). */
export const FX_MAX_ATTEMPTS = 8;
/** Bookings started per run: ≤ 4 outside calls each (and 1–3 per host with a Google calendar) keeps a run well inside the Worker's subrequest limit. */
export const FX_MAX_PER_RUN = 100;
/**
 * Stop starting bookings after this long. A run has 60 s: the outbox, then the due automation emails
 * (`NOTICE_BUDGET_MS`, 15 s), then the webhooks (`WEBHOOK_BUDGET_MS`, 10 s); one call in flight may take a
 * platform timeout (10 s). Each later stage gets at most what is left before `FX_RUN_DEADLINE_MS`.
 */
export const FX_BUDGET_MS = 25_000;
/** Every stage of a run is started before this (a run has 60 s; the last call in flight finishes after it). */
export const FX_RUN_DEADLINE_MS = 50_000;
/** The longest one call in flight can take: a platform call's timeout. */
const PLATFORM_CALL_MS = 10_000;
/** Extra runs a minute while rows are still due (keyed, so never more than this many, however many run at once). */
export const FX_MAX_CONTINUATIONS = 3;

/* ------------------------------- enqueue ------------------------------- */

/**
 * SQL for a CTE in the booking's own statement: queue the bookings in `source` (rows with "id" and
 * "version"). A row already queued takes the newer version and starts its attempts over; it is due now,
 * unless a run is working on it this minute (that run re-arms it when it finishes, so the two never work
 * the same booking at once).
 */
export function enqueueFrom(source: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO "booking_fx_queue" AS q ("booking_id", "version")
    SELECT s."id", s."version" FROM ${source} s
    ON CONFLICT ("booking_id") DO UPDATE SET
      "version" = GREATEST(q."version", EXCLUDED."version"),
      "attempts" = 0,
      "next_at" = CASE WHEN q."claimed_at" > now() - interval '90 seconds' THEN q."next_at" ELSE now() END`;
}

/** Queue these bookings at their current version (a payment confirmed, the cleanup's catch-up): ONE statement. */
export async function enqueueEffects(db: Pick<PrismaClient, '$executeRaw'>, bookingIds: number[]): Promise<void> {
  if (!bookingIds.length) return;
  await db.$executeRaw`${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM "bookings" WHERE "id" = ANY(${bookingIds}::int[]))`)}`;
}

/* -------------------------------- kick -------------------------------- */

/** Tests swap `send` to see a refused kick (the platform's `sendJob` otherwise), and `local` to act as the live site. */
export const kickDeps = {send: sendJob, local: runsJobsLocally};

const minuteNow = () => Math.floor(Date.now() / 60_000);
let lastKickMinute = -1;
let lastChainMinute = -1;

/**
 * Asks for a drain now, AFTER the statement that queued the booking committed. Live: one job a minute,
 * keyed `fx-<minute>` so every Worker shares it; a second kick in the same minute asks for one at the
 * start of the next minute instead. Locally (the Preview, a developer's machine, tests) the drain runs
 * right here, now. Never throws: a refused kick is fine, the schedule drains the row within a minute.
 */
export async function kickEffects(requestUrl: string | URL | null): Promise<void> {
  const url = requestUrl ?? baseUrl();
  const local = kickDeps.local();
  const minute = minuteNow();
  if (!local && lastKickMinute === minute) return chainEffects(url);
  lastKickMinute = minute;
  try {
    const sent = await kickDeps.send(url, EFFECTS_LIST, {}, local ? {label: 'Booking emails and meetings'} : {key: `fx-${minute}`, label: 'Booking emails and meetings'});
    // This minute's run already happened: ask for the next one.
    if (sent.deduplicated) await chainEffects(url);
  } catch (error) {
    if (!(error instanceof JobRejected && error.code === 'E_JOBS_RATE_LIMITED')) lastKickMinute = -1;
    console.info(`[bookings] effects run not requested now (${error instanceof Error ? error.message.slice(0, 120) : 'failed'}); the cleanup asks again.`);
  }
}

/** A run at the start of the next minute (live only; at most once a minute per Worker). Never throws. */
async function chainEffects(url: string | URL): Promise<void> {
  if (kickDeps.local()) return;
  const minute = minuteNow() + 1;
  if (lastChainMinute === minute) return;
  lastChainMinute = minute;
  try {
    await kickDeps.send(url, EFFECTS_LIST, {}, {at: new Date(minute * 60_000), key: `fx-${minute}`, label: 'Booking emails and meetings'});
  } catch (error) {
    console.info(`[bookings] next effects run not requested (${error instanceof Error ? error.message.slice(0, 120) : 'failed'}); the cleanup asks again.`);
  }
}

/* -------------------------------- wake -------------------------------- */

/** When the next outbox row, automation email, text or webhook delivery is due (null: nothing waits). Four index reads. */
export async function nextDueAt(db: Pick<PrismaClient, '$queryRaw'>): Promise<Date | null> {
  const [row] = await db.$queryRaw<{at: Date | null}[]>`
    SELECT LEAST(
      (SELECT min("next_at") FROM "booking_fx_queue"),
      (SELECT min("due_at") FROM "booking_notices" WHERE "status" = 'pending'),
      (SELECT min("next_at") FROM "booking_texts" WHERE "status" = 'pending'),
      (SELECT min("next_at") FROM "webhook_deliveries" WHERE "status" = 'pending')
    ) AS "at"`;
  return row?.at ?? null;
}

let lastWakeMinute = -1;

/**
 * Sends the run for the minute the next row is due (never earlier than the next minute), keyed `fx-<minute>`:
 * the kicks and every Worker share it, so a minute gets one run however many ask. Live only (locally the
 * kick drains at once and nothing waits on the clock). Never throws. Returns the minute asked for.
 */
export async function scheduleNextRun(db: Pick<PrismaClient, '$queryRaw'>, requestUrl: string | URL | null, opts: {now?: () => number} = {}): Promise<Date | null> {
  if (kickDeps.local()) return null;
  const now = (opts.now ?? Date.now)();
  try {
    const at = await nextDueAt(db);
    if (!at) return null;
    const minute = Math.max(Math.ceil(at.getTime() / 60_000), Math.floor(now / 60_000) + 1);
    const when = new Date(minute * 60_000);
    if (minute === lastWakeMinute) return when;
    await kickDeps.send(requestUrl ?? baseUrl(), EFFECTS_LIST, {}, {at: when, key: `fx-${minute}`, label: 'Booking emails and meetings'});
    lastWakeMinute = minute;
    return when;
  } catch (error) {
    console.info(`[bookings] next effects run not requested (${error instanceof Error ? error.message.slice(0, 120) : 'failed'}); the cleanup asks again.`);
    return null;
  }
}

/* -------------------------------- drain -------------------------------- */

export interface DrainResult {
  /** Bookings whose effects finished (rows deleted, or re-armed for a newer version). */
  done: number;
  /** Bookings that failed this run (kept for a retry, or let go after the last attempt). */
  failed: number;
  /** Rows that could be taken now are still waiting: this run ran out of time or its quota. */
  more: boolean;
}

/** One booking's work: the version it finished, or null when the booking is gone. Throws to be tried again. */
export type EffectsWork = (bookingId: number) => Promise<number | null>;

export interface DrainOptions {
  budgetMs?: number;
  now?: () => number;
  /** Tests: the per-booking work (default: `runBookingEffects`). */
  work?: EffectsWork;
  batch?: number;
  concurrency?: number;
  maxPerRun?: number;
}

type QueueDb = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;
interface Claimed {
  booking_id: number;
  attempts: number;
}

/**
 * Takes up to `limit` due rows, the longest due first, in ONE statement, and sets when each may be taken
 * again (its back-off: a failure needs no other write; a run that dies frees it then).
 */
async function claim(db: QueueDb, limit: number): Promise<Claimed[]> {
  const rows = await db.$queryRaw<Claimed[]>`
    UPDATE "booking_fx_queue" q SET "claimed_at" = now(), "attempts" = q."attempts" + 1,
      "next_at" = now() + make_interval(mins => CASE
        WHEN q."attempts" + 1 <= 1 THEN 2 WHEN q."attempts" + 1 = 2 THEN 5 WHEN q."attempts" + 1 = 3 THEN 15 ELSE 60 END)
    WHERE q."booking_id" IN (
      SELECT "booking_id" FROM "booking_fx_queue"
      WHERE "next_at" <= now()
      ORDER BY "next_at"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING q."booking_id", q."attempts"`;
  return rows.map(r => ({booking_id: Number(r.booking_id), attempts: Number(r.attempts)}));
}

/** A version that no booking reaches: "delete the row whatever it holds" (the booking is gone). */
const GONE = 2147483647;

/**
 * Finishes rows in ONE statement: deletes each row whose queued version the run covered, records the
 * version on the booking (`effects_version`), and makes a row that a newer change re-queued meanwhile
 * due now. Answers how many were re-armed.
 */
async function finish(db: QueueDb, done: Array<{id: number; version: number}>): Promise<number> {
  if (!done.length) return 0;
  const ids = done.map(d => d.id);
  const versions = done.map(d => d.version);
  const rows = await db.$queryRaw<{booking_id: number}[]>`
    WITH u AS (SELECT * FROM unnest(${ids}::int[], ${versions}::int[]) AS u("id", "v")),
    d AS (DELETE FROM "booking_fx_queue" q USING u WHERE q."booking_id" = u."id" AND q."version" <= u."v" RETURNING q."booking_id"),
    e AS (
      UPDATE "bookings" b SET "effects_version" = u."v" FROM u
      WHERE b."id" = u."id" AND u."v" < ${GONE} AND b."effects_version" < u."v"
      RETURNING b."id"
    )
    UPDATE "booking_fx_queue" q SET "next_at" = now(), "claimed_at" = NULL, "attempts" = 0
    FROM u WHERE q."booking_id" = u."id" AND q."version" > u."v"
    RETURNING q."booking_id"`;
  return rows.length;
}

/** Works through the outbox until it is empty, `budgetMs` is spent or `maxPerRun` started. */
export async function drainEffects(db: PrismaClient, requestUrl: string | URL, opts: DrainOptions = {}): Promise<DrainResult> {
  const now = opts.now ?? Date.now;
  const until = now() + (opts.budgetMs ?? FX_BUDGET_MS);
  const batch = Math.max(1, opts.batch ?? FX_BATCH);
  const concurrency = Math.max(1, opts.concurrency ?? FX_CONCURRENCY);
  const maxPerRun = Math.max(1, opts.maxPerRun ?? FX_MAX_PER_RUN);
  const work: EffectsWork = opts.work ?? (bookingId => runBookingEffects(db, requestUrl, bookingId));

  const out: DrainResult = {done: 0, failed: 0, more: false};
  const buffer: Claimed[] = [];
  const finished: Array<{id: number; version: number}> = [];
  const dropped: number[] = [];
  const unstarted: number[] = [];
  let claimedRows = 0;
  let retrying = 0;
  let rearmed = 0;
  let exhausted = false;
  let fatal: unknown = null;
  let claiming: Promise<void> | null = null;
  let flushing: Promise<void> = Promise.resolve();

  const outOfRoom = () => now() >= until || claimedRows >= maxPerRun;

  /** One claim at a time; workers that find the buffer empty wait on the same one. */
  const refill = () =>
    (claiming ??= (async () => {
      try {
        const take = Math.min(batch, maxPerRun - claimedRows);
        if (take <= 0) return;
        const rows = await claim(db, take);
        claimedRows += rows.length;
        if (rows.length < take) exhausted = true;
        buffer.push(...rows);
      } catch (error) {
        fatal ??= error;
        exhausted = true;
      } finally {
        claiming = null;
      }
    })());

  /** Finishes rows in groups (one statement each), off the workers' path. */
  const flush = (all = false) => {
    if (!finished.length || (!all && finished.length < batch)) return flushing;
    const group = finished.splice(0);
    // One failed write must not skip the groups after it.
    flushing = flushing
      .catch(() => {})
      .then(async () => {
        rearmed += await finish(db, group);
      });
    return flushing;
  };

  const worker = async () => {
    for (;;) {
      if (!buffer.length) {
        if (exhausted || fatal || outOfRoom()) return;
        await refill();
        continue;
      }
      const row = buffer.shift()!;
      // Claimed past its last attempt (a run died during it): let go without working it.
      if (row.attempts > FX_MAX_ATTEMPTS) {
        dropped.push(row.booking_id);
        continue;
      }
      if (now() >= until) {
        unstarted.push(row.booking_id);
        continue;
      }
      try {
        const version = await work(row.booking_id);
        finished.push({id: row.booking_id, version: version ?? GONE});
        out.done++;
      } catch (error) {
        out.failed++;
        if (error instanceof DontRetry || row.attempts >= FX_MAX_ATTEMPTS) dropped.push(row.booking_id);
        else retrying++; // its next_at is already after its back-off
        console.warn(`[bookings] effects for booking ${row.booking_id} failed (try ${row.attempts}): ${(error as Error)?.message ?? 'error'}`.slice(0, 300));
      }
      void flush().catch(error => void (fatal ??= error));
    }
  };
  await Promise.all(Array.from({length: concurrency}, worker));

  const flushed = await flush(true).then(
    () => null,
    (error: unknown) => error
  );
  // Rows this run had no time for go back untouched (their attempt not counted).
  if (unstarted.length) {
    await db.$executeRaw`
      UPDATE "booking_fx_queue" SET "claimed_at" = NULL, "attempts" = GREATEST("attempts" - 1, 0), "next_at" = now()
      WHERE "booking_id" = ANY(${unstarted}::int[])`;
  }
  // Let go: only while no newer change re-queued it (that starts its attempts over).
  if (dropped.length) {
    await db.$executeRaw`
      DELETE FROM "booking_fx_queue" WHERE "booking_id" = ANY(${dropped}::int[]) AND "attempts" >= ${FX_MAX_ATTEMPTS}`;
    console.error(`[bookings] effects let go for ${dropped.length} booking(s) after ${FX_MAX_ATTEMPTS} attempts`);
  }
  if (retrying) console.warn(`[bookings] effects: ${retrying} booking(s) failed, tried again later`);
  if (flushed) fatal ??= flushed;
  if (fatal) throw fatal;
  out.more = unstarted.length > 0 || rearmed > 0 || (!exhausted && outOfRoom());
  return out;
}

export interface EffectsJobResult extends DrainResult {
  /** The automation emails this run sent (`drainNotices`). */
  notices: NoticeDrainResult;
  /** The text reminders this run sent (`drainTexts`). */
  texts: TextDrainResult;
  /** The webhook deliveries this run posted (`drainWebhooks`). */
  webhooks: WebhookDrainResult;
}

/** What is left for a stage that may end with one call of `tailMs` in flight: at most `own`, never below 0. */
export const stageBudget = (deadline: number, now: number, own: number, tailMs: number) => Math.max(0, Math.min(own, deadline - now - tailMs));

/**
 * The `booking-effects` job (the schedule, a kick or a continuation): drain the outbox, then send the
 * automation emails that are due and their texts, then post the webhook deliveries that are due (each even when an earlier
 * part failed, each within what is left of the run), then, while rows of any are still due, one keyed
 * continuation (`k` + 1 ≤ FX_MAX_CONTINUATIONS a minute).
 */
export async function runEffectsJob(db: PrismaClient, data: unknown, opts: {now?: () => number} = {}): Promise<EffectsJobResult> {
  const raw = Number((data as {k?: unknown} | null)?.k ?? 0);
  const k = Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, FX_MAX_CONTINUATIONS) : 0;
  const url = baseUrl();
  const now = opts.now ?? Date.now;
  const deadline = now() + FX_RUN_DEADLINE_MS;
  let failed: unknown = null;
  const effects = await drainEffects(db, url, {now}).catch((error: unknown) => {
    failed = error;
    return {done: 0, failed: 0, more: true} satisfies DrainResult;
  });
  const notices = await drainNotices(db, {now, budgetMs: stageBudget(deadline, now(), NOTICE_BUDGET_MS, PLATFORM_CALL_MS)}).catch((error: unknown) => {
    failed ??= error;
    return {sent: 0, settled: 0, retrying: 0, more: true} satisfies NoticeDrainResult;
  });
  const texts = await drainTexts(db, {now, budgetMs: stageBudget(deadline, now(), TEXT_BUDGET_MS, TEXT_TIMEOUT_MS)}).catch((error: unknown) => {
    failed ??= error;
    return {sent: 0, settled: 0, retrying: 0, more: true} satisfies TextDrainResult;
  });
  const webhooks = await drainWebhooks(db, {now, budgetMs: stageBudget(deadline, now(), WEBHOOK_BUDGET_MS, WEBHOOK_TIMEOUT_MS)}).catch((error: unknown) => {
    failed ??= error;
    return {delivered: 0, settled: 0, retrying: 0, disabled: 0, more: true} satisfies WebhookDrainResult;
  });
  const result: EffectsJobResult = {...effects, more: effects.more || notices.more || texts.more || webhooks.more, notices, texts, webhooks};
  let continued = false;
  if (!failed && result.more && k < FX_MAX_CONTINUATIONS && !kickDeps.local()) {
    const next = k + 1;
    continued = await kickDeps
      .send(url, EFFECTS_LIST, {k: next}, {key: `fx-${minuteNow()}-c${next}`, label: `Booking emails and meetings, part ${next + 1}`})
      .then(() => true)
      .catch(error => {
        console.info(`[bookings] effects continuation not sent (${(error as Error).message.slice(0, 120)}); the next run takes them.`);
        return false;
      });
  }
  // The next run, at the minute the next row is due (a failed run too: its rows wait out their back-off).
  if (!continued) await scheduleNextRun(db, url, {now});
  if (failed) throw failed;
  return result;
}

/* ---------------------------- one booking ---------------------------- */

/** Platform answers a later try can get past; anything else (no package, no minutes, a refusal) is skipped. */
const retryable = (r: {status: number; code: string}) =>
  r.code === 'E_PLATFORM_UNREACHABLE' || r.code === 'E_MEETING_ENGINE' || r.status === 0 || r.status === 429 || r.status >= 500;

/** A meetings call, with "no Site Key on this machine" as an ordinary answer. */
async function meetingCall<T>(call: () => Promise<MeetingResult<T>>): Promise<MeetingResult<T>> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof SiteKeyMissing) return {ok: false, status: 401, code: 'NO_SITE_KEY', message: 'No Site Key here.'};
    throw error;
  }
}

/** Only a confirmed booking that chose the platform's meeting (an address, a phone call or the host's own link: none). */
const wantsMeeting = (b: Loaded['booking']) => b.status === 'CONFIRMED' && isPlatformMeeting(locationOf(b));

/**
 * The booking's platform meeting, made, moved or cancelled to match the booking. Changes `loaded` in
 * place (the emails read the meeting from it).
 */
async function meetingStep(db: PrismaClient, url: string | URL, loaded: Loaded): Promise<void> {
  const b = loaded.booking;
  const sync = b.syncs[0] ?? null;
  const record = async (data: {status: string; appliedVersion: number; externalId?: string | null; recordingFor?: string | null; lastError: string | null; failed?: boolean}) => {
    const hostId = sync?.hostId ?? b.hostId ?? -b.appointmentId;
    const row = await db.bookingSync.upsert({
      where: {bookingId_hostId_target: {bookingId: b.id, hostId, target: PLATFORM_MEETING}},
      create: {
        bookingId: b.id,
        hostId,
        target: PLATFORM_MEETING,
        externalId: data.externalId ?? null,
        recordingFor: data.recordingFor ?? null,
        ...freshRecording(data.status === 'active' && Boolean(data.recordingFor), b.endsAt),
        appliedVersion: data.appliedVersion,
        status: data.status,
        attempts: data.failed ? 1 : 0,
        lastError: data.lastError,
      },
      update: {
        ...(data.externalId !== undefined ? {externalId: data.externalId} : {}),
        ...(data.recordingFor !== undefined ? {recordingFor: data.recordingFor} : {}),
        // Another room, or none any more: nothing to ask about the old one.
        ...(data.externalId !== undefined || data.status !== 'active' ? freshRecording(data.status === 'active' && Boolean(data.recordingFor), b.endsAt) : {}),
        appliedVersion: data.appliedVersion,
        status: data.status,
        attempts: data.failed ? {increment: 1} : 0,
        lastError: data.lastError,
      },
      select: {id: true, hostId: true, externalId: true, recordingFor: true, recordingByHand: true, appliedVersion: true, status: true, attempts: true},
    });
    b.syncs = [row];
  };

  // A group appointment (capacity > 1): everyone booked at the same time meets in ONE room. ONE query:
  // the capacity, what the service says about its rooms, and the room another confirmed booking of this time already has
  // (when it is a group), with who may watch its recording.
  const [seat] = await db.$queryRaw<{capacity: number; record: boolean; recording_for: string; people: number | null; shared: string | null; shared_for: string | null}[]>`
    SELECT a."capacity", a."record_meeting" AS "record", a."recording_for", a."room_people"::int AS "people", r."external_id" AS "shared", r."recording_for" AS "shared_for"
    FROM "appointments" a LEFT JOIN LATERAL (
        SELECT s."external_id", s."recording_for" FROM "bookings" x JOIN "booking_syncs" s ON s."booking_id" = x."id"
        WHERE a."capacity" > 1 AND x."appointment_id" = ${b.appointmentId} AND x."starts_at" = ${b.startsAt} AND x."ends_at" = ${b.endsAt}
          AND x."id" <> ${b.id} AND x."status" = 'CONFIRMED'
          AND s."target" = ${PLATFORM_MEETING} AND s."status" = 'active' AND s."external_id" IS NOT NULL
        ORDER BY s."id" LIMIT 1
      ) r ON true
    WHERE a."id" = ${b.appointmentId}`;
  const group = (seat?.capacity ?? 1) > 1;
  /** Cancels this booking's room unless it is a group room someone else still uses. */
  const leave = async (externalId: string, what: string) => {
    if (group) {
      const [inUse] = await db.$queryRaw<{used: boolean}[]>`
        SELECT EXISTS (
          SELECT 1 FROM "bookings" x JOIN "booking_syncs" s ON s."booking_id" = x."id"
          WHERE x."appointment_id" = ${b.appointmentId} AND x."id" <> ${b.id} AND x."status" = 'CONFIRMED'
            AND s."target" = ${PLATFORM_MEETING} AND s."status" = 'active' AND s."external_id" = ${externalId}
        ) AS used`;
      if (inUse?.used) return null;
    }
    const r = await meetingCall(() => cancelMeeting(url, externalId));
    if (!r.ok && retryable(r)) throw new Error(`The ${what} of booking ${b.id} was not cancelled yet (${r.code}).`);
    return r;
  };

  if (!wantsMeeting(b)) {
    // A cancelled booking's meeting is cancelled (a group's only once nobody else of that time uses it).
    // (A no-show's has happened; a link the host added later leaves the made meeting alone.)
    if (b.status === 'CANCELLED' && sync?.status === 'active' && sync.externalId) {
      const r = await leave(sync.externalId, 'meeting');
      await record({status: 'cancelled', appliedVersion: b.version, lastError: r && !r.ok ? r.code.slice(0, 200) : null});
    }
    return;
  }
  if (sync?.status === 'active' && sync.externalId && sync.appliedVersion === b.version) return;
  // Over already (a no-show that was undone): its meeting has been.
  if (b.endsAt.getTime() <= Date.now()) return;
  // Staff set who may watch on this very booking: that holds for its new room too.
  const byHand = sync?.recordingByHand ? sync.recordingFor : null;
  // Made for an earlier time (the booking moved): leave it, then take the one for this time.
  if (sync?.status === 'active' && sync.externalId && sync.externalId !== seat?.shared) await leave(sync.externalId, 'old meeting');
  // A group time whose room is already made: this booking joins it, no new meeting.
  if (group && seat?.shared) {
    await record({status: 'active', appliedVersion: b.version, externalId: seat.shared, recordingFor: seat.shared_for && (byHand ?? (seat.recording_for === 'CLIENT' ? seat.shared_for : 'STAFF')), lastError: null});
    return;
  }
  const a = b.appointment;
  const capacity = seat?.capacity ?? 1;
  // Chosen in a meeting poll by more people than a booking holds guests: they join from the poll's page (polls.ts).
  const more = a.oneOff ? await db.pollVote.count({where: {extra: true, poll: {bookingId: b.id}}}) : 0;
  // `sized: false` leaves the size to the platform (the package's own cap), after it refused ours.
  const create = (externalRef: string, sized = true) =>
    meetingCall(() =>
      createMeeting(url, {
        // Never the client's name: a meeting's title can't be changed on the platform when they ask to be forgotten.
        title: a.title.slice(0, 120),
        kind: 'meeting',
        startsAt: b.startsAt.toISOString(),
        // The booking's own length (the duration it chose).
        durationMinutes: Math.max(1, Math.min(minutesOf(b), MAX_MEETING_MINUTES)),
        // The hosts (every host of a collective booking), the invitee and their guests (step 2.5), with room
        // for a second device. A group room: every seat with a guest and a second device (the platform's 300 at most).
        ...(sized ? {maxParticipants: seat?.people ? seat.people : group ? Math.min(loaded.hosts.length + capacity * 3 + 1, 300) : Math.min(4 + Math.max(0, loaded.hosts.length - 1) + b.guests.length, 25) + more} : {}),
        ...(seat?.record ? {recording: true} : {}),
        externalRef,
      })
    );
  // A group room is keyed by its time, so two bookings of that time made at once still get the SAME room
  // (a retried create answers the same meeting). One that was cancelled (everyone left, then someone booked
  // again) is not reused: a room of this booking's own is made instead.
  const firstRef = group ? `seat-${b.appointmentId}-${Math.floor(b.startsAt.getTime() / 60_000)}-${minutesOf(b)}` : `booking-${b.id}-v${b.version}`;
  let sized = true;
  let created = await create(firstRef);
  // The owner's package holds fewer people than we asked for: the room at the package's size, never none.
  if (!created.ok && created.code === 'E_MEETING_TOO_MANY_PEOPLE') created = await create(firstRef, (sized = false));
  if (group && created.ok && created.data.meeting.status === 'cancelled') created = await create(`seat-${b.appointmentId}-b${b.id}-v${b.version}`, sized);
  if (created.ok) {
    // As the platform says: a retried create may answer a room made before the setting changed.
    const recordingFor = created.data.meeting.recording ? (byHand ?? seat?.recording_for ?? 'STAFF') : null;
    await record({status: 'active', appliedVersion: b.version, externalId: String(created.data.meeting.id), recordingFor, lastError: null});
    return;
  }
  if (retryable(created)) {
    await record({status: 'failed', appliedVersion: b.version, externalId: null, lastError: created.code.slice(0, 200), failed: true});
    throw new Error(`The meeting of booking ${b.id} was not made yet (${created.code}).`);
  }
  // Not set up on the platform (no package, minutes used up, no Site Key): the booking stands without it.
  console.warn(`[bookings] no platform meeting for booking ${b.id}: ${created.code}`);
  await record({status: 'skipped', appliedVersion: b.version, externalId: null, lastError: created.code.slice(0, 200)});
}

/** Everything one booking change does outside the database, from the booking's current state. */
export async function runBookingEffects(db: PrismaClient, requestUrl: string | URL, bookingId: number): Promise<number | null> {
  const loaded = await loadForEmail(db, bookingId);
  if (!loaded) return null;
  const b = loaded.booking;
  // Its client was erased (erase.ts): only their name in the hosts' calendars is left to take out. Nobody is told anything.
  if (b.erasedAt) {
    await calendarStep(db, loaded);
    return b.version;
  }
  // The meeting first (a skipped one changes what the emails say). A platform that isn't answering
  // doesn't hold the emails up: they link to the join page, which finds the meeting once it is made;
  // the row is tried again for the meeting afterwards.
  let later: unknown = null;
  try {
    await meetingStep(db, requestUrl, loaded);
  } catch (error) {
    later = error;
  }
  // Its automations, from the state BEFORE this run's emails (`last_notice` says whether it moved).
  await syncNotices(db, b);
  // Its webhook event, queued (database only; the run posts it after the outbox, `drainWebhooks`).
  await webhookStep(db, loaded);
  await sendBookingNotices(db, loaded);
  await calendarStep(db, loaded);
  // Chosen in a meeting poll: the people who answered it are its guests, whom no booking email reaches (polls.ts).
  if (b.appointment.oneOff) await tellVoters(db, b.id);
  // Its time may be free now, or somebody who waited has their time (waitlist.ts).
  if (b.appointment.waitMin) await waitlistStep(db, b);
  if (later) throw later;
  return b.version;
}
