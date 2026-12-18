import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {
  ANSWER_EMAIL_RE,
  ANSWER_LINE_MAX,
  ANSWER_NUMBER_RE,
  ANSWER_URL_RE,
  APPOINTMENT_TYPES,
  type BookingAnswer,
  type CalendarBookings,
  BOOKING_FILTERS,
  BOOKING_LIMITS as L,
  BOOKING_STATUSES,
  changeWindowText,
  cutoffText,
  type BookingAdminDetail,
  type BookingAdminRow,
  type BookingFilter,
  type BookingsPage,
  type BookingStatus,
  type BookingView,
  isLocationKind,
  LINK_TOKEN_RE,
  type MyBooking,
  normalizePhone,
  QUESTION_KINDS,
  type QuestionKind,
  SLUG_RE,
  type AppointmentType,
} from '../../lib/booking';
import {cleanHostNote, CONTACT_LIMITS} from '../../lib/contacts';
import {audit, normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {subjectHash} from '../../platform/auth/keys';
import {config} from '../../platform/config';
import type {PrismaClient} from '../../platform/db';
import {can as canFor, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import {meetingLink, startMeeting} from '../../platform/meetings';
import {createCheckout, isSitePath, listGateways} from '../../platform/payments';
import type {Viewer} from '../../platform/types';
import {bookingIcs} from '../../domain/ics';
import {joinPath, managePath, MANAGE_TOKEN_RE, PLATFORM_MEETING} from '../booking-notices';
import {appointmentLocationSelect, bookingLocationOf, calendarLocation, forInvitee, isPlatformMeeting, type StoredLocation} from '../locations';
import {enqueueFrom, kickEffects} from '../effects';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {addDays, computeSlots, daysBetween, dateIn, freeHostsAt, isCalendarDate, isTimeZone, NO_LIMITS, periodsOf, rankHosts, weekdayOf, zonedToUtc} from '../slots';
import {releaseHosts} from '../pool';
import {
  calendarKeysOf,
  cutoffMinOf,
  guestsAllowed,
  isOverlapError,
  isPooled,
  type LiveAppointment,
  loadIntervals,
  loadLiveAppointment,
  organizerOf,
  poolMembers,
  slotRulesOf,
} from './appointments';
import {loadBookingSettings} from './booking-settings';
import {type LinkProblem, linkProblem} from './one-off-links';

/**
 * Bookings (docs/API.md has every request and answer).
 *
 * Public (rate limited per IP):
 *   POST /site-api/bookings                                  book a slot (guest or signed in; paid → checkout)
 *   GET  /site-api/bookings/by-token/:token                  the invitee's booking (the emailed manage link)
 *   POST /site-api/bookings/by-token/:token/cancel           cancel {reason?} (until the appointment's cutoff, default 4 h before the start)
 *   POST /site-api/bookings/by-token/:token/reschedule       move to another free slot (same cutoff)
 *   GET  /site-api/bookings/by-token/:token/invite.ics       the calendar file (the invitee's token, or a guest's)
 *   GET  /site-api/bookings/by-token/:token/join             the platform meeting (the invitee's token, or a guest's)
 * Signed in:
 *   GET  /site-api/bookings/mine?before=                     my bookings
 *   POST /site-api/bookings/mine/:id/cancel                  cancel one of mine {reason?} (same cutoff)
 * Staff (`site:booking:read` / `_own`; changes `site:booking:manage` / `_own`; own = appointments they host):
 *   GET  /site-api/bookings/admin?when=&from=&to=&tz=&type=&status=&appointmentId=&search=&cursor=
 *   GET  /site-api/bookings/admin/:id
 *   POST /site-api/bookings/admin/:id/no-show
 *   POST /site-api/bookings/admin/:id/cancel                  {reason?}: at any time (no cutoff for staff)
 *   PUT  /site-api/bookings/admin/:id/note                    {note}: the hosts' own note (a host of it, or `site:booking:manage`)
 *
 * Seats are taken with ONE conditional statement under a per-host advisory lock (a short
 * transaction: lock, free the host's lapsed holds, then one CTE that checks the seat, the host's
 * other time (bookings and time off) and the meeting limits and inserts the booking and its `booking_hosts` interval), so
 * two people can never take the last seat at once. The GiST exclusion constraint on
 * `booking_hosts` is the backstop no code path can get around (`23P01` → 409).
 * A booking through a single-use link (`link`, routes/one-off-links.ts) spends one of the link's uses
 * in that SAME statement (`uses < max_uses AND expires_at > now()`, only when the seat is free), so
 * twenty people racing on one link make one booking; used up or expired → 410, unknown → 404.
 *
 * Locations and durations (step 2.4): a booking names one of the appointment's locations (`location`:
 * its position, or its kind) and one of its durations (`duration`, default: the first); the invitee's
 * own number (`phone`, E.164) when they chose "the host calls you". The booking keeps the kind and its
 * value (`bookings.location_kind` / `location_value`) and its interval is that long. A reschedule keeps
 * both: the same location and the same length, at the new time.
 *
 * Guests, cancel reason, cutoff (step 2.5): a booking may name up to 10 guests (`guests`: addresses,
 * lower-cased, each once, never the booker's own), only on a one-to-one appointment that allows them;
 * they are inserted by the booking's own statement (`booking_guests`). Guests get the booking's emails
 * from the outbox drain, never its manage link. A public form must not become a way to mail strangers:
 * each guest address counts toward its own limit (`guestInvite`, 3 an hour, whoever adds it) and the
 * guests of one request toward the IP's budget (`guests`, 20 an hour, one row with `weight`), in the SAME
 * rate-limit statement as the booking's own. The invitee's own cancel and reschedule close
 * `appointments.cancel_cutoff_min` minutes before the start (null = 240), read in the statement that
 * makes the change; staff cancel at any time. A cancel may carry a reason (`reason`, 500 characters,
 * kept in `bookings.cancel_note`; `cancel_reason` keeps who cancelled).
 */

const PAGE_SIZE = 25;

/** `can` for a route context (its variables are wider than the guard expects). */
const can = (c: Context, codename: string) => canFor(c as unknown as Context<{Variables: {viewer: Viewer}}>, codename);
const MINUTE = 60_000;
const HOLD_MS = L.paymentHoldMin * MINUTE;
const ACTIVE_STATUSES = ['CONFIRMED', 'PENDING_PAYMENT'];
const PHONE_RE = /^[+()0-9\s.-]{5,32}$/;

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/* ------------------------------ rate limit ------------------------------ */

const LIMITS = {
  book: {max: 10, windowMin: 10},
  manage: {max: 20, windowMin: 10},
  guestEmail: {max: 3, windowMin: 60},
  /** One added guest's address (whoever adds it): the emails it may get an hour. */
  guestInvite: {max: 3, windowMin: 60},
  /** Guests added from one IP an hour (one row per booking, `weight` = its guests). */
  guests: {max: 20, windowMin: 60},
} as const;
/** `weight`: how many sends it stands for (1 by default). */
type Attempt = {kind: keyof typeof LIMITS; key?: string; weight?: number};

async function ipHashOf(c: Context): Promise<string> {
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const secret = config.jwtSecret;
  return secret ? subjectHash(secret, 'ip', ip) : sha256Hex(`booking-ip:${ip}`);
}

/**
 * Records these attempts and says whether any is over its limit. ONE statement, however many.
 * `key` (a guest's email, lowercased) limits per address, so one person can't be mailed in bulk
 * through this form; without it the attempt counts for the IP.
 */
async function overLimit(c: Context, db: PrismaClient, ...attempts: Attempt[]): Promise<boolean> {
  const rows = await Promise.all(
    attempts.map(async ({kind, key}) => ({
      kind,
      hash:
        key === undefined
          ? await ipHashOf(c)
          : config.jwtSecret
            ? await subjectHash(config.jwtSecret, 'booking-email', key)
            : await sha256Hex(`booking-email:${key}`),
      since: new Date(Date.now() - LIMITS[kind].windowMin * MINUTE),
      max: LIMITS[kind].max,
    }))
  );
  const weights = attempts.map(a => Math.max(1, Math.min(100, Math.trunc(a.weight ?? 1))));
  // The CTE's insert is not visible to the sums: each is the attempts BEFORE this one, plus this one's weight.
  const over = Prisma.join(
    rows.map(
      (r, i) =>
        Prisma.sql`(SELECT coalesce(sum("weight"), 0) FROM "booking_attempts" WHERE "kind" = ${r.kind} AND "ip_hash" = ${r.hash} AND "created_at" > ${r.since}) + ${weights[i]!} > ${r.max}`
    ),
    ' OR '
  );
  const result = await db.$queryRaw<{over: boolean}[]>`
    WITH ins AS (INSERT INTO "booking_attempts" ("kind", "ip_hash", "weight") VALUES ${Prisma.join(rows.map((r, i) => Prisma.sql`(${r.kind}, ${r.hash}, ${weights[i]!}::smallint)`))} RETURNING "id")
    SELECT (${over}) AS over`;
  return result[0]?.over === true;
}

const tooMany = (c: Context) => {
  c.header('Retry-After', '600');
  return c.json(problem('rate_limited', 'Too many tries from here. Wait a few minutes and try again.'), 429);
};

/* ---------------------------- seats, atomically ---------------------------- */

/** The advisory lock of a calendar: a host's (`users.id`), or an appointment's own when it has no host (key = −id). */
const lockArgs = (key: number): [number, number] => (key > 0 ? [1, key] : [2, -key]);

/**
 * SQL: blocking locks on these calendars, in ascending order, in ONE statement (`unnest` yields the
 * array in order). Collective bookings lock every host this way and a one-host booking holds one lock,
 * so no two of them can each wait for the other: no deadlock.
 */
function lockAll(keys: readonly number[]): Prisma.Sql {
  if (keys.length === 1) {
    const [k1, k2] = lockArgs(keys[0]!);
    return Prisma.sql`SELECT pg_advisory_xact_lock(${k1}::int, ${k2}::int)`;
  }
  const sorted = [...keys].sort((x, y) => x - y);
  return Prisma.sql`SELECT count(pg_advisory_xact_lock(1, k."host")) FROM unnest(${sorted}::int[]) AS k("host")`;
}

/** Round robin tries at most this many free hosts (each a try-lock that never waits). */
const ROUND_ROBIN_TRIES = 5;

const isUniqueViolation = (error: unknown) => {
  const e = error as {code?: unknown; meta?: {code?: unknown; driverAdapterError?: {cause?: {originalCode?: unknown; kind?: unknown}}}; message?: unknown} | null;
  return (
    e?.code === 'P2002' ||
    e?.meta?.code === '23505' ||
    e?.meta?.driverAdapterError?.cause?.originalCode === '23505' ||
    e?.meta?.driverAdapterError?.cause?.kind === 'UniqueConstraintViolation' ||
    (typeof e?.message === 'string' && /23505|unique constraint/i.test(e.message))
  );
};

interface NewBooking {
  start: Date;
  end: Date;
  userId: number | null;
  email: string | null;
  firstName: string;
  lastName: string;
  status: 'CONFIRMED' | 'PENDING_PAYMENT';
  timezone: string;
  answers: BookingAnswer[];
  priceKey: string | null;
  holdExpiresAt: Date | null;
  /** SHA-256 of the single-use link it is booked through; null = the appointment's own page. */
  linkHash: string | null;
  /** The location chosen, with its value as it is now (the invitee's number for PHONE_INVITEE). */
  location: StoredLocation;
  /** The guests' addresses (lower-cased, each once, at most 10), in order. */
  guests: string[];
}

/** Why a booking or a move was refused inside its transaction (thrown: it rolls the attempt and its key back). */
class Refused extends Error {
  constructor(readonly reason: 'slot' | 'limit' | 'already' | LinkProblem) {
    super(reason);
  }
}

/** `link`: the single-use link as the statement found it (before its own use): `ok`, `used`, `expired`; null = none. */
type CheckRow = {id: number | null; has_seat: boolean | null; clash: boolean | null; over_limit: boolean | null; dup: boolean | null; link?: string | null};

const MINUTE_MASK = 4294967295;

type Db = PrismaClient | Prisma.TransactionClient;
const isClient = (db: Db): db is PrismaClient => '$transaction' in db;

/** Runs `work` in a transaction: the caller's when it is already in one (an idempotent attempt), else a new one. */
async function inTransaction<T>(db: Db, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return isClient(db) ? db.$transaction(work) : work(db);
}

/**
 * SQL: what stands in the way of a seat of `a` at [start, end) on each of the calendars `keys`, ignoring
 * booking `except`. Common table expressions `ap`, `s` (one row per calendar) and `chk`: `has_seat` (on
 * every calendar), `clash` (any calendar's other bookings or busy time, buffers included), `over_limit`
 * (any host's meeting limits, or this appointment's on that host) and `dup`. Read under the calendars'
 * locks, each on its GiST indexes (`host_id = k.host`: that host's rows only), with the limits read fresh
 * from the tables. `guestEmail`: the "one per email" rule for an address that belongs to an account.
 */
/** The time a meeting at [start, end) blocks: its buffers included. */
const spanOf = (a: LiveAppointment, start: Date, end: Date) => ({
  lo: new Date(start.getTime() - a.bufferBeforeMin * MINUTE),
  hi: new Date(end.getTime() + a.bufferAfterMin * MINUTE),
});

function seatChecks(a: LiveAppointment, keys: readonly number[], start: Date, end: Date, except: number, guestEmail: string | null) {
  const {lo, hi} = spanOf(a, start, end);
  const seat = Prisma.sql`((${a.id}::bigint << 32) | ${Math.floor(start.getTime() / MINUTE)}::bigint)`;
  const live = Prisma.sql`h."host_id" = k."host" AND h."active" AND (h."hold_until" IS NULL OR h."hold_until" > now()) AND h."booking_id" <> ${except}`;
  const near = Prisma.sql`tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)`;
  const rules = slotRulesOf(a);
  const hostLimits = isPooled(a) ? a.pool.map(p => p.hostLimits) : [rules.hostLimits];
  const limited = [rules.limits ?? NO_LIMITS, ...hostLimits.map(l => l ?? NO_LIMITS)].some(l => l.day || l.week || l.month);
  let overLimitSql = Prisma.sql`false`;
  if (limited) {
    // Meetings (distinct seats) that START in the day, week and month of `start`, in the appointment's zone.
    const p = periodsOf(dateIn(start, a.timezone), a.timezone);
    const min = (d: Date) => Math.floor(d.getTime() / MINUTE);
    const from = new Date(Math.min(p.week.start.getTime(), p.month.start.getTime()));
    const to = new Date(Math.max(p.week.end.getTime(), p.month.end.getTime()));
    const n = (only: Prisma.Sql, period: {start: Date; end: Date}) =>
      Prisma.sql`count(DISTINCT x."seat_key") FILTER (WHERE ${only} AND x."m" >= ${min(period.start)} AND x."m" < ${min(period.end)})`;
    const mine = Prisma.sql`x."appt" = ${a.id}`;
    const all = Prisma.sql`true`;
    overLimitSql = Prisma.sql`EXISTS (
      SELECT 1 FROM (
        SELECT ${n(mine, p.day)} AS a_day, ${n(mine, p.week)} AS a_week, ${n(mine, p.month)} AS a_month,
          ${n(all, p.day)} AS h_day, ${n(all, p.week)} AS h_week, ${n(all, p.month)} AS h_month
        FROM (
          SELECT h."seat_key", h."seat_key" >> 32 AS "appt", h."seat_key" & ${MINUTE_MASK}::bigint AS "m"
          FROM "booking_hosts" h
          WHERE ${live} AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${from}::timestamptz, ${to}::timestamptz)
        ) x
      ) n
      LEFT JOIN "host_profiles" hp ON hp."user_id" = k."host"
      WHERE n.a_day >= ap."max_per_day" OR n.a_week >= ap."max_per_week" OR n.a_month >= ap."max_per_month"
        OR n.h_day >= hp."max_per_day" OR n.h_week >= hp."max_per_week" OR n.h_month >= hp."max_per_month"
    )`;
  }
  const dup = guestEmail
    ? Prisma.sql`EXISTS (
        SELECT 1 FROM "users" u JOIN "bookings" x ON x."user_id" = u."id"
        WHERE u."email" = ${guestEmail} AND x."appointment_id" = ${a.id}
          AND (x."status" = 'CONFIRMED' OR (x."status" = 'PENDING_PAYMENT' AND x."hold_expires_at" > now())))`
    : Prisma.sql`false`;
  const ctes = Prisma.sql`
    ap AS (SELECT "capacity", "max_per_day", "max_per_week", "max_per_month", "cancel_cutoff_min" FROM "appointments" WHERE "id" = ${a.id}),
    s AS (
      SELECT k."host", ap."capacity",
        (SELECT count(*) FROM "booking_hosts" h WHERE ${live} AND h."seat_key" = ${seat} AND ${near})::int AS taken,
        EXISTS (SELECT 1 FROM "booking_hosts" h WHERE ${live} AND h."seat_key" <> ${seat} AND ${near})
          OR EXISTS (
            SELECT 1 FROM "busy_blocks" bb
            WHERE bb."host_id" = k."host" AND tstzrange(bb."starts_at", bb."ends_at") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)
          ) AS clash,
        ${overLimitSql} AS over
      FROM unnest(${[...keys]}::int[]) AS k("host") CROSS JOIN ap
    ),
    chk AS (
      SELECT bool_and(s.taken < s."capacity") AS has_seat, bool_or(s.clash) AS clash, bool_or(s.taken = 0 AND s.over) AS over_limit, ${dup} AS dup
      FROM s
    )`;
  return {ctes, lo, hi, seat};
}

/**
 * SQL (common table expressions): frees the holds that ran out on these calendars where they would be in
 * the way of [lo, hi) (the exclusion constraint can't look at the clock), and the booker's own lapsed
 * holds on this appointment (so the "one per email" index lets them book again; a round-robin one gives
 * its count back). Only while `gate` is true (round robin: the try-lock was won).
 */
function freeHolds(a: LiveAppointment, keys: readonly number[], lo: Date, hi: Date, who: {userId: number | null; email: string | null} | null, gate = Prisma.sql`true`) {
  const mine = who
    ? Prisma.sql`
      mine AS (
        UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'payment_timeout', "cancelled_at" = now(),
          "hold_expires_at" = NULL, "version" = "version" + 1, "updated_at" = now()
        WHERE "status" = 'PENDING_PAYMENT' AND "hold_expires_at" < now() AND "appointment_id" = ${a.id}
          AND ("user_id" = ${who.userId}::int OR "email" = ${who.email}) AND ${gate}
        RETURNING "id"
      ),
      ${releaseHosts(Prisma.sql`mine`)},`
    : Prisma.empty;
  const notMine = who ? Prisma.sql`AND h."booking_id" NOT IN (SELECT "id" FROM mine)` : Prisma.empty;
  return Prisma.sql`${mine}
    nearby AS (
      UPDATE "booking_hosts" h SET "active" = false
      FROM (
        SELECT f."booking_id", f."host_id"
        FROM unnest(${[...keys]}::int[]) AS k("host")
        CROSS JOIN LATERAL (
          SELECT "booking_id", "host_id" FROM "booking_hosts"
          WHERE "host_id" = k."host" AND "active" AND "hold_until" <= now()
            AND tstzrange("blocked_from", "blocked_to") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)
          LIMIT 1000
        ) f
      ) f
      WHERE h."booking_id" = f."booking_id" AND h."host_id" = f."host_id" AND ${gate} ${notMine}
      RETURNING h."booking_id"
    )`;
}

/** The backstop: another path made the time overlap after all (`23P01`) → refused as taken. */
async function backstop<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isOverlapError(error)) throw new Refused('slot');
    throw error;
  }
}

