import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {
  APPOINTMENT_STATUSES,
  APPOINTMENT_TYPES,
  APPOINTMENT_VISIBILITIES,
  type AppointmentVisibility,
  type AppointmentAdmin,
  type AppointmentsPage,
  type AppointmentStatus,
  type AppointmentSummary,
  type AppointmentType,
  BOOKING_LIMITS as L,
  type HostLimits,
  type DateOverrideInput,
  type InviteeQuestion,
  LOCATION_KINDS,
  type LocationKind,
  minutesToTime,
  PRICE_KEY_RE,
  type PriceOption,
  type PublicAppointment,
  isChoiceKind,
  QUESTION_KINDS,
  type QuestionKind,
  SLUG_RE,
  type SlotsAnswer,
  timeToMinutes,
  type WeeklyHoursInput,
} from '../../lib/booking';
import type {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {cache} from '../../platform/cache';
import type {PrismaClient} from '../../platform/db';
import {can as canFor, forbidden, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {listPrices} from '../../platform/payments';
import type {Viewer} from '../../platform/types';
import {PERMISSIONS} from '../permissions';
import {
  addDays,
  computeSlots,
  daysBetween,
  groupByDate,
  type Interval,
  intervalWindow,
  isCalendarDate,
  isTimeZone,
  type MeetingLimits,
  NO_LIMITS,
  type SlotRules,
  zonedToUtc,
} from '../slots';
import {loadBookingSettings} from './booking-settings';

/**
 * Appointments: the bookable types hosts publish (docs/API.md has every request and answer).
 *
 * Public (the `/book/<slug>/` page):
 *   GET  /site-api/appointments/sitemap                    LIVE, PUBLIC standard appointments and the host pages
 *                                                          listing them, {slug, updatedAt} (/sitemap.xml)
 *   GET  /site-api/appointments/:slug                      a LIVE appointment (no meeting link); UNLISTED:
 *                                                          `X-Robots-Tag: noindex`, `Cache-Control: private, no-store`
 *   GET  /site-api/appointments/:slug/slots?from=&to=&tz=  free slots in the visitor's zone
 *
 * Holders of `site:appointment:manage` (all) or `site:appointment:manage_own` (those they host):
 *   GET    /site-api/appointments/prices                   one-time prices of the catalogue (the price picker)
 *   GET    /site-api/appointments/host-limits?hostId=      a host's meeting limits (default: mine)
 *   PUT    /site-api/appointments/host-limits              {hostId?, maxPerDay, maxPerWeek, maxPerMonth}
 *   GET    /site-api/appointments/manage?before=&status=&type=&search=
 *   GET    /site-api/appointments/manage/:id
 *   POST   /site-api/appointments/manage
 *   PATCH  /site-api/appointments/manage/:id
 *   DELETE /site-api/appointments/manage/:id
 * Creating, switching to or editing a MAGIC_SLOT also needs `site:appointment:magic_slot`.
 */

const PAGE_SIZE = 20;

/** `can` for a route context (its variables are wider than the guard expects). */
const can = (c: Context, codename: string) => canFor(c as unknown as Context<{Variables: {viewer: Viewer}}>, codename);
const DAY_SECONDS = 86_400;
const RESERVED_SLUGS = new Set(['manage', 'prices', 'sitemap', 'by-token', 'mine', 'admin', 'thanks', 'embed', 'host-limits']);

/* ------------------------------ public loader ------------------------------ */

/** Everything the public routes and the booking route need, cached per slug (cleared on save). */
export interface LiveAppointment {
  id: number;
  tag: number | null;
  slug: string;
  type: AppointmentType;
  title: string;
  description: string;
  durationMin: number;
  slotStepMin: number | null;
  locationKind: LocationKind;
  locationText: string | null;
  meetingUrl: string | null;
  hostId: number | null;
  hostName: string | null;
  /** UNLISTED: reachable by its link only (missing on entries cached before step 1.4: PUBLIC). */
  visibility?: AppointmentVisibility;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  /** The zone its hours are in: its schedule's when it links one, else its own. */
  timezone: string;
  bookingWindowDays: number;
  minNoticeMin: number;
  capacity: number;
  confirmationRedirectUrl: string | null;
  reminderMin: number | null;
  /** The schedule its hours come from (`weekly`, `overrides` and `timezone` are already that schedule's); null = its own. */
  scheduleId?: number | null;
  weekly: {weekday: number; startMin: number; endMin: number}[];
  overrides: {date: string; startMin: number | null; endMin: number | null}[];
  questions: InviteeQuestion[];
  priceKeys: string[];
  /** This appointment's meeting limits. */
  limits: MeetingLimits;
  /** The host's meeting limits across all their appointments (`host_profiles`); null = none. */
  hostLimits: MeetingLimits | null;
}

const cacheKey = (slug: string) => `appointment:slug:${slug}`;

/**
 * Clears the cached public view of every appointment `where` matches (the availability schedule they
 * share changed). Bounded: a schedule has a handful, 500 at most.
 */
export async function clearAppointmentCaches(db: PrismaClient, where: Prisma.AppointmentWhereInput): Promise<void> {
  const rows = await db.appointment.findMany({where, select: {slug: true}, orderBy: {id: 'desc'}, take: 500});
  await Promise.all(rows.map(a => cache.del(cacheKey(a.slug))));
}
/** The sitemap lists (LIVE, PUBLIC standard appointments, and the host pages listing them); cleared by every save. */
const SITEMAP_KEY = 'appointment:sitemap:v2';
const SITEMAP_LIMIT = 1000;

/** A host's profile changed (address, or a host page appeared): the sitemap lists it again. */
export const clearSitemap = () => cache.del(SITEMAP_KEY);

/**
 * A LIVE appointment by slug, or null, with the hours that apply: its schedule's (and that schedule's
 * zone) when it links one, else its own. One query on a miss (the schedule joined in), + the host's
 * name and limits, together. Cleared by an appointment save and by a save of its schedule.
 */
export async function loadLiveAppointment(db: PrismaClient, slug: string): Promise<LiveAppointment | null> {
  if (!SLUG_RE.test(slug) || slug.length > L.slug) return null;
  return cache.getOrSet(cacheKey(slug), DAY_SECONDS, async () => {
    const since = new Date(Date.now() - 2 * DAY_SECONDS * 1000);
    const row = await db.appointment.findFirst({
      where: {slug, status: 'LIVE'},
      select: {
        id: true,
        tag: true,
        slug: true,
        type: true,
        title: true,
        description: true,
        durationMin: true,
        slotStepMin: true,
        locationKind: true,
        locationText: true,
        meetingUrl: true,
        hostId: true,
        visibility: true,
        bufferBeforeMin: true,
        bufferAfterMin: true,
        timezone: true,
        bookingWindowDays: true,
        minNoticeMin: true,
        capacity: true,
        confirmationRedirectUrl: true,
        reminderMin: true,
        maxPerDay: true,
        maxPerWeek: true,
        maxPerMonth: true,
        scheduleId: true,
        weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, take: L.weeklyHours},
        dateOverrides: {where: {date: {gte: since}}, select: {date: true, startMin: true, endMin: true}, orderBy: {date: 'asc'}, take: L.dateOverrides},
        schedule: {
          select: {
            timezone: true,
            weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, take: L.weeklyHours},
            dateOverrides: {where: {date: {gte: since}}, select: {date: true, startMin: true, endMin: true}, orderBy: {date: 'asc'}, take: L.dateOverrides},
          },
        },
        questions: {select: {id: true, label: true, kind: true, required: true, choices: true}, orderBy: {position: 'asc'}, take: L.questions},
        prices: {select: {priceKey: true}, orderBy: {position: 'asc'}, take: L.priceKeys},
      },
    });
    if (!row) return null;
    const hours = row.schedule ?? row;
    const [host, profile] = row.hostId
      ? await Promise.all([
          db.user.findUnique({where: {id: row.hostId}, select: {name: true}}),
          db.hostProfile.findUnique({where: {userId: row.hostId}, select: {maxPerDay: true, maxPerWeek: true, maxPerMonth: true}}),
        ])
      : [null, null];
    return {
      id: row.id,
      tag: row.tag,
      slug: row.slug,
      type: row.type as AppointmentType,
      title: row.title,
      description: row.description,
      durationMin: row.durationMin,
      slotStepMin: row.slotStepMin,
      locationKind: row.locationKind as LocationKind,
      locationText: row.locationText,
      meetingUrl: row.meetingUrl,
      hostId: row.hostId,
      hostName: host?.name ?? null,
      visibility: row.visibility as AppointmentVisibility,
      bufferBeforeMin: row.bufferBeforeMin,
      bufferAfterMin: row.bufferAfterMin,
      timezone: row.schedule?.timezone ?? row.timezone,
      bookingWindowDays: row.bookingWindowDays,
      minNoticeMin: row.minNoticeMin,
      capacity: row.capacity,
      confirmationRedirectUrl: row.confirmationRedirectUrl,
      reminderMin: row.reminderMin,
      scheduleId: row.scheduleId,
      weekly: hours.weeklyHours,
      overrides: hours.dateOverrides.map(o => ({date: o.date.toISOString().slice(0, 10), startMin: o.startMin, endMin: o.endMin})),
      questions: row.questions.map(q => ({id: q.id, label: q.label, kind: q.kind as QuestionKind, required: q.required, options: choicesOf(q.choices)})),
      priceKeys: row.prices.map(p => p.priceKey),
      limits: limitsOf(row),
      hostLimits: profile ? limitsOf(profile) : null,
    } satisfies LiveAppointment;
  });
}

