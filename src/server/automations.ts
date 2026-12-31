import {Prisma} from '../generated/prisma/client';
import {answersIn, answerTag, bringsBack, type Condition, conditionsMet, readyTrigger, type Recipient, TEMPLATE_VARIABLES, type Trigger, TRIGGERS, type VariableName} from '../lib/automations';
import type {BookingSettings} from '../lib/booking';
import type {ContactAction} from '../lib/contact-actions';
import {englishOnly, type Lang, offered, SOURCE} from '../lib/i18n/languages';
import type {Say} from '../lib/i18n/translate';
import {RULE_TOPICS} from '../lib/notice-choices';
import {choiceText, ownText, textsOf, titleIn} from '../lib/own-texts';
import {RATING_LIMITS} from '../lib/ratings';
import {SiteKeyMissing} from '../platform/api';
import {DontRetry} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';
import {baseUrl, bookingPath, bookLinkHtml, formatWhen, minutesOf, neverBooked, noticeHtml, PLATFORM_MEETING, RETRY, SEE_BOOKING, siteLink, whenTag} from './booking-notices';
import {cancelledQuietly} from './cancel-quietly';
import {bookingLanguage, type ClientLanguage, clientLanguage} from './client-language';
import {loadBookingSettings} from './routes/booking-settings';
import {saidYes, stopYes} from './consents';
import {runContactAction} from './contact-actions';
import {bookingLocationOf, clientLocationSelect, forInvitee, isPlatformMeeting, locationsOf, mapLine, whereLine, withPin} from './locations';
import {comingPath} from './attending';
import {ASK, ratePath} from './ratings';
import {kickEffects} from './effects';
import {noteEmailProblem, noteEmailSent} from './email-status';
import {filled} from './email-values';
import {queueText} from './texts';
import {wantsNotice} from './notice-choices';
import {hostNameFor, joinNames, withOwnerAddress} from './owner-address';

/**
 * Automations: a booking's emails by rule (docs/CALENDLY-PARITY-DESIGN.md step 2.2; rules in
 * `notification_rules`, shapes in src/lib/automations.ts). As Event's reminders (`reminder_rules` +
 * `message_deliveries`): one CLAIM row per booking per rule (`booking_notices`), claimed, sent, marked.
 *
 * Where the rows come from (chosen: the drain, not the request). The booking's own statement already
 * queues it in the outbox (`booking_fx_queue`, step 1.3); the drain, per booking, runs `syncNotices`:
 * ONE statement that arms a row for each active rule of the appointment (and the global ones) the
 * booking's state calls for, moves the timed ones when the start moved, and cancels the pending ones
 * that no longer apply. So book, reschedule and cancel requests keep their round trips and rows; the
 * notices exist within the drain's run (seconds after the kick; at worst the next minute).
 *   CONFIRMED  before_start, at_start, ended (timed: due from the start/end; a new start re-arms them,
 *              sent ones too: one email per start, as the old reminder); booked (the first drain only,
 *              while the confirmation is still to go); rescheduled (when the booking moved since the
 *              guest was last told, `last_notice`)
 *   CANCELLED  cancelled (a booking that was confirmed or cancelled by a person); the rest: cancelled
 *   NO_SHOW    no_show; the rest: cancelled
 *   PENDING_APPROVAL  requested. An approved one: approved, with booked. Paid online: paid, with booked.
 *   refund_owed  whatever the state, while `needs_refund`; guests_changed: each time the list changes (`guests_changed`)
 * A before-start or at-start notice already due (less than a minute ahead) when it is armed is
 * `skipped`: the confirmation or the rescheduled email says it all (the old reminder did the same).
 *
 * The minute drain (`drainNotices`, after the outbox in the same `booking-effects` run) CLAIMS due rows
 * (`status = 'pending' AND due_at <= now()`, `FOR UPDATE SKIP LOCKED`) and pushes `due_at` out by the
 * back-off (2, 5, 15, 60 minutes) in the same statement: two drains never take the same row. Then one
 * read loads the batch's bookings, rules and appointments, one the people, the emails go (4 at once),
 * and one statement marks the batch. Each email is `sendEmail()` with a `template`: the rule's subject
 * and body with `{{tags}}`, the html built ONCE from the rule (never per person), the values per send;
 * the platform escapes them. Its key is `booking-<id>-notice-<rule>-v<version>-<guest|hosts>`.
 * A rule's `guest` recipient is the invitee only: the guests an invitee adds (`booking_guests`, step 2.5)
 * get the booking's own confirmation, rescheduled and cancelled emails, never automations (as Calendly's
 * workflows), so a booking with 10 guests never multiplies every reminder by 11.
 *
 * "Only if" (`conditions`) is checked when the email is sent, not when it is armed: a reminder that goes only to who
 * hasn't said they are coming, a follow-up only to who hasn't booked again. A fixed address (`address`) gets it only once
 * it confirmed (notice-addresses.ts), and answers that are an address or a number only when the rule's author may see them.
 *
 * A rule with an `action` sends nothing: it changes the client's contact (contact-actions.ts), once per booking.
 */

/** Claimed per statement. */
export const NOTICE_BATCH = 25;
/** Emails at once. */
export const NOTICE_CONCURRENCY = 4;
/** Claims per row before it is marked failed. */
export const NOTICE_MAX_ATTEMPTS = 5;
/** Rows started per run (one email each). */
export const NOTICE_MAX_PER_RUN = 200;
/** Stop claiming after this long (the outbox had its share of the run first). */
export const NOTICE_BUDGET_MS = 15_000;
/** A before-start or at-start notice armed less than this ahead is skipped (the old reminder's rule). */
const TOO_CLOSE_MS = 60_000;
/** An at-start notice later than this after the start is skipped. */
const AT_START_LATE_MS = 15 * 60_000;

/* ------------------------------- arming ------------------------------- */