/**
 * Blocking locks on `keys`, the hold sweep, then the CTE: one transaction (or the caller's), its row.
 * A new transaction is sent as one batch: lock, sweep, CTE.
 */
async function underLocks(db: Db, a: LiveAppointment, keys: readonly number[], free: Prisma.Sql, cte: Prisma.Sql): Promise<CheckRow | undefined> {
  const sweep = Prisma.sql`WITH ${free} SELECT 1`;
  return backstop(async () => {
    if (isClient(db)) {
      const [, , rows] = await db.$transaction([db.$executeRaw(lockAll(keys)), db.$executeRaw(sweep), db.$queryRaw<CheckRow[]>(cte)]);
      return rows[0];
    }
    // Already inside a transaction (an idempotent attempt): the locks last until it commits.
    await db.$executeRaw(lockAll(keys));
    await db.$executeRaw(sweep);
    return (await db.$queryRaw<CheckRow[]>(cte))[0];
  });
}

/**
 * Round robin, race-safe (design §4): the free hosts in `order`, each behind `pg_try_advisory_xact_lock`
 * (one statement with its hold sweep): a host someone else is booking right now is skipped, never
 * waited for, so round robin can't deadlock. The first whose CTE takes the seat wins; all taken or
 * locked → `Refused` (409 "just taken"). One transaction (or the caller's).
 */
async function firstFree(
  db: Db,
  a: LiveAppointment,
  order: readonly number[],
  span: {lo: Date; hi: Date},
  who: {userId: number | null; email: string | null} | null,
  cte: (key: number) => Prisma.Sql,
  viaLink = false
): Promise<number> {
  if (!order.length) throw new Refused('slot');
  return backstop(() =>
    inTransaction(db, async tx => {
      let last: Refused['reason'] = 'slot';
      for (const key of order.slice(0, ROUND_ROBIN_TRIES)) {
        const [k1, k2] = lockArgs(key);
        const [lock] = await tx.$queryRaw<{got: boolean}[]>`
          WITH l AS (SELECT pg_try_advisory_xact_lock(${k1}::int, ${k2}::int) AS got),
          ${freeHolds(a, [key], span.lo, span.hi, who, Prisma.sql`(SELECT got FROM l)`)}
          SELECT got FROM l`;
        if (!lock?.got) continue;
        const row = (await tx.$queryRaw<CheckRow[]>(cte(key)))[0];
        if (row?.id) return row.id;
        const bad = viaLink ? linkRefusal(row) : null;
        if (bad) throw bad;
        if (row?.dup) throw new Refused('already');
        if (row?.over_limit) last = 'limit';
      }
      throw new Refused(last);
    })
  );
}

/**
 * A booking through a link that made nothing: the link's own problem first (unknown, used up, expired),
 * then, when the seat was free, the link must have been used meanwhile; null = the seat's problem.
 */
function linkRefusal(row: CheckRow | undefined): Refused | null {
  if (!row || row.link === null || row.link === undefined) return new Refused('link_not_found');
  if (row.link === 'used') return new Refused('link_used');
  if (row.link === 'expired') return new Refused('link_expired');
  const free = row.has_seat && !row.clash && !row.over_limit && !row.dup;
  return free ? new Refused('link_used') : null;
}

const refusal = (row: CheckRow | undefined, viaLink = false): Refused =>
  (viaLink ? linkRefusal(row) : null) ?? new Refused(row?.dup ? 'already' : row?.over_limit ? 'limit' : 'slot');

/**
 * Round robin's order for a meeting at `start` (read fresh, ONE query: the pool's intervals and counts):
 * the free hosts that may be given it (`EQUAL`: not 3+ ahead), by priority, then least recently given
 * one, then at random. `keep`: a booking being moved stays with its host when that host is free then.
 */