const limitsOf = (row: {maxPerDay: number | null; maxPerWeek: number | null; maxPerMonth: number | null}): MeetingLimits => ({
  day: row.maxPerDay,
  week: row.maxPerWeek,
  month: row.maxPerMonth,
});

export const slotRulesOf = (a: LiveAppointment): SlotRules => ({
  appointmentId: a.id,
  durationMin: a.durationMin,
  slotStepMin: a.slotStepMin,
  bufferBeforeMin: a.bufferBeforeMin,
  bufferAfterMin: a.bufferAfterMin,
  capacity: a.capacity,
  minNoticeMin: a.minNoticeMin,
  bookingWindowDays: a.bookingWindowDays,
  timezone: a.timezone,
  weekly: a.weekly,
  overrides: a.overrides,
  // An entry cached before limits existed has none.
  limits: a.limits ?? NO_LIMITS,
  hostLimits: a.hostLimits ?? null,
});

/**
 * Whose calendar a booking of `a` goes in: the host's `users.id`, or minus the appointment's id when it
 * has no host (sample data). The key of `booking_hosts.host_id`, of the slot read and of the lock.
 */
export const hostKeyOf = (a: {id: number; hostId: number | null}): number => a.hostId ?? -a.id;

type IntervalRow = {appointment_id: number; start_min: number; blocked_from: Date; blocked_to: Date; busy: boolean};

/**
 * The host's active booked time over `intervalWindow` (every appointment of that host; holds that
 * ran out are left out) and their busy time (time off, `busy_blocks`): ONE query, each half on its
 * GiST index (`booking_hosts_no_overlap`, `busy_blocks_host_range_idx`), so it reads that host's rows
 * only, however many bookings the site has. `except`: a booking being moved.
 */
export async function loadIntervals(db: PrismaClient, a: LiveAppointment, range: {start: Date; end: Date}, except = 0): Promise<Interval[]> {
  const window = intervalWindow(slotRulesOf(a), range);
  const rows = await db.$queryRaw<IntervalRow[]>`
    SELECT ("seat_key" >> 32)::int AS appointment_id, ("seat_key" & 4294967295)::int AS start_min, "blocked_from", "blocked_to", false AS busy
    FROM "booking_hosts"
    WHERE "host_id" = ${hostKeyOf(a)} AND "active" AND ("hold_until" IS NULL OR "hold_until" > now())
      AND tstzrange("blocked_from", "blocked_to") && tstzrange(${window.start}::timestamptz, ${window.end}::timestamptz)
      AND "booking_id" <> ${except}
    UNION ALL
    SELECT 0, 0, "starts_at", "ends_at", true
    FROM "busy_blocks"
    WHERE "host_id" = ${hostKeyOf(a)} AND tstzrange("starts_at", "ends_at") && tstzrange(${window.start}::timestamptz, ${window.end}::timestamptz)
    LIMIT 5000`;
  return rows.map(r => ({
    appointmentId: r.appointment_id,
    startMs: r.start_min * 60_000,
    from: new Date(r.blocked_from).getTime(),
    to: new Date(r.blocked_to).getTime(),
    ...(r.busy ? {busy: true} : {}),
  }));
}

/** The public view: never the meeting link, the host's id or the redirect. */
export function publicAppointment(a: LiveAppointment, guestBookingEnabled: boolean): PublicAppointment {
  return {
    slug: a.slug,
    tag: a.tag ?? null,
    type: a.type,
    title: a.title,
    description: a.description,
    durationMin: a.durationMin,
    locationKind: a.locationKind,
    locationText: a.locationKind === 'IN_PERSON' ? a.locationText : null,
    timezone: a.timezone,
    capacity: a.capacity,
    bookingWindowDays: a.bookingWindowDays,
    minNoticeMin: a.minNoticeMin,
    host: a.hostName ? {name: a.hostName} : null,
    visibility: a.visibility ?? 'PUBLIC',
    questions: a.questions,
    priceKeys: a.priceKeys,
    free: a.priceKeys.length === 0,
    guestBookingAllowed: guestBookingEnabled && a.priceKeys.length === 0,
  };
}

/* ------------------------------- validation ------------------------------- */

type Fields = Record<string, string>;

/** An https URL, or null for anything else (javascript:, http:, garbage). */
export function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname ? url.toString() : null;
  } catch {
    return null;
  }
}

/** `Intro Call (30 min)!` → `intro-call-30-min` */
function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/[\s_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'appointment'
  );
}