/** What `syncNotices` needs of the booking (the drain has it loaded already). */
export interface NoticeBooking {
  id: number;
  status: string;
  startsAt: Date;
  confirmationSentAt: Date | null;
  cancelReason: string | null;
  lastNotice: string | null;
  approvedAt?: Date | null;
  /** Its online payment; null: free, or paid some other way. */
  checkoutId?: string | null;
  needsRefund?: boolean;
  guestsChanged?: boolean;
  /** Booked with others in one go: its place among them. */
  seriesPosition?: number | null;
}

const CONFIRMED_TRIGGERS: Trigger[] = ['booked', 'before_start', 'at_start', 'rescheduled', 'ended'];

/** The triggers that apply in this state, and those whose rows may be (re-)armed now. Pure. */
export function noticePlan(b: NoticeBooking): {applies: Trigger[]; arms: Trigger[]} {
  const refund: Trigger[] = b.needsRefund ? ['refund_owed'] : [];
  if (b.status === 'CONFIRMED') {
    const startMs = b.startsAt.getTime();
    const fresh = !b.confirmationSentAt;
    // (`no-show`: it was marked by mistake and put right, at the same time.)
    const moved = !fresh && !['confirmed', 'rescheduled', 'no-show'].some(kind => b.lastNotice === `${kind}:${startMs}`);
    const arms: Trigger[] = ['before_start', 'at_start', 'ended'];
    // Several booked in one go are one booking to the client: said once, with the first.
    if (fresh && !b.seriesPosition) arms.push('booked');
    if (moved) arms.push('rescheduled');
    if (fresh && b.approvedAt) arms.push('approved');
    if (fresh && b.checkoutId) arms.push('paid');
    if (b.guestsChanged) arms.push('guests_changed');
    if (b.needsRefund) arms.push('refund_owed');
    return {applies: [...CONFIRMED_TRIGGERS, 'approved', 'paid', 'guests_changed', ...refund], arms};
  }
  if (b.status === 'PENDING_APPROVAL') return {applies: ['requested'], arms: ['requested']};
  if (b.status === 'CANCELLED') {
    // An unpaid hold that ran out was never confirmed to anyone (as the built-in cancelled email).
    const told = Boolean(b.confirmationSentAt) || b.cancelReason === 'invitee' || b.cancelReason === 'host';
    const now: Trigger[] = [...(told ? (['cancelled'] as const) : []), ...(b.cancelReason === 'declined' ? (['declined'] as const) : []), ...refund];
    return {applies: now, arms: now};
  }
  if (b.status === 'NO_SHOW') return {applies: ['no_show', ...refund], arms: ['no_show', ...refund]};
  return {applies: [], arms: []};
}

/**
 * ONE statement: arms this booking's notices from the rules (insert, or re-arm a row whose start moved
 * or that was cancelled), and cancels its pending rows whose rule no longer applies. Safe to repeat: a
 * row already armed for this start is left alone. `graceMs`: how late a timed notice may still be armed
 * (the retired reminder job's drain-out). Answers how many rows it armed (pending) and cancelled.
 */
export async function syncNotices(db: Pick<PrismaClient, '$queryRaw'>, b: NoticeBooking, opts: {graceMs?: number} = {}): Promise<{armed: number; cancelled: number}> {
  const {applies, arms} = noticePlan(b);
  const floor = new Date(Date.now() + TOO_CLOSE_MS - (opts.graceMs ?? 0));
  const [row] = await db.$queryRaw<{armed: number; cancelled: number}[]>`
    WITH b AS (
      SELECT "id", "appointment_id", "starts_at", "ends_at", "version" FROM "bookings" WHERE "id" = ${b.id}
    ),
    r AS (
      SELECT r."id", r."trigger",
        CASE r."trigger"
          WHEN 'before_start' THEN b."starts_at" - make_interval(mins => r."offset_min")
          WHEN 'at_start' THEN b."starts_at"
          WHEN 'ended' THEN b."ends_at" + make_interval(mins => r."offset_min")
          ELSE now() + make_interval(mins => r."offset_min")
        END AS "due"
      FROM "notification_rules" r CROSS JOIN b
      WHERE r."active" AND (r."appointment_id" IS NULL OR r."appointment_id" = b."appointment_id")
        AND r."trigger" = ANY(${applies}::text[])
    ),
    up AS (
      INSERT INTO "booking_notices" AS n ("booking_id", "rule_id", "due_at", "armed_for", "version", "status")
      SELECT b."id", r."id", r."due",
        CASE WHEN r."trigger" IN ('before_start', 'at_start', 'ended', 'rescheduled') THEN b."starts_at" END,
        b."version",
        CASE WHEN r."trigger" IN ('before_start', 'at_start') AND r."due" < ${floor} THEN 'skipped' ELSE 'pending' END
      FROM r CROSS JOIN b
      WHERE r."trigger" = ANY(${arms}::text[])
      ON CONFLICT ("booking_id", "rule_id") DO UPDATE SET
        "due_at" = EXCLUDED."due_at", "armed_for" = EXCLUDED."armed_for", "version" = EXCLUDED."version",
        "status" = EXCLUDED."status", "attempts" = 0, "claimed_at" = NULL, "sent_at" = NULL
      WHERE n."status" = 'cancelled'
        OR (EXCLUDED."armed_for" IS NOT NULL AND n."armed_for" IS DISTINCT FROM EXCLUDED."armed_for")
        -- Again for each change of the guest list; one still waiting tells the newest anyway.
        OR (n."status" <> 'pending' AND n."version" <> EXCLUDED."version" AND EXISTS (SELECT 1 FROM r WHERE r."id" = EXCLUDED."rule_id" AND r."trigger" = 'guests_changed'))
      RETURNING n."status"
    ),
    cx AS (
      UPDATE "booking_notices" n SET "status" = 'cancelled', "claimed_at" = NULL
      WHERE n."booking_id" = ${b.id} AND n."status" = 'pending' AND n."rule_id" NOT IN (SELECT "id" FROM r)
      RETURNING n."id"
    ),
    gc AS (
      UPDATE "bookings" x SET "guests_changed" = false FROM b
      WHERE ${Boolean(b.guestsChanged)} AND x."id" = b."id" AND x."version" = b."version" AND x."guests_changed"
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM up WHERE "status" = 'pending')::int AS "armed", (SELECT count(*) FROM cx)::int AS "cancelled"`;
  return {armed: Number(row?.armed ?? 0), cancelled: Number(row?.cancelled ?? 0)};
}