async function roundRobinOrder(db: Db, a: LiveAppointment, start: Date, end: Date, now: Date, except = 0, keep: number | null = null): Promise<number[]> {
  const loaded = await loadIntervals(db as PrismaClient, a, {start, end}, except);
  const rules = slotRulesOf(a, Math.round((end.getTime() - start.getTime()) / MINUTE));
  const free = new Set(freeHostsAt(rules, poolMembers(a, loaded.standings), loaded.intervals, start, now));
  const ranked = rankHosts(loaded.standings.filter(s => free.has(s.userId))).map(s => s.userId);
  if (keep && isPooled(a) && a.pool.some(p => p.userId === keep)) {
    const member = a.pool.find(p => p.userId === keep)!;
    if (freeHostsAt(rules, [{key: keep, hostLimits: member.hostLimits}], loaded.intervals, start, now).length) return [keep, ...ranked.filter(k => k !== keep)];
  }
  return ranked;
}

/**
 * Inserts the booking and its interval(s) if the seat is still free and no limit is reached; its id,
 * else `Refused`. One host: its lock. Collective: every pool host's lock (ascending) and ONE statement
 * that checks them all and writes a `booking_hosts` row per host. Round robin: `firstFree`, and the
 * winner's count (+1, `last_assigned_at`) in the same statement.
 */