export interface AppointmentInput {
  tag?: number | null;
  type?: AppointmentType;
  title?: string;
  slug?: string;
  durationMin?: number;
  slotStepMin?: number | null;
  locationKind?: LocationKind;
  locationText?: string | null;
  meetingUrl?: string | null;
  hostId?: number;
  description?: string;
  bufferBeforeMin?: number;
  bufferAfterMin?: number;
  timezone?: string;
  bookingWindowDays?: number;
  minNoticeMin?: number;
  capacity?: number;
  confirmationRedirectUrl?: string | null;
  notifyCancelled?: boolean;
  notifyNoShow?: boolean;
  reminderMin?: number | null;
  hostReminders?: boolean;
  maxPerDay?: number | null;
  maxPerWeek?: number | null;
  maxPerMonth?: number | null;
  /** A schedule of the appointment's host; null = its own hours. */
  scheduleId?: number | null;
  status?: AppointmentStatus;
  visibility?: AppointmentVisibility;
  position?: number;
  weeklyHours?: {weekday: number; startMin: number; endMin: number}[];
  dateOverrides?: {date: string; startMin: number | null; endMin: number | null}[];
  questions?: {label: string; kind: QuestionKind; required: boolean; options: string[]}[];
  priceKeys?: string[];
}

const overlaps = (ranges: Array<[number, number]>) => {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  return sorted.some((r, i) => i > 0 && r[0] < sorted[i - 1]![1]);
};

export type WeeklyRow = {weekday: number; startMin: number; endMin: number};
export type OverrideRow = {date: string; startMin: number | null; endMin: number | null};

/**
 * Weekly hours as sent (`[{weekday, start, end}]`, undefined = none), checked: the rows to store, or
 * undefined with `fields.weeklyHours` set. The one check for an appointment's own hours and a schedule's.
 */
export function parseWeeklyHours(raw: unknown, fields: Fields): WeeklyRow[] | undefined {
  const list = raw === undefined ? [] : raw;
  const out: WeeklyRow[] = [];
  if (!Array.isArray(list) || list.length > L.weeklyHours) {
    fields.weeklyHours = `Add at most ${L.weeklyHours} ranges.`;
    return undefined;
  }
  for (const item of list as Array<Partial<WeeklyHoursInput>>) {
    const startMin = timeToMinutes(String(item?.start ?? ''));
    const endMin = timeToMinutes(String(item?.end ?? ''));
    const weekday = item?.weekday;
    if (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 0 || weekday > 6 || startMin === null || endMin === null || startMin >= endMin || startMin >= 1440) {
      fields.weeklyHours = 'Each range needs a weekday and a start before its end, like 09:00 to 17:00.';
      return undefined;
    }
    out.push({weekday, startMin, endMin});
  }
  for (let d = 0; d < 7; d++) {
    if (overlaps(out.filter(r => r.weekday === d).map(r => [r.startMin, r.endMin]))) {
      fields.weeklyHours = 'Ranges on the same day must not overlap.';
      return undefined;
    }
  }
  return out;
}

/** Date overrides as sent (`[{date, closed, start, end}]`, undefined = none), checked as `parseWeeklyHours`. */
export function parseDateOverrides(raw: unknown, fields: Fields): OverrideRow[] | undefined {
  const list = raw === undefined ? [] : raw;
  const out: OverrideRow[] = [];
  if (!Array.isArray(list) || list.length > L.dateOverrides) {
    fields.dateOverrides = `Add at most ${L.dateOverrides} date changes.`;
    return undefined;
  }
  for (const item of list as Array<Partial<DateOverrideInput>>) {
    if (!isCalendarDate(item?.date)) {
      fields.dateOverrides = 'Each date change needs a date like 2026-12-24.';
      return undefined;
    }
    if (item.closed === true) {
      out.push({date: item.date, startMin: null, endMin: null});
      continue;
    }
    const startMin = timeToMinutes(String(item.start ?? ''));
    const endMin = timeToMinutes(String(item.end ?? ''));
    if (startMin === null || endMin === null || startMin >= endMin || startMin >= 1440) {
      fields.dateOverrides = 'Each date change is closed, or has a start before its end.';
      return undefined;
    }
    out.push({date: item.date, startMin, endMin});
  }
  for (const date of new Set(out.map(o => o.date))) {
    const day = out.filter(o => o.date === date);
    if (day.some(o => o.startMin === null) && day.length > 1) fields.dateOverrides = 'A closed date cannot also have hours.';
    else if (overlaps(day.filter(o => o.startMin !== null).map(o => [o.startMin!, o.endMin!]))) fields.dateOverrides = 'Hours on the same date must not overlap.';
    if (fields.dateOverrides) return undefined;
  }
  return out;
}

/** Stored hours back to the API's shape (`09:00`, `closed`). */
export const hoursOut = (row: {weeklyHours: WeeklyRow[]; dateOverrides: Array<{date: Date; startMin: number | null; endMin: number | null}>}) => ({
  weeklyHours: row.weeklyHours.map(w => ({weekday: w.weekday, start: minutesToTime(w.startMin), end: minutesToTime(w.endMin)})),
  dateOverrides: row.dateOverrides.map(o => ({
    date: o.date.toISOString().slice(0, 10),
    closed: o.startMin === null,
    start: o.startMin === null ? null : minutesToTime(o.startMin),
    end: o.endMin === null ? null : minutesToTime(o.endMin),
  })),
});

/** Override rows as Prisma writes them (a `date` column). */
export const overrideData = (rows: OverrideRow[]) => rows.map(o => ({...o, date: new Date(`${o.date}T00:00:00Z`)}));

