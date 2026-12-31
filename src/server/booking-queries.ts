import type {Context} from 'hono';

import {Prisma} from '../generated/prisma/client';
import {
  type BookingAnswer,
  BOOKING_FILTERS,
  BOOKING_LIMITS as L,
  BOOKING_NEEDS,
  type BookingNeed,
  BOOKING_STATUSES,
  type BookingFilter,
  maskPhone,
  QUESTION_KINDS,
  type QuestionKind,
} from '../lib/booking';
import {weekStartOf} from '../lib/week';
import type {PrismaClient} from '../platform/db';
import {PLATFORM_MEETING} from './booking-notices';
import {bookingSql, bookingsOfWho, reachOf, type Who} from './reach';
import {takesBookings} from './host-people';
import {appointmentLocationSelect} from './locations';
import {loadBookingSettings} from './routes/booking-settings';
import {addDays, dateIn, daysBetween, isCalendarDate, isTimeZone, zonedToUtc} from './slots';

/**
 * The staff bookings list's queries, shared by its route (`routes/bookings.ts`), the Contacts route and the CSV
 * export job (`exports.ts`): the filter, its `where` and order, the scope (`all` or the bookings `me` hosts),
 * the select and the masking helpers. No routes here: a job imports this without the HTTP layer.
 */

type Fields = Record<string, string>;

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/** `maria@example.com` → `m•••@example.com` */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return at > 0 ? `${email[0]}•••${email.slice(at)}` : '•••';
}

/** The staff list's filter, as `GET /bookings/admin` and its CSV export (step 2.9) take it. */
export type AdminFilter = {
  when: BookingFilter;
  tz: string;
  from: string;
  to: string;
  status: string;
  appointmentId: number | undefined;
  /** Only bookings with this host. */
  hostId?: number;
  /** Only bookings somebody still has to do something about: a refund, or a host who is still here. */
  needs?: BookingNeed;
  /** Beside a day, a week, a month or a range: only what isn't over yet, or only what is (the list's Upcoming and Past tabs). */
  time?: 'upcoming' | 'past';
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
  const appointmentId = typeof value.appointmentId === 'string' && value.appointmentId ? idOf(value.appointmentId) : undefined;
  const hostId = typeof value.hostId === 'string' && value.hostId ? idOf(value.hostId) : undefined;
  if (value.hostId && !hostId) fields.hostId = 'Choose a host.';
  const needs = typeof value.needs === 'string' && value.needs ? value.needs : undefined;
  if (needs && !(BOOKING_NEEDS as readonly string[]).includes(needs)) fields.needs = 'Choose what to show.';
  const time = value.time === 'upcoming' || value.time === 'past' ? value.time : undefined;
  if (value.time && !time) fields.time = 'Choose upcoming or past.';
  const search = typeof value.search === 'string' ? value.search.trim().slice(0, 80) : '';
  if (Object.keys(fields).length) return {fields};
  return {when, tz, from, to, status, appointmentId, ...(hostId ? {hostId} : {}), ...(needs ? {needs: needs as BookingNeed} : {}), ...(time ? {time} : {}), search};
}

/**
 * What isn't over yet (one going on now is still upcoming: its host has to find it), or what is. A meeting lasts 12 hours at
 * most, so the start says enough for the index. Pure.
 */
export const timeWhere = (time: 'upcoming' | 'past', now: Date): Prisma.BookingWhereInput =>
  time === 'upcoming' ? {startsAt: {gte: new Date(now.getTime() - 86_400_000)}, endsAt: {gt: now}} : {startsAt: {lt: now}, OR: [{endsAt: {lte: now}}, {status: 'NO_SHOW'}]};

/** Names: every word typed is in the first or the last name, so "Jo Example" finds Jo Example. Pure. */
export const nameWhere = (search: string): Prisma.BookingWhereInput => ({
  AND: search.split(/\s+/).filter(Boolean).slice(0, 5).map(word => ({
    OR: [{firstName: {contains: word, mode: 'insensitive' as const}}, {lastName: {contains: word, mode: 'insensitive' as const}}],
  })),
});