async function insertIfFree(db: Db, a: LiveAppointment, b: NewBooking): Promise<number> {
  const who = {userId: b.userId, email: b.email};
  const insert = (keys: readonly number[], bookingHost: number | null, roundRobin: boolean) => {
    const {ctes, lo, hi, seat} = seatChecks(a, keys, b.start, b.end, 0, b.userId ? null : b.email);
    const now = new Date();
    const counted = roundRobin ? now : null;
    const free = Prisma.sql`chk.has_seat AND NOT chk.clash AND NOT chk.over_limit AND NOT chk.dup`;
    // Through a single-use link: one of its uses, taken only when the seat is free (the row lock queues
    // racers on the same link; the loser re-reads `uses` and gets nothing). The booking needs it.
    const link = b.linkHash
      ? {
          cte: Prisma.sql`lk AS (
        UPDATE "one_off_links" SET "uses" = "uses" + 1
        WHERE "token_hash" = ${b.linkHash} AND "appointment_id" = ${a.id} AND "uses" < "max_uses" AND "expires_at" > now()
          AND (SELECT ${free} FROM chk)
        RETURNING "id"
      ),`,
          gate: Prisma.sql`AND EXISTS (SELECT 1 FROM lk)`,
          state: Prisma.sql`(SELECT CASE WHEN l."uses" >= l."max_uses" THEN 'used' WHEN l."expires_at" <= now() THEN 'expired' ELSE 'ok' END
        FROM "one_off_links" l WHERE l."token_hash" = ${b.linkHash} AND l."appointment_id" = ${a.id})`,
        }
      : {cte: Prisma.empty, gate: Prisma.empty, state: Prisma.sql`NULL::text`};
    const sql = Prisma.sql`
      WITH ${ctes},
      ${link.cte}
      b AS (
        INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "user_id", "email", "first_name", "last_name",
          "status", "timezone", "answers", "price_key", "hold_expires_at", "host_id", "location_kind", "location_value", "created_at", "updated_at")
        SELECT ${a.id}, ${b.start}, ${b.end}, ${b.userId}::int, ${b.email}, ${b.firstName}, ${b.lastName},
          ${b.status}, ${b.timezone}, ${JSON.stringify(b.answers)}::jsonb, ${b.priceKey}, ${b.holdExpiresAt}::timestamptz, ${bookingHost}::int,
          ${b.location.kind}, ${b.location.value}, ${now}, ${now}
        FROM chk WHERE ${free} ${link.gate}
        RETURNING "id", "version", "status"
      ),
      hb AS (
        INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active", "hold_until", "counted_at")
        SELECT b."id", k."host", ${a.id}, ${lo}, ${hi}, ${seat}, true, ${b.holdExpiresAt}::timestamptz, ${counted}::timestamptz
        FROM b CROSS JOIN unnest(${[...keys]}::int[]) AS k("host")
        RETURNING "booking_id"
      ),${
        b.guests.length
          ? Prisma.sql`
      -- Its guests, in the order given (step 2.5).
      gs AS (
        INSERT INTO "booking_guests" ("booking_id", "position", "email")
        SELECT b."id", g."position" - 1, g."email"
        FROM b CROSS JOIN unnest(${b.guests}::text[]) WITH ORDINALITY AS g("email", "position")
        RETURNING "booking_id"
      ),`
          : Prisma.empty
      }
      ${
        roundRobin
          ? Prisma.sql`rr AS (
        UPDATE "appointment_hosts" SET "rr_count" = "rr_count" + 1, "last_assigned_at" = ${now}
        WHERE "appointment_id" = ${a.id} AND "user_id" = ${keys[0]!} AND EXISTS (SELECT 1 FROM b)
        RETURNING "user_id"
      ),`
          : Prisma.empty
      }
      -- Its effects (meeting, emails, reminder) are queued with it; a paid one's once it is paid.
      fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM b WHERE "status" = 'CONFIRMED')`)})
      SELECT (SELECT "id" FROM b) AS id, chk.has_seat, chk.clash, chk.over_limit, chk.dup, ${link.state} AS link FROM chk`;
    return {sql, lo, hi};
  };

  if (isPooled(a) && a.assignment === 'ROUND_ROBIN') {
    // Inside the caller's transaction when there is one: a replayed key never reaches here.
    const order = await roundRobinOrder(db, a, b.start, b.end, new Date());
    return firstFree(db, a, order, spanOf(a, b.start, b.end), who, key => insert([key], key, true).sql, b.linkHash !== null);
  }
  const keys = calendarKeysOf(a);
  if (!keys.length) throw new Refused('slot');
  const {sql, lo, hi} = insert(keys, isPooled(a) ? organizerOf(a) : a.hostId, false);
  const row = await underLocks(db, a, keys, freeHolds(a, keys, lo, hi, who), sql);
  if (!row?.id) throw refusal(row, b.linkHash !== null);
  return row.id;
}

/**
 * Moves a CONFIRMED booking if the new seat is free, no limit is reached and the old start is past the
 * cutoff, in ONE statement: the booking (version + 1, its host, `rescheduled_at` for analytics) and its interval(s). One host: its lock.
 * Collective: every pool host's lock; the booking's rows follow the pool as it is now. Round robin: its
 * host keeps it when free at the new time, else the next free host by the usual order takes it (the
 * count moves with it: −1 for the old host when it was counted since the reset, +1 for the new one).
 */
async function moveIfFree(db: PrismaClient, a: LiveAppointment, booking: {id: number; hostId: number | null}, start: Date, end: Date, timezone: string | null): Promise<void> {
  const move = (keys: readonly number[], bookingHost: number | null, roundRobin: boolean) => {
    const {ctes, lo, hi, seat} = seatChecks(a, keys, start, end, booking.id, null);
    const key = keys[0]!;
    const counted = roundRobin ? Prisma.sql`now()` : Prisma.sql`NULL::timestamptz`;
    const sql = Prisma.sql`
      WITH ${ctes},
      m AS (
        UPDATE "bookings" SET "starts_at" = ${start}, "ends_at" = ${end}, "timezone" = COALESCE(${timezone}, "timezone"),
          "host_id" = ${bookingHost}::int, "version" = "version" + 1, "reminder_sent_at" = NULL, "rescheduled_at" = now(), "updated_at" = now()
        WHERE "id" = ${booking.id} AND "status" = 'CONFIRMED'
          -- The invitee's cutoff, read fresh from the appointment (null = 240 minutes).
          AND "starts_at" > now() + make_interval(mins => COALESCE((SELECT "cancel_cutoff_min" FROM ap), ${L.changeCutoffMin}))
          AND (SELECT chk.has_seat AND NOT chk.clash AND NOT chk.over_limit FROM chk)
        RETURNING "id", "version"
      ),
      ${
        roundRobin
          ? Prisma.sql`rel AS (
        UPDATE "appointment_hosts" ah SET "rr_count" = GREATEST(ah."rr_count" - 1, 0)
        FROM "booking_hosts" bh
        WHERE bh."booking_id" IN (SELECT "id" FROM m) AND bh."host_id" <> ${key}
          AND ah."appointment_id" = bh."appointment_id" AND ah."user_id" = bh."host_id" AND bh."counted_at" >= ah."counts_since"
        RETURNING ah."user_id"
      ),
      cnt AS (
        UPDATE "appointment_hosts" SET "rr_count" = "rr_count" + 1, "last_assigned_at" = now()
        WHERE "appointment_id" = ${a.id} AND "user_id" = ${key} AND EXISTS (SELECT 1 FROM m)
          AND NOT EXISTS (SELECT 1 FROM "booking_hosts" x WHERE x."booking_id" = ${booking.id} AND x."host_id" = ${key})
        RETURNING "user_id"
      ),`
          : Prisma.empty
      }
      fx AS (${enqueueFrom(Prisma.sql`m`)}),
      moved AS (
        UPDATE "booking_hosts" SET "appointment_id" = ${a.id}, "blocked_from" = ${lo}, "blocked_to" = ${hi},
          "seat_key" = ${seat}, "active" = true, "hold_until" = NULL
        WHERE "booking_id" IN (SELECT "id" FROM m) AND "host_id" = ANY(${[...keys]}::int[])
        RETURNING "booking_id"
      ),
      gone AS (
        DELETE FROM "booking_hosts" WHERE "booking_id" IN (SELECT "id" FROM m) AND NOT ("host_id" = ANY(${[...keys]}::int[]))
        RETURNING "booking_id"
      ),
      added AS (
        -- A host it didn't have yet (another round-robin host, a host who joined the pool, or a booking made
        -- before intervals existed) gets its interval.
        INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active", "counted_at")
        SELECT m."id", k."host", ${a.id}, ${lo}, ${hi}, ${seat}, true, ${counted}
        FROM m CROSS JOIN unnest(${[...keys]}::int[]) AS k("host")
        WHERE NOT EXISTS (SELECT 1 FROM "booking_hosts" x WHERE x."booking_id" = m."id" AND x."host_id" = k."host")
        RETURNING "booking_id"
      )
      SELECT (SELECT "id" FROM m) AS id, chk.has_seat, chk.clash, chk.over_limit, false AS dup FROM chk`;
    return {sql, lo, hi};
  };

  if (isPooled(a) && a.assignment === 'ROUND_ROBIN') {
    const order = await roundRobinOrder(db, a, start, end, new Date(), booking.id, booking.hostId);
    await firstFree(db, a, order, spanOf(a, start, end), null, key => move([key], key, true).sql);
    return;
  }
  const keys = calendarKeysOf(a);
  if (!keys.length) throw new Refused('slot');
  const {sql, lo, hi} = move(keys, isPooled(a) ? organizerOf(a) : a.hostId, false);
  const row = await underLocks(db, a, keys, freeHolds(a, keys, lo, hi, null), sql);
  if (!row?.id) throw refusal(row);
}

/** True when `start` is on the appointment's grid right now for a meeting of `durationMin` (hours, notice, window). Rules only: no database. */
function onGrid(a: LiveAppointment, start: Date, now: Date, durationMin: number): boolean {
  const slots = computeSlots({...slotRulesOf(a, durationMin), limits: NO_LIMITS, hostLimits: null}, [], {start, end: new Date(start.getTime() + 1)}, now, 1);
  return slots.length === 1 && slots[0]!.start.getTime() === start.getTime();
}

/* ------------------------------- input ------------------------------- */

type Answers = NewBooking['answers'];

/** The booking form's answers, checked against the appointment's questions. */
export function parseAnswers(questions: LiveAppointment['questions'], raw: unknown): {answers: Answers; fields: Fields} {
  const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const answers: Answers = [];
  const fields: Fields = {};
  for (const q of questions) {
    const key = `answers.${q.id}`;
    const value = given[String(q.id)];
    const base = {questionId: q.id, label: q.label, kind: q.kind};
    if (q.kind === 'checkbox') {
      const checked = value === true || value === 'true';
      if (q.required && !checked) fields[key] = 'Tick this box to continue.';
      else if (value !== undefined) answers.push({...base, value: checked ? 'Yes' : 'No'});
      continue;
    }
    if (q.kind === 'checkboxes') {
      const list = value === undefined || value === null || value === '' ? [] : Array.isArray(value) ? value : [value];
      if (list.length > q.options.length || list.some(v => typeof v !== 'string' || !q.options.includes(v))) {
        fields[key] = 'Choose from the options shown.';
        continue;
      }
      // Kept in the host's order, each once.
      const ticked = q.options.filter(o => (list as string[]).includes(o));
      if (!ticked.length) {
        if (q.required) fields[key] = 'Choose at least one option.';
        continue;
      }
      answers.push({...base, value: ticked.join(', '), values: ticked});
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
      if (q.required) fields[key] = q.kind === 'select' || q.kind === 'radio' ? 'Choose one of the options.' : 'Answer this question.';
      continue;
    }
    const max = q.kind === 'long_text' ? L.answer : q.kind === 'url' ? L.url : ANSWER_LINE_MAX;
    const error =
      text.length > max
        ? `Use at most ${max} characters.`
        : q.kind === 'phone' && !PHONE_RE.test(text)
          ? 'Enter a phone number, like +44 20 7946 0000.'
          : q.kind === 'email' && (text.length > L.email || !ANSWER_EMAIL_RE.test(text))
            ? 'Enter an email address like name@example.com.'
            : q.kind === 'number' && !ANSWER_NUMBER_RE.test(text)
              ? 'Enter a number, like 12 or 3.5.'
              : q.kind === 'date' && !isCalendarDate(text)
                ? 'Enter a date like 2026-03-14.'
                : q.kind === 'url' && !ANSWER_URL_RE.test(text)
                  ? 'Enter a link that starts with https://.'
                  : (q.kind === 'select' || q.kind === 'radio') && !q.options.includes(text)
                    ? 'Choose one of the options.'
                    : null;
    if (error) fields[key] = error;
    else answers.push({...base, value: text});
  }
  return {answers, fields};
}

/**
 * The location a booking asks for, from the appointment's list: `asked` = its position, or its kind (the
 * first of that kind); none = the only one (with several, the invitee must choose). "The host calls you"
 * needs the invitee's number, in E.164 (`+44 20 7946 0000` is kept as `+442079460000`). Pure.
 */
export function chooseLocation(
  locations: readonly StoredLocation[],
  asked: number | string | null,
  phone: string | null
): {location: StoredLocation} | {fields: Fields} {
  let index = 0;
  if (asked === null) {
    if (locations.length !== 1) return {fields: {location: 'Choose where to meet.'}};
  } else index = typeof asked === 'number' ? asked : locations.findIndex(l => l.kind === asked);
  const chosen = locations[index];
  if (!chosen) return {fields: {location: 'Choose one of the places offered.'}};
  if (chosen.kind === 'PHONE_INVITEE') {
    const number = normalizePhone(phone ?? '');
    if (!number) return {fields: {phone: 'Enter your phone number with its country code, like +44 20 7946 0000.'}};
    return {location: {kind: 'PHONE_INVITEE', value: number}};
  }
  return {location: {kind: chosen.kind, value: chosen.value}};
}

/**
 * The guests a booking names: at most `L.guests` entries (more is refused, before anything else), each an
 * email address (lower-cased), blank entries skipped, each address once (a repeat is dropped). Pure.
 */
export function parseGuests(raw: unknown): {guests: string[]} | {fields: Fields} {
  if (raw === undefined || raw === null) return {guests: []};
  if (!Array.isArray(raw) || raw.length > L.guests) return {fields: {guests: `Add at most ${L.guests} guests.`}};
  const guests: string[] = [];
  for (const [i, value] of raw.entries()) {
    if (typeof value === 'string' && !value.trim()) continue;
    const email = typeof value === 'string' ? normalizeEmail(value.trim()) : null;
    if (!email) return {fields: {[`guests.${i}`]: 'Enter each guest’s email address, like name@example.com.'}};
    if (!guests.includes(email)) guests.push(email);
  }
  return {guests};
}

/** A cancel's reason: trimmed, at most `L.cancelNote` characters; empty = none. */
const cancelBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  if (v.reason === undefined || v.reason === null) return {reason: null as string | null};
  if (typeof v.reason !== 'string') return c.json(invalid({reason: 'Write the reason as text.'}), 422);
  const reason = v.reason.trim();
  if (reason.length > L.cancelNote) return c.json(invalid({reason: `Use at most ${L.cancelNote} characters.`}), 422);
  return {reason: reason || null};
});

/** `{note}`: the host note, at most 2,000 characters; empty or blank clears it. */
const noteBody = validator('json', (value, c) => {
  const raw = (value as {note?: unknown} | null)?.note;
  if (raw !== null && raw !== undefined && typeof raw !== 'string') return c.json(invalid({note: 'Write the note as text.'}), 422);
  const note = cleanHostNote(typeof raw === 'string' ? raw : '');
  if (note && note.length > CONTACT_LIMITS.hostNote) return c.json(invalid({note: `Keep the note to ${CONTACT_LIMITS.hostNote.toLocaleString('en')} characters.`}), 422);
  return {note};
});

const name = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '').slice(0, max + 1);

const bookBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const appointment = typeof v.appointment === 'string' ? v.appointment : '';
  if (!SLUG_RE.test(appointment) || appointment.length > L.slug) fields.appointment = 'Choose an appointment.';
  const start = typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : new Date(NaN);
  if (Number.isNaN(start.getTime())) fields.start = 'Choose a time.';
  const timezone = v.timezone === undefined ? 'UTC' : v.timezone;
  if (!isTimeZone(timezone)) fields.timezone = 'Choose your time zone.';
  const firstName = name(v.firstName, L.firstName);
  const lastName = name(v.lastName, L.lastName);
  if (firstName.length > L.firstName) fields.firstName = `Use at most ${L.firstName} characters.`;
  if (lastName.length > L.lastName) fields.lastName = `Use at most ${L.lastName} characters.`;
  let email: string | null = null;
  if (v.email !== undefined && v.email !== '') {
    email = normalizeEmail(v.email);
    if (!email) fields.email = 'Enter an email address like name@example.com.';
  }
  const priceKey = typeof v.priceKey === 'string' && v.priceKey ? v.priceKey : null;
  const gateway = typeof v.gateway === 'string' && /^[a-z0-9_-]{1,40}$/.test(v.gateway) ? v.gateway : undefined;
  const successPath = v.successPath === undefined ? '/thanks/' : v.successPath;
  const cancelPath = v.cancelPath === undefined ? null : v.cancelPath;
  if (!isSitePath(successPath) || (cancelPath !== null && !isSitePath(cancelPath))) fields.successPath = 'Return pages are paths on this site.';
  if (v.answers !== undefined && (typeof v.answers !== 'object' || v.answers === null || Object.keys(v.answers).length > 50)) {
    fields.answers = 'The answers could not be read.';
  }
  // Where (a position in the appointment's list, or a kind) and how long (one of its durations): checked
  // against the appointment in the route.
  let location: number | string | null = null;
  if (v.location !== undefined && v.location !== null && v.location !== '') {
    if (typeof v.location === 'number' && Number.isSafeInteger(v.location) && v.location >= 0 && v.location < L.locations) location = v.location;
    else if (isLocationKind(v.location)) location = v.location;
    else fields.location = 'Choose one of the places offered.';
  }
  const phone = typeof v.phone === 'string' && v.phone.trim() ? v.phone.slice(0, 40) : null;
  if (v.phone !== undefined && v.phone !== null && typeof v.phone !== 'string') fields.phone = 'Enter your phone number with its country code, like +44 20 7946 0000.';
  let duration: number | null = null;
  if (v.duration !== undefined && v.duration !== null && v.duration !== '') {
    if (typeof v.duration === 'number' && Number.isSafeInteger(v.duration) && v.duration >= L.durationMin.min && v.duration <= L.durationMin.max) duration = v.duration;
    else fields.duration = 'Choose one of the durations offered.';
  }
  const guestList = parseGuests(v.guests);
  if ('fields' in guestList) Object.assign(fields, guestList.fields);
  // A single-use link's token (from the page's address fragment); anything else is a link that doesn't work.
  const link = v.link === undefined || v.link === null || v.link === '' ? null : v.link;
  if (link !== null && (typeof link !== 'string' || !LINK_TOKEN_RE.test(link))) return linkProblem(c, 'link_not_found');
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {
    link: link as string | null,
    location,
    phone,
    duration,
    guests: 'guests' in guestList ? guestList.guests : [],
    appointment,
    start,
    timezone: timezone as string,
    firstName,
    lastName,
    email,
    answers: v.answers ?? {},
    priceKey,
    gateway,
    successPath: successPath as string,
    cancelPath: cancelPath as string | null,
  };
});

const rescheduleBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const start = typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : new Date(NaN);
  if (Number.isNaN(start.getTime())) return c.json(invalid({start: 'Choose a new time.'}), 422);
  if (v.timezone !== undefined && !isTimeZone(v.timezone)) return c.json(invalid({timezone: 'Choose your time zone.'}), 422);
  return {start, timezone: (v.timezone as string | undefined) ?? null};
});

const tokenParam = validator('param', (value, c) => {
  const token = typeof value.token === 'string' ? value.token : '';
  if (!MANAGE_TOKEN_RE.test(token)) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
  return {token};
});

/* ------------------------------- views ------------------------------- */

const viewSelect = {
  id: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  firstName: true,
  appointmentId: true,
  hostId: true,
  locationKind: true,
  locationValue: true,
  appointment: {select: {slug: true, title: true, cancelCutoffMin: true, ...appointmentLocationSelect}},
  // Its platform meeting, when one is set up (joined through `/b/<token>/join`, never a stored link).
  syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {id: true}, take: 1},
  guests: {select: {email: true}, orderBy: {position: 'asc'}, take: L.guests},
} as const;

type ViewRow = Prisma.BookingGetPayload<{select: typeof viewSelect}>;

/** When the invitee's own cancel and reschedule close: the start minus the appointment's cutoff (null = 240 minutes). */
const changesCloseAt = (row: {startsAt: Date}, cutoffMin: number | null) => new Date(row.startsAt.getTime() - (cutoffMin ?? L.changeCutoffMin) * MINUTE);

const changeable = (row: {status: string; startsAt: Date}, cutoffMin: number | null) =>
  ACTIVE_STATUSES.includes(row.status) && changesCloseAt(row, cutoffMin).getTime() > Date.now();

/** The refusal when the invitee's change comes too late. */
const tooLate = (what: 'cancelled' | 'changed', cutoffMin: number | null) => {
  const min = cutoffMin ?? L.changeCutoffMin;
  const why = min > 0 ? `less than ${cutoffText(min)} to go` : 'it has started';
  return problem('too_late', `This booking can no longer be ${what} online (${what === 'changed' ? `${why}, or not active` : why}). Contact the host.`);
};

/** A booking's own length in minutes (the duration it was booked for). */
const minutesOf = (row: {startsAt: Date; endsAt: Date}) => Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / MINUTE);

function toView(row: ViewRow): BookingView {
  const a = row.appointment;
  return {
    status: row.status as BookingStatus,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    timezone: row.timezone,
    firstName: row.firstName,
    appointment: {slug: a.slug, title: a.title, durationMin: minutesOf(row)},
    location: forInvitee(bookingLocationOf(row, a), row.status === 'CONFIRMED'),
    canChange: changeable(row, a.cancelCutoffMin),
    changesCloseAt: changesCloseAt(row, a.cancelCutoffMin).toISOString(),
    guests: row.guests.map(g => g.email),
    platformMeeting: row.status === 'CONFIRMED' && row.syncs.length > 0,
  };
}

/** A booking's view, read in raw SQL after a cancel (the columns of `viewSelect`). */
const VIEW_COLUMNS = Prisma.sql`b."id", b."status", b."starts_at", b."ends_at", b."timezone", b."first_name", b."appointment_id", b."host_id",
  b."location_kind" AS "booking_location_kind", b."location_value",
  a."slug", a."title", a."location_kind", a."location_text", a."meeting_url", a."cancel_cutoff_min",
  ARRAY(SELECT g."email" FROM "booking_guests" g WHERE g."booking_id" = b."id" ORDER BY g."position") AS "guests",
  (SELECT l."kind" FROM "appointment_locations" l WHERE l."appointment_id" = a."id" ORDER BY l."position" LIMIT 1) AS "first_kind",
  (SELECT l."value" FROM "appointment_locations" l WHERE l."appointment_id" = a."id" ORDER BY l."position" LIMIT 1) AS "first_value"`;

type ViewSqlRow = {
  id: number;
  status: string;
  starts_at: Date;
  ends_at: Date;
  timezone: string;
  first_name: string;
  appointment_id: number;
  host_id: number | null;
  booking_location_kind: string | null;
  location_value: string | null;
  slug: string;
  title: string;
  location_kind: string;
  location_text: string | null;
  meeting_url: string | null;
  cancel_cutoff_min: number | null;
  guests: string[] | null;
  first_kind: string | null;
  first_value: string | null;
  /** The cancel in the same statement changed this row (the read still sees it as it was). */
  changed: boolean;
};

const viewRowOf = (r: ViewSqlRow): ViewRow => ({
  id: r.id,
  status: r.changed ? 'CANCELLED' : r.status,
  startsAt: new Date(r.starts_at),
  endsAt: new Date(r.ends_at),
  timezone: r.timezone,
  firstName: r.first_name,
  appointmentId: r.appointment_id,
  hostId: r.host_id,
  locationKind: r.booking_location_kind,
  locationValue: r.location_value,
  appointment: {
    slug: r.slug,
    title: r.title,
    cancelCutoffMin: r.cancel_cutoff_min === null ? null : Number(r.cancel_cutoff_min),
    locationKind: r.location_kind,
    locationText: r.location_text,
    meetingUrl: r.meeting_url,
    locations: r.first_kind ? [{kind: r.first_kind, value: r.first_value}] : [],
  },
  // Read after a cancel: a cancelled booking has no meeting to join.
  syncs: [],
  guests: (r.guests ?? []).map(email => ({email})),
});

/** This site's own address (calendar files and their links): the platform's name for it, else the request's. */
const siteOrigin = (c: Context) => new URL(config.siteUrl ?? c.req.url).origin;

/** `maria@example.com` → `m•••@example.com` */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return at > 0 ? `${email[0]}•••${email.slice(at)}` : '•••';
}

/**
 * The booking a link's token is for: the invitee's manage token (one indexed read), else a guest's own
 * token (`booking_guests.token_hash`, one more indexed read only then). `guest`: whose it is when it is a
 * guest's (they may read the calendar file and join, never manage).
 */
async function byToken<S extends Prisma.BookingSelect>(
  db: PrismaClient,
  hash: string,
  select: S
): Promise<{booking: Prisma.BookingGetPayload<{select: S}>; guest: {position: number; email: string} | null} | null> {
  const booking = await db.booking.findUnique({where: {manageTokenHash: hash}, select});
  if (booking) return {booking: booking as Prisma.BookingGetPayload<{select: S}>, guest: null};
  const guest = await db.bookingGuest.findUnique({where: {tokenHash: hash}, select: {position: true, email: true, booking: {select}}});
  if (!guest) return null;
  return {booking: guest.booking as unknown as Prisma.BookingGetPayload<{select: S}>, guest: {position: guest.position, email: guest.email}};
}

/* ---------------------------- admin filters ---------------------------- */

/** The staff list's filter, as `GET /bookings/admin` and its CSV export (step 2.9) take it. */
export type AdminFilter = {
  when: BookingFilter;
  tz: string;
  from: string;
  to: string;
  status: string;
  type: string;
  appointmentId: number | undefined;
  search: string;
};

/** Checks the staff list's filter (query strings). Pure. */
export function parseAdminFilter(value: Record<string, unknown>): AdminFilter | {fields: Fields} {
  const when = (typeof value.when === 'string' && value.when ? value.when : 'upcoming') as BookingFilter;
  const fields: Fields = {};
  if (!(BOOKING_FILTERS as readonly string[]).includes(when)) fields.when = 'Choose a period.';
  const tz = typeof value.tz === 'string' && value.tz ? value.tz : 'UTC';
  if (!isTimeZone(tz)) fields.tz = 'Give a time zone like Europe/London.';
  const from = typeof value.from === 'string' ? value.from : '';
  const to = typeof value.to === 'string' ? value.to : '';
  if (when === 'range') {
    if (!isCalendarDate(from)) fields.from = 'Give a start date like 2026-11-02.';
    if (!isCalendarDate(to)) fields.to = 'Give an end date like 2026-11-30.';
    if (!fields.from && !fields.to && (daysBetween(from, to) < 0 || daysBetween(from, to) > 366)) fields.to = 'Choose an end date within a year after the start.';
  }
  const status = typeof value.status === 'string' && value.status ? value.status : '';
  if (status && !(BOOKING_STATUSES as readonly string[]).includes(status)) fields.status = 'Choose a status.';
  const type = typeof value.type === 'string' && value.type ? value.type : '';
  if (type && !(APPOINTMENT_TYPES as readonly string[]).includes(type)) fields.type = 'Choose a type.';
  const appointmentId = typeof value.appointmentId === 'string' && value.appointmentId ? idOf(value.appointmentId) : undefined;
  const search = typeof value.search === 'string' ? value.search.trim().slice(0, 80) : '';
  if (Object.keys(fields).length) return {fields};
  return {when, tz, from, to, status, type, appointmentId, search};
}

const adminQuery = validator('query', (value, c) => {
  const parsed = parseAdminFilter(value);
  if ('fields' in parsed) return c.json(invalid(parsed.fields), 422);
  const cursor = typeof value.cursor === 'string' && /^\d{1,15}\.\d{1,10}$/.test(value.cursor) ? value.cursor : '';
  return {...parsed, cursor};
});

const calendarQuery = validator('query', (value, c) => {
  const fields: Fields = {};
  const tz = typeof value.tz === 'string' && value.tz ? value.tz : 'UTC';
  if (!isTimeZone(tz)) fields.tz = 'Give a time zone like Europe/London.';
  const from = typeof value.from === 'string' ? value.from : '';
  const to = typeof value.to === 'string' ? value.to : '';
  if (!isCalendarDate(from)) fields.from = 'Give a start date like 2026-11-02.';
  if (!isCalendarDate(to)) fields.to = 'Give an end date like 2026-11-30.';
  if (!fields.from && !fields.to && (daysBetween(from, to) < 0 || daysBetween(from, to) >= L.calendarRangeDays)) {
    fields.to = `Choose at most ${L.calendarRangeDays} days.`;
  }
  const type = typeof value.type === 'string' && value.type ? value.type : '';
  if (type && !(APPOINTMENT_TYPES as readonly string[]).includes(type)) fields.type = 'Choose a type.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {tz, from, to, type: type as AppointmentType | ''};
});

/** The [start, end) of a filter in the admin's zone, and its order. Pure. */
export function filterWindow(when: BookingFilter, tz: string, now: Date, from = '', to = ''): {start?: Date; end?: Date; order: 'asc' | 'desc'} {
  const today = dateIn(now, tz);
  const day = (date: string) => zonedToUtc(date, 0, tz);
  switch (when) {
    case 'upcoming':
      return {start: now, order: 'asc'};
    case 'past':
      return {end: now, order: 'desc'};
    case 'today':
      return {start: day(today), end: day(addDays(today, 1)), order: 'asc'};
    case 'week': {
      // Weeks start on Monday.
      const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
      return {start: day(monday), end: day(addDays(monday, 7)), order: 'asc'};
    }
    case 'month': {
      const first = `${today.slice(0, 7)}-01`;
      const [y, m] = today.split('-').map(Number);
      const next = m === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, '0')}-01`;
      return {start: day(first), end: day(next), order: 'asc'};
    }
    case 'range':
      return {start: day(from), end: day(addDays(to, 1)), order: 'asc'};
    default:
      return {order: 'desc'};
  }
}