/** Checks a create (`partial = false`) or an edit (`partial = true`) field by field. Pure. */
export function parseAppointment(raw: unknown, partial: boolean): {input: AppointmentInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const input: AppointmentInput = {};
  const fields: Fields = {};
  const has = (key: string) => v[key] !== undefined;
  const need = (key: string) => has(key) || !partial;

  const text = (key: string, max: number, min: number, message: string): string | undefined => {
    const s = typeof v[key] === 'string' ? (v[key] as string).trim() : '';
    if (s.length < min || s.length > max) {
      fields[key] = message;
      return undefined;
    }
    return s;
  };
  const int = (key: string, min: number, max: number, message: string, fallback?: number): number | undefined => {
    const value = v[key] === undefined ? fallback : v[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      fields[key] = message;
      return undefined;
    }
    return value;
  };
  const optionalInt = (key: string, min: number, max: number, message: string): number | null | undefined => {
    if (v[key] === null || v[key] === '') return null;
    return int(key, min, max, message);
  };
  const bool = (key: string, fallback: boolean): boolean | undefined => {
    const value = v[key] === undefined ? fallback : v[key];
    if (typeof value !== 'boolean') {
      fields[key] = 'Choose yes or no.';
      return undefined;
    }
    return value;
  };
  const url = (key: string, message: string): string | null | undefined => {
    if (v[key] === null || v[key] === '' || v[key] === undefined) return null;
    const s = typeof v[key] === 'string' ? (v[key] as string).trim() : '';
    const ok = s.length <= L.url ? safeHttpsUrl(s) : null;
    if (!ok) fields[key] = message;
    return ok ?? undefined;
  };

  if (need('type')) {
    const type = v.type ?? 'STANDARD';
    if (!(APPOINTMENT_TYPES as readonly unknown[]).includes(type)) fields.type = 'Choose Standard or Magic Slot.';
    else input.type = type as AppointmentType;
  }
  if (has('tag')) input.tag = optionalInt('tag', L.tag.min, L.tag.max, `Choose a colour tag from ${L.tag.min} to ${L.tag.max}.`);
  if (need('title')) input.title = text('title', L.title, 1, `A title needs 1 to ${L.title} characters.`);
  if (has('slug') && v.slug !== '' && v.slug !== null) {
    const slug = typeof v.slug === 'string' ? v.slug.trim().toLowerCase() : '';
    if (!SLUG_RE.test(slug) || slug.length > L.slug) fields.slug = 'Use lower-case letters, digits and dashes, like intro-call.';
    else if (RESERVED_SLUGS.has(slug)) fields.slug = 'That address is reserved. Choose another.';
    else input.slug = slug;
  }
  if (need('durationMin')) {
    input.durationMin = int('durationMin', L.durationMin.min, L.durationMin.max, `Choose a duration from ${L.durationMin.min} to ${L.durationMin.max} minutes.`);
  }
  if (has('slotStepMin')) {
    input.slotStepMin = optionalInt('slotStepMin', L.slotStepMin.min, L.slotStepMin.max, `Start times step by ${L.slotStepMin.min} to ${L.slotStepMin.max} minutes.`);
  }
  if (need('locationKind')) {
    const kind = v.locationKind ?? 'ONLINE';
    if (!(LOCATION_KINDS as readonly unknown[]).includes(kind)) fields.locationKind = 'Choose in person or online.';
    else input.locationKind = kind as LocationKind;
  }
  if (has('locationText')) {
    if (v.locationText === null || v.locationText === '') input.locationText = null;
    else input.locationText = text('locationText', L.locationText, 1, `An address needs at most ${L.locationText} characters.`);
  }
  if (has('meetingUrl')) input.meetingUrl = url('meetingUrl', 'The meeting link must be an https:// link.');
  if (has('hostId')) {
    if (typeof v.hostId !== 'number' || !Number.isSafeInteger(v.hostId) || v.hostId < 1) fields.hostId = 'Choose a host.';
    else input.hostId = v.hostId;
  }
  if (need('description')) {
    const d = v.description === undefined ? '' : v.description;
    if (typeof d !== 'string' || d.length > L.description) fields.description = `A description needs at most ${L.description} characters.`;
    else input.description = d.trim();
  }
  for (const key of ['bufferBeforeMin', 'bufferAfterMin'] as const) {
    if (need(key)) input[key] = int(key, L.bufferMin.min, L.bufferMin.max, `A buffer is 0 to ${L.bufferMin.max} minutes.`, 0);
  }
  if (need('timezone')) {
    const tz = v.timezone ?? 'UTC';
    if (!isTimeZone(tz)) fields.timezone = 'Choose a time zone, like Europe/London.';
    else input.timezone = tz;
  }
  if (need('bookingWindowDays')) {
    const w = L.bookingWindowDays;
    input.bookingWindowDays = int('bookingWindowDays', w.min, w.max, `People can book ${w.min} to ${w.max} days ahead.`, w.default);
  }
  if (need('minNoticeMin')) {
    const n = L.minNoticeMin;
    input.minNoticeMin = int('minNoticeMin', n.min, n.max, `Minimum notice is 0 to ${n.max} minutes.`, n.default);
  }
  if (need('capacity')) {
    const cap = L.capacity;
    input.capacity = int('capacity', cap.min, cap.max, `Seats per slot are ${cap.min} to ${cap.max}.`, cap.default);
  }
  if (has('confirmationRedirectUrl')) input.confirmationRedirectUrl = url('confirmationRedirectUrl', 'The redirect must be an https:// link.');
  if (need('notifyCancelled')) input.notifyCancelled = bool('notifyCancelled', true);
  if (need('notifyNoShow')) input.notifyNoShow = bool('notifyNoShow', true);
  if (has('reminderMin')) {
    input.reminderMin = optionalInt('reminderMin', L.reminderMin.min, L.reminderMin.max, `A reminder goes ${L.reminderMin.min} to ${L.reminderMin.max} minutes before.`);
  }
  if (need('hostReminders')) input.hostReminders = bool('hostReminders', false);
  for (const [key, period] of [['maxPerDay', 'a day'], ['maxPerWeek', 'a week'], ['maxPerMonth', 'a month']] as const) {
    if (has(key)) input[key] = optionalInt(key, L.meetingLimit.min, L.meetingLimit.max, `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings ${period}, or leave it empty.`);
  }
  if (has('scheduleId')) {
    if (v.scheduleId === null || v.scheduleId === '') input.scheduleId = null;
    else if (typeof v.scheduleId !== 'number' || !Number.isSafeInteger(v.scheduleId) || v.scheduleId < 1) fields.scheduleId = 'Choose a schedule.';
    else input.scheduleId = v.scheduleId;
  }
  if (need('status')) {
    const status = v.status ?? 'DRAFT';
    if (!(APPOINTMENT_STATUSES as readonly unknown[]).includes(status)) fields.status = 'Choose Draft or Live.';
    else input.status = status as AppointmentStatus;
  }
  if (need('visibility')) {
    const visibility = v.visibility ?? 'PUBLIC';
    if (!(APPOINTMENT_VISIBILITIES as readonly unknown[]).includes(visibility)) fields.visibility = 'Choose Public or Unlisted.';
    else input.visibility = visibility as AppointmentVisibility;
  }
  if (has('position')) {
    input.position = int('position', L.position.min, L.position.max, `Choose a place from ${L.position.min} to ${L.position.max}.`);
  }

  if (need('weeklyHours')) {
    const out = parseWeeklyHours(v.weeklyHours, fields);
    if (out) input.weeklyHours = out;
  }
  if (need('dateOverrides')) {
    const out = parseDateOverrides(v.dateOverrides, fields);
    if (out) input.dateOverrides = out;
  }

  if (need('questions')) {
    const list = v.questions === undefined ? [] : v.questions;
    const out: NonNullable<AppointmentInput['questions']> = [];
    if (!Array.isArray(list) || list.length > L.questions) fields.questions = `Add at most ${L.questions} questions.`;
    else {
      for (const item of list as Array<Record<string, unknown>>) {
        const label = typeof item?.label === 'string' ? item.label.trim() : '';
        const kind = item?.kind ?? 'text';
        const options = item?.options === undefined ? [] : item.options;
        if (!label || label.length > L.questionLabel) {
          fields.questions = `Each question needs 1 to ${L.questionLabel} characters.`;
          break;
        }
        if (!(QUESTION_KINDS as readonly unknown[]).includes(kind)) {
          fields.questions = 'Choose a kind of answer for each question.';
          break;
        }
        if (
          !Array.isArray(options) ||
          options.length > L.questionOptions ||
          options.some(o => typeof o !== 'string' || !o.trim() || o.trim().length > L.optionLength) ||
          (isChoiceKind(String(kind)) && new Set(options.map(o => String(o).trim())).size !== options.length) ||
          (isChoiceKind(String(kind)) && options.length < 2)
        ) {
          fields.questions = `A choice question needs 2 to ${L.questionOptions} different choices of at most ${L.optionLength} characters.`;
          break;
        }
        out.push({label, kind: kind as QuestionKind, required: item.required === true, options: isChoiceKind(String(kind)) ? (options as string[]).map(o => o.trim()) : []});
      }
      if (!fields.questions) input.questions = out;
    }
  }

  if (need('priceKeys')) {
    const list = v.priceKeys === undefined ? [] : v.priceKeys;
    if (
      !Array.isArray(list) ||
      list.length > L.priceKeys ||
      list.some(k => typeof k !== 'string' || !PRICE_KEY_RE.test(k)) ||
      new Set(list).size !== list.length
    ) {
      fields.priceKeys = `Choose up to ${L.priceKeys} different prices.`;
    } else input.priceKeys = list as string[];
  }

  return {input, fields};
}

