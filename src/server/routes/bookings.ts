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
  type BookingAdminDetail,
  type BookingAdminRow,
  type BookingFilter,
  type BookingsPage,
  type BookingStatus,
  type BookingView,
  type LocationKind,
  type MyBooking,
  QUESTION_KINDS,
  type QuestionKind,
  SLUG_RE,
  type AppointmentType,
} from '../../lib/booking';
import {audit, normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {subjectHash} from '../../platform/auth/keys';
import {config} from '../../platform/config';
import type {PrismaClient} from '../../platform/db';
import {can as canFor, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import {createCheckout, isSitePath, listGateways} from '../../platform/payments';
import type {Viewer} from '../../platform/types';
import {afterCancelled, afterConfirmed, afterNoShow, afterRescheduled, MANAGE_TOKEN_RE} from '../booking-notices';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {addDays, computeSlots, daysBetween, dateIn, isCalendarDate, isTimeZone, weekdayOf, zonedToUtc} from '../slots';
import {type LiveAppointment, loadBusy, loadLiveAppointment, slotRulesOf} from './appointments';
import {loadBookingSettings} from './booking-settings';

/**
 * Bookings (docs/API.md has every request and answer).
 *
 * Public (rate limited per IP):
 *   POST /site-api/bookings                                  book a slot (guest or signed in; paid → checkout)
 *   GET  /site-api/bookings/by-token/:token                  the invitee's booking (the emailed manage link)
 *   POST /site-api/bookings/by-token/:token/cancel           cancel (until 4 h before the start)
 *   POST /site-api/bookings/by-token/:token/reschedule       move to another free slot (same cutoff)
 * Signed in:
 *   GET  /site-api/bookings/mine?before=                     my bookings
 *   POST /site-api/bookings/mine/:id/cancel                  cancel one of mine (same cutoff)
 * Staff (`site:booking:read` / `_own`; changes `site:booking:manage` / `_own`; own = appointments they host):
 *   GET  /site-api/bookings/admin?when=&from=&to=&tz=&type=&status=&appointmentId=&search=&cursor=
 *   GET  /site-api/bookings/admin/:id
 *   POST /site-api/bookings/admin/:id/no-show
 *   POST /site-api/bookings/admin/:id/cancel
 *
 * Seats are taken with ONE conditional statement under a per-host advisory lock (a batch
 * transaction), so two people can never take the last seat at once.
 */

const PAGE_SIZE = 25;

/** `can` for a route context (its variables are wider than the guard expects). */
const can = (c: Context, codename: string) => canFor(c as unknown as Context<{Variables: {viewer: Viewer}}>, codename);
const MINUTE = 60_000;
const CUTOFF_MS = L.changeCutoffMin * MINUTE;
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

const LIMITS = {book: {max: 10, windowMin: 10}, manage: {max: 20, windowMin: 10}, guestEmail: {max: 3, windowMin: 60}} as const;

async function ipHashOf(c: Context): Promise<string> {
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const secret = config.jwtSecret;
  return secret ? subjectHash(secret, 'ip', ip) : sha256Hex(`booking-ip:${ip}`);
}

/** Records this attempt and says whether the IP is over its limit. ONE statement. */
async function overLimit(c: Context, db: PrismaClient, kind: keyof typeof LIMITS, key?: string): Promise<boolean> {
  const {max, windowMin} = LIMITS[kind];
  // `key` (a guest's email, lowercased) limits per address, so one person can't be mailed in bulk through this form.
  const ipHash = key === undefined ? await ipHashOf(c) : config.jwtSecret ? await subjectHash(config.jwtSecret, 'booking-email', key) : await sha256Hex(`booking-email:${key}`);
  const since = new Date(Date.now() - windowMin * MINUTE);
  // The CTE's insert is not visible to the count: `n` is the attempts BEFORE this one.
  const rows = await db.$queryRaw<{n: number}[]>`
    WITH ins AS (INSERT INTO "booking_attempts" ("kind", "ip_hash") VALUES (${kind}, ${ipHash}) RETURNING "id")
    SELECT count(*)::int AS n FROM "booking_attempts"
    WHERE "kind" = ${kind} AND "ip_hash" = ${ipHash} AND "created_at" > ${since}`;
  return (rows[0]?.n ?? 0) >= max;
}

const tooMany = (c: Context) => {
  c.header('Retry-After', '600');
  return c.json(problem('rate_limited', 'Too many tries from here. Wait a few minutes and try again.'), 429);
};

/** A paid booking the invitee or host just cancelled needs a refund by the owner: flag it (once, safe to repeat). */
const flagRefund = (db: PrismaClient, id: number) =>
  db.booking.updateMany({
    where: {id, status: 'CANCELLED', checkoutId: {not: null}, cancelReason: {in: ['invitee', 'host']}, needsRefund: false},
    data: {needsRefund: true},
  });

/* ---------------------------- seats, atomically ---------------------------- */

const lockOf = (a: {id: number; hostId: number | null}) => (a.hostId ? [1, a.hostId] : [2, a.id]);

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

/** SQL: the booking row (alias `s` / `b`) is active now. Fixed fragments, no input. */
const ACTIVE_S = Prisma.sql`(s."status" = 'CONFIRMED' OR (s."status" = 'PENDING_PAYMENT' AND s."hold_expires_at" > now()))`;
const ACTIVE_B = Prisma.sql`(b."status" = 'CONFIRMED' OR (b."status" = 'PENDING_PAYMENT' AND b."hold_expires_at" > now()))`;

/** SQL: a seat is free at `start` for appointment `a` (capacity + no clash), ignoring booking `except`. */
function seatFreeSql(a: LiveAppointment, start: Date, end: Date, except: number) {
  const lo = new Date(start.getTime() - a.bufferBeforeMin * MINUTE);
  const hi = new Date(end.getTime() + a.bufferAfterMin * MINUTE);
  return Prisma.sql`
    (SELECT count(*) FROM "bookings" s
      WHERE s."appointment_id" = ${a.id} AND s."starts_at" = ${start} AND s."id" <> ${except} AND ${ACTIVE_S}) < ${a.capacity}
    AND NOT EXISTS (
      SELECT 1 FROM "bookings" b JOIN "appointments" x ON x."id" = b."appointment_id"
      WHERE (b."appointment_id" = ${a.id} OR x."host_id" = ${a.hostId}::int)
        AND b."id" <> ${except}
        AND NOT (b."appointment_id" = ${a.id} AND b."starts_at" = ${start})
        AND ${ACTIVE_B}
        AND b."starts_at" - make_interval(mins => x."buffer_before_min") < ${hi}
        AND b."ends_at" + make_interval(mins => x."buffer_after_min") > ${lo}
    )`;
}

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
}

/** Inserts the booking only if its seat is still free. id, or null when the slot was just taken. */
/** Thrown inside an idempotent attempt when the seat is gone: rolls the attempt (and its key) back. */
class SlotTaken extends Error {}

async function insertIfFree(db: PrismaClient | Prisma.TransactionClient, a: LiveAppointment, b: NewBooking): Promise<number | null> {
  const [k1, k2] = lockOf(a);
  const now = new Date();
  const lock = () => db.$executeRaw`SELECT pg_advisory_xact_lock(${k1}::int, ${k2}::int)`;
  const insert = () => db.$queryRaw<{id: number}[]>`
      INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "user_id", "email", "first_name", "last_name",
        "status", "timezone", "answers", "price_key", "hold_expires_at", "created_at", "updated_at")
      SELECT ${a.id}, ${b.start}, ${b.end}, ${b.userId}::int, ${b.email}, ${b.firstName}, ${b.lastName},
        ${b.status}, ${b.timezone}, ${JSON.stringify(b.answers)}::jsonb, ${b.priceKey}, ${b.holdExpiresAt}::timestamptz, ${now}, ${now}
      WHERE ${seatFreeSql(a, b.start, b.end, 0)}
      RETURNING "id"`;
  if ('$transaction' in db) {
    const [, rows] = await db.$transaction([lock(), insert()]);
    return rows[0]?.id ?? null;
  }
  // Already inside a transaction (an idempotent attempt): the lock lasts until it commits.
  await lock();
  const rows = await insert();
  return rows[0]?.id ?? null;
}

/** Moves a CONFIRMED booking if the new seat is free and the old start is past the cutoff. */
async function moveIfFree(db: PrismaClient, a: LiveAppointment, bookingId: number, start: Date, end: Date): Promise<boolean> {
  const [k1, k2] = lockOf(a);
  const cutoff = new Date(Date.now() + CUTOFF_MS);
  const [, rows] = await db.$transaction([
    db.$executeRaw`SELECT pg_advisory_xact_lock(${k1}::int, ${k2}::int)`,
    db.$queryRaw<{id: number}[]>`
      UPDATE "bookings" SET "starts_at" = ${start}, "ends_at" = ${end}, "reminder_sent_at" = NULL, "updated_at" = now()
      WHERE "id" = ${bookingId} AND "status" = 'CONFIRMED' AND "starts_at" > ${cutoff}
        AND ${seatFreeSql(a, start, end, bookingId)}
      RETURNING "id"`,
  ]);
  return rows.length > 0;
}

/** True when `start` is one of the appointment's free slots right now (`except`: a booking being moved). */
async function isFreeSlot(db: PrismaClient, a: LiveAppointment, start: Date, except?: number): Promise<boolean> {
  const end = new Date(start.getTime() + a.durationMin * MINUTE);
  const busy = await loadBusy(db, a, start, end, except);
  const slots = computeSlots(slotRulesOf(a), busy, {start, end: new Date(start.getTime() + 1)}, new Date(), 1);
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
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {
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
  appointment: {select: {slug: true, title: true, durationMin: true, locationKind: true, locationText: true, meetingUrl: true}},
} as const;

type ViewRow = Prisma.BookingGetPayload<{select: typeof viewSelect}>;

const changeable = (row: {status: string; startsAt: Date}) => ACTIVE_STATUSES.includes(row.status) && row.startsAt.getTime() - Date.now() > CUTOFF_MS;

function toView(row: ViewRow): BookingView {
  const a = row.appointment;
  return {
    status: row.status as BookingStatus,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    timezone: row.timezone,
    firstName: row.firstName,
    appointment: {
      slug: a.slug,
      title: a.title,
      durationMin: a.durationMin,
      locationKind: a.locationKind as LocationKind,
      locationText: a.locationKind === 'IN_PERSON' ? a.locationText : null,
      meetingUrl: row.status === 'CONFIRMED' && a.locationKind === 'ONLINE' ? a.meetingUrl : null,
    },
    canChange: changeable(row),
  };
}

/** `maria@example.com` → `m•••@example.com` */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return at > 0 ? `${email[0]}•••${email.slice(at)}` : '•••';
}

/* ---------------------------- admin filters ---------------------------- */

const adminQuery = validator('query', (value, c) => {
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
  const cursor = typeof value.cursor === 'string' && /^\d{1,15}\.\d{1,10}$/.test(value.cursor) ? value.cursor : '';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {when, tz, from, to, status, type, appointmentId, search, cursor};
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

const adminSelect = {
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
  needsRefund: true,
  createdAt: true,
  answers: true,
  appointment: {select: {id: true, slug: true, title: true, type: true, locationKind: true, locationText: true, meetingUrl: true}},
} as const;

type AdminSelectRow = Prisma.BookingGetPayload<{select: typeof adminSelect}>;

async function userEmails(db: PrismaClient, ids: Array<number | null>, needed: boolean): Promise<Map<number, {email: string; name: string}>> {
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

function toAdminRow(row: AdminSelectRow, users: Map<number, {email: string; name: string}>, fullEmails: boolean): BookingAdminRow {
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
      locationKind: row.appointment.locationKind as LocationKind,
      locationText: row.appointment.locationText,
      meetingUrl: row.appointment.meetingUrl,
    },
    answersExcerpt: answersExcerpt(row.answers, fullEmails),
    invitee: {kind: row.userId ? 'user' : 'guest', userId: row.userId, name, email: email ? (fullEmails ? email : maskEmail(email)) : null},
    priceKey: row.priceKey,
    cancelReason: row.cancelReason,
    needsRefund: row.needsRefund,
    createdAt: row.createdAt.toISOString(),
  };
}

/** `where` for a staff action on one booking: the appointment's host is me when only `_own` is held. */
async function staffWhere(c: Context, codename: string, id: number) {
  const scope = await permissionScope(c, codename);
  return {id, ...(scope === 'all' ? {} : {appointment: {hostId: (c.var as {viewer: Viewer}).viewer.id!}})};
}

/* -------------------------------- routes -------------------------------- */

export const bookingRoutes = new Hono()
  // ---- book ----
  .post('/', bookBody, withViewer, refuseDemo, withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const viewer = c.var.viewer;
    if (viewer.state === 'returning') return c.json(problem('token_expired', 'Your session needs refreshing.'), 401);
    if (await overLimit(c, db, 'book')) return tooMany(c);

    const [a, settings] = await Promise.all([loadLiveAppointment(db, input.appointment), loadBookingSettings(db)]);
    if (!a) return c.json(problem('not_found', 'This appointment is not taking bookings.'), 404);
    const signedIn = viewer.state === 'user' && viewer.id !== null;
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
    let priceKey: string | null = null;
    if (paid) {
      priceKey = input.priceKey ?? (a.priceKeys.length === 1 ? a.priceKeys[0]! : null);
      if (!priceKey || !a.priceKeys.includes(priceKey)) fields.priceKey = 'Choose a price.';
    }
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    if (!signedIn && (await overLimit(c, db, 'guestEmail', input.email!.trim().toLowerCase()))) return tooMany(c);

    const userId = signedIn ? viewer.id! : null;
    const email = signedIn ? null : input.email!;
    const now = new Date();

    // A paid booking pays as the person: with several ways to pay, they choose first.
    let gateway = input.gateway;
    if (paid && !gateway) {
      const ways = await listGateways(c.req.url, priceKey!);
      if (ways.ok && ways.data.length > 1) {
        return c.json({...problem('choose_gateway', 'Choose how to pay.'), gateways: ways.data}, 409);
      }
      if (ways.ok && ways.data.length === 1) gateway = ways.data[0]!.slug;
    }

    // A booking attempt carries a key from the browser: a double click, a retry or a reload gets the SAME booking.
    // A repeat of an attempt that already booked skips the "slot is free" and "one per email" checks below,
    // because the first request's own booking would make them fail.
    const key = idempotencyKeyOf(c.req.raw);
    const scope = `booking:${userId ?? `guest:${email}`}`;
    const replay = key
      ? (await db.$queryRaw<{one: number}[]>`SELECT 1 AS one FROM "idempotency_keys" WHERE "scope" = ${scope} AND "key" = ${key} LIMIT 1`).length > 0
      : false;

    // Free the person's own unpaid holds that ran out, check the slot, and the "one per email" rule (in parallel).
    const [, free, duplicate] = await Promise.all([
      db.booking.updateMany({
        where: {appointmentId: a.id, status: 'PENDING_PAYMENT', holdExpiresAt: {lt: now}, ...(userId ? {userId} : {email})},
        data: {status: 'CANCELLED', cancelReason: 'payment_timeout', cancelledAt: now, holdExpiresAt: null},
      }),
      replay ? Promise.resolve(true) : isFreeSlot(db, a, input.start),
      email && !replay
        ? // A guest using the address of an account that already booked: the same rule.
          db.user
            .findUnique({where: {email}, select: {id: true}})
            .then(user =>
              user
                ? db.booking.findFirst({
                    where: {appointmentId: a.id, userId: user.id, OR: [{status: 'CONFIRMED'}, {status: 'PENDING_PAYMENT', holdExpiresAt: {gt: now}}]},
                    select: {id: true},
                  })
                : null
            )
        : Promise.resolve(null),
    ]);
    const already = () => c.json(problem('already_booked', 'This email already has a booking for this appointment. Use the link in its confirmation email to change it.'), 409);
    if (duplicate) return already();
    if (!free) return c.json(problem('slot_unavailable', 'That time is no longer available. Choose another.'), 409);

    const end = new Date(input.start.getTime() + a.durationMin * MINUTE);
    let id: number | null;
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
    };
    try {
      if (key) {
        // The key and the booking commit together; a refusal rolls both back, so the key is free for a new try.
        const done = await idempotent(
          db,
          {scope, key, request: {appointment: a.id, start: input.start.toISOString(), email, firstName, lastName, priceKey, answers: parsed.answers}},
          async tx => {
            const created = await insertIfFree(tx, a, draft);
            if (!created) throw new SlotTaken();
            return {id: created};
          }
        );
        id = done.value.id;
      } else {
        id = await insertIfFree(db, a, draft);
      }
    } catch (error) {
      if (error instanceof SlotTaken) return c.json(problem('slot_unavailable', 'That time was just taken. Choose another.'), 409);
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different booking.'), 409);
      if (isUniqueViolation(error)) return already();
      throw error;
    }
    if (!id) return c.json(problem('slot_unavailable', 'That time was just taken. Choose another.'), 409);

    const view: BookingView = {
      status: paid ? 'PENDING_PAYMENT' : 'CONFIRMED',
      startsAt: input.start.toISOString(),
      endsAt: end.toISOString(),
      timezone: input.timezone,
      firstName,
      appointment: {
        slug: a.slug,
        title: a.title,
        durationMin: a.durationMin,
        locationKind: a.locationKind,
        locationText: a.locationKind === 'IN_PERSON' ? a.locationText : null,
        meetingUrl: !paid && a.locationKind === 'ONLINE' ? a.meetingUrl : null,
      },
      canChange: input.start.getTime() - now.getTime() > CUTOFF_MS,
    };

    if (!paid) {
      await afterConfirmed(c.req.url, {id, startsAt: input.start}, a.reminderMin);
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
      await db.booking.updateMany({
        where: {id, status: 'PENDING_PAYMENT'},
        data: {status: 'CANCELLED', cancelReason: 'payment_failed', cancelledAt: new Date(), holdExpiresAt: null},
      });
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

  .post('/by-token/:token/cancel', tokenParam, withDb, async c => {
    const db = c.var.db;
    if (await overLimit(c, db, 'manage')) return tooMany(c);
    const hash = await sha256Hex(c.req.valid('param').token);
    const now = new Date();
    const {count} = await db.booking.updateMany({
      where: {manageTokenHash: hash, status: 'CONFIRMED', startsAt: {gt: new Date(now.getTime() + CUTOFF_MS)}},
      data: {status: 'CANCELLED', cancelReason: 'invitee', cancelledAt: now},
    });
    const row = await db.booking.findUnique({where: {manageTokenHash: hash}, select: viewSelect});
    c.header('Cache-Control', 'private, no-store');
    if (!row) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    if (!count) {
      if (row.status === 'CANCELLED') return c.json({booking: toView(row)}); // already done: same answer
      return c.json(problem('too_late', 'This booking can no longer be cancelled online (less than 4 hours to go). Contact the host.'), 409);
    }
    await flagRefund(db, row.id);
    await afterCancelled(c.req.url, {id: row.id, startsAt: row.startsAt});
    return c.json({booking: toView(row)});
  })

  .post('/by-token/:token/reschedule', tokenParam, rescheduleBody, withDb, async c => {
    const db = c.var.db;
    if (await overLimit(c, db, 'manage')) return tooMany(c);
    const {start, timezone} = c.req.valid('json');
    const hash = await sha256Hex(c.req.valid('param').token);
    const row = await db.booking.findUnique({where: {manageTokenHash: hash}, select: viewSelect});
    c.header('Cache-Control', 'private, no-store');
    if (!row) return c.json(problem('not_found', 'This link does not work. Use the link in your latest email.'), 404);
    if (row.status !== 'CONFIRMED' || !changeable(row)) {
      return c.json(problem('too_late', 'This booking can no longer be changed online (less than 4 hours to go, or not active). Contact the host.'), 409);
    }
    const a = await loadLiveAppointment(db, row.appointment.slug);
    if (!a || a.id !== row.appointmentId) return c.json(problem('not_bookable', 'This appointment is not taking bookings right now. Contact the host.'), 409);
    if (start.getTime() === row.startsAt.getTime()) return c.json({booking: toView(row)});
    if (!(await isFreeSlot(db, a, start, row.id))) return c.json(problem('slot_unavailable', 'That time is not available. Choose another.'), 409);
    const end = new Date(start.getTime() + a.durationMin * MINUTE);
    if (!(await moveIfFree(db, a, row.id, start, end))) {
      return c.json(problem('slot_unavailable', 'That time was just taken. Choose another.'), 409);
    }
    if (timezone) await db.booking.update({where: {id: row.id}, data: {timezone}, select: {id: true}});
    await afterRescheduled(c.req.url, {id: row.id, startsAt: start}, row.startsAt, a.reminderMin);
    return c.json({booking: toView({...row, startsAt: start, endsAt: end, timezone: timezone ?? row.timezone})});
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
      return {id: row.id, status: view.status, startsAt: view.startsAt, endsAt: view.endsAt, timezone: view.timezone, appointment: view.appointment};
    });
    return c.json({items, nextBefore: rows.length > PAGE_SIZE ? page.at(-1)!.id : null});
  })

  .post('/mine/:id/cancel', withViewer, requireAuth, refuseDemo, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const me = c.var.viewer.id!;
    const now = new Date();
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const own = {id, userId: me, startsAt: {gt: new Date(now.getTime() + CUTOFF_MS)}};
    const [confirmed, unpaid] = await Promise.all([
      db.booking.updateMany({where: {...own, status: 'CONFIRMED'}, data: {status: 'CANCELLED', cancelReason: 'invitee', cancelledAt: now, holdExpiresAt: null}}),
      // Walking away from an unpaid hold is the same as the hold running out: the checkout may still be open, and a
      // payment that arrives later confirms the booking again (confirmPaidBooking) instead of taking money for nothing.
      db.booking.updateMany({where: {...own, status: 'PENDING_PAYMENT'}, data: {status: 'CANCELLED', cancelReason: 'payment_timeout', cancelledAt: now, holdExpiresAt: null}}),
    ]);
    const count = confirmed.count + unpaid.count;
    const row = await db.booking.findFirst({where: {id, userId: me}, select: viewSelect});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!count) {
      if (row.status === 'CANCELLED') return c.json({booking: toView(row)});
      return c.json(problem('too_late', 'This booking can no longer be cancelled online (less than 4 hours to go). Contact the host.'), 409);
    }
    await flagRefund(db, row.id);
    await afterCancelled(c.req.url, {id: row.id, startsAt: row.startsAt});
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
        ...(q.type || scope !== 'all'
          ? {appointment: {...(q.type ? {type: q.type} : {}), ...(scope !== 'all' ? {hostId: c.var.viewer.id!} : {})}}
          : {}),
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
    const window = filterWindow(q.when, q.tz, new Date(), q.from, q.to);

    // Search: names (both kinds of booker); an address only for holders of `site:booking:emails`.
    let searchWhere: Prisma.BookingWhereInput | undefined;
    if (q.search) {
      const or: Prisma.BookingWhereInput[] = [
        {firstName: {contains: q.search, mode: 'insensitive'}},
        {lastName: {contains: q.search, mode: 'insensitive'}},
      ];
      if (fullEmails && q.search.includes('@')) {
        const needle = q.search.toLowerCase();
        const users = await db.user.findMany({where: {email: {contains: needle}}, select: {id: true}, take: 50});
        or.push({email: {contains: needle}});
        if (users.length) or.push({userId: {in: users.map(u => u.id)}});
      }
      searchWhere = {OR: or};
    }

    let cursorWhere: Prisma.BookingWhereInput | undefined;
    if (q.cursor) {
      const [ms, cid] = q.cursor.split('.').map(Number);
      const at = new Date(ms!);
      cursorWhere =
        window.order === 'asc'
          ? {OR: [{startsAt: {gt: at}}, {startsAt: at, id: {gt: cid!}}]}
          : {OR: [{startsAt: {lt: at}}, {startsAt: at, id: {lt: cid!}}]};
    }

    const rows = await db.booking.findMany({
      where: {
        AND: [
          window.start || window.end ? {startsAt: {...(window.start ? {gte: window.start} : {}), ...(window.end ? {lt: window.end} : {})}} : {},
          q.status ? {status: q.status} : {},
          q.appointmentId ? {appointmentId: q.appointmentId} : {},
          q.type || scope !== 'all'
            ? {appointment: {...(q.type ? {type: q.type} : {}), ...(scope !== 'all' ? {hostId: c.var.viewer.id!} : {})}}
            : {},
          searchWhere ?? {},
          cursorWhere ?? {},
        ],
      },
      select: adminSelect,
      orderBy: [{startsAt: window.order}, {id: window.order}],
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const users = await userEmails(db, page.map(r => r.userId), fullEmails);
    const last = page.at(-1);
    const answer: BookingsPage = {
      items: page.map(r => toAdminRow(r, users, fullEmails)),
      nextCursor: rows.length > PAGE_SIZE && last ? `${last.startsAt.getTime()}.${last.id}` : null,
    };
    return c.json(answer);
  })

  .get('/admin/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const [where, fullEmails] = await Promise.all([staffWhere(c, PERMISSIONS.BOOKING_READ, id), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const row = await db.booking.findFirst({
      where,
      select: {...adminSelect, answers: true, checkoutId: true, cancelledAt: true, noShowAt: true},
    });
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const users = await userEmails(db, [row.userId], fullEmails);
    // An email answer is as private as the invitee's address: masked unless the viewer may see emails.
    const answers = storedAnswers(row.answers).map(a =>
      !fullEmails && a.kind === 'email' ? {...a, value: maskEmail(a.value), values: undefined} : a,
    );
    const booking: BookingAdminDetail = {
      ...toAdminRow(row, users, fullEmails),
      answers,
      checkoutId: row.checkoutId,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      noShowAt: row.noShowAt?.toISOString() ?? null,
    };
    return c.json({booking});
  })

  .post('/admin/:id/no-show', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const where = await staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id);
    const now = new Date();
    const {count} = await db.booking.updateMany({where: {...where, status: 'CONFIRMED', startsAt: {lt: now}}, data: {status: 'NO_SHOW', noShowAt: now}});
    const row = await db.booking.findFirst({where, select: {id: true, status: true}});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!count && row.status !== 'NO_SHOW') {
      return c.json(problem('not_allowed', 'Only a confirmed booking that has started can be marked as a no-show.'), 409);
    }
    if (count) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_no_show', target: ['booking', id]});
      await afterNoShow(c.req.url, {id});
    }
    return c.json({ok: true, status: 'NO_SHOW' as const});
  })

  .post('/admin/:id/cancel', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const where = await staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id);
    const now = new Date();
    const {count} = await db.booking.updateMany({
      // Only a confirmed booking: an unpaid one may have an open checkout, and cancelling it here could leave a
      // later payment taking money for a cancelled booking. Its hold ends by itself and frees the seat.
      where: {...where, status: 'CONFIRMED'},
      data: {status: 'CANCELLED', cancelReason: 'host', cancelledAt: now, holdExpiresAt: null},
    });
    const row = await db.booking.findFirst({where, select: {id: true, status: true, startsAt: true}});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!count && row.status !== 'CANCELLED') {
      const message =
        row.status === 'PENDING_PAYMENT'
          ? 'This booking is waiting for payment. It frees its seat by itself when the payment hold ends.'
          : 'Only a confirmed booking can be cancelled.';
      return c.json(problem('not_allowed', message), 409);
    }
    if (count) {
      await flagRefund(db, row.id);
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_cancelled', target: ['booking', id]});
      await afterCancelled(c.req.url, {id: row.id, startsAt: row.startsAt});
    }
    return c.json({ok: true, status: 'CANCELLED' as const});
  });