export const adminSelect = {
  id: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  userId: true,
  email: true,
  firstName: true,
  lastName: true,
  priceKey: true,
  cancelReason: true,
  cancelNote: true,
  needsRefund: true,
  createdAt: true,
  answers: true,
  guests: {select: {email: true}, orderBy: {position: 'asc'}, take: L.guests},
  locationKind: true,
  locationValue: true,
  appointment: {select: {id: true, slug: true, title: true, type: true, ...appointmentLocationSelect}},
  syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {id: true}, take: 1},
  // Who it is booked with (a collective booking: every host).
  hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: L.poolHosts},
} as const;

type AdminSelectRow = Prisma.BookingGetPayload<{select: typeof adminSelect}>;

export async function userEmails(db: PrismaClient, ids: Array<number | null>, needed: boolean): Promise<Map<number, {email: string; name: string}>> {
  const unique = [...new Set(ids.filter((id): id is number => typeof id === 'number'))];
  if (!unique.length) return new Map();
  const users = await db.user.findMany({
    where: {id: {in: unique}},
    select: {id: true, name: true, ...(needed ? {email: true} : {})},
    take: unique.length,
  });
  return new Map(users.map(u => [u.id, {email: (u as {email?: string}).email ?? '', name: u.name}]));
}

/** A booking's saved answers, read defensively (older rows have no `kind` or `values`). */
export function storedAnswers(json: unknown): BookingAnswer[] {
  if (!Array.isArray(json)) return [];
  return (json as Array<Record<string, unknown> | null>).slice(0, 50).map(a => {
    const kind = typeof a?.kind === 'string' && (QUESTION_KINDS as readonly string[]).includes(a.kind) ? (a.kind as QuestionKind) : undefined;
    const values = Array.isArray(a?.values) ? a.values.filter((v): v is string => typeof v === 'string').slice(0, L.questionOptions) : undefined;
    return {
      questionId: Number(a?.questionId) || 0,
      label: String(a?.label ?? ''),
      ...(kind ? {kind} : {}),
      value: String(a?.value ?? ''),
      ...(values ? {values} : {}),
    };
  });
}