/**
 * `booking-reminders` (retired): jobs the old drain scheduled before step 2.2 still wait on the live
 * site. One that finds its booking as it was (confirmed, same start, not reminded, still to come) arms
 * that booking's notices (its reminder is now a rule, `notification_rules`, with the same minutes) and
 * asks for a drain, which sends it; otherwise it does nothing. Nothing sends this list any more.
 */
export async function runRetiredReminder(db: PrismaClient, data: unknown): Promise<void> {
  const {bookingId, startsAt} = (data ?? {}) as {bookingId?: unknown; startsAt?: unknown};
  if (!Number.isSafeInteger(bookingId) || typeof startsAt !== 'number') throw new DontRetry('Bad job data.');
  const b = await db.booking.findUnique({
    where: {id: bookingId as number},
    select: {id: true, status: true, startsAt: true, confirmationSentAt: true, cancelReason: true, lastNotice: true, reminderSentAt: true},
  });
  if (!b || b.status !== 'CONFIRMED' || b.startsAt.getTime() !== startsAt || b.reminderSentAt || b.startsAt.getTime() <= Date.now()) return;
  // The job ran at its time (or a little after): its notice is due now, so allow it to be a little late.
  const {armed} = await syncNotices(db, b, {graceMs: 30 * 60_000});
  if (armed) await kickEffects(null);
}

/* ------------------------------- sending ------------------------------- */

export interface NoticeDrainResult {
  sent: number;
  /** Settled without an email: cancelled, skipped, failed. */
  settled: number;
  /** Failed this run and tried again later. */
  retrying: number;
  /** Due rows are still waiting: this run ran out of time or its quota. */
  more: boolean;
}

export interface NoticeDrainOptions {
  budgetMs?: number;
  batch?: number;
  concurrency?: number;
  maxPerRun?: number;
  now?: () => number;
}

interface ClaimedNotice {
  id: bigint;
  attempts: number;
}

type Settle = 'sent' | 'cancelled' | 'skipped' | 'failed';

/** Takes up to `limit` due rows, soonest first, and sets when each may be taken again (its back-off). */
async function claimNotices(db: Pick<PrismaClient, '$queryRaw'>, limit: number): Promise<ClaimedNotice[]> {
  return db.$queryRaw<ClaimedNotice[]>`
    UPDATE "booking_notices" n SET "claimed_at" = now(), "attempts" = n."attempts" + 1,
      "due_at" = now() + make_interval(mins => CASE
        WHEN n."attempts" + 1 <= 1 THEN 2 WHEN n."attempts" + 1 = 2 THEN 5 WHEN n."attempts" + 1 = 3 THEN 15 ELSE 60 END)
    WHERE n."id" IN (
      SELECT "id" FROM "booking_notices"
      WHERE "status" = 'pending' AND "due_at" <= now()
      ORDER BY "due_at"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING n."id", n."attempts"`;
}

const noticeSelect = {
  id: true,
  version: true,
  armedFor: true,
  rule: {
    select: {
      id: true, trigger: true, recipient: true, subject: true, body: true, texts: true, active: true, askAttending: true, askRating: true, conditions: true, answerFallback: true, showsContact: true, action: true,
      address: {select: {email: true, confirmedAt: true}},
    },
  },
  booking: {
    select: {
      id: true,
      status: true,
      cancelReason: true,
      cancelTellClient: true,
      startsAt: true,
      endsAt: true,
      attendingAt: true,
      textPhone: true,
      timezone: true,
      locale: true,
      firstName: true,
      lastName: true,
      email: true,
      userId: true,
      hostId: true,
      locationKind: true,
      locationValue: true,
      appointmentId: true,
      answers: true,
      priceKey: true,
      clientPackageId: true,
      membershipUseId: true,
      createdById: true,
      needsRefund: true,
      appointment: {
        select: {slug: true, oneOff: true, title: true, texts: true, ...clientLocationSelect, hostId: true, timezone: true, replyTo: true},
      },
      hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: 20},
      syncs: {where: {target: PLATFORM_MEETING}, select: {status: true}, orderBy: {id: 'asc'}, take: 1},
    },
  },
} satisfies Prisma.BookingNoticeSelect;

type LoadedNotice = Prisma.BookingNoticeGetPayload<{select: typeof noticeSelect}>;
type Person = {email: string; name: string};
/** Whether a client came before this booking, and whether they have a later one. */
type Visits = Map<number, {came: boolean; again: boolean}>;

const conditionsOf = (n: LoadedNotice) => n.rule.conditions as unknown as Condition[];