/** The [start, end) of a filter in the admin's zone, and its order. Pure. */
export function filterWindow(when: BookingFilter, tz: string, now: Date, from = '', to = '', weekStartsOn = 1): {start?: Date; end?: Date; order: 'asc' | 'desc'} {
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
      const first = weekStartOf(today, weekStartsOn);
      return {start: day(first), end: day(addDays(first, 7)), order: 'asc'};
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
  dueMinor: true,
  dueCurrency: true,
  duePaidAt: true,
  duePaidHow: true,
  clientPackageId: true,
  membershipUseId: true,
  cancelReason: true,
  cancelNote: true,
  needsRefund: true,
  refundedAt: true,
  partRefundMinor: true,
  partRefundCurrency: true,
  erasedAt: true,
  attendingAt: true,
  moveAskedAt: true,
  payAskedAt: true,
  checkoutId: true,
  holdExpiresAt: true,
  releasedAt: true,
  createdAt: true,
  answers: true,
  guests: {select: {email: true}, orderBy: {position: 'asc'}, take: L.guests},
  locationKind: true,
  locationValue: true,
  appointment: {select: {id: true, slug: true, title: true, capacity: true, hostId: true, groupId: true, notifyCancelled: true, poll: {select: {bookingId: true}}, ...appointmentLocationSelect}},
  syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {id: true, recordingFor: true, recordingState: true, recordingDeletesAt: true}, take: 1},
  // Who it is booked with (a collective booking: every host).
  hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: L.poolHosts},
  createdById: true,
  seriesId: true,
  seriesPosition: true,
} as const;

export type AdminSelectRow = Prisma.BookingGetPayload<{select: typeof adminSelect}>;

/**
 * The meeting a poll became for several people: it has no client's address, and `tellVoters` (polls.ts) emails everybody who can
 * come when its time is set, moved or cancelled. Pure.
 */
export const tellsEverybody = (b: {id: number; userId: number | null; email: string | null; erasedAt: Date | null; appointment: {poll: {bookingId: number | null} | null}}): boolean =>
  b.appointment.poll?.bookingId === b.id && b.userId === null && !b.email && b.erasedAt === null;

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

/** The answers for somebody without the emails permission: addresses and numbers masked, the rest as given. Pure. */
export const maskedAnswers = (answers: BookingAnswer[]): BookingAnswer[] =>
  answers.map(({values, ...a}) =>
    a.kind === 'email' ? {...a, value: maskEmail(a.value)} : a.kind === 'phone' && a.value ? {...a, value: maskPhone(a.value)} : {...a, ...(values ? {values} : {})}
  );

/** `Label: value`; a label that ends its own sentence ("What would you like to cover?") takes no colon. Pure. */
export const answerLine = (label: string, value: string): string => `${label.trim()}${/[?!:.？؟।]$/.test(label.trim()) ? '' : ':'} ${value}`;

