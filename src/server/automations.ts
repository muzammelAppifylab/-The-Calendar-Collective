import {Prisma} from '../generated/prisma/client';
import {TIMED_TRIGGERS, type Trigger, VARIABLES, type VariableName} from '../lib/automations';
import {sayWith} from '../lib/booking-page';
import {SiteKeyMissing} from '../platform/api';
import {DontRetry} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';
import {baseUrl, formatWhen, minutesOf, noticeHtml, PLATFORM_MEETING, RETRY, siteLink} from './booking-notices';
import {loadBookingSettings} from './routes/booking-settings';
import {appointmentLocationSelect, bookingLocationOf, isPlatformMeeting, whereLine} from './locations';
import {comingPath} from './attending';
import {ratePath} from './ratings';
import {kickEffects} from './effects';
import {noteEmailProblem, noteEmailSent} from './email-status';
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
}

const CONFIRMED_TRIGGERS: Trigger[] = ['booked', 'before_start', 'at_start', 'rescheduled', 'ended'];

/** The triggers that apply in this state, and those whose rows may be (re-)armed now. Pure. */
export function noticePlan(b: NoticeBooking): {applies: Trigger[]; arms: Trigger[]} {
  if (b.status === 'CONFIRMED') {
    const startMs = b.startsAt.getTime();
    const fresh = !b.confirmationSentAt;
    // (`no-show`: it was marked by mistake and put right, at the same time.)
    const moved = !fresh && !['confirmed', 'rescheduled', 'no-show'].some(kind => b.lastNotice === `${kind}:${startMs}`);
    const arms: Trigger[] = ['before_start', 'at_start', 'ended'];
    if (fresh) arms.push('booked');
    if (moved) arms.push('rescheduled');
    return {applies: CONFIRMED_TRIGGERS, arms};
  }
  if (b.status === 'CANCELLED') {
    // An unpaid hold that ran out was never confirmed to anyone (as the built-in cancelled email).
    const told = Boolean(b.confirmationSentAt) || b.cancelReason === 'invitee' || b.cancelReason === 'host';
    return told ? {applies: ['cancelled'], arms: ['cancelled']} : {applies: [], arms: []};
  }
  if (b.status === 'NO_SHOW') return {applies: ['no_show'], arms: ['no_show']};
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
      RETURNING n."status"
    ),
    cx AS (
      UPDATE "booking_notices" n SET "status" = 'cancelled', "claimed_at" = NULL
      WHERE n."booking_id" = ${b.id} AND n."status" = 'pending' AND n."rule_id" NOT IN (SELECT "id" FROM r)
      RETURNING n."id"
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
  rule: {select: {id: true, trigger: true, recipient: true, subject: true, body: true, active: true, askAttending: true, askRating: true}},
  booking: {
    select: {
      id: true,
      status: true,
      startsAt: true,
      endsAt: true,
      attendingAt: true,
      timezone: true,
      firstName: true,
      lastName: true,
      email: true,
      userId: true,
      hostId: true,
      locationKind: true,
      locationValue: true,
      appointment: {
        select: {slug: true, oneOff: true, title: true, ...appointmentLocationSelect, hostId: true, timezone: true},
      },
      hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: 20},
      syncs: {where: {target: PLATFORM_MEETING}, select: {status: true}, orderBy: {id: 'asc'}, take: 1},
    },
  },
} satisfies Prisma.BookingNoticeSelect;

type LoadedNotice = Prisma.BookingNoticeGetPayload<{select: typeof noticeSelect}>;
type Person = {email: string; name: string};

/** The batch's notices with their rules and bookings (one read), and the people they go to (one read). */
async function loadBatch(db: PrismaClient, ids: bigint[]): Promise<{notices: LoadedNotice[]; people: Map<number, Person>; replyTo: string | null; ratings: boolean; say: (text: string) => string}> {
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
  const users = userIds.size
    ? await db.user.findMany({where: {id: {in: [...userIds]}, status: 'active'}, select: {id: true, email: true, name: true}, take: userIds.size})
    : [];
  const reached = await withOwnerAddress(db, users);
  return {notices, people: new Map(reached.map(u => [u.id, {email: u.email, name: u.name}])), replyTo: settings.contactEmail, ratings: settings.ratingsEnabled, say: sayWith(settings)};
}