/** Read only for the bookings whose rule asks. The same person: their account, or their address (as Contacts does). */
async function visitsOf(db: PrismaClient, notices: LoadedNotice[]): Promise<Visits> {
  const ids = [...new Set(notices.filter(n => conditionsOf(n).some(c => c.kind === 'visit' || c.kind === 'not_rebooked')).map(n => n.booking.id))];
  if (!ids.length) return new Map();
  const rows = await db.$queryRaw<{id: number; came: boolean; again: boolean}[]>`
    WITH me AS (
      SELECT b."id", b."starts_at", b."user_id", COALESCE(b."email", lower(u."email")) AS "email",
        COALESCE(b."user_id", (SELECT a."id" FROM "users" a WHERE a."email" = b."email")) AS "account"
      FROM "bookings" b LEFT JOIN "users" u ON u."id" = b."user_id" WHERE b."id" = ANY(${ids}::int[])
    ),
    x AS (
      SELECT me."id", o."starts_at" < me."starts_at" AS "before", o."status" FROM me JOIN "bookings" o ON o."user_id" = me."account" AND o."id" <> me."id"
      UNION ALL
      SELECT me."id", o."starts_at" < me."starts_at", o."status" FROM me JOIN "bookings" o ON o."email" = me."email" AND o."user_id" IS NULL AND o."id" <> me."id"
    )
    SELECT me."id",
      EXISTS (SELECT 1 FROM x WHERE x."id" = me."id" AND x."before" AND x."status" = 'CONFIRMED') AS "came",
      EXISTS (SELECT 1 FROM x WHERE x."id" = me."id" AND NOT x."before" AND x."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')) AS "again"
    FROM me`;
  return new Map(rows.map(r => [r.id, {came: r.came, again: r.again}]));
}

/**
 * The rating emails of this batch that don't go: their client was asked after another visit, or rated one, in the last 90
 * days (`askAgainDays`). Of two that are due at once, the first one taken goes.
 */
async function askedLately(db: PrismaClient, notices: LoadedNotice[]): Promise<ReadonlySet<bigint>> {
  const ids = notices.filter(n => n.rule.askRating).map(n => n.id);
  if (!ids.length) return new Set();
  const rows = await db.$queryRaw<{id: bigint}[]>`
    WITH me AS (
      SELECT n."id", n."claimed_at", n."rule_id", b."id" AS "booking_id", COALESCE(b."email", lower(u."email")) AS "email",
        COALESCE(b."user_id", (SELECT a."id" FROM "users" a WHERE a."email" = b."email")) AS "account"
      FROM "booking_notices" n JOIN "bookings" b ON b."id" = n."booking_id" LEFT JOIN "users" u ON u."id" = b."user_id" WHERE n."id" = ANY(${ids}::bigint[])
    ),
    x AS (
      SELECT me."id", o."id" AS "other" FROM me JOIN "bookings" o ON o."user_id" = me."account" AND o."id" <> me."booking_id"
      UNION ALL
      SELECT me."id", o."id" FROM me JOIN "bookings" o ON o."email" = me."email" AND o."user_id" IS NULL AND o."id" <> me."booking_id"
    )
    SELECT me."id" FROM me WHERE EXISTS (
      SELECT 1 FROM x JOIN "booking_notices" n ON n."booking_id" = x."other" AND n."rule_id" = me."rule_id"
      WHERE x."id" = me."id" AND ((n."status" = 'sent' AND n."sent_at" > now() - make_interval(days => ${RATING_LIMITS.askAgainDays}::int))
        OR (n."status" = 'pending' AND n."claimed_at" IS NOT NULL AND (n."claimed_at", n."id") < (me."claimed_at", me."id")))
    ) OR EXISTS (
      SELECT 1 FROM x JOIN "booking_ratings" r ON r."booking_id" = x."other"
      WHERE x."id" = me."id" AND r."created_at" > now() - make_interval(days => ${RATING_LIMITS.askAgainDays}::int)
    )`;
  return new Set(rows.map(r => r.id));
}

type Answered = {questionId?: number | null; kind?: string; value?: string | null; values?: string[] | null};
const answersOf = (n: LoadedNotice): Answered[] => (Array.isArray(n.booking.answers) ? (n.booking.answers as Answered[]) : []);

/** Whether the rule's "only if" holds for this booking now. */
function holds(n: LoadedNotice, visits: Visits): boolean {
  const b = n.booking;
  const seen = visits.get(b.id);
  return conditionsMet(conditionsOf(n), {
    appointmentId: b.appointmentId,
    hostIds: hostIdsOf(b),
    minutes: minutesOf(b),
    place: bookingLocationOf(b, b.appointment).kind,
    paid: Boolean(b.priceKey || b.clientPackageId || b.membershipUseId),
    byStaff: b.createdById !== null,
    coming: b.attendingAt !== null,
    came: seen?.came ?? false,
    again: seen?.again ?? false,
    answers: answersOf(n),
  });
}

interface Batch {
  notices: LoadedNotice[];
  people: Map<number, Person>;
  visits: Visits;
  /** What each host chose to hear of (Your account › Emails). */
  wants: Awaited<ReturnType<typeof wantsNotice>>;
  /** Rating emails to somebody who was asked not long ago. */
  asked: ReadonlySet<bigint>;
  replyTo: string | null;
  /** Clients are asked how a visit was (Booking settings › Ratings). */
  ratings: boolean;
  settings: BookingSettings;
  /** The other languages of the questions whose answers a client's email tells: a choice is told in theirs. */
  choices: ReadonlyMap<number, unknown>;
  /** Who said yes to news, of the clients an email would bring back. */
  yes: ReadonlySet<string>;
}