const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const appointmentBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const {input, fields} = parseAppointment(value, partial);
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    return input;
  });

const listQuery = validator('query', value => ({
  before: typeof value.before === 'string' ? value.before : '',
  status: typeof value.status === 'string' && (APPOINTMENT_STATUSES as readonly string[]).includes(value.status) ? value.status : '',
  type: typeof value.type === 'string' && (APPOINTMENT_TYPES as readonly string[]).includes(value.type) ? value.type : '',
  search: typeof value.search === 'string' ? value.search.trim().slice(0, 80) : '',
}));

const slotsQuery = validator('query', (value, c) => {
  const from = typeof value.from === 'string' ? value.from : '';
  const to = typeof value.to === 'string' ? value.to : '';
  const tz = typeof value.tz === 'string' ? value.tz : '';
  const fields: Fields = {};
  if (!isCalendarDate(from)) fields.from = 'Give a start date like 2026-11-02.';
  if (!isCalendarDate(to)) fields.to = 'Give an end date like 2026-11-30.';
  if (!isTimeZone(tz)) fields.tz = 'Give a time zone like Europe/London.';
  if (!Object.keys(fields).length) {
    const span = daysBetween(from, to);
    if (span < 0 || span >= L.slotRangeDays) fields.to = `Ask for 1 to ${L.slotRangeDays} days at a time.`;
  }
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {from, to, tz};
});

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/* --------------------------------- admin --------------------------------- */

const adminSelect = {
  id: true,
  tag: true,
  slug: true,
  title: true,
  type: true,
  status: true,
  visibility: true,
  position: true,
  durationMin: true,
  slotStepMin: true,
  locationKind: true,
  locationText: true,
  meetingUrl: true,
  hostId: true,
  description: true,
  bufferBeforeMin: true,
  bufferAfterMin: true,
  timezone: true,
  bookingWindowDays: true,
  minNoticeMin: true,
  capacity: true,
  confirmationRedirectUrl: true,
  notifyCancelled: true,
  notifyNoShow: true,
  reminderMin: true,
  hostReminders: true,
  maxPerDay: true,
  maxPerWeek: true,
  maxPerMonth: true,
  scheduleId: true,
  createdAt: true,
  updatedAt: true,
  weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, orderBy: [{weekday: 'asc' as const}, {startMin: 'asc' as const}], take: L.weeklyHours},
  dateOverrides: {select: {date: true, startMin: true, endMin: true}, orderBy: [{date: 'asc' as const}, {startMin: 'asc' as const}], take: L.dateOverrides},
  questions: {select: {id: true, label: true, kind: true, required: true, choices: true}, orderBy: {position: 'asc' as const}, take: L.questions},
  prices: {select: {priceKey: true}, orderBy: {position: 'asc' as const}, take: L.priceKeys},
} satisfies Prisma.AppointmentSelect;

const summarySelect = {
  id: true,
  tag: true,
  slug: true,
  title: true,
  type: true,
  status: true,
  visibility: true,
  position: true,
  durationMin: true,
  locationKind: true,
  capacity: true,
  hostId: true,
  updatedAt: true,
  // The payment plans, in the same query (a join).
  prices: {select: {priceKey: true}, orderBy: {position: 'asc' as const}, take: L.priceKeys},
} satisfies Prisma.AppointmentSelect;

type SummaryRow = {
  id: number;
  tag: number | null;
  slug: string;
  title: string;
  type: string;
  status: string;
  visibility: string;
  position: number;
  durationMin: number;
  locationKind: string;
  capacity: number;
  hostId: number | null;
  updatedAt: Date;
  prices: {priceKey: string}[];
};

const toSummary = (row: SummaryRow, hosts: Map<number, string>): AppointmentSummary => ({
  id: row.id,
  tag: row.tag,
  slug: row.slug,
  title: row.title,
  type: row.type as AppointmentType,
  status: row.status as AppointmentStatus,
  visibility: row.visibility as AppointmentVisibility,
  position: row.position,
  durationMin: row.durationMin,
  locationKind: row.locationKind as LocationKind,
  capacity: row.capacity,
  host: row.hostId && hosts.has(row.hostId) ? {id: row.hostId, name: hosts.get(row.hostId)!} : null,
  updatedAt: row.updatedAt.toISOString(),
  priceKeys: row.prices.map(p => p.priceKey),
});

async function hostNames(db: PrismaClient, ids: Array<number | null>): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((id): id is number => typeof id === 'number'))];
  if (!unique.length) return new Map();
  const users = await db.user.findMany({where: {id: {in: unique}}, select: {id: true, name: true}, take: unique.length});
  return new Map(users.map(u => [u.id, u.name]));
}

type AdminRow = Prisma.AppointmentGetPayload<{select: typeof adminSelect}>;