/** The first answer as `Label: value`, cut to 80 characters. */
export function answersExcerpt(answers: unknown, fullEmails = false): string | null {
  // Without the emails permission an address or a number is never shown: take the first answer that is neither.
  const first = Array.isArray(answers)
    ? (answers as Array<{label?: unknown; value?: unknown; kind?: unknown} | null>).find(a => a && (fullEmails || (a.kind !== 'email' && a.kind !== 'phone')))
    : undefined;
  if (!first || first.value === undefined || first.value === '') return null;
  const text = answerLine(String(first.label ?? ''), String(first.value).trim()).replace(/\s+/g, ' ');
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * `_own` (bookings of appointments they host): the appointment is mine, or the booking is booked with
 * me (a round-robin booking given to me, a collective one I'm in: `booking_hosts`, any state). An admin of a team
 * reaches their team's too (`reach.ts`).
 */
export const ownBookings = (who: Who): Prisma.BookingWhereInput => bookingsOfWho(who);

/** The SQL for the same rule, on the booking aliased `b`. */
export const hostOfSql = (who: Who): Prisma.Sql => bookingSql(who);

/** The bookings a scope reaches, on the booking aliased `b`: all, or (`own`) the ones `who` looks after. */
export const scopeSql = (all: boolean, who: Who): Prisma.Sql => (all ? Prisma.sql`true` : hostOfSql(who));

/** The bookings `codename` reaches, on the booking aliased `b`: all, or (`_own`) their own and their teams'. */
export async function staffScopeSql(c: Context, codename: string): Promise<Prisma.Sql> {
  return bookingSql(await reachOf(c, codename));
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
  o: {all: boolean; me: Who; fullEmails: boolean; now: Date}
): Promise<{where: Prisma.BookingWhereInput; order: 'asc' | 'desc'}> {
  // Weeks start on the owner's day (Booking settings, cached).
  const window = filterWindow(q.when, q.tz, o.now, q.from, q.to, q.when === 'week' ? (await loadBookingSettings(db)).weekStartsOn : undefined);
  let searchWhere: Prisma.BookingWhereInput | undefined;
  if (q.search) {
    // Names: any part of them, on the `bookings_{first,last}_name_trgm_idx` GIN indexes (performance.md "Search").
    const or: Prisma.BookingWhereInput[] = [nameWhere(q.search)];
    if (o.fullEmails && q.search.includes('@')) {
      const needle = q.search.toLowerCase();
      // A guest's address: any part of it (the `bookings_email_trgm_idx` GIN index). An account's: up to 50
      // accounts (`users` is the template's managed table: no index of ours on it, so this one reads it).
      or.push({email: {contains: needle}});
      const users = await db.user.findMany({where: {email: {contains: needle}}, select: {id: true}, take: 50});
      if (users.length) or.push({userId: {in: users.map(u => u.id)}});
    }
    searchWhere = {OR: or};
  }
  const goneHosts = q.needs === 'host' ? await hostsWhoLeft(db, o.now) : [];
  const time = q.when === 'upcoming' || q.when === 'past' ? q.when : q.time;
  const where: Prisma.BookingWhereInput = {
    AND: [
      time ? timeWhere(time, o.now) : {},
      q.when !== time && (window.start || window.end) ? {startsAt: {...(window.start ? {gte: window.start} : {}), ...(window.end ? {lt: window.end} : {})}} : {},
      q.status ? {status: q.status} : {},
      q.appointmentId ? {appointmentId: q.appointmentId} : {},
      q.hostId ? {hosts: {some: {hostId: q.hostId}}} : {},
      q.needs === 'refund' ? {needsRefund: true} : {},
      // On its partial index (`bookings_to_pay_idx`).
      q.needs === 'payment' ? {status: 'CONFIRMED', dueMinor: {not: null}, duePaidAt: null} : {},
      q.needs === 'host' ? {status: 'CONFIRMED', endsAt: {gt: o.now}, hostId: {in: goneHosts}, hosts: {none: {active: true, hostId: {notIn: goneHosts}}}} : {},
      // Its room's recording waits to be saved (`booking_syncs_recording_to_save_idx`).
      q.needs === 'recording' ? {erasedAt: null, syncs: {some: {target: PLATFORM_MEETING, status: 'active', recordingState: {in: ['ready', 'failed']}}}} : {},
      // Asked now, whatever the window: the first of several offered times may be behind us.
      q.needs === 'answer' ? {status: 'PENDING_APPROVAL', holdExpiresAt: {gt: o.now}} : {},
      o.all ? {} : ownBookings(o.me),
      searchWhere ?? {},
    ],
  };
  // A booking whose host has left: the soonest is the most urgent, whatever the window (the oldest recording is deleted first).
  return {where, order: q.needs === 'host' || q.needs === 'answer' || q.needs === 'recording' ? 'asc' : time === 'past' ? 'desc' : window.order};
}

/**
 * Hosts of bookings still to come who can't host any more (suspended, deleted, or no role that hosts). Reads the upcoming
 * bookings only, on `(starts_at, id)`; a meeting lasts 12 hours at most, so one still running started today or yesterday.
 */
export async function hostsWhoLeft(db: PrismaClient, now: Date): Promise<number[]> {
  const rows = await db.$queryRaw<{host_id: number}[]>`
    SELECT DISTINCT h."host_id" FROM "bookings" b JOIN "booking_hosts" h ON h."booking_id" = b."id" AND h."active"
    WHERE b."starts_at" > ${new Date(now.getTime() - 86_400_000)} AND b."ends_at" > ${now} AND b."status" = 'CONFIRMED' AND b."host_id" IS NOT NULL
      AND NOT ${takesBookings(Prisma.sql`h."host_id"`)}
    LIMIT 500`;
  return rows.map(r => r.host_id);
}

/** Keyset: the bookings after `(at, id)` in the list's order. */
export const afterBooking = (order: 'asc' | 'desc', at: Date, id: number): Prisma.BookingWhereInput =>
  order === 'asc' ? {OR: [{startsAt: {gt: at}}, {startsAt: at, id: {gt: id}}]} : {OR: [{startsAt: {lt: at}}, {startsAt: at, id: {lt: id}}]};