/** The batch's notices with their rules and bookings (one read), and the people they go to (one read). */
async function loadBatch(db: PrismaClient, ids: bigint[]): Promise<Batch> {
  const [notices, settings] = await Promise.all([
    db.bookingNotice.findMany({where: {id: {in: ids}}, select: noticeSelect, take: ids.length}),
    loadBookingSettings(db),
  ]);
  const userIds = new Set<number>();
  for (const n of notices) {
    const b = n.booking;
    if (b.userId) userIds.add(b.userId);
    // Every email names its hosts (`{{host_name}}`), so they are read for a guest's email too.
    for (const id of hostIdsOf(b)) userIds.add(id);
  }
  const toHosts = [...new Set(notices.filter(n => n.rule.recipient === 'host').flatMap(n => hostIdsOf(n.booking)))];
  // Only where clients read another language, and only for the emails that tell an answer.
  const told = !englishOnly(offered(settings)) ? [...new Set(notices.filter(n => n.rule.recipient === 'guest').flatMap(n => answersIn(everyText(n.rule))))] : [];
  const [users, visits, wants, questions, asked] = await Promise.all([
    userIds.size
      ? db.user.findMany({where: {id: {in: [...userIds]}, status: 'active'}, select: {id: true, email: true, name: true}, take: userIds.size})
      : [],
    visitsOf(db, notices),
    wantsNotice(db, toHosts),
    told.length ? db.inviteeQuestion.findMany({where: {id: {in: told}}, select: {id: true, texts: true}, take: told.length}) : [],
    askedLately(db, notices),
  ]);
  const reached = await withOwnerAddress(db, users);
  return {
    notices,
    people: new Map(reached.map(u => [u.id, {email: u.email, name: u.name}])),
    visits,
    wants,
    asked,
    replyTo: settings.contactEmail,
    ratings: settings.ratingsEnabled,
    settings,
    choices: new Map(questions.map(q => [q.id, q.texts])),
    yes: await saidYes(db, notices.filter(n => comesBack(n)).flatMap(n => clientOf(n.booking, new Map(reached.map(u => [u.id, u.email]))))),
  };
}

/** The rule brings the client back: marketing. */
const comesBack = (n: LoadedNotice) => bringsBack({recipient: n.rule.recipient, conditions: conditionsOf(n)});
const clientOf = (b: LoadedNotice['booking'], emails: ReadonlyMap<number, string>): string[] => [b.email ?? (b.userId ? emails.get(b.userId) : undefined)].flatMap(e => (e ? [e.toLowerCase()] : []));

/** Everyone it is booked with: the booking's own host first, then every other host (collective). */
function hostIdsOf(b: LoadedNotice['booking']): number[] {
  const primary = b.hostId ?? b.appointment.hostId;
  return [...new Set([primary, ...b.hosts.map(h => h.hostId)].filter((id): id is number => typeof id === 'number' && id > 0))];
}

/** The state a trigger speaks of; the rest: `CONFIRMED`. */
const STATUS_FOR: Partial<Record<Trigger, string>> = {cancelled: 'CANCELLED', declined: 'CANCELLED', no_show: 'NO_SHOW', requested: 'PENDING_APPROVAL'};

/** Why this notice should not go now (it settles as that), or null to send it. Pure. */
export function noticeVerdict(
  n: {trigger: Trigger; active: boolean; armedFor: Date | null},
  b: {status: string; startsAt: Date; needsRefund?: boolean},
  now: number
): Settle | 'wait' | null {
  if (!n.active) return 'cancelled';
  const want = STATUS_FOR[n.trigger] ?? 'CONFIRMED';
  if (n.trigger === 'refund_owed' ? !b.needsRefund : b.status !== want) return 'cancelled';
  // Moved since it was armed: the drain re-arms it for the new start (its outbox row is on its way).
  if (n.armedFor && n.armedFor.getTime() !== b.startsAt.getTime()) return 'wait';
  if (n.trigger === 'before_start' && now >= b.startsAt.getTime()) return 'skipped';
  if (n.trigger === 'at_start' && now >= b.startsAt.getTime() + AT_START_LATE_MS) return 'skipped';
  return null;
}

/**
 * Each `{{tag}}`'s value for this booking, as one reader (the guest, or the hosts) gets it. `language`: the client's; hosts
 * and fixed addresses read English.
 */
export function variablesFor(n: LoadedNotice, people: Map<number, Person>, reader: Recipient, language: ClientLanguage): Record<VariableName, string> {
  const b = n.booking;
  const a = b.appointment;
  // A fixed address reads what a host does; the client's own number only when the rule's author may see it.
  const forHost = reader !== 'guest';
  const {t, own} = language;
  const nobody = language.lang === SOURCE ? 'there' : '';
  const account = b.userId ? people.get(b.userId) : undefined;
  const full = [b.firstName, b.lastName].filter(Boolean).join(' ') || account?.name || '';
  const first = b.firstName || full.split(' ')[0] || '';
  const hosts = hostIdsOf(b).flatMap(id => people.get(id) ?? []);
  // The location the booking chose; the guest never reads their own number in full (`whereLine`).
  const stored = bookingLocationOf(b, a);
  // Not booked (yet, or ever): a guest isn't told the host's number, link or hidden address.
  const chosen = !forHost && neverBooked(b) && stored.kind !== 'PHONE_INVITEE' ? {...stored, value: forInvitee(stored, false, a.hideAddress).value} : stored;
  const where = reader === 'address' && !n.rule.showsContact && chosen.kind === 'PHONE_INVITEE' ? {...chosen, value: null} : chosen;
  const platform = isPlatformMeeting(where) && b.syncs[0]?.status !== 'skipped';
  return {
    invitee_name: full || nobody,
    invitee_first_name: first || nobody,
    event: (forHost ? '' : titleIn(a, language.lang)) || a.title,
    when: formatWhen(b.startsAt, forHost ? a.timezone : b.timezone, whenTag(language)),
    duration: t('mail.duration', {count: minutesOf(b)}),
    location: whereLine(where, {platform}, forHost, undefined, own),
    // The owner who hasn't given their name yet is "your host" to a client.
    host_name: joinNames(hosts.flatMap(h => hostNameFor(h.name) ?? []), t) || (hosts.length ? (forHost ? 'your host' : own('mail.aHost')) : ''),
    booking_url: siteLink(a.oneOff ? '/' : `/book/${a.slug}/`),
  };
}

/** Kinds of answer that reach the client: an address or a number. */
const CONTACT_ANSWERS = new Set(['email', 'phone']);