function toAdmin(row: AdminRow, hosts: Map<number, string>): AppointmentAdmin {
  return {
    ...toSummary(row, hosts),
    slotStepMin: row.slotStepMin,
    locationText: row.locationText,
    meetingUrl: row.meetingUrl,
    description: row.description,
    bufferBeforeMin: row.bufferBeforeMin,
    bufferAfterMin: row.bufferAfterMin,
    timezone: row.timezone,
    bookingWindowDays: row.bookingWindowDays,
    minNoticeMin: row.minNoticeMin,
    confirmationRedirectUrl: row.confirmationRedirectUrl,
    notifyCancelled: row.notifyCancelled,
    notifyNoShow: row.notifyNoShow,
    reminderMin: row.reminderMin,
    hostReminders: row.hostReminders,
    maxPerDay: row.maxPerDay,
    maxPerWeek: row.maxPerWeek,
    maxPerMonth: row.maxPerMonth,
    scheduleId: row.scheduleId,
    ...hoursOut(row),
    questions: row.questions.map(q => ({id: q.id, label: q.label, kind: q.kind as QuestionKind, required: q.required, options: choicesOf(q.choices)})),
    priceKeys: row.prices.map(p => p.priceKey),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Unknown or recurring price keys → a field message; null when every key is a one-time price. */
async function checkPrices(requestUrl: string, keys: string[] | undefined): Promise<{fields?: Fields; unavailable?: string} | null> {
  if (!keys?.length) return null;
  const catalogue = await listPrices(requestUrl, {ttlSeconds: 60});
  if (!catalogue.ok) return {unavailable: catalogue.message};
  const byKey = new Map(catalogue.data.prices.map(p => [p.key, p]));
  const bad = keys.find(k => byKey.get(k)?.interval !== 'one_time');
  return bad ? {fields: {priceKeys: `"${bad}" is not a one-time price in the catalogue.`}} : null;
}

/** A question as stored: its choices in the `choices` JSON column (never the old `options` array). */
const questionRow = ({options, ...q}: NonNullable<AppointmentInput['questions']>[number], position: number) => ({...q, choices: options, position});

/** A question's stored choices, as strings (anything else in the JSON is dropped). */
const choicesOf = (json: Prisma.JsonValue): string[] => (Array.isArray(json) ? json.filter((c): c is string => typeof c === 'string') : []);

const childData = (input: AppointmentInput) => ({
  ...(input.weeklyHours ? {weeklyHours: {create: input.weeklyHours}} : {}),
  ...(input.dateOverrides ? {dateOverrides: {create: overrideData(input.dateOverrides)}} : {}),
  ...(input.questions ? {questions: {create: input.questions.map(questionRow)}} : {}),
  ...(input.priceKeys ? {prices: {create: input.priceKeys.map((priceKey, position) => ({priceKey, position}))}} : {}),
});

/** The scalar columns of an input (children go through `childData`). */
function scalarData(input: AppointmentInput) {
  const {weeklyHours: _w, dateOverrides: _d, questions: _q, priceKeys: _p, ...scalars} = input;
  return scalars;
}

const isUnique = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';

/** Postgres refused an overlap (`23P01`, the `booking_hosts_no_overlap` exclusion constraint), however the driver reports it. */
export function isOverlapError(error: unknown): boolean {
  const e = error as {code?: unknown; meta?: {code?: unknown; driverAdapterError?: {cause?: {originalCode?: unknown}}}; message?: unknown} | null;
  return (
    e?.meta?.code === '23P01' ||
    e?.meta?.driverAdapterError?.cause?.originalCode === '23P01' ||
    (typeof e?.message === 'string' && /23P01|booking_hosts_no_overlap|exclusion constraint/i.test(e.message))
  );
}

const NOT_HOSTS_SCHEDULE = "Choose one of the host's schedules, or this appointment's own hours.";

/** True when `scheduleId` is null (its own hours) or a schedule `hostId` owns. One indexed read. */
async function scheduleOf(db: PrismaClient, hostId: number | null, scheduleId: number | null | undefined): Promise<boolean> {
  if (!scheduleId) return true;
  if (!hostId) return false;
  return Boolean(await db.availabilitySchedule.findFirst({where: {id: scheduleId, ownerId: hostId}, select: {id: true}}));
}

/* ------------------------------ host limits ------------------------------ */

const limitsBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const out: {hostId?: number; maxPerDay: number | null; maxPerWeek: number | null; maxPerMonth: number | null} = {maxPerDay: null, maxPerWeek: null, maxPerMonth: null};
  if (v.hostId !== undefined && v.hostId !== null) {
    if (typeof v.hostId !== 'number' || !Number.isSafeInteger(v.hostId) || v.hostId < 1) fields.hostId = 'Choose a host.';
    else out.hostId = v.hostId;
  }
  for (const [key, period] of [['maxPerDay', 'a day'], ['maxPerWeek', 'a week'], ['maxPerMonth', 'a month']] as const) {
    const n = v[key];
    if (n === undefined || n === null || n === '') continue;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < L.meetingLimit.min || n > L.meetingLimit.max) {
      fields[key] = `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings ${period}, or leave it empty.`;
    } else out[key] = n;
  }
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return out;
});

const hostQuery = validator('query', (value, c) => {
  if (value.hostId === undefined || value.hostId === '') return {hostId: undefined};
  const hostId = idOf(value.hostId);
  return hostId ? {hostId} : c.json(problem('not_found', 'No such host.'), 404);
});

/**
 * The host a limits request is about: mine by default; another user only for holders of
 * `site:appointment:manage` (all), and only an active user. Anything else is a 404 (no oracle).
 */
async function limitsHost(c: Context, db: PrismaClient, asked: number | undefined): Promise<number | null> {
  const me = (c.var as {viewer: Viewer}).viewer.id!;
  if (asked === undefined || asked === me) return me;
  if ((await permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE)) !== 'all') return null;
  const user = await db.user.findFirst({where: {id: asked, status: 'active'}, select: {id: true}});
  return user?.id ?? null;
}

const hostLimitsOf = (hostId: number, row: {maxPerDay: number | null; maxPerWeek: number | null; maxPerMonth: number | null} | null): HostLimits => ({
  hostId,
  maxPerDay: row?.maxPerDay ?? null,
  maxPerWeek: row?.maxPerWeek ?? null,
  maxPerMonth: row?.maxPerMonth ?? null,
});