/** Everyone it is booked with: the booking's own host first, then every other host (collective). */
function hostIdsOf(b: LoadedNotice['booking']): number[] {
  const primary = b.hostId ?? b.appointment.hostId;
  return [...new Set([primary, ...b.hosts.map(h => h.hostId)].filter((id): id is number => typeof id === 'number' && id > 0))];
}

/** Why this notice should not go now (it settles as that), or null to send it. Pure. */
export function noticeVerdict(
  n: {trigger: Trigger; active: boolean; armedFor: Date | null},
  b: {status: string; startsAt: Date},
  now: number
): Settle | 'wait' | null {
  if (!n.active) return 'cancelled';
  const want = n.trigger === 'cancelled' ? 'CANCELLED' : n.trigger === 'no_show' ? 'NO_SHOW' : 'CONFIRMED';
  if (b.status !== want) return 'cancelled';
  // Moved since it was armed: the drain re-arms it for the new start (its outbox row is on its way).
  if (n.armedFor && n.armedFor.getTime() !== b.startsAt.getTime()) return 'wait';
  if (n.trigger === 'before_start' && now >= b.startsAt.getTime()) return 'skipped';
  if (n.trigger === 'at_start' && now >= b.startsAt.getTime() + AT_START_LATE_MS) return 'skipped';
  return null;
}

/** Each `{{tag}}`'s value for this booking, as one reader (the guest, or the hosts) gets it. */
export function variablesFor(n: LoadedNotice, people: Map<number, Person>, forHost: boolean, say: (text: string) => string = text => text): Record<VariableName, string> {
  const b = n.booking;
  const a = b.appointment;
  const account = b.userId ? people.get(b.userId) : undefined;
  const full = [b.firstName, b.lastName].filter(Boolean).join(' ') || account?.name || '';
  const first = b.firstName || full.split(' ')[0] || '';
  const hosts = hostIdsOf(b).flatMap(id => people.get(id) ?? []);
  // The location the booking chose; the guest never reads their own number in full (`whereLine`).
  const where = bookingLocationOf(b, a);
  const platform = isPlatformMeeting(where) && b.syncs[0]?.status !== 'skipped';
  return {
    invitee_name: full || 'there',
    invitee_first_name: first || 'there',
    event: a.title,
    when: formatWhen(b.startsAt, forHost ? a.timezone : b.timezone),
    duration: `${minutesOf(b)} minutes`,
    location: whereLine(where, {platform}, forHost, say),
    // The owner who hasn't given their name yet is "your host" to a client.
    host_name: joinNames(hosts.flatMap(h => hostNameFor(h.name) ?? [])) || (hosts.length ? (forHost ? 'your host' : say('your host')) : ''),
    booking_url: siteLink(a.oneOff ? '/' : `/book/${a.slug}/`),
  };
}

/** The button of a reminder that asks. */
const COMING = 'Yes, I’m coming';
/** The button of the email after a visit (Booking settings › Ratings). */
const RATE = 'Rate your visit';

/** The template every automation email declares: every variable (values always sent, empty or not). */
const TEMPLATE_VARIABLES = VARIABLES.map(v => ({name: v.name}));

/**
 * One automation email: the rule's subject and body as a TEMPLATE (the html made from the rule's own
 * text, escaped once; the values are the platform's to fill and escape). Hosts get a link to their
 * dashboard under it. Throws to retry (busy, today's limit); DontRetry when retrying can't help.
 */