/** Everything the rule may say, in every language: every answer it can ask for. */
const everyText = ({subject, body, texts}: {subject: string; body: string; texts: unknown}) =>
  [subject, body, ...Object.values(textsOf(texts).texts ?? {}).flatMap(by => Object.values(by))].join('\n');

/**
 * The answers the rule's text asks for, by tag; what wasn't answered (or may not be told) is the owner's own words. A client
 * is told a choice in their language where it is written (`choices`). Pure.
 */
export function answerValues(n: LoadedNotice, lang: Lang = SOURCE, choices: Batch['choices'] = new Map()): Record<string, string> {
  const toClient = n.rule.recipient === 'guest';
  const fallback = (toClient && ownText(n.rule.texts, 'answerFallback', lang)) || n.rule.answerFallback;
  const hidden = n.rule.recipient === 'address' && !n.rule.showsContact;
  const said = answersOf(n);
  return Object.fromEntries(
    answersIn(everyText(n.rule)).map(id => {
      const a = said.find(x => x.questionId === id);
      const told = (value: string) => (toClient ? choiceText({texts: choices.get(id)}, value, lang) : value);
      const text = a && !(hidden && CONTACT_ANSWERS.has(a.kind ?? '')) ? (a.values?.length ? a.values.map(told).join(', ') : told(a.value ?? '')) : '';
      return [answerTag(id), text.trim() || fallback];
    })
  );
}

const TITLE = '{{event}}';
const facts = (t: Say) => [t('mail.when', {when: '{{when}}'}), '{{location}}'];
const againLines = (t: Say) => [t('mail.again'), '{{booking_url}}'];
const about = {title: TITLE, when: '{{when}}'};

/** `READY_TEXTS.guest` in any language: a subject, and the lines under the greeting. */
const SAID: Record<Trigger, (t: Say) => {subject: string; lines: string[]}> = {
  booked: t => ({subject: t('mail.again.subject', {title: TITLE}), lines: [t('mail.ready.booked', {title: TITLE}), ...facts(t)]}),
  before_start: t => ({subject: t('mail.reminder.subject', {title: TITLE}), lines: [t('mail.reminder', {title: TITLE}), ...facts(t)]}),
  at_start: t => ({subject: t('mail.ready.start.subject', {title: TITLE}), lines: [t('mail.ready.start', {title: TITLE}), '{{location}}']}),
  ended: t => ({subject: t('mail.ready.thanks.subject', {title: TITLE}), lines: [t('mail.ready.thanks', {title: TITLE})]}),
  rescheduled: t => ({subject: t('mail.moved.subject', {title: TITLE}), lines: [t('mail.moved', about), '{{location}}']}),
  cancelled: t => ({subject: t('mail.cancelled.subject', {title: TITLE}), lines: [t('mail.cancelled', about), ...againLines(t)]}),
  no_show: t => ({subject: t('mail.missed.subject', {title: TITLE}), lines: [t('mail.missed', about), t('mail.missed.again'), '{{booking_url}}']}),
  requested: t => ({subject: t('mail.requested.subject', {title: TITLE}), lines: [t('mail.requested')]}),
  approved: t => ({subject: t('mail.confirmed.subject', {title: TITLE}), lines: [t('mail.confirmed'), ...facts(t)]}),
  declined: t => ({subject: t('mail.notBooked.subject', {title: TITLE}), lines: [t('mail.declined', about), ...againLines(t)]}),
  paid: t => ({subject: t('mail.ready.paid.subject', {title: TITLE}), lines: [t('mail.ready.paid', {title: TITLE}), ...facts(t)]}),
  refund_owed: t => ({subject: t('mail.cancelled.subject', {title: TITLE}), lines: [t('mail.cancelled', about), t('mail.refund')]}),
  guests_changed: t => ({subject: t('mail.again.subject', {title: TITLE}), lines: [t('mail.ready.guests', {title: TITLE}), ...facts(t)]}),
};

/**
 * The rule's text for a client: what is written for their language; else ours, for one nobody rewrote (whichever of
 * `READY_TEXTS` it is, also when the rule is about another moment; the email after a visit: `ASK`); else as it was typed.
 * `written`: the language its body is really in (`typedIn`: the one the owner types in). Pure.
 */
export function ruleText(
  {rule, booking}: {rule: Pick<LoadedNotice['rule'], 'recipient' | 'subject' | 'body'> & {askRating?: boolean; texts?: unknown}; booking: Pick<LoadedNotice['booking'], 'firstName' | 'lastName'>},
  {lang, t}: ClientLanguage,
  typedIn: Lang = SOURCE
): {subject: string; body: string; written: Lang} {
  if (rule.recipient !== 'guest') return {subject: rule.subject, body: rule.body, written: SOURCE};
  const subject = ownText(rule.texts, 'subject', lang);
  const body = ownText(rule.texts, 'body', lang);
  // Which of ours each is, untouched.
  const of = (field: 'subject' | 'body') => readyTrigger(field, rule[field]);
  const ourBody = rule.askRating ? rule.body === ASK.body : of('body') !== undefined;
  // Ours, unless it is said in another language, is in English.
  if (lang === SOURCE) return {subject: subject || rule.subject, body: body || rule.body, written: body || ourBody ? SOURCE : typedIn};
  const hi = booking.firstName || booking.lastName ? t('mail.hi', {name: rule.askRating ? '{{invitee_first_name}}' : '{{invitee_name}}'}) : t('mail.hiThere');
  const [ourSubject, bodyOf] = [of('subject'), of('body')];
  const said = rule.askRating
    ? {
        subject: rule.subject === ASK.subject ? t('mail.rate.subject', {title: TITLE}) : null,
        body: rule.body === ASK.body ? [hi, t('mail.rate', {title: TITLE}), t('mail.rate.why')].join('\n\n') : null,
      }
    : {subject: ourSubject ? SAID[ourSubject](t).subject : null, body: bodyOf ? `${hi}\n\n${SAID[bodyOf](t).lines.join('\n')}` : null};
  return {subject: subject || (said.subject ?? rule.subject), written: body || ourBody ? lang : typedIn, body: body || (said.body ?? rule.body)};
}