/** The first answer as `Label: value`, cut to 80 characters. */
export function answersExcerpt(answers: unknown, fullEmails = false): string | null {
  // Without the emails permission an email answer is never shown: take the first answer that is not one.
  const first = Array.isArray(answers)
    ? (answers as Array<{label?: unknown; value?: unknown; kind?: unknown} | null>).find(a => a && (fullEmails || a.kind !== 'email'))
    : undefined;
  if (!first || first.value === undefined || first.value === '') return null;
  const text = `${String(first.label ?? '').trim()}: ${String(first.value).trim()}`.replace(/\s+/g, ' ');
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

function toAdminRow(
  row: AdminSelectRow,
  users: Map<number, {email: string; name: string}>,
  fullEmails: boolean,
  hostNamesOf: Map<number, string> = new Map()
): BookingAdminRow {
  const user = row.userId ? users.get(row.userId) : undefined;
  const email = row.email ?? user?.email ?? null;
  const name = [row.firstName, row.lastName].filter(Boolean).join(' ') || user?.name || 'Unknown';
  return {
    id: row.id,
    status: row.status as BookingStatus,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    timezone: row.timezone,
    appointment: {
      id: row.appointment.id,
      slug: row.appointment.slug,
      title: row.appointment.title,
      type: row.appointment.type as AppointmentType,
    },
    // In full: staff and hosts call the invitee's number and use the host's link.
    location: bookingLocationOf(row, row.appointment),
    answersExcerpt: answersExcerpt(row.answers, fullEmails),
    invitee: {kind: row.userId ? 'user' : 'guest', userId: row.userId, name, email: email ? (fullEmails ? email : maskEmail(email)) : null},
    priceKey: row.priceKey,
    cancelReason: row.cancelReason,
    cancelNote: row.cancelNote,
    guestCount: row.guests.length,
    needsRefund: row.needsRefund,
    createdAt: row.createdAt.toISOString(),
    platformMeeting: row.status === 'CONFIRMED' && row.syncs.length > 0,
    hosts: row.hosts.map(h => ({id: h.hostId, name: hostNamesOf.get(h.hostId) ?? `User ${h.hostId}`})),
  };
}

/**
 * `_own` (bookings of appointments they host): the appointment is mine, or the booking is booked with
 * me (a round-robin booking given to me, a collective one I'm in: `booking_hosts`, any state).
 */
const ownBookings = (me: number): Prisma.BookingWhereInput => ({OR: [{appointment: {hostId: me}}, {hosts: {some: {hostId: me}}}]});

/** The SQL for the same rule: `me` hosts the booking aliased `b`. Fixed fragments; each EXISTS on a primary key. */
const hostOfSql = (me: number) => Prisma.sql`(EXISTS (SELECT 1 FROM "appointments" x WHERE x."id" = b."appointment_id" AND x."host_id" = ${me})
    OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ${me}))`;

/** The bookings a scope reaches, on the booking aliased `b`: all, or (`own`) the ones `me` hosts. */
export const scopeSql = (all: boolean, me: number): Prisma.Sql => (all ? Prisma.sql`true` : hostOfSql(me));

/** The bookings `codename` reaches, on the booking aliased `b`: all, or (`_own`) the ones the viewer hosts. */
export async function staffScopeSql(c: Context, codename: string): Promise<Prisma.Sql> {
  const scope = await permissionScope(c, codename);
  return scopeSql(scope === 'all', (c.var as {viewer: Viewer}).viewer.id!);
}

/**
 * The staff list's `where` for a filter (without the page's cursor) and its order: the window in the admin's
 * zone, status, type, appointment, the search (names; an address only with `fullEmails`, which costs one
 * bounded lookup of matching accounts) and the scope (`all`, else the bookings `me` hosts). The list and its
 * CSV export (step 2.9) both use it, so an export holds exactly what the list shows.
 */
export async function adminBookingsWhere(
  db: PrismaClient,
  q: AdminFilter,
  o: {all: boolean; me: number; fullEmails: boolean; now: Date}
): Promise<{where: Prisma.BookingWhereInput; order: 'asc' | 'desc'}> {
  const window = filterWindow(q.when, q.tz, o.now, q.from, q.to);
  let searchWhere: Prisma.BookingWhereInput | undefined;
  if (q.search) {
    const or: Prisma.BookingWhereInput[] = [
      {firstName: {contains: q.search, mode: 'insensitive'}},
      {lastName: {contains: q.search, mode: 'insensitive'}},
    ];
    if (o.fullEmails && q.search.includes('@')) {
      const needle = q.search.toLowerCase();
      const users = await db.user.findMany({where: {email: {contains: needle}}, select: {id: true}, take: 50});
      or.push({email: {contains: needle}});
      if (users.length) or.push({userId: {in: users.map(u => u.id)}});
    }
    searchWhere = {OR: or};
  }
  const where: Prisma.BookingWhereInput = {
    AND: [
      window.start || window.end ? {startsAt: {...(window.start ? {gte: window.start} : {}), ...(window.end ? {lt: window.end} : {})}} : {},
      q.status ? {status: q.status} : {},
      q.appointmentId ? {appointmentId: q.appointmentId} : {},
      q.type ? {appointment: {type: q.type}} : {},
      o.all ? {} : ownBookings(o.me),
      searchWhere ?? {},
    ],
  };
  return {where, order: window.order};
}

/** Keyset: the bookings after `(at, id)` in the list's order. */
export const afterBooking = (order: 'asc' | 'desc', at: Date, id: number): Prisma.BookingWhereInput =>
  order === 'asc' ? {OR: [{startsAt: {gt: at}}, {startsAt: at, id: {gt: id}}]} : {OR: [{startsAt: {lt: at}}, {startsAt: at, id: {lt: id}}]};

/** `where` for a staff action on one booking: it is one of mine (`ownBookings`) when only `_own` is held. */
async function staffWhere(c: Context, codename: string, id: number): Promise<Prisma.BookingWhereInput> {
  const scope = await permissionScope(c, codename);
  return {id, ...(scope === 'all' ? {} : ownBookings((c.var as {viewer: Viewer}).viewer.id!))};
}

/* -------------------------------- routes -------------------------------- */

export const bookingRoutes = new Hono()
  // ---- book ----
  .post('/', bookBody, withViewer, refuseDemo, withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const viewer = c.var.viewer;
    if (viewer.state === 'returning') return c.json(problem('token_expired', 'Your session needs refreshing.'), 401);
    const signedIn = viewer.state === 'user' && viewer.id !== null;
    // ONE statement for every limit: this IP, a guest booker's address, and each added guest's address
    // with the IP's guest budget (step 2.5: guests are emailed, so they are counted like any address).
    const attempts: Attempt[] = [{kind: 'book'}];
    if (!signedIn && input.email) attempts.push({kind: 'guestEmail', key: input.email.trim().toLowerCase()});
    if (input.guests.length) {
      attempts.push({kind: 'guests', weight: input.guests.length}, ...input.guests.map(g => ({kind: 'guestInvite' as const, key: g})));
    }
    if (await overLimit(c, db, ...attempts)) return tooMany(c);

    const [a, settings] = await Promise.all([loadLiveAppointment(db, input.appointment), loadBookingSettings(db)]);
    if (!a) return c.json(problem('not_found', 'This appointment is not taking bookings.'), 404);
    const paid = a.priceKeys.length > 0;
    if (!signedIn && paid) return c.json(problem('sign_in_required', 'Sign in or create an account to book a paid appointment.'), 401);
    if (!signedIn && !settings.guestBookingEnabled) return c.json(problem('sign_in_required', 'Sign in or create an account to book.'), 401);

    const fields: Fields = {};
    const [viewerFirst = '', ...viewerRest] = (viewer.name ?? '').split(' ');
    const firstName = input.firstName || (signedIn ? viewerFirst.slice(0, L.firstName) : '');
    const lastName = input.lastName || (signedIn ? viewerRest.join(' ').slice(0, L.lastName) : '');
    if (!signedIn) {
      if (!firstName) fields.firstName = 'Enter your first name.';
      if (!lastName) fields.lastName = 'Enter your last name.';
      if (!input.email) fields.email = 'Enter your email address.';
    }
    const parsed = parseAnswers(a.questions, input.answers);
    Object.assign(fields, parsed.fields);
    const where = chooseLocation(a.locations, input.location, input.phone);
    if ('fields' in where) Object.assign(fields, where.fields);
    const durationMin = input.duration ?? a.durationMin;
    if (!a.durationOptions.includes(durationMin)) fields.duration = 'Choose one of the durations offered.';
    if (input.guests.length) {
      const booker = (signedIn ? viewer.email : input.email)?.trim().toLowerCase() ?? null;
      if (!guestsAllowed(a)) fields.guests = 'This appointment doesn’t take guests.';
      else if (booker && input.guests.includes(booker)) fields.guests = 'You are on the booking already: add other people as guests.';
    }
    let priceKey: string | null = null;
    if (paid) {
      priceKey = input.priceKey ?? (a.priceKeys.length === 1 ? a.priceKeys[0]! : null);
      if (!priceKey || !a.priceKeys.includes(priceKey)) fields.priceKey = 'Choose a price.';
    }
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);

    const userId = signedIn ? viewer.id! : null;
    const email = signedIn ? null : input.email!;
    const now = new Date();
    // In memory, from the cached rules: is this start on the grid (hours, notice, window)? Whether it is
    // still free, and under the meeting limits, is decided in the transaction.
    if (!onGrid(a, input.start, now, durationMin)) return c.json(problem('slot_unavailable', 'That time is no longer available. Choose another.'), 409);

    // A paid booking pays as the person: with several ways to pay, they choose first.
    let gateway = input.gateway;
    if (paid && !gateway) {
      const ways = await listGateways(c.req.url, priceKey!);
      if (ways.ok && ways.data.length > 1) {
        return c.json({...problem('choose_gateway', 'Choose how to pay.'), gateways: ways.data}, 409);
      }
      if (ways.ok && ways.data.length === 1) gateway = ways.data[0]!.slug;
    }

    // A booking attempt carries a key from the browser: a double click, a retry or a reload gets the SAME
    // booking (`idempotent` answers a repeat from the stored answer, without checking the slot again).
    const key = idempotencyKeyOf(c.req.raw);
    const scope = `booking:${userId ?? `guest:${email}`}`;
    const end = new Date(input.start.getTime() + durationMin * MINUTE);
    const location = (where as {location: StoredLocation}).location;
    let id: number;
    const draft: NewBooking = {
      start: input.start,
      end,
      userId,
      email,
      firstName,
      lastName,
      status: paid ? 'PENDING_PAYMENT' : 'CONFIRMED',
      timezone: input.timezone,
      answers: parsed.answers,
      priceKey,
      holdExpiresAt: paid ? new Date(now.getTime() + HOLD_MS) : null,
      linkHash: input.link ? await sha256Hex(input.link) : null,
      location,
      guests: input.guests,
    };
    const already = () => c.json(problem('already_booked', 'This email already has a booking for this appointment. Use the link in its confirmation email to change it.'), 409);
    try {
      if (key) {
        // The key and the booking commit together; a refusal rolls both back, so the key is free for a new try.
        const done = await idempotent(
          db,
          {
            scope,
            key,
            request: {
              appointment: a.id,
              start: input.start.toISOString(),
              email,
              firstName,
              lastName,
              priceKey,
              answers: parsed.answers,
              viaLink: draft.linkHash !== null,
              location,
              durationMin,
              ...(input.guests.length ? {guests: input.guests} : {}),
            },
          },
          async tx => ({id: await insertIfFree(tx, a, draft)})
        );
        id = done.value.id;
      } else {
        id = await insertIfFree(db, a, draft);
      }
    } catch (error) {
      if (error instanceof Refused) {
        if (error.reason === 'already') return already();
        if (error.reason === 'link_not_found' || error.reason === 'link_used' || error.reason === 'link_expired') return linkProblem(c, error.reason);
        const message = error.reason === 'limit' ? 'No more meetings can be booked for that period. Choose another time.' : 'That time was just taken. Choose another.';
        return c.json(problem('slot_unavailable', message), 409);
      }
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different booking.'), 409);
      if (isUniqueViolation(error)) return already();
      throw error;
    }

    const view: BookingView = {
      status: paid ? 'PENDING_PAYMENT' : 'CONFIRMED',
      startsAt: input.start.toISOString(),
      endsAt: end.toISOString(),
      timezone: input.timezone,
      firstName,
      appointment: {slug: a.slug, title: a.title, durationMin},
      // The host's link only for a confirmed (free) booking; a paid one gets it once it is paid.
      location: forInvitee(location, !paid),
      canChange: changeable({status: 'CONFIRMED', startsAt: input.start}, a.cancelCutoffMin),
      changesCloseAt: changesCloseAt({startsAt: input.start}, a.cancelCutoffMin).toISOString(),
      guests: input.guests,
      // Made by the outbox drain, after this answer.
      platformMeeting: false,
    };

    if (!paid) {
      // The booking's effects are queued with it: ask for a run now (a refused ask loses nothing).
      await kickEffects(c.req.url);
      return c.json({booking: view, redirectUrl: a.confirmationRedirectUrl, checkout: null}, 201);
    }

    // Paid: the platform's checkout for the price KEY (it charges the catalogue's amount).
    const started = await createCheckout(c.req.url, {
      price: priceKey!,
      successPath: input.successPath,
      cancelPath: input.cancelPath ?? `/book/${a.slug}/`,
      metadata: {bookingId: String(id), appointment: a.slug},
      // One checkout per hold: a retry for this booking gets the same checkout, never a second charge.
      idempotencyKey: `booking-hold-${String(id).padStart(8, '0')}`,
      customerRef: String(userId),
      ...(viewer.email ? {email: viewer.email} : {}),
      ...(viewer.name ? {name: viewer.name} : {}),
      ...(gateway ? {gateway} : {}),
    });
    if (!started.ok) {
      await db.$executeRaw`
        WITH c AS (
          UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'payment_failed', "cancelled_at" = now(),
            "hold_expires_at" = NULL, "version" = "version" + 1, "updated_at" = now()
          WHERE "id" = ${id} AND "status" = 'PENDING_PAYMENT'
          RETURNING "id"
        ),
        ${releaseHosts(Prisma.sql`c`)},
        -- The checkout never started: the single-use link gets its use back (nothing was booked).
        lk AS (
          UPDATE "one_off_links" SET "uses" = "uses" - 1
          WHERE "token_hash" = ${draft.linkHash} AND "uses" > 0 AND EXISTS (SELECT 1 FROM c)
          RETURNING "id"
        )
        SELECT count(*) FROM h`;
      const status = started.status === 422 ? 422 : started.status === 0 ? 503 : 502;
      return c.json(problem(started.code.toLowerCase(), started.message), status);
    }
    await db.booking.update({where: {id}, data: {checkoutId: started.data.id}, select: {id: true}});
    return c.json(
      {
        booking: view,
        redirectUrl: a.confirmationRedirectUrl,
        checkout: {
          id: started.data.id,
          mode: started.data.mode,
          embedded: started.data.embedded ?? null,
          redirectUrl: `/checkout/?id=${encodeURIComponent(started.data.id)}`,
        },
      },
      201
    );
  })

  // ---- the invitee's manage link ----
  .get('/by-token/:token', tokenParam, withDb, async c => {
    const hash = await sha256Hex(c.req.valid('param').token);
    const row = await c.var.db.booking.findUnique({where: {manageTokenHash: hash}, select: viewSelect});
    c.header('Cache-Control', 'private, no-store');
    if (!row) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    return c.json({booking: toView(row)});
  })

  .post('/by-token/:token/cancel', tokenParam, cancelBody, withDb, async c => {
    const db = c.var.db;
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const hash = await sha256Hex(c.req.valid('param').token);
    const {reason} = c.req.valid('json');
    // ONE statement: cancel (version + 1; a paid one is flagged for a refund; the reason kept) until the
    // appointment's cutoff, free its time, read the view.
    const [found] = await db.$queryRaw<ViewSqlRow[]>`
      WITH c AS (
        UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = 'invitee', "cancel_note" = ${reason}, "cancelled_at" = now(),
          "hold_expires_at" = NULL, "needs_refund" = b."needs_refund" OR b."checkout_id" IS NOT NULL, "version" = b."version" + 1, "updated_at" = now()
        FROM "appointments" ap
        WHERE b."manage_token_hash" = ${hash} AND b."status" = 'CONFIRMED' AND ap."id" = b."appointment_id"
          AND b."starts_at" > now() + make_interval(mins => COALESCE(ap."cancel_cutoff_min", ${L.changeCutoffMin}))
        RETURNING b."id", b."version"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      fx AS (${enqueueFrom(Prisma.sql`c`)})
      SELECT ${VIEW_COLUMNS}, EXISTS (SELECT 1 FROM c) AS changed
      FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE b."manage_token_hash" = ${hash}`;
    c.header('Cache-Control', 'private, no-store');
    if (!found) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    const row = viewRowOf(found);
    if (!found.changed) {
      if (row.status === 'CANCELLED') return c.json({booking: toView(row)}); // already done: same answer
      return c.json(tooLate('cancelled', row.appointment.cancelCutoffMin), 409);
    }
    await kickEffects(c.req.url);
    return c.json({booking: toView(row)});
  })

  .post('/by-token/:token/reschedule', tokenParam, rescheduleBody, withDb, async c => {
    const db = c.var.db;
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const {start, timezone} = c.req.valid('json');
    const hash = await sha256Hex(c.req.valid('param').token);
    const row = await db.booking.findUnique({where: {manageTokenHash: hash}, select: viewSelect});
    c.header('Cache-Control', 'private, no-store');
    if (!row) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    if (row.status !== 'CONFIRMED' || !changeable(row, row.appointment.cancelCutoffMin)) return c.json(tooLate('changed', row.appointment.cancelCutoffMin), 409);
    const a = await loadLiveAppointment(db, row.appointment.slug);
    if (!a || a.id !== row.appointmentId) return c.json(problem('not_bookable', 'This appointment is not taking bookings right now. Contact the host.'), 409);
    if (start.getTime() === row.startsAt.getTime()) return c.json({booking: toView(row)});
    // The same length as booked (and the same location: the move leaves both alone).
    const durationMin = minutesOf(row);
    if (!onGrid(a, start, new Date(), durationMin)) return c.json(problem('slot_unavailable', 'That time is not available. Choose another.'), 409);
    const end = new Date(start.getTime() + durationMin * MINUTE);
    try {
      // Lock, hold sweep, then ONE statement that moves the booking (and its time zone) and its interval.
      await moveIfFree(db, a, {id: row.id, hostId: row.hostId}, start, end, timezone);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const message = error.reason === 'limit' ? 'No more meetings can be booked for that period. Choose another time.' : 'That time was just taken. Choose another.';
      return c.json(problem('slot_unavailable', message), 409);
    }
    await kickEffects(c.req.url);
    return c.json({booking: toView({...row, startsAt: start, endsAt: end, timezone: timezone ?? row.timezone})});
  })

  // ---- the calendar file: always the booking's newest version (SEQUENCE = version) ----
  // The invitee's token, or a guest's (their own file: no manage link, only themselves as attendee).
  .get('/by-token/:token/invite.ics', tokenParam, withDb, async c => {
    const token = c.req.valid('param').token;
    const found = await byToken(c.var.db, await sha256Hex(token), {
      id: true,
      status: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      version: true,
      locationKind: true,
      locationValue: true,
      appointment: {select: {title: true, ...appointmentLocationSelect}},
      syncs: {where: {target: PLATFORM_MEETING}, select: {status: true}, take: 1},
      guests: {select: {email: true}, orderBy: {position: 'asc'}, take: L.guests},
    });
    c.header('Cache-Control', 'private, no-store');
    const row = found?.booking;
    if (!found || !row || row.status === 'PENDING_PAYMENT') return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    const site = siteOrigin(c);
    const a = row.appointment;
    const where = bookingLocationOf(row, a);
    // Our join page when it meets on the platform (unless meetings aren't set up), else the host's own link.
    const platform = isPlatformMeeting(where) && row.syncs[0]?.status !== 'skipped';
    const joinUrl = platform ? `${site}${joinPath(token)}` : where.kind === 'LINK' ? where.value : null;
    c.header('Content-Type', 'text/calendar; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="booking.ics"');
    return c.body(
      bookingIcs({
        id: row.id,
        status: row.status,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        timezone: row.timezone,
        version: row.version,
        title: a.title,
        location: calendarLocation(where, joinUrl),
        joinUrl,
        manageUrl: found.guest ? null : `${site}${managePath(token)}`,
        attendees: (found.guest ? [found.guest] : row.guests).map(g => ({email: g.email})),
        siteHost: new URL(site).host,
        now: new Date(),
      })
    );
  })

  // ---- the invitee joins the booking's platform meeting (the page /b/<token>/join calls this) ----
  // A fresh link per click, only for the booking the token is for, only while it is CONFIRMED.
  .get('/by-token/:token/join', tokenParam, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const found = await byToken(db, await sha256Hex(c.req.valid('param').token), {
      id: true,
      status: true,
      startsAt: true,
      timezone: true,
      userId: true,
      firstName: true,
      lastName: true,
      locationKind: true,
      locationValue: true,
      appointment: {select: appointmentLocationSelect},
      syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {externalId: true}, take: 1},
    });
    const row = found?.booking;
    if (!found || !row) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    if (row.status !== 'CONFIRMED') return c.json(problem('not_active', 'This booking is not active, so there is no meeting to join.'), 409);
    // The host's own link (as the manage page shows it).
    const where = bookingLocationOf(row, row.appointment);
    if (where.kind === 'LINK' && where.value) return c.json({url: where.value, expiresAt: null});
    const meeting = row.syncs[0]?.externalId;
    if (!meeting) return c.json(problem('no_meeting', 'This booking has no online meeting here. The host will send the joining link.'), 409);
    // A guest joins as themselves (their own participant id), never as the invitee.
    const name = found.guest ? 'Guest' : [row.firstName, row.lastName].filter(Boolean).join(' ') || 'Guest';
    const participant = found.guest ? `guest-${row.id}-${found.guest.position}` : row.userId ? `user-${row.userId}` : `booking-${row.id}`;
    let link: Awaited<ReturnType<typeof meetingLink>>;
    try {
      link = await meetingLink(c.req.url, meeting, {id: participant, name: name.slice(0, 80)}, 'attendee');
    } catch {
      return c.json(problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), 503);
    }
    if (link.ok) return c.json({url: link.data.url, expiresAt: link.data.expiresAt});
    if (link.code === 'E_MEETING_NOT_LIVE') return c.json({...problem('not_live', 'The session hasn’t started yet.'), startsAt: row.startsAt.toISOString(), timezone: row.timezone}, 409);
    if (link.code === 'E_MEETING_OVER') return c.json(problem('meeting_over', 'This session has ended.'), 410);
    return c.json(problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), 503);
  })

  // ---- signed in: my own bookings ----
  .get('/mine', validator('query', v => ({before: typeof v.before === 'string' ? v.before : ''})), withViewer, requireAuth, withDb, async c => {
    const cursor = idOf(c.req.valid('query').before);
    const rows = await c.var.db.booking.findMany({
      where: {userId: c.var.viewer.id!, ...(cursor ? {id: {lt: cursor}} : {})},
      select: viewSelect,
      orderBy: {id: 'desc'},
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const items: MyBooking[] = page.map(row => {
      const view = toView(row);
      return {id: row.id, status: view.status, startsAt: view.startsAt, endsAt: view.endsAt, timezone: view.timezone, appointment: view.appointment, location: view.location};
    });
    return c.json({items, nextBefore: rows.length > PAGE_SIZE ? page.at(-1)!.id : null});
  })

  .post('/mine/:id/cancel', withViewer, requireAuth, refuseDemo, cancelBody, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const me = c.var.viewer.id!;
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const {reason} = c.req.valid('json');
    // ONE statement. Walking away from an unpaid hold is the same as the hold running out: the checkout may still be
    // open, and a payment that arrives later confirms the booking again (confirmPaidBooking) instead of taking money
    // for nothing. A paid, confirmed one is flagged for a refund.
    const [found] = await db.$queryRaw<ViewSqlRow[]>`
      WITH c AS (
        UPDATE "bookings" b SET "status" = 'CANCELLED',
          "cancel_reason" = CASE WHEN b."status" = 'CONFIRMED' THEN 'invitee' ELSE 'payment_timeout' END,
          "cancel_note" = CASE WHEN b."status" = 'CONFIRMED' THEN ${reason} END,
          "needs_refund" = b."needs_refund" OR (b."status" = 'CONFIRMED' AND b."checkout_id" IS NOT NULL),
          "cancelled_at" = now(), "hold_expires_at" = NULL, "version" = b."version" + 1, "updated_at" = now()
        FROM "appointments" ap
        WHERE b."id" = ${id} AND b."user_id" = ${me} AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND ap."id" = b."appointment_id"
          AND b."starts_at" > now() + make_interval(mins => COALESCE(ap."cancel_cutoff_min", ${L.changeCutoffMin}))
        RETURNING b."id", b."version"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      fx AS (${enqueueFrom(Prisma.sql`c`)})
      SELECT ${VIEW_COLUMNS}, EXISTS (SELECT 1 FROM c) AS changed
      FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE b."id" = ${id} AND b."user_id" = ${me}`;
    if (!found) return c.json(problem('not_found', 'No such booking.'), 404);
    const row = viewRowOf(found);
    if (!found.changed) {
      if (row.status === 'CANCELLED') return c.json({booking: toView(row)});
      return c.json(tooLate('cancelled', row.appointment.cancelCutoffMin), 409);
    }
    await kickEffects(c.req.url);
    return c.json({booking: toView(row)});
  })

  // ---- staff ----
  // The calendar: every active booking (not cancelled) in a range of days, in the admin's zone.
  // Before `/admin/:id`. Names only: the calendar shows no emails and no answers.
  .get('/admin/calendar', calendarQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const db = c.var.db;
    const scope = await permissionScope(c, PERMISSIONS.BOOKING_READ);
    const rows = await db.booking.findMany({
      where: {
        startsAt: {gte: zonedToUtc(q.from, 0, q.tz), lt: zonedToUtc(addDays(q.to, 1), 0, q.tz)},
        status: {not: 'CANCELLED'},
        ...(q.type ? {appointment: {type: q.type}} : {}),
        ...(scope !== 'all' ? ownBookings(c.var.viewer.id!) : {}),
      },
      select: {
        id: true,
        status: true,
        startsAt: true,
        endsAt: true,
        userId: true,
        firstName: true,
        lastName: true,
        appointment: {select: {id: true, title: true, tag: true, type: true}},
      },
      orderBy: [{startsAt: 'asc'}, {id: 'asc'}],
      take: L.calendarMax + 1,
    });
    const page = rows.slice(0, L.calendarMax);
    // Account names for signed-in bookers who left the name fields empty (one query, never per row).
    const users = await userEmails(db, page.filter(r => !r.firstName && !r.lastName).map(r => r.userId), false);
    c.header('Cache-Control', 'private, no-store');
    const answer: CalendarBookings = {
      items: page.map(r => ({
        id: r.id,
        status: r.status as BookingStatus,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        appointment: {id: r.appointment.id, title: r.appointment.title, tag: r.appointment.tag, type: r.appointment.type as AppointmentType},
        invitee: {name: [r.firstName, r.lastName].filter(Boolean).join(' ') || (r.userId ? users.get(r.userId)?.name : '') || 'Unknown'},
      })),
      truncated: rows.length > L.calendarMax,
    };
    return c.json(answer);
  })

  .get('/admin', adminQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const db = c.var.db;
    const [scope, fullEmails] = await Promise.all([permissionScope(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const {where, order} = await adminBookingsWhere(db, q, {all: scope === 'all', me: c.var.viewer.id!, fullEmails, now: new Date()});

    let cursorWhere: Prisma.BookingWhereInput | undefined;
    if (q.cursor) {
      const [ms, cid] = q.cursor.split('.').map(Number);
      cursorWhere = afterBooking(order, new Date(ms!), cid!);
    }

    const rows = await db.booking.findMany({
      where: {AND: [where, cursorWhere ?? {}]},
      select: adminSelect,
      orderBy: [{startsAt: order}, {id: order}],
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    // Bookers and hosts in ONE read (a host's email is never sent: only their name).
    const users = await userEmails(db, [...page.map(r => r.userId), ...page.flatMap(r => r.hosts.map(h => h.hostId))], fullEmails);
    const names = new Map([...users].map(([id, u]) => [id, u.name]));
    const last = page.at(-1);
    const answer: BookingsPage = {
      items: page.map(r => toAdminRow(r, users, fullEmails, names)),
      nextCursor: rows.length > PAGE_SIZE && last ? `${last.startsAt.getTime()}.${last.id}` : null,
    };
    return c.json(answer);
  })

  .get('/admin/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const [where, fullEmails, manageAll] = await Promise.all([
      staffWhere(c, PERMISSIONS.BOOKING_READ, id),
      can(c, PERMISSIONS.BOOKING_EMAILS),
      can(c, PERMISSIONS.BOOKING_MANAGE),
    ]);
    const row = await db.booking.findFirst({
      where,
      select: {
        ...adminSelect,
        appointment: {select: {...adminSelect.appointment.select, hostId: true}},
        answers: true,
        checkoutId: true,
        cancelledAt: true,
        noShowAt: true,
        hostNote: true,
      },
    });
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const me = c.var.viewer.id!;
    const users = await userEmails(db, [row.userId, ...row.hosts.map(h => h.hostId)], fullEmails);
    const names = new Map([...users].map(([id, u]) => [id, u.name]));
    // An email answer is as private as the invitee's address: masked unless the viewer may see emails.
    const answers = storedAnswers(row.answers).map(a =>
      !fullEmails && a.kind === 'email' ? {...a, value: maskEmail(a.value), values: undefined} : a,
    );
    const booking: BookingAdminDetail = {
      ...toAdminRow(row, users, fullEmails, names),
      // As private as the invitee's own address.
      guests: row.guests.map(g => (fullEmails ? g.email : maskEmail(g.email))),
      answers,
      checkoutId: row.checkoutId,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      noShowAt: row.noShowAt?.toISOString() ?? null,
      hostNote: row.hostNote,
      // The same rule as the note's save (`noteWriteSql`): staff who manage every booking, or a host of this one.
      canEditNote: manageAll || row.appointment.hostId === me || row.hosts.some(h => h.hostId === me),
    };
    return c.json({booking});
  })

  // The hosts' own note on a booking (step 2.8): a host of the booking, or `site:booking:manage`. ONE statement
  // (a write only when the text changed), then the audit row (its length, never the text).
  .put('/admin/:id/note', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), noteBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {note} = c.req.valid('json');
    const [readScope, manageAll] = await Promise.all([staffScopeSql(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_MANAGE)]);
    const write = manageAll ? Prisma.sql`true` : hostOfSql(c.var.viewer.id!);
    const [row] = await db.$queryRaw<{writable: boolean; changed: boolean}[]>`
      WITH n AS (
        UPDATE "bookings" b SET "host_note" = ${note}, "updated_at" = now()
        WHERE b."id" = ${id} AND ${readScope} AND ${write} AND b."host_note" IS DISTINCT FROM ${note}
        RETURNING b."id"
      )
      SELECT ${write} AS writable, EXISTS (SELECT 1 FROM n) AS changed FROM "bookings" b WHERE b."id" = ${id} AND ${readScope}`;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.writable) return c.json(problem('not_host', 'Only the booking’s hosts, or staff who manage bookings, can write its note.'), 403);
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_note_saved', target: ['booking', id], meta: {length: note?.length ?? 0}});
    }
    return c.json({ok: true, hostNote: note});
  })

  .post('/admin/:id/no-show', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    // ONE statement: mark it, queue its email, read it back.
    const [row] = await db.$queryRaw<{id: number; status: string; changed: boolean}[]>`
      WITH n AS (
        UPDATE "bookings" b SET "status" = 'NO_SHOW', "no_show_at" = now(), "updated_at" = now()
        WHERE b."id" = ${id} AND b."status" = 'CONFIRMED' AND b."starts_at" < now() AND ${scope}
        RETURNING b."id", b."version"
      ),
      fx AS (${enqueueFrom(Prisma.sql`n`)})
      SELECT b."id", b."status", EXISTS (SELECT 1 FROM n) AS changed FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && row.status !== 'NO_SHOW') {
      return c.json(problem('not_allowed', 'Only a confirmed booking that has started can be marked as a no-show.'), 409);
    }
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_no_show', target: ['booking', id]});
      await kickEffects(c.req.url);
    }
    return c.json({ok: true, status: 'NO_SHOW' as const});
  })

  .post('/admin/:id/cancel', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), cancelBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {reason} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    // ONE statement, at any time (staff have no cutoff). Only a confirmed booking: an unpaid one may have an open checkout, and cancelling it here could
    // leave a later payment taking money for a cancelled booking. Its hold ends by itself and frees the seat.
    const [row] = await db.$queryRaw<{id: number; status: string; starts_at: Date; changed: boolean}[]>`
      WITH c AS (
        UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = 'host', "cancel_note" = ${reason}, "cancelled_at" = now(), "hold_expires_at" = NULL,
          "needs_refund" = b."needs_refund" OR b."checkout_id" IS NOT NULL, "version" = b."version" + 1, "updated_at" = now()
        WHERE b."id" = ${id} AND b."status" = 'CONFIRMED' AND ${scope}
        RETURNING b."id", b."version"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      fx AS (${enqueueFrom(Prisma.sql`c`)})
      SELECT b."id", b."status", b."starts_at", EXISTS (SELECT 1 FROM c) AS changed
      FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && row.status !== 'CANCELLED') {
      const message =
        row.status === 'PENDING_PAYMENT'
          ? 'This booking is waiting for payment. It frees its seat by itself when the payment hold ends.'
          : 'Only a confirmed booking can be cancelled.';
      return c.json(problem('not_allowed', message), 409);
    }
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_cancelled', target: ['booking', id]});
      await kickEffects(c.req.url);
    }
    return c.json({ok: true, status: 'CANCELLED' as const});
  })

  // The host goes live in the booking's platform meeting: the answer is the HOST's link, for them only.
  .post('/admin/:id/meeting/start', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const where = await staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id);
    const row = await db.booking.findFirst({
      where,
      select: {
        id: true,
        status: true,
        hostId: true,
        hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, take: L.poolHosts},
        syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {externalId: true}, take: 1},
      },
    });
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const me = c.var.viewer.id!;
    // Only a person this app made its host (a collective booking: any of its hosts; no host: its staff).
    const isHost = row.hostId === null || row.hostId === me || row.hosts.some(h => h.hostId === me);
    if (!isHost) return c.json(problem('not_host', 'Only the booking’s host can start its meeting.'), 403);
    if (row.status !== 'CONFIRMED') return c.json(problem('not_active', 'Only a confirmed booking’s meeting can be started.'), 409);
    const meeting = row.syncs[0]?.externalId;
    if (!meeting) return c.json(problem('no_meeting', 'This booking has no platform meeting.'), 409);
    let started: Awaited<ReturnType<typeof startMeeting>>;
    try {
      started = await startMeeting(c.req.url, meeting, {id: `user-${me}`, name: (c.var.viewer.name || 'Host').slice(0, 80)});
    } catch {
      return c.json(problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), 503);
    }
    c.header('Cache-Control', 'private, no-store');
    if (started.ok) return c.json({url: started.data.link.url, expiresAt: started.data.link.expiresAt});
    if (started.code === 'E_MEETING_MINUTES_OUT') return c.json(problem('minutes_out', 'This month’s meeting minutes are used up. Add minutes on the dashboard’s Plugins → Meetings page.'), 409);
    if (started.code === 'E_MEETING_NEEDS_PACKAGE') return c.json(problem('needs_package', 'Add a meetings package on the dashboard’s Plugins → Meetings page.'), 409);
    if (started.code === 'E_MEETING_OVER') return c.json(problem('meeting_over', 'This session has ended.'), 410);
    return c.json(problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), 503);
  });