async function sendRuleEmail(n: LoadedNotice, to: string[], variables: Record<string, string>, forHost: boolean, replyTo: string | null): Promise<void> {
  // A client's button: "Yes, I'm coming" on a reminder that asks (until they said so), "Rate your visit" after one. The link is
  // each booking's own: a value.
  const coming = !forHost && n.rule.askAttending && n.rule.trigger === 'before_start' && !n.booking.attendingAt ? await comingPath(n.booking.id, n.booking.startsAt) : null;
  const rate = !forHost && n.rule.askRating ? await ratePath(n.booking.id) : null;
  const ask = coming ? {name: 'coming', label: COMING, path: coming} : rate ? {name: 'rating', label: RATE, path: rate} : null;
  const link = forHost ? siteLink('/dashboard/bookings') : ask ? `{{${ask.name}_url}}` : null;
  const text = !link ? n.rule.body : `${n.rule.body}\n\n${ask ? `${ask.label}: ` : ''}${link}`;
  let sent: Awaited<ReturnType<typeof sendEmail>>;
  try {
    sent = await sendEmail(baseUrl(), {
      to,
      subject: n.rule.subject,
      text,
      html: noticeHtml(n.rule.body, [], link, ask?.label),
      template: ask
        ? {ref: `automation-${n.rule.id}-${ask.name}`, variables: [...TEMPLATE_VARIABLES, {name: `${ask.name}_url`, url: true}]}
        : {ref: `automation-${n.rule.id}`, variables: TEMPLATE_VARIABLES},
      variables: ask ? {...variables, [`${ask.name}_url`]: siteLink(ask.path)} : variables,
      tags: ['booking', 'automation'],
      // A client's reply goes to the business (Booking settings › Contact details).
      ...(replyTo && !forHost ? {replyTo} : {}),
      idempotencyKey: `booking-${n.booking.id}-notice-${n.rule.id}-v${n.version}-${forHost ? 'hosts' : 'guest'}`,
    });
  } catch (error) {
    if (error instanceof SiteKeyMissing) {
      console.warn('[automations] email not sent: no Site Key here');
      return;
    }
    throw error;
  }
  if (sent.ok) return void (await noteEmailSent());
  // The owner hears of a problem only they can fix (the dashboard's notice).
  await noteEmailProblem(sent.problem);
  // The problem only: the message can hold an address.
  if (RETRY.has(sent.problem)) throw new Error(`An automation email was not sent yet (${sent.problem}).`);
  throw new DontRetry(`An automation email was not sent (${sent.problem}).`);
}

/** One notice: what it settles as, or null when it is left for a later try (or re-arm). */
async function workNotice(n: LoadedNotice, people: Map<number, Person>, attempts: number, now: number, {replyTo, ratings, say}: {replyTo: string | null; ratings: boolean; say: (text: string) => string}): Promise<Settle | null> {
  const verdict = noticeVerdict({trigger: n.rule.trigger as Trigger, active: n.rule.active, armedFor: n.armedFor}, n.booking, now);
  // Moved and not re-armed yet: left for the drain to re-arm, but never held forever.
  if (verdict === 'wait') return attempts >= NOTICE_MAX_ATTEMPTS ? 'cancelled' : null;
  if (verdict) return verdict;
  // Its page answers nobody while ratings are off.
  if (n.rule.askRating && !ratings) return 'cancelled';
  const forHost = n.rule.recipient === 'host';
  const b = n.booking;
  const to = forHost
    ? hostIdsOf(b).flatMap(id => people.get(id)?.email || [])
    : [b.email ?? (b.userId ? people.get(b.userId)?.email : undefined)].filter((e): e is string => Boolean(e));
  if (!to.length) return 'skipped';
  try {
    await sendRuleEmail(n, to, variablesFor(n, people, forHost, say), forHost, replyTo);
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
    const {notices, people, ...how} = await loadBatch(db, claimed.map(c => c.id));
    const settled: Array<{id: bigint; version: number; status: Settle}> = [];
    let next = 0;
    const worker = async () => {
      while (next < notices.length) {
        const n = notices[next++]!;
        const attempts = attemptsOf.get(String(n.id)) ?? 1;
        const status = await workNotice(n, people, attempts, now(), how);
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