/**
 * One automation email: the rule's subject and body as a TEMPLATE (the html made from the rule's own
 * text, escaped once; the values are the platform's to fill and escape). Hosts get a link to their
 * dashboard under it. Throws to retry (busy, today's limit); DontRetry when retrying can't help.
 */
async function sendRuleEmail(db: PrismaClient, n: LoadedNotice, to: string[], values: Record<string, string>, forHost: boolean, siteReply: string | null, language: ClientLanguage, {settings, choices}: Pick<Batch, 'settings' | 'choices'>): Promise<void> {
  const {subject, body: typed, written} = ruleText(n, language, offered(settings)[0]);
  const toClient = n.rule.recipient === 'guest';
  const at = n.booking.appointment;
  // The link to the map of an address with a pin, on a line of its own under a line that ends with {{location}}.
  const map = toClient && (n.booking.status === 'CONFIRMED' || !at.hideAddress) ? mapLine(withPin(bookingLocationOf(n.booking, at), locationsOf(at)), language.own)[0] : undefined;
  const body = map ? typed.replace(/\{\{location\}\}[ \t]*$/gm, '{{location}}\n{{location_map}}') : typed;
  const mapped = body !== typed;
  // Each language of a template has a ref of its own.
  const ref = `automation-${n.rule.id}${language.lang === SOURCE ? '' : `-${language.lang}`}${mapped ? '-map' : ''}`;
  const answers = answerValues(n, language.lang, choices);
  const variables = {...values, ...answers, ...(mapped ? {location_map: map!} : {})};
  const declared = [...TEMPLATE_VARIABLES, ...Object.keys(answers).map(name => ({name})), ...(mapped ? [{name: 'location_map'}] : [])];
  const replyTo = n.booking.appointment.replyTo ?? siteReply;
  // A client's button: "Yes, I'm coming" on a reminder that asks (until they said so), "Rate your appointment" after one. The link is
  // each booking's own: a value.
  const coming = toClient && n.rule.askAttending && n.rule.trigger === 'before_start' && !n.booking.attendingAt ? await comingPath(n.booking.id, n.booking.startsAt) : null;
  const rate = toClient && n.rule.askRating ? await ratePath(n.booking.id) : null;
  // A host's opens this booking.
  const ask = coming
    ? {name: 'coming', label: language.t('coming.yes'), path: coming}
    : rate
      ? {name: 'rating', label: language.t('mail.rate.open'), path: rate}
      : forHost
        ? {name: 'details', label: undefined, path: bookingPath(n.booking.id)}
        : null;
  const marketing = comesBack(n);
  const link = ask ? `{{${ask.name}_url}}` : null;
  const text = !link ? body : `${body}\n\n${ask?.label ? `${ask.label}: ` : ''}${link}`;
  let sent: Awaited<ReturnType<typeof sendEmail>>;
  try {
    sent = await sendEmail(baseUrl(), {
      to,
      ...(marketing ? {stream: 'marketing' as const} : {}),
      subject,
      text,
      html: bookLinkHtml(noticeHtml(body, [], link, ask?.label ?? SEE_BOOKING, written, language.lang), written === language.lang ? language.t : clientLanguage(written, settings).t),
      template: ask
        ? {ref: `${ref}-${ask.name}`, variables: [...declared, {name: `${ask.name}_url`, url: true}]}
        : {ref, variables: declared},
      variables: filled(ask ? {...variables, [`${ask.name}_url`]: siteLink(ask.path)} : variables),
      tags: ['booking', 'automation'],
      // A client's reply goes to the service's own address, or the business (Booking settings › Contact details).
      ...(replyTo && toClient ? {replyTo} : {}),
      idempotencyKey: `booking-${n.booking.id}-notice-${n.rule.id}-v${n.version}-${forHost ? 'hosts' : toClient ? 'guest' : 'address'}`,
    });
  } catch (error) {
    if (error instanceof SiteKeyMissing) {
      console.warn('[automations] email not sent: no Site Key here');
      return;
    }
    throw error;
  }
  if (sent.ok) {
    // They used the link to stop: their yes ends here too.
    if (marketing && sent.messages.some(m => m.reason === 'suppressed_unsubscribe')) await stopYes(db, to[0]!);
    return void (await noteEmailSent(marketing));
  }
  // The owner hears of a problem only they can fix (the dashboard's notice).
  await noteEmailProblem(sent.problem);
  // The problem only: the message can hold an address.
  if (RETRY.has(sent.problem)) throw new Error(`An automation email was not sent yet (${sent.problem}).`);
  throw new DontRetry(`An automation email was not sent (${sent.problem}).`);
}

/** A rule that changes the contact: what it settles as (`sent`: done), or null to try again. */
async function changeContact(db: PrismaClient, n: LoadedNotice, attempts: number): Promise<Settle | null> {
  const b = n.booking;
  try {
    const run = {noticeId: n.id, bookingId: b.id, hostId: hostIdsOf(b)[0] ?? null, service: b.appointment.title};
    return (await runContactAction(db, n.rule.action as unknown as ContactAction, run)) === 'done' ? 'sent' : 'skipped';
  } catch (error) {
    // The kind of error only: the database's own words can hold what was saved.
    const kind = (error as {code?: string} | null)?.code ?? (error as Error | null)?.name ?? 'error';
    const last = attempts >= NOTICE_MAX_ATTEMPTS;
    console.warn(`[automations] contact change ${n.id} for booking ${b.id} ${last ? 'failed' : `tried again later (try ${attempts})`}: ${kind}`.slice(0, 300));
    return last ? 'failed' : null;
  }
}