export const appointmentRoutes = new Hono()
  // ---- staff (registered before `/:slug` so `manage` is never a slug) ----
  .get('/prices', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), async c => {
    // Recurring prices are left out: a booking is paid once.
    const catalogue = await listPrices(c.req.url, {ttlSeconds: 60});
    if (!catalogue.ok) return c.json(problem('payments_unavailable', catalogue.message), 503);
    const prices: PriceOption[] = catalogue.data.prices
      .filter(p => p.interval === 'one_time')
      .slice(0, 100)
      .map(p => ({key: p.key, name: p.name, amountCents: p.amountCents, currency: p.currency, interval: p.interval}));
    return c.json({prices, ready: catalogue.data.ready, mode: catalogue.data.mode});
  })

  .get('/host-limits', hostQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const hostId = await limitsHost(c, c.var.db, c.req.valid('query').hostId);
    if (!hostId) return c.json(problem('not_found', 'No such host.'), 404);
    const row = await c.var.db.hostProfile.findUnique({where: {userId: hostId}, select: {maxPerDay: true, maxPerWeek: true, maxPerMonth: true}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({limits: hostLimitsOf(hostId, row)});
  })

  .put('/host-limits', limitsBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {hostId: asked, ...limits} = c.req.valid('json');
    const db = c.var.db;
    const hostId = await limitsHost(c, db, asked);
    if (!hostId) return c.json(problem('not_found', 'No such host.'), 404);
    const [row, slugs] = await Promise.all([
      db.hostProfile.upsert({
        where: {userId: hostId},
        create: {userId: hostId, ...limits},
        update: limits,
        select: {maxPerDay: true, maxPerWeek: true, maxPerMonth: true},
      }),
      // Every cached appointment of this host carries its limits (bounded: a host has a handful).
      db.appointment.findMany({where: {hostId}, select: {slug: true}, orderBy: {id: 'desc'}, take: 500}),
    ]);
    await Promise.all(slugs.map(a => cache.del(cacheKey(a.slug))));
    await audit(db, {actorUserId: c.var.viewer.id, action: 'host_limits_changed', target: ['user', hostId], meta: limits});
    return c.json({limits: hostLimitsOf(hostId, row)});
  })

  .get('/manage', listQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {before, status, type, search} = c.req.valid('query');
    const scope = await permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const cursor = idOf(before);
    const rows = await c.var.db.appointment.findMany({
      select: summarySelect,
      where: {
        ...(scope === 'all' ? {} : {hostId: c.var.viewer.id!}),
        ...(cursor ? {id: {lt: cursor}} : {}),
        ...(status ? {status} : {}),
        ...(type ? {type} : {}),
        ...(search ? {title: {contains: search, mode: 'insensitive' as const}} : {}),
      },
      orderBy: {id: 'desc'},
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const hosts = await hostNames(c.var.db, page.map(r => r.hostId));
    const answer: AppointmentsPage = {
      items: page.map(r => toSummary(r, hosts)),
      nextBefore: rows.length > PAGE_SIZE ? page.at(-1)!.id : null,
    };
    return c.json(answer);
  })

  .get('/manage/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const scope = await permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const row = id
      ? await c.var.db.appointment.findFirst({where: {id, ...(scope === 'all' ? {} : {hostId: c.var.viewer.id!})}, select: adminSelect})
      : null;
    if (!row) return c.json(problem('not_found', 'No such appointment.'), 404);
    const hosts = await hostNames(c.var.db, [row.hostId]);
    return c.json({appointment: toAdmin(row, hosts)});
  })

  .post('/manage', appointmentBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const [scope, magic] = await Promise.all([permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE), can(c, PERMISSIONS.MAGIC_SLOT_MANAGE)]);
    if (input.type === 'MAGIC_SLOT' && !magic) return forbidden(c);
    // Hosts with `_own` only create appointments they host; staff may name any active user.
    const hostId = input.hostId ?? me;
    if (scope !== 'all' && hostId !== me) return forbidden(c);
    if (input.locationKind === 'IN_PERSON' && !input.locationText) {
      return c.json(invalid({locationText: 'Add the address for an in-person appointment.'}), 422);
    }
    const [host, prices, scheduleOk] = await Promise.all([
      hostId === me ? Promise.resolve({id: me}) : db.user.findFirst({where: {id: hostId, status: 'active'}, select: {id: true}}),
      checkPrices(c.req.url, input.priceKeys),
      scheduleOf(db, hostId, input.scheduleId),
    ]);
    if (!host) return c.json(invalid({hostId: 'Choose an active user as the host.'}), 422);
    if (!scheduleOk) return c.json(invalid({scheduleId: NOT_HOSTS_SCHEDULE}), 422);
    if (prices?.unavailable) return c.json(problem('payments_unavailable', prices.unavailable), 503);
    if (prices?.fields) return c.json(invalid(prices.fields), 422);

    const base = input.slug ?? slugify(input.title!);
    const startSlug = RESERVED_SLUGS.has(base) ? `${base}-1` : base;
    const data = {...scalarData(input), title: input.title!, durationMin: input.durationMin!, hostId, createdBy: me, ...childData(input)} satisfies Omit<Prisma.AppointmentUncheckedCreateInput, 'slug'>;
    let row;
    try {
      row = await db.appointment.create({data: {...data, slug: startSlug}, select: adminSelect});
    } catch (error) {
      if (!isUnique(error)) throw error;
      // A chosen slug that is taken is the person's to change; a generated one gets a suffix.
      if (input.slug) return c.json(invalid({slug: 'That address is taken. Choose another.'}), 409);
      row = await db.appointment.create({data: {...data, slug: `${base.slice(0, 80)}-${crypto.randomUUID().slice(0, 6)}`}, select: adminSelect});
    }
    await cache.del(SITEMAP_KEY);
    await audit(db, {actorUserId: me, action: 'appointment_created', target: ['appointment', row.id], meta: {type: row.type}});
    const hosts = await hostNames(db, [row.hostId]);
    return c.json({appointment: toAdmin(row, hosts)}, 201);
  })

  .patch('/manage/:id', appointmentBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const [scope, magic] = await Promise.all([permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE), can(c, PERMISSIONS.MAGIC_SLOT_MANAGE)]);
    const found = id
      ? await db.appointment.findFirst({
          where: {id, ...(scope === 'all' ? {} : {hostId: me})},
          select: {id: true, slug: true, type: true, hostId: true, locationKind: true, locationText: true, scheduleId: true},
        })
      : null;
    if (!found) return c.json(problem('not_found', 'No such appointment.'), 404);
    if ((found.type === 'MAGIC_SLOT' || input.type === 'MAGIC_SLOT') && !magic) return forbidden(c);
    if (input.hostId !== undefined && input.hostId !== found.hostId) {
      if (scope !== 'all' && input.hostId !== me) return forbidden(c);
    }
    const kind = input.locationKind ?? found.locationKind;
    const address = input.locationText !== undefined ? input.locationText : found.locationText;
    if (kind === 'IN_PERSON' && !address) return c.json(invalid({locationText: 'Add the address for an in-person appointment.'}), 422);

    // A linked schedule must be the (new) host's: checked when either changes.
    const hostChanged = input.hostId !== undefined && input.hostId !== found.hostId;
    const scheduleId = input.scheduleId !== undefined ? input.scheduleId : found.scheduleId;
    const checkSchedule = hostChanged || (input.scheduleId !== undefined && input.scheduleId !== found.scheduleId);
    const [host, prices, scheduleOk] = await Promise.all([
      input.hostId === undefined || input.hostId === found.hostId || input.hostId === me
        ? Promise.resolve({id: 0})
        : db.user.findFirst({where: {id: input.hostId, status: 'active'}, select: {id: true}}),
      checkPrices(c.req.url, input.priceKeys),
      checkSchedule ? scheduleOf(db, input.hostId ?? found.hostId, scheduleId) : true,
    ]);
    if (!host) return c.json(invalid({hostId: 'Choose an active user as the host.'}), 422);
    if (!scheduleOk) return c.json(invalid({scheduleId: NOT_HOSTS_SCHEDULE}), 422);
    if (prices?.unavailable) return c.json(problem('payments_unavailable', prices.unavailable), 503);
    if (prices?.fields) return c.json(invalid(prices.fields), 422);

    // Children given = replaced as a whole (one update: Prisma runs it in one transaction).
    const children = {
      ...(input.weeklyHours ? {weeklyHours: {deleteMany: {}, create: input.weeklyHours}} : {}),
      ...(input.dateOverrides ? {dateOverrides: {deleteMany: {}, create: overrideData(input.dateOverrides)}} : {}),
      ...(input.questions ? {questions: {deleteMany: {}, create: input.questions.map(questionRow)}} : {}),
      ...(input.priceKeys ? {prices: {deleteMany: {}, create: input.priceKeys.map((priceKey, position) => ({priceKey, position}))}} : {}),
    };
    const update = db.appointment.update({where: {id: found.id}, data: {...scalarData(input), ...children} satisfies Prisma.AppointmentUncheckedUpdateInput, select: adminSelect});
    let row;
    try {
      if (input.hostId !== undefined && input.hostId !== found.hostId) {
        // A new host takes over the bookings still to come, in the same transaction: their time now
        // blocks the new host's calendar (the exclusion constraint refuses it if it overlaps theirs).
        const [updated] = await db.$transaction([
          update,
          db.$executeRaw`
            WITH moved AS (
              UPDATE "bookings" SET "host_id" = ${input.hostId}, "updated_at" = now()
              WHERE "appointment_id" = ${found.id} AND "status" IN ('CONFIRMED', 'PENDING_PAYMENT')
                AND "starts_at" > now() - interval '1 day' AND "ends_at" > now()
              RETURNING "id"
            )
            UPDATE "booking_hosts" SET "host_id" = ${input.hostId}
            WHERE "booking_id" IN (SELECT "id" FROM moved) AND "host_id" = ${hostKeyOf(found)}`,
        ]);
        row = updated;
      } else {
        row = await update;
      }
    } catch (error) {
      if (isUnique(error)) return c.json(invalid({slug: 'That address is taken. Choose another.'}), 409);
      if (isOverlapError(error)) {
        return c.json(invalid({hostId: 'That host already has bookings at times this appointment has bookings. Choose another host.'}), 409);
      }
      throw error;
    }
    await Promise.all([cache.del(cacheKey(found.slug)), row.slug !== found.slug ? cache.del(cacheKey(row.slug)) : null, cache.del(SITEMAP_KEY)]);
    if (input.type && input.type !== found.type) {
      await audit(db, {actorUserId: me, action: 'appointment_type_changed', target: ['appointment', row.id], meta: {type: input.type}});
    }
    const hosts = await hostNames(db, [row.hostId]);
    return c.json({appointment: toAdmin(row, hosts)});
  })

  .delete('/manage/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const [scope, magic] = await Promise.all([permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE), can(c, PERMISSIONS.MAGIC_SLOT_MANAGE)]);
    const where = {id: id ?? 0, ...(scope === 'all' ? {} : {hostId: me})};
    const found = id ? await db.appointment.findFirst({where, select: {id: true, slug: true, type: true}}) : null;
    if (!found) return c.json(problem('not_found', 'No such appointment.'), 404);
    if (found.type === 'MAGIC_SLOT' && !magic) return forbidden(c);
    try {
      const {count} = await db.appointment.deleteMany({where});
      if (!count) return c.json(problem('not_found', 'No such appointment.'), 404);
    } catch (error) {
      // P2003: bookings point at it (Restrict). Their history stays; the appointment can go to Draft.
      if ((error as {code?: unknown} | null)?.code === 'P2003') {
        return c.json(problem('has_bookings', 'This appointment has bookings, so it cannot be deleted. Set it to Draft to hide it.'), 409);
      }
      throw error;
    }
    await Promise.all([cache.del(cacheKey(found.slug)), cache.del(SITEMAP_KEY)]);
    await audit(db, {actorUserId: me, action: 'appointment_deleted', target: ['appointment', found.id]});
    return c.json({ok: true});
  })

  // ---- public ----
  // Registered before `/:slug`. Only what is listed: LIVE, PUBLIC (an UNLISTED one is reached by its link
  // only) and STANDARD (Magic Slots are embeds, not pages to index); the host pages listing at least one.
  // Both reads together on a miss (one round trip). Indexes: appointments(status, id); appointments(host_id, id).
  .get('/sitemap', withDb, async c => {
    const db = c.var.db;
    const items = await cache.getOrSet(SITEMAP_KEY, DAY_SECONDS, async () => {
      const [rows, hosts] = await Promise.all([
        db.appointment.findMany({
          where: {status: 'LIVE', type: 'STANDARD', visibility: 'PUBLIC'},
          select: {slug: true, updatedAt: true},
          orderBy: {id: 'desc'},
          take: SITEMAP_LIMIT,
        }),
        db.$queryRaw<{slug: string; updated_at: Date}[]>`
          SELECT hp."slug", GREATEST(hp."updated_at", max(a."updated_at")) AS "updated_at"
          FROM "host_profiles" hp
          JOIN "users" u ON u."id" = hp."user_id" AND u."status" = 'active'
          JOIN "appointments" a ON a."host_id" = hp."user_id" AND a."status" = 'LIVE' AND a."visibility" = 'PUBLIC' AND a."type" = 'STANDARD'
          WHERE hp."slug" IS NOT NULL
          GROUP BY hp."user_id"
          ORDER BY hp."user_id"
          LIMIT ${SITEMAP_LIMIT}`,
      ]);
      return {
        appointments: rows.map(r => ({slug: r.slug, updatedAt: r.updatedAt.toISOString()})),
        hosts: hosts.map(h => ({slug: h.slug, updatedAt: new Date(h.updated_at).toISOString()})),
      };
    });
    return c.json(items);
  })

  .get('/:slug', withDb, async c => {
    const [appointment, settings] = await Promise.all([loadLiveAppointment(c.var.db, c.req.param('slug')), loadBookingSettings(c.var.db)]);
    if (!appointment) return c.json(problem('not_found', 'No such appointment.'), 404);
    if (appointment.visibility === 'UNLISTED') {
      // Reachable by its link only: kept out of search, and no shared cache may keep or replay it
      // (Event `routes/events.ts`). Its link still books.
      c.header('X-Robots-Tag', 'noindex');
      c.header('Cache-Control', 'private, no-store');
    }
    return c.json({appointment: publicAppointment(appointment, settings.guestBookingEnabled)});
  })

  .get('/:slug/slots', slotsQuery, withDb, async c => {
    const {from, to, tz} = c.req.valid('query');
    const appointment = await loadLiveAppointment(c.var.db, c.req.param('slug'));
    if (!appointment) return c.json(problem('not_found', 'No such appointment.'), 404);
    const now = new Date();
    const range = {start: zonedToUtc(from, 0, tz), end: zonedToUtc(addDays(to, 1), 0, tz)};
    const opens = now.getTime() + appointment.minNoticeMin * 60_000;
    const closes = now.getTime() + appointment.bookingWindowDays * DAY_SECONDS * 1000;
    // Wholly outside notice + window: no database read. Otherwise ONE query, then the in-memory sweep.
    const intervals = range.end.getTime() <= opens || range.start.getTime() > closes ? null : await loadIntervals(c.var.db, appointment, range);
    const slots = intervals ? computeSlots(slotRulesOf(appointment), intervals, range, now) : [];
    c.header('Cache-Control', 'no-store');
    const answer: SlotsAnswer = {tag: appointment.tag ?? null, timezone: tz, from, to, days: groupByDate(slots, tz)};
    return c.json(answer);
  });