/** One notice: what it settles as, or null when it is left for a later try (or re-arm). */
async function workNotice(db: PrismaClient, n: LoadedNotice, batch: Batch, attempts: number, now: number): Promise<Settle | null> {
  const {people, replyTo, settings} = batch;
  const verdict = noticeVerdict({trigger: n.rule.trigger as Trigger, active: n.rule.active, armedFor: n.armedFor}, n.booking, now);
  // Moved and not re-armed yet: left for the drain to re-arm, but never held forever.
  if (verdict === 'wait') return attempts >= NOTICE_MAX_ATTEMPTS ? 'cancelled' : null;
  if (verdict) return verdict;
  // Staff cancelled it without telling the client: hosts and fixed addresses hear of it all the same.
  if (n.rule.recipient === 'guest' && cancelledQuietly(n.booking)) return 'skipped';
  // Its page answers nobody while ratings are off.
  if (n.rule.askRating && !batch.ratings) return 'cancelled';
  if (!holds(n, batch.visits) || batch.asked.has(n.id)) return 'skipped';
  if (n.rule.action) return changeContact(db, n, attempts);
  const forHost = n.rule.recipient === 'host';
  const b = n.booking;
  // As the built-in email about the same thing: a cancelled booking with a refund owed always reaches them.
  const topic = b.needsRefund && n.rule.trigger === 'cancelled' ? undefined : RULE_TOPICS[n.rule.trigger as Trigger];
  const to = forHost
    ? hostIdsOf(b).flatMap(id => (topic && !batch.wants(id, topic) ? [] : people.get(id)?.email || []))
    : n.rule.recipient === 'address'
    ? n.rule.address?.confirmedAt ? [n.rule.address.email] : []
    : [b.email ?? (b.userId ? people.get(b.userId)?.email : undefined)].filter((e): e is string => Boolean(e));
  if (!to.length) return 'skipped';
  if (comesBack(n) && !batch.yes.has(to[0]!.toLowerCase())) return 'skipped';
  try {
    // They asked for a text too: it goes with this reminder (texts.ts), once, whatever becomes of the email.
    if (n.rule.recipient === 'guest' && n.rule.trigger === 'before_start' && b.textPhone && settings.smsEnabled) await queueText(db, b.id, n.rule.id, b.startsAt);
    const language = n.rule.recipient === 'guest' ? bookingLanguage(b.locale, settings) : clientLanguage(SOURCE, settings);
    await sendRuleEmail(db, n, to, variablesFor(n, people, n.rule.recipient as Recipient, language), forHost, replyTo, language, batch);
    return 'sent';
  } catch (error) {
    const message = (error as Error)?.message ?? 'error';
    if (error instanceof DontRetry || attempts >= NOTICE_MAX_ATTEMPTS) {
      console.warn(`[automations] notice ${n.id} for booking ${b.id} failed: ${message}`.slice(0, 300));
      return 'failed';
    }
    console.warn(`[automations] notice ${n.id} for booking ${b.id} tried again later (try ${attempts}): ${message}`.slice(0, 300));
    return null;
  }
}

/**
 * Marks a batch in ONE statement. A row re-armed meanwhile (a reschedule, another version) is left as
 * it is now: the send was for the old start.
 */
async function settleNotices(db: Pick<PrismaClient, '$executeRaw'>, rows: Array<{id: bigint; version: number; status: Settle}>): Promise<void> {
  if (!rows.length) return;
  await db.$executeRaw`
    UPDATE "booking_notices" n SET "status" = u."s", "claimed_at" = NULL,
      "sent_at" = CASE WHEN u."s" = 'sent' THEN now() ELSE n."sent_at" END
    FROM unnest(${rows.map(r => r.id)}::bigint[], ${rows.map(r => r.version)}::int[], ${rows.map(r => r.status)}::text[]) AS u("id", "v", "s")
    WHERE n."id" = u."id" AND n."version" = u."v" AND n."status" = 'pending'`;
}

/** Sends due notices until none are due, `budgetMs` is spent or `maxPerRun` started. */
export async function drainNotices(db: PrismaClient, opts: NoticeDrainOptions = {}): Promise<NoticeDrainResult> {
  const now = opts.now ?? Date.now;
  const until = now() + (opts.budgetMs ?? NOTICE_BUDGET_MS);
  const batch = Math.max(1, opts.batch ?? NOTICE_BATCH);
  const concurrency = Math.max(1, opts.concurrency ?? NOTICE_CONCURRENCY);
  const maxPerRun = Math.max(1, opts.maxPerRun ?? NOTICE_MAX_PER_RUN);
  const out: NoticeDrainResult = {sent: 0, settled: 0, retrying: 0, more: false};
  let started = 0;
  for (;;) {
    if (now() >= until || started >= maxPerRun) {
      out.more = true;
      break;
    }
    const take = Math.min(batch, maxPerRun - started);
    const claimed = await claimNotices(db, take);
    started += claimed.length;
    if (!claimed.length) break;
    const attemptsOf = new Map(claimed.map(c => [String(c.id), Number(c.attempts)]));
    const loaded = await loadBatch(db, claimed.map(c => c.id));
    const {notices} = loaded;
    const settled: Array<{id: bigint; version: number; status: Settle}> = [];
    let next = 0;
    const worker = async () => {
      while (next < notices.length) {
        const n = notices[next++]!;
        const attempts = attemptsOf.get(String(n.id)) ?? 1;
        const status = await workNotice(db, n, loaded, attempts, now());
        if (status) settled.push({id: n.id, version: n.version, status});
        if (status === 'sent') out.sent++;
        else if (status) out.settled++;
        else out.retrying++;
      }
    };
    await Promise.all(Array.from({length: Math.min(concurrency, notices.length)}, worker));
    await settleNotices(db, settled);
    if (claimed.length < take) break;
  }
  return out;
}
