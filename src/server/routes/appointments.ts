import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {
  type Assignment,
  ASSIGNMENTS,
  APPOINTMENT_STATUSES,
  APPOINTMENT_VISIBILITIES,
  BOOKING_LAYOUTS,
  RECORDING_FOR,
  type RecordingFor,
  type BookingLayout,
  type AppointmentVisibility,
  type AppointmentAdmin,
  type AppointmentsPage,
  type AppointmentStatus,
  type AppointmentSummary,
  BOOKING_LIMITS as L,
  type HostLimits,
  type LimitFields,
  LIMIT_FIELDS,
  limitMessage,
  type DateOverrideInput,
  type BookingSettings,
  EMAIL_RULES,
  type EmailRule,
  type InviteeQuestion,
  LEGACY_LOCATION_KINDS,
  type LegacyLocationKind,
  type LocationKind,
  type OwnPlaceKind,
  isRotating,
  LOCATION_HAS_VALUE,
  MOVE_PAST_DAYS,
  type PlaceChange,
  isLocationKind,
  minutesToTime,
  normalizePhone,
  type PoolHost,
  PRICE_KEY_RE,
  type PriceOption,
  type PublicAppointment,
  isChoiceKind,
  QUESTION_KINDS,
  type QuestionKind,
  type RrMode,
  RR_MODES,
  type ShowIf,
  type ServiceHost,
  SLUG_RE,
  START_TIMES,
  type StartTimes,
  type SlotsAnswer,
  timeToMinutes,
  type WeeklyHoursInput,
} from '../../lib/booking';
import {APPROVAL_RULES, type ApprovalRule} from '../../lib/approval';
import {TAG_LIMITS} from '../../lib/host-tags';
import {DEFAULT_TEXTS} from '../../lib/automations';
import {DEFAULT_LOCKS, MANAGED_LIMITS} from '../../lib/managed';
import {parsePin, type Pin, PIN_PROBLEMS, pinText} from '../../lib/map-pin';
import {bytesOf, choiceKey, type FieldRule, mergeTexts, OWN_TEXTS_BYTES, type OwnTexts, parseTexts, sameTexts, SERVICE_TEXTS, textsOf, TOO_MUCH} from '../../lib/own-texts';
import {isLengthFilter, isPlaceFilter} from '../../lib/service-filters';
import {slugify} from '../../lib/slug';
import {BANNER_ID_RE} from '../../lib/banner';
import {answersOf, normalizeDomain} from '../../lib/booking-page';
import {type MemberRules, memberRulesOf, type MemberRulesInput, plansOf} from '../../lib/members';
import {isPriced, keepOffered, type LengthPrice, PAY_WHERE, type PayWhere} from '../../lib/prices';
import {Prisma} from '../../generated/prisma/client';
import {audit, normalizeEmail} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import {cache} from '../../platform/cache';
import type {PrismaClient} from '../../platform/db';
import {forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {memberColumns, memberSelect, parseMembers} from '../member-booking';
import {sellingCatalogue} from '../payments/settings';
import type {Viewer} from '../../platform/types';
import {PERMISSIONS} from '../permissions';
import {bookableHosts, CAN_HOST, CANT_HOST, HAS_HOST} from '../host-people';
import {copyOf, managedNow, managedProblems, managedSelect, pushTemplate} from '../managed';
import {type LiveMatch, matchOf, matchOption, matchSelect, narrow} from '../match';
import {isPaused, pauseColumns, pausedNow} from '../paused';
import {peopleOf, type Reach, readReachOf, reachesHost, reachOf, serviceSql, servicesOfWho} from '../reach';
import {ofHost, ofLength, ofPlace} from '../service-filters';
import {requireReadOr} from '../read-access';
import {
  addDays,
  bookingSpan,
  computePoolSlots,
  computeSlots,
  countingHosts,
  dateIn,
  daysBetween,
  type ExtraRange,
  groupByDate,
  hasMinuteLimit,
  type Interval,
  intervalWindow,
  isCalendarDate,
  isTimeZone,
  type LimitGroupRule,
  type MeetingLimits,
  NO_LIMITS,
  poolChanged,
  type PoolMember,
  type RrStanding,
  type SlotRules,
  type Trip,
  type YearCounts,
  zonedToUtc,
} from '../slots';
import {awayNotice} from '../colleagues';
import {BANNER_GONE, bannerFor, dropBanners} from './banners';
import {loadBookingSettings} from './booking-settings';
import {legacyLocation, legacySelect, locationsOf, locationsSelect, pinOf, type StoredLocation, withPin} from '../locations';
import {type HostPlaces, hostPlaceSelect, ownKindsOf, parseHostPlaces} from '../pool-places';
import {enqueueFrom, kickEffects} from '../effects';
import {lockCalendars} from '../host-locks';
import {COMBOS_MAX} from '../../lib/combos';
import {SERIES_LIMITS} from '../../lib/series';
import {repeatMax} from '../booking-sets';
import {chainSlots, chosenExtras, comboViews, extrasOf, linksOf} from '../chains';
import {comboProblem, comboRows, comboSelect, parseComboIds} from '../combo-settings';
import {chooseOf, publicHostKey, withChosen} from '../choose-hosts';
import {answerIn, answerWith} from '../client-language';
import {slotsQuery} from '../slots-query';
import {hostNameFor, joinNames} from '../owner-address';
import {noteEmptySearch} from '../empty-searches';
import {mayOpen} from '../one-off-access';
import {publicRating} from '../ratings';
import {remindsClients, textsOn} from '../texts';

/**
 * Appointments: the bookable types hosts publish (docs/API.md has every request and answer).
 *
 * Public (the `/book/<slug>/` page):
 *   GET  /site-api/appointments/sitemap                    LIVE, PUBLIC standard appointments and the host pages
 *                                                          listing them, {slug, updatedAt} (/sitemap.xml)
 *   GET  /site-api/appointments/:slug                      a LIVE appointment (no meeting link); UNLISTED:
 *                                                          `X-Robots-Tag: noindex`, `Cache-Control: private, no-store`
 *   GET  /site-api/appointments/:slug/slots?from=&to=&tz=&duration=
 *                                                          free slots in the visitor's zone, for one of
 *                                                          its durations (default: the first)
 *
 * Holders of `site:appointment:manage` (all) or `site:appointment:manage_own` (those they host):
 *   GET    /site-api/appointments/prices                   one-time prices of the catalogue (the price picker)
 *   GET    /site-api/appointments/host-limits?hostId=      a host's meeting limits (default: mine)
 *   PUT    /site-api/appointments/host-limits              {hostId?, ...LimitFields}
 *   GET    /site-api/appointments/manage?before=&status=&type=&search=   (one-off meetings only with `type=ONE_OFF`)
 *   GET    /site-api/appointments/manage/:id
 *   POST   /site-api/appointments/manage
 *   PATCH  /site-api/appointments/manage/:id
 *   DELETE /site-api/appointments/manage/:id
 * The four GETs also let in
 * `site:setup:read` (every host's, read-only; `src/server/read-access.ts`); the writes never do.
 */

const PAGE_SIZE = 20;

/** `can` for a route context (its variables are wider than the guard expects). */
const DAY_SECONDS = 86_400;
const RESERVED_SLUGS = new Set(['manage', 'coming', 'prices', 'sitemap', 'by-token', 'mine', 'admin', 'thanks', 'embed', 'host-limits']);

/* ------------------------------ public loader ------------------------------ */

/** What a service says about its booking page, its links and its calendar entries: the same columns wherever it is read whole. */
const pageSelect = {
  windowWeekdays: true,
  bookingFrom: true,
  bookingUntil: true,
  lockTimezone: true,
  policyText: true,
  paused: true,
  pausedText: true,
  pausedUntil: true,
  emailRule: true,
  emailDomains: true,
  hideAddress: true,
  recordMeeting: true,
  recordingFor: true,
  roomPeople: true,
  calendarTitle: true,
  calendarText: true,
  replyTo: true,
  redirectDetails: true,
  requireAccount: true,
  ...memberSelect,
  approval: true,
  approvalNoticeMin: true,
  approveThenPay: true,
  payWithinHours: true,
  offerTimes: true,
  holdMin: true,
  connectNow: true,
  waitMin: true,
  bookingLayout: true,
  payWhere: true,
  oneOff: true,
  chooseMin: true,
  chooseMax: true,
  seriesMax: true,
  maxUpcoming: true,
  allowCancel: true,
  allowMove: true,
  movePastDays: true,
} as const;

const dayOf = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

/** The limits a service and a host profile both have (`LimitFields`). */
export const limitSelect = {maxPerDay: true, maxPerWeek: true, maxPerMonth: true, maxPerYear: true, maxMinutesPerDay: true, maxMinutesPerWeek: true, maxMinutesPerMonth: true} as const;
export const limitFieldsOf = (row: LimitFields | null): LimitFields =>
  Object.fromEntries(LIMIT_FIELDS.map(f => [f.key, row?.[f.key] ?? null])) as unknown as LimitFields;

export const tripSelect = {fromDate: true, untilDate: true, timezone: true} as const;
export const tripOf = (t: {fromDate: Date; untilDate: Date; timezone: string}): Trip => ({from: dayOf(t.fromDate)!, until: dayOf(t.untilDate)!, timezone: t.timezone});

const pageOf = (row: Prisma.AppointmentGetPayload<{select: typeof pageSelect}>) => ({
  windowWeekdays: row.windowWeekdays,
  bookingFrom: dayOf(row.bookingFrom),
  bookingUntil: dayOf(row.bookingUntil),
  lockTimezone: row.lockTimezone,
  policyText: row.policyText,
  paused: isPaused(row),
  pausedText: row.pausedText,
  pausedUntil: isPaused(row) ? (row.pausedUntil?.toISOString() ?? null) : null,
  emailRule: row.emailRule as EmailRule,
  emailDomains: choicesOf(row.emailDomains),
  hideAddress: row.hideAddress,
  recordMeeting: row.recordMeeting,
  recordingFor: row.recordingFor as RecordingFor,
  roomPeople: row.roomPeople,
  calendarTitle: row.calendarTitle,
  calendarText: row.calendarText,
  replyTo: row.replyTo,
  redirectDetails: row.redirectDetails,
  requireAccount: row.requireAccount,
  members: memberRulesOf(row),
  approval: row.approval as ApprovalRule,
  approvalNoticeMin: row.approvalNoticeMin,
  approveThenPay: row.approveThenPay,
  payWithinHours: row.payWithinHours,
  offerTimes: row.offerTimes,
  holdMin: row.holdMin,
  connectNow: row.connectNow,
  waitMin: row.waitMin,
  bookingLayout: row.bookingLayout as BookingLayout,
  payWhere: row.payWhere as PayWhere,
  oneOff: row.oneOff,
  chooseMin: row.chooseMin,
  chooseMax: row.chooseMax,
  seriesMax: row.seriesMax,
  maxUpcoming: row.maxUpcoming,
  allowCancel: row.allowCancel,
  allowMove: row.allowMove,
  movePastDays: row.movePastDays,
});

/** Its prices: the service's own, in order, and those of its lengths. */
export const priceSelect = {
  prices: {select: {priceKey: true}, orderBy: {position: 'asc'}, take: L.priceKeys},
  lengthPrices: {select: {durationMin: true, priceKey: true}, orderBy: {durationMin: 'asc'}, take: L.durationOptions},
} as const;

export const lengthPricesOf = (row: {lengthPrices: {durationMin: number; priceKey: string}[]}): LengthPrice[] =>
  row.lengthPrices.map(p => ({minutes: p.durationMin, priceKey: p.priceKey}));

/** A service's question, with what the owner wrote in other languages. */
export const questionSelect = {id: true, label: true, kind: true, required: true, choices: true, showIfPosition: true, showIfAnswer: true, texts: true} as const;

export const questionOf = (q: Prisma.InviteeQuestionGetPayload<{select: typeof questionSelect}>): InviteeQuestion => ({
  id: q.id,
  label: q.label,
  kind: q.kind as QuestionKind,
  required: q.required,
  options: choicesOf(q.choices),
  showIf: q.showIfPosition === null || q.showIfAnswer === null ? null : {position: q.showIfPosition, answer: q.showIfAnswer},
  ...textsOf(q.texts),
});

/** Everything the public routes and the booking route need, cached per slug (cleared on save). */
export interface LiveAppointment {
  id: number;
  tag: number | null;
  slug: string;
  title: string;
  description: string;
  /** Its texts in other languages; left out while nothing is written. */
  texts?: OwnTexts;
  /** The default duration (the first of `durationOptions`). */
  durationMin: number;
  /** Every duration a booking may choose, the default first (one entry: no choice). */
  durationOptions: number[];
  slotStepMin: number | null;
  /** Where it can meet, in the host's order (1 to 5): addresses, the host's numbers and links in full (server only). */
  locations: StoredLocation[];
  hostId: number | null;
  hostName: string | null;
  /** UNLISTED: reachable by its link only (missing on entries cached before step 1.4: PUBLIC). */
  visibility?: AppointmentVisibility;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  /** The zone its hours are in: its schedule's when it links one, else its own. */
  timezone: string;
  bookingWindowDays: number;
  /** `bookingWindowDays` counts Mondays to Fridays, in `timezone`. */
  windowWeekdays: boolean;
  minNoticeMin: number;
  capacity: number;
  confirmationRedirectUrl: string | null;
  /** The invitee may add guests (step 2.5): stored on, and one-to-one (`guestsAllowed`). */
  allowGuests: boolean;
  /** Minutes before the start the invitee's own cancel and reschedule close; null = 240. */
  cancelCutoffMin: number | null;
  /** Its first and last bookable day (`YYYY-MM-DD`, in `timezone`): both, or neither. */
  bookingFrom: string | null;
  bookingUntil: string | null;
  lockTimezone: boolean;
  policyText: string;
  /** Clients can't book it for now (its page says so). An entry cached before there was such a thing has none. */
  paused: boolean;
  pausedText: string;
  /** When it takes bookings again by itself (an instant). `loadLiveAppointment` looks at it each time, so a cached pause ends on time. */
  pausedUntil?: string | null;
  emailRule: EmailRule;
  emailDomains: string[];
  hideAddress: boolean;
  recordMeeting: boolean;
  recordingFor: RecordingFor;
  roomPeople: number | null;
  calendarTitle: string;
  calendarText: string;
  /** Where a client’s reply to its emails goes; never public. Null: the site’s contact address. */
  replyTo: string | null;
  redirectDetails: boolean;
  requireAccount: boolean;
  /** Whose memberships may book it, or include it (member-booking.ts); null = nothing about members. */
  members: MemberRules | null;
  approval: ApprovalRule;
  approvalNoticeMin: number;
  /** Read with `approvesThenPays`: it means nothing without a price paid online. */
  approveThenPay: boolean;
  payWithinHours: number;
  offerTimes: number;
  holdMin: number;
  /** Clients may ask to talk to whoever is free now (connect.ts). */
  connectNow: boolean;
  /** Minutes a time that opens is kept for the first on the waiting list; 0 = no list (waitlist.ts). */
  waitMin: number;
  bookingLayout: BookingLayout;
  payWhere: PayWhere;
  /** Made for one meeting: books only through a working single-use link (`one-off-access.ts`). */
  oneOff: boolean;
  /** Upcoming bookings one client may have, where they may have several; null = no limit. */
  maxUpcoming: number | null;
  /** What the invitee may do by themselves, and for how many days after a visit they may still move it. */
  allowCancel: boolean;
  allowMove: boolean;
  movePastDays: number;
  bannerUrl: string | null;
  /** The schedule its hours come from (`weekly`, `overrides` and `timezone` are already that schedule's); null = its own. */
  scheduleId?: number | null;
  weekly: {weekday: number; startMin: number; endMin: number}[];
  overrides: {date: string; startMin: number | null; endMin: number | null}[];
  questions: InviteeQuestion[];
  priceKeys: string[];
  /** Lengths with a price of their own (src/lib/prices.ts). */
  lengthPrices: LengthPrice[];
  /** This appointment's meeting limits. */
  limits: MeetingLimits;
  /** The host's meeting limits across all their appointments (`host_profiles`); null = none. */
  hostLimits: MeetingLimits | null;
  /** SINGLE, ROUND_ROBIN or COLLECTIVE (missing on entries cached before step 2.1: SINGLE). */
  assignment?: Assignment;
  rrMode?: RrMode;
  /**
   * Pooled: its active hosts who are active users, by id: name, priority and their own meeting limits.
   * Empty for SINGLE. Who is free, and round robin's counts, are read fresh on every request.
   */
  pool?: LivePoolHost[];
  /** A package that covers it is on sale (`/packages/`; a save of the package clears this entry). */
  packages: boolean;
  /** It has a coupon, so the form asks for a code (a save of the coupon clears this entry; one that ends stays asked for until then). Missing on entries cached before coupons. */
  coupons?: boolean;
  /** Collective: clients choose who joins (`choose-hosts.ts`); `chosen`: `pool` is the choice already, not every host. */
  chooseMin: number | null;
  chooseMax: number | null;
  chosen?: true;
  /** Clients may repeat it, at most so many visits; 0 = no (`repeatMax`, booking-sets.ts, says what is allowed). */
  seriesMax: number;
  /** Services clients may add to it, by id (`extrasOf`, chains.ts, says which can be now). */
  combos: number[];
  /** One host, and their account is no longer active: it takes no bookings until somebody else hosts it. */
  hostGone?: boolean;
  /** Days its schedule's hours are read in another zone. */
  trips: Trip[];
  /** Pooled: its own windows, for every host of the pool. */
  extra: ExtraRange[];
  startTimes: StartTimes;
  /** The host's limits over several services, those this one is in. */
  groups: LimitGroupRule[];
  /** Round robin: how an answer picks among its hosts (`match.ts`); null = it doesn't. */
  match?: LiveMatch | null;
}

export interface LivePoolHost {
  userId: number;
  name: string;
  priority: number;
  hostLimits: MeetingLimits | null;
  groups: LimitGroupRule[];
  /** The kinds of place they have of their own (never the values: those are read when a booking is made). */
  ownPlaces: OwnPlaceKind[];
  /** `FIXED_ROTATING`: in every booking. */
  fixed: boolean;
  /** Where clients choose who joins: what the page calls them. */
  key?: string;
}

/** `v38`: entries from before a service had rules for members are never read again (they expire in a day). */
const cacheKey = (slug: string) => `appointment:slug:v38:${slug}`;

/**
 * Clears the cached public view of every appointment `where` matches (the availability schedule they
 * share changed). Bounded: a schedule has a handful, 500 at most.
 */
export async function clearAppointmentCaches(db: PrismaClient, where: Prisma.AppointmentWhereInput): Promise<void> {
  const rows = await db.appointment.findMany({where, select: {slug: true}, orderBy: {id: 'desc'}, take: 500});
  await Promise.all(rows.map(a => cache.del(cacheKey(a.slug))));
}
/** These people were suspended, are active again, or their roles changed: every service they host, alone or with others, is read again. */
export async function clearHostCaches(db: PrismaClient, ...ids: number[]): Promise<void> {
  if (!ids.length) return;
  await Promise.all([clearAppointmentCaches(db, {OR: [{hostId: {in: ids}}, {pool: {some: {userId: {in: ids}}}}]}), clearSitemap()]);
}
/** The sitemap lists (LIVE, PUBLIC standard appointments, and the host and team pages listing them); cleared by every save. */
const SITEMAP_KEY = 'appointment:sitemap:v3';
const SITEMAP_LIMIT = 1000;

/** A host's profile changed (address, or a host page appeared): the sitemap lists it again. */
export const clearSitemap = () => cache.del(SITEMAP_KEY);
/** The services at these addresses changed (or are gone): the pages, and the sitemap that lists them. */
export const clearAddresses = (slugs: readonly string[]) => Promise.all([clearSitemap(), ...slugs.map(slug => cache.del(cacheKey(slug)))]);

/**
 * A LIVE appointment by slug, or null, with the hours that apply: its schedule's (and that schedule's
 * zone) when it links one, else its own. One query on a miss (the schedule joined in), + the host's
 * name and limits, together. Cleared by an appointment save and by a save of its schedule.
 */
export async function loadLiveAppointment(db: PrismaClient, slug: string): Promise<LiveAppointment | null> {
  if (!SLUG_RE.test(slug) || slug.length > L.slug) return null;
  const a = await cache.getOrSet(cacheKey(slug), DAY_SECONDS, () => readAppointment(db, slug, ['LIVE']));
  // Its day to resume came after it was cached.
  return a && a.paused && !isPaused(a) ? {...a, paused: false, pausedUntil: null} : a;
}

/** The read behind `loadLiveAppointment`, never cached itself. */
export async function readAppointment(db: PrismaClient, slug: string, statuses: AppointmentStatus[]): Promise<LiveAppointment | null> {
  const since = new Date(Date.now() - 2 * DAY_SECONDS * 1000);
  const row = await db.appointment.findFirst({
    where: {slug, status: {in: statuses}},
    select: {
      id: true,
      tag: true,
      slug: true,
      title: true,
      description: true,
      texts: true,
      durationMin: true,
      durationOptions: true,
      slotStepMin: true,
      ...legacySelect,
      locations: locationsSelect,
      hostId: true,
      visibility: true,
      bufferBeforeMin: true,
      bufferAfterMin: true,
      timezone: true,
      bookingWindowDays: true,
      minNoticeMin: true,
      capacity: true,
      confirmationRedirectUrl: true,
      allowGuests: true,
      cancelCutoffMin: true,
      ...pageSelect,
      bannerUrl: true,
      ...limitSelect,
      startTimes: true,
      extraHours: {where: {date: {gte: since}}, select: {date: true, startMin: true, endMin: true}, orderBy: {date: 'asc'}, take: L.extraHours},
      scheduleId: true,
      assignment: true,
      rrMode: true,
      ...matchSelect,
      pool: {where: {active: true}, select: {userId: true, priority: true, fixed: true, ...hostPlaceSelect}, orderBy: {userId: 'asc'}, take: L.poolHosts},
      weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, take: L.weeklyHours},
      dateOverrides: {where: {date: {gte: since}}, select: {date: true, startMin: true, endMin: true}, orderBy: {date: 'asc'}, take: L.dateOverrides},
      schedule: {
        select: {
          timezone: true,
          weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, take: L.weeklyHours},
          dateOverrides: {where: {date: {gte: since}}, select: {date: true, startMin: true, endMin: true}, orderBy: {date: 'asc'}, take: L.dateOverrides},
          trips: {where: {untilDate: {gte: since}}, select: tripSelect, orderBy: {fromDate: 'asc'}, take: L.trips},
        },
      },
      questions: {select: questionSelect, orderBy: {position: 'asc'}, take: L.questions},
      packages: {where: {package: {onSale: true}}, select: {packageId: true}, take: 1},
      coupons: {where: {closedAt: null, OR: [{expiresAt: null}, {expiresAt: {gt: new Date()}}]}, select: {id: true}, take: 1},
      ...priceSelect,
      combos: comboSelect,
    },
  });
  if (!row) return null;
  const hours = row.schedule ?? row;
  const questions = row.questions.map(questionOf);
  const pooled = row.assignment !== 'SINGLE';
  // The host's (and, pooled, every pool host's) name and limits, their own and over several services: three reads, together.
  const ids = [...new Set([row.hostId, ...(pooled ? row.pool.map(p => p.userId) : [])].filter((id): id is number => typeof id === 'number'))];
  const [users, profiles, groups] = ids.length
    ? await Promise.all([
        bookableHosts(db, ids),
        db.hostProfile.findMany({where: {userId: {in: ids}}, select: {userId: true, ...limitSelect}, take: ids.length}),
        groupsOf(db, row.id, ids),
      ])
    : [[], [], new Map<number, LimitGroupRule[]>()];
  const names = new Map(users.map(u => [u.id, u.name]));
  const limitsBy = new Map(profiles.map(p => [p.userId, limitsOf(p)]));
  const profile = row.hostId ? limitsBy.get(row.hostId) : undefined;
  // A host who is no longer an active user, or has no role that hosts, is left out of the pool (never booked, never required).
  const pool: LivePoolHost[] = pooled
    ? row.pool.filter(p => names.has(p.userId)).map(p => ({userId: p.userId, name: names.get(p.userId)!, priority: p.priority, hostLimits: limitsBy.get(p.userId) ?? null, groups: groups.get(p.userId) ?? [], ownPlaces: ownKindsOf(p), fixed: p.fixed}))
    : [];
  if (row.assignment === 'COLLECTIVE' && row.chooseMin) for (const p of pool) p.key = await publicHostKey(row.id, p.userId);
  return {
    id: row.id,
    tag: row.tag,
    slug: row.slug,
    title: row.title,
    description: row.description,
    ...textsOf(row.texts),
    durationMin: row.durationMin,
    durationOptions: durationsOf(row),
    slotStepMin: row.slotStepMin,
    locations: locationsOf(row),
    hostId: row.hostId,
    hostName: row.hostId ? (names.get(row.hostId) ?? null) : null,
    visibility: row.visibility as AppointmentVisibility,
    bufferBeforeMin: row.bufferBeforeMin,
    bufferAfterMin: row.bufferAfterMin,
    timezone: row.schedule?.timezone ?? row.timezone,
    bookingWindowDays: row.bookingWindowDays,
    minNoticeMin: row.minNoticeMin,
    capacity: row.capacity,
    confirmationRedirectUrl: row.confirmationRedirectUrl,
    allowGuests: row.allowGuests,
    cancelCutoffMin: row.cancelCutoffMin,
    ...pageOf(row),
    bannerUrl: row.bannerUrl,
    scheduleId: row.scheduleId,
    weekly: hours.weeklyHours,
    overrides: hours.dateOverrides.map(o => ({date: o.date.toISOString().slice(0, 10), startMin: o.startMin, endMin: o.endMin})),
    questions,
    match: matchOf(row, questions),
    priceKeys: row.prices.map(p => p.priceKey),
    lengthPrices: lengthPricesOf(row),
    packages: row.packages.length > 0,
    coupons: row.coupons.length > 0,
    limits: limitsOf(row),
    hostLimits: profile ?? null,
    assignment: row.assignment as Assignment,
    rrMode: row.rrMode as RrMode,
    pool,
    combos: row.combos.map(x => x.otherId),
    hostGone: !pooled && row.hostId !== null && !names.has(row.hostId),
    trips: (row.schedule?.trips ?? []).map(tripOf),
    extra: pooled ? row.extraHours.map(e => ({date: dayOf(e.date)!, startMin: e.startMin, endMin: e.endMin})) : [],
    startTimes: row.startTimes as StartTimes,
    groups: (!pooled && row.hostId && groups.get(row.hostId)) || [],
  } satisfies LiveAppointment;
}

/** Each host's limits over several services that service `appointmentId` is in. One read. */
export async function groupsOf(db: PrismaClient, appointmentId: number, hostIds: number[]): Promise<Map<number, LimitGroupRule[]>> {
  const rows = await db.limitGroup.findMany({
    where: {hostId: {in: hostIds}, services: {some: {appointmentId}}},
    select: {id: true, hostId: true, maxPerDay: true, maxPerWeek: true, maxPerMonth: true, services: {select: {appointmentId: true}, take: L.limitGroupServices}},
    orderBy: {id: 'asc'},
    take: L.limitGroups * hostIds.length,
  });
  const out = new Map<number, LimitGroupRule[]>();
  for (const g of rows) {
    const rule = {id: g.id, services: g.services.map(s => s.appointmentId), limits: {day: g.maxPerDay, week: g.maxPerWeek, month: g.maxPerMonth}};
    out.set(g.hostId, [...(out.get(g.hostId) ?? []), rule]);
  }
  return out;
}

/**
 * `loadLiveAppointment` for a booking or a move (docs/agent/cache.md: a wrong price at checkout, or a removed thing
 * still taking bookings, is not "harmless while old"): the cached rules, with LIVE, paused and the price keys read fresh from
 * the row beside them (one small query, in parallel). A clear that missed (a failed `del`) can't take a booking
 * on an unpublished appointment, or book a now-paid one free; the stale entry is cleared on the way.
 * Null too when its host has left (`hostGone`). `forStaff`: moving a booking it already has, so neither a host who left nor
 * a service that takes no new bookings (a draft) stands in the way.
 */
export async function loadBookableAppointment(db: PrismaClient, slug: string, o: {forStaff?: boolean} = {}): Promise<LiveAppointment | null> {
  if (!SLUG_RE.test(slug) || slug.length > L.slug) return null;
  const [cached, fresh] = await Promise.all([
    loadLiveAppointment(db, slug),
    db.appointment.findFirst({
      where: {slug, status: 'LIVE'},
      select: {id: true, payWhere: true, paused: true, pausedUntil: true, ...memberSelect, ...priceSelect},
    }),
  ]);
  if (!cached || !fresh || fresh.id !== cached.id) {
    if (cached) await cache.del(cacheKey(slug));
    return !fresh && o.forStaff ? readAppointment(db, slug, ['DRAFT']) : null;
  }
  if (cached.hostGone && !o.forStaff) return null;
  return {...cached, priceKeys: fresh.prices.map(p => p.priceKey), lengthPrices: lengthPricesOf(fresh), payWhere: fresh.payWhere as PayWhere, paused: isPaused(fresh), members: memberRulesOf(fresh)};
}

/** A row's limits (a service's, or a host's) as the slot rules take them. */
export const limitsOf = (row: LimitFields): MeetingLimits => ({
  day: row.maxPerDay,
  week: row.maxPerWeek,
  month: row.maxPerMonth,
  year: row.maxPerYear,
  dayMinutes: row.maxMinutesPerDay,
  weekMinutes: row.maxMinutesPerWeek,
  monthMinutes: row.maxMinutesPerMonth,
});

/**
 * Every duration an appointment offers, the default first: its stored options (whole minutes in range),
 * or only `durationMin`. Pure.
 */
export function durationsOf(row: {durationMin: number; durationOptions: Prisma.JsonValue}): number[] {
  const list = Array.isArray(row.durationOptions) ? row.durationOptions : [];
  const valid = list.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= L.durationMin.min && n <= L.durationMin.max);
  return [...new Set([row.durationMin, ...valid])].slice(0, L.durationOptions);
}

/** The slot rules of `a` for a meeting of `durationMin` (default: its own); starts step by `slotStepMin`, else that duration. */
export const slotRulesOf = (a: LiveAppointment, durationMin = a.durationMin): SlotRules => ({
  appointmentId: a.id,
  durationMin,
  slotStepMin: a.slotStepMin,
  bufferBeforeMin: a.bufferBeforeMin,
  bufferAfterMin: a.bufferAfterMin,
  capacity: a.capacity,
  minNoticeMin: a.minNoticeMin,
  bookingWindowDays: a.bookingWindowDays,
  windowWeekdays: a.windowWeekdays,
  bookingFrom: a.bookingFrom,
  bookingUntil: a.bookingUntil,
  timezone: a.timezone,
  weekly: a.weekly,
  overrides: a.overrides,
  // An entry cached before limits existed has none.
  limits: a.limits ?? NO_LIMITS,
  hostLimits: a.hostLimits ?? null,
  groups: a.groups,
  trips: a.trips,
  extra: a.extra,
  startTimes: a.startTimes,
});

/**
 * Whose calendar a booking of `a` goes in: the host's `users.id`, or minus the appointment's id when it
 * has no host (sample data). The key of `booking_hosts.host_id`, of the slot read and of the lock.
 */
export const hostKeyOf = (a: {id: number; hostId: number | null}): number => a.hostId ?? -a.id;

/** With a pool of hosts (an entry cached before step 2.1 is SINGLE). */
export const isPooled = (a: LiveAppointment): a is LiveAppointment & {assignment: Exclude<Assignment, 'SINGLE'>; pool: LivePoolHost[]} =>
  (isRotating(a.assignment) || a.assignment === 'COLLECTIVE') && Array.isArray(a.pool);

/** The hosts in every booking of a service with fixed ones (`FIXED_ROTATING`; else none), and those one is picked from. */
export const fixedKeysOf = (a: LiveAppointment): number[] => (isPooled(a) && a.assignment === 'FIXED_ROTATING' ? a.pool.filter(p => p.fixed).map(p => p.userId) : []);
export const rotatingOf = (a: LiveAppointment): LivePoolHost[] => (isPooled(a) ? a.pool.filter(p => a.assignment === 'ROUND_ROBIN' || (a.assignment === 'FIXED_ROTATING' && !p.fixed)) : []);

/** The calendars a slot of `a` is read from: its host's, or (pooled) every active pool host's, ascending. */
export const calendarKeysOf = (a: LiveAppointment): number[] => (isPooled(a) ? a.pool.map(p => p.userId) : [hostKeyOf(a)]);

/**
 * A collective booking's own host (`bookings.host_id`: the one whose platform meeting it is): the
 * appointment's host when they are in the pool, else the pool's highest priority, then lowest id.
 */
export function organizerOf(a: LiveAppointment): number | null {
  if (!isPooled(a) || !a.pool.length) return a.hostId;
  if (a.hostId && a.pool.some(p => p.userId === a.hostId)) return a.hostId;
  return [...a.pool].sort((x, y) => y.priority - x.priority || x.userId - y.userId)[0]!.userId;
}

/**
 * The pool hosts a slot read sweeps: every active pool host; round robin in `EQUAL` mode only those
 * fewer than 3 meetings ahead (`countingHosts`, on the counts just read).
 */
export function poolMembers(a: LiveAppointment, {standings, years}: Pick<LoadedIntervals, 'standings' | 'years'>): PoolMember[] {
  if (!isPooled(a)) return [];
  let pool = a.pool;
  if (isRotating(a.assignment)) {
    const turns = rotatingOf(a);
    const counting = countingHosts(a.rrMode ?? 'AVAILABILITY', standings.filter(s => turns.some(p => p.userId === s.userId)));
    pool = pool.filter(p => counting.has(p.userId) || !turns.includes(p));
  }
  return pool.map(p => memberOf(p, years));
}

/** One pool host as the sweep takes them. */
export const memberOf = (p: LivePoolHost, years: LoadedIntervals['years']): PoolMember => ({key: p.userId, hostLimits: p.hostLimits, groups: p.groups, years: years.get(p.userId), fixed: p.fixed});

type IntervalRow = {
  host_id: number;
  /** Booked, held (`rr_count`: `KEPT`), busy (`rr_count`: who covers it), a year's count (`rr_count`: in all, `priority`: of this service), a standing (`minutes`: the share). */
  kind: 'b' | 'h' | 'x' | 'y' | 'r';
  appointment_id: number | null;
  start_min: number | null;
  blocked_from: Date | null;
  blocked_to: Date | null;
  rr_count: number | null;
  priority: number | null;
  minutes: number | null;
};

export interface LoadedIntervals {
  /** Booked and busy time per calendar key. */
  intervals: Map<number, Interval[]>;
  /** Round robin: each active pool host's standing, fresh (empty otherwise). */
  standings: RrStanding[];
  /** Meetings a year per calendar key, when a limit counts them (missing otherwise). */
  years: Map<number, YearCounts>;
  /** Time off for which the host named a colleague. */
  covered: {hostId: number; from: number; to: number; by: number}[];
  /** Seats kept from a waiting-list offer, already in `intervals` and `years` (only when holds were asked for). */
  kept: KeptSeat[];
}

/** One seat kept from a waiting-list offer on one calendar (several people may have one in the same group session). */
export interface KeptSeat {
  hostId: number;
  appointmentId: number;
  startMs: number;
  /** What it added to the calendar's intervals. */
  parts: Interval[];
  /** It is a meeting of its own, so it takes a place under the limits; false: people already booked that session. */
  counts: boolean;
}

/**
 * SQL: hold `h` (`slot_holds`) is a time kept for somebody on a waiting list. They were told that it is theirs, so it takes a
 * place under the meeting limits, as their booking will. A time kept while a form is filled in only blocks its own minutes:
 * a day would look full for ten minutes because somebody opened a form. (Only an offer ends the same moment as its entry's.)
 */
export const isKeptOffer = (h: Prisma.Sql) => Prisma.sql`EXISTS (SELECT 1 FROM "waitlist_entries" we WHERE we."appointment_id" = ${h}."appointment_id"
  AND we."offer_until" > now() AND we."offer_until" = ${h}."expires_at" AND floor(EXTRACT(EPOCH FROM we."offer_start") / 60)::bigint = (${h}."seat_key" & 4294967295))`;

/** SQL: the minutes of the meeting hold `h` is for, its service's buffer not counted. */
export const heldMinutes = (h: Prisma.Sql) =>
  Prisma.sql`(floor(EXTRACT(EPOCH FROM ${h}."blocked_to") / 60)::bigint - (${h}."seat_key" & 4294967295) - (SELECT ha."buffer_after_min" FROM "appointments" ha WHERE ha."id" = ${h}."appointment_id"))::int`;

const yearOf = (a: Pick<LiveAppointment, 'timezone'>, ms: number) => Number(dateIn(ms, a.timezone).slice(0, 4));

/** Adds a time kept from an offer to what was read for `a`: its minutes are taken, and it is a meeting for every limit. */
export function addKept(loaded: LoadedIntervals, a: LiveAppointment, k: {hostId: number; appointmentId: number; startMs: number; from: number; to: number; minutes: number; counts: boolean}): void {
  const list = loaded.intervals.get(k.hostId);
  if (!list) return;
  const {appointmentId, startMs, minutes} = k;
  const held: Interval = {appointmentId, startMs, from: k.from, to: k.to, held: true, minutes};
  list.push(held);
  const same = loaded.kept.find(x => x.hostId === k.hostId && x.appointmentId === appointmentId && x.startMs === startMs);
  if (same) {
    same.parts.push(held);
    return;
  }
  const seat: KeptSeat = {hostId: k.hostId, appointmentId, startMs, parts: [held], counts: k.counts};
  loaded.kept.push(seat);
  if (!k.counts) return;
  // What the limits count: a held interval is left out of them (slots.ts), so the meeting is said once more, as one that is
  // in no time's way and nobody's seat (a millisecond past its start; it blocks nothing and start times never fit around it).
  const meeting: Interval = {appointmentId, startMs: startMs + 1, from: 0, to: 0, minutes};
  seat.parts.push(meeting);
  list.push(meeting);
  const years = loaded.years.get(k.hostId);
  if (years) {
    const year = (years[yearOf(a, startMs)] ??= {own: 0, all: 0});
    year.all += 1;
    if (appointmentId === a.id) year.own += 1;
  }
}

/** What was read for `a`, as if the kept seats `gone` were let go. */
export function withoutKept(loaded: LoadedIntervals, a: LiveAppointment, gone: (k: KeptSeat) => boolean): LoadedIntervals {
  const out = loaded.kept.filter(gone);
  if (!out.length) return loaded;
  const parts = new Set(out.flatMap(k => k.parts));
  const intervals = new Map([...loaded.intervals].map(([host, list]) => [host, list.filter(iv => !parts.has(iv))]));
  const years = new Map([...loaded.years].map(([host, of]) => [host, Object.fromEntries(Object.entries(of).map(([y, n]) => [y, {...n}])) as YearCounts]));
  for (const k of out) {
    const year = k.counts ? years.get(k.hostId)?.[yearOf(a, k.startMs)] : undefined;
    if (!year) continue;
    year.all -= 1;
    if (k.appointmentId === a.id) year.own -= 1;
  }
  return {...loaded, intervals, years, kept: loaded.kept.filter(k => !out.includes(k))};
}
/** `rr_count` of a held row: kept from an offer, in a session people booked already or as a meeting of its own. */
const KEPT = {seat: 1, meeting: 2} as const;

/** SQL: busy block `x` counts for service `id`: it isn't from a calendar set not to block it. */
export const blocksService = (id: number | Prisma.Sql, x: Prisma.Sql) =>
  Prisma.sql`(${x}."calendar_ref" IS NULL OR NOT EXISTS (SELECT 1 FROM "calendar_skips" cs WHERE cs."calendar_ref" = ${x}."calendar_ref" AND cs."appointment_id" = ${id}))`;

/**
 * The calendars' active booked time over `intervalWindow` (every appointment of each host; holds that
 * ran out are left out), their busy time (time off, `busy_blocks`) and, for round robin, the pool's
 * counts: ONE query. Each host's halves are a LATERAL read on their GiST index (`booking_hosts_no_overlap`,
 * `busy_blocks_host_range_idx`, `host_id = k.host`), so it reads those hosts' rows only, however many
 * bookings the site has. `except`: a booking being moved.
 */
export async function loadIntervals(db: PrismaClient, a: LiveAppointment, range: {start: Date; end: Date}, except = 0, withHolds = false): Promise<LoadedIntervals> {
  const rules = slotRulesOf(a);
  const hosts = isPooled(a) ? a.pool : [];
  // The pool's limits count too: the read has to reach as far back as any of them.
  const window = intervalWindow(rules, range, hosts.flatMap(p => [p.hostLimits, ...p.groups.map(g => g.limits)]));
  const keys = calendarKeysOf(a);
  const all = [rules.limits, rules.hostLimits, ...hosts.map(p => p.hostLimits)];
  // The meetings' own lengths, only when a limit counts minutes.
  const minutes = all.some(hasMinuteLimit)
    ? Prisma.sql`(SELECT (EXTRACT(EPOCH FROM b."ends_at" - b."starts_at") / 60)::int FROM "bookings" b WHERE b."id" = "booking_id")`
    : Prisma.sql`NULL::int`;
  const counts = isRotating(a.assignment)
    ? Prisma.sql`
      UNION ALL
      SELECT "user_id", 'r', NULL, NULL, "last_assigned_at", NULL, "rr_count", "priority"::int, "share"::int
      FROM "appointment_hosts" WHERE "appointment_id" = ${a.id} AND "active" AND NOT "fixed"`
    : Prisma.empty;
  // A limit a year: counted here, meeting by meeting it would be thousands of rows.
  const [y1, y2] = [Number(dateIn(range.start, a.timezone).slice(0, 4)), Number(dateIn(range.end, a.timezone).slice(0, 4))];
  const byYear = all.some(l => l?.year);
  const [heldFrom, heldTo] = byYear
    ? [new Date(Math.min(window.start.getTime(), zonedToUtc(`${y1}-01-01`, 0, a.timezone).getTime())), new Date(Math.max(window.end.getTime(), zonedToUtc(`${y2 + 1}-01-01`, 0, a.timezone).getTime()))]
    : [window.start, window.end];
  // What clients see: a time somebody is filling the form in for is not offered to others (a group keeps its other seats), and
  // one kept from a waiting-list offer counts for the limits too (`addKept`).
  const held = withHolds
    ? Prisma.sql`
      UNION ALL
      SELECT sh."host_id", 'h', (sh."seat_key" >> 32)::int, (sh."seat_key" & 4294967295)::int, sh."blocked_from", sh."blocked_to",
        CASE WHEN NOT o."kept" THEN NULL WHEN EXISTS (
          SELECT 1 FROM "booking_hosts" h WHERE h."host_id" = sh."host_id" AND h."active" AND (h."hold_until" IS NULL OR h."hold_until" > now()) AND h."seat_key" = sh."seat_key"
            AND h."booking_id" <> ${except} AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(sh."blocked_from", sh."blocked_to")
        ) THEN ${KEPT.seat}::int ELSE ${KEPT.meeting}::int END, NULL, CASE WHEN o."kept" THEN ${heldMinutes(Prisma.sql`sh`)} END
      FROM "slot_holds" sh CROSS JOIN LATERAL (SELECT ${isKeptOffer(Prisma.sql`sh`)} AS "kept") o
      WHERE sh."host_id" = ANY(${keys}::int[]) AND sh."expires_at" > now()
        AND sh."blocked_from" < ${heldTo}::timestamptz AND sh."blocked_to" > ${heldFrom}::timestamptz`
    : Prisma.empty;
  const yearly = byYear
    ? Prisma.sql`
      UNION ALL
      SELECT k."host", 'y', y."year", NULL, NULL, NULL, y."all", y."own", NULL
      FROM unnest(${keys}::int[]) AS k("host")
      CROSS JOIN LATERAL (
        SELECT EXTRACT(YEAR FROM to_timestamp(("seat_key" & 4294967295) * 60) AT TIME ZONE ${a.timezone})::int AS "year",
          count(DISTINCT "seat_key")::int AS "all", count(DISTINCT "seat_key") FILTER (WHERE "seat_key" >> 32 = ${a.id})::int AS "own"
        FROM "booking_hosts"
        WHERE "host_id" = k."host" AND "active" AND ("hold_until" IS NULL OR "hold_until" > now()) AND "booking_id" <> ${except}
          AND tstzrange("blocked_from", "blocked_to") && tstzrange(${zonedToUtc(`${y1}-01-01`, 0, a.timezone)}::timestamptz, ${zonedToUtc(`${y2 + 1}-01-01`, 0, a.timezone)}::timestamptz)
        GROUP BY 1
      ) y`
    : Prisma.empty;
  const rows = await db.$queryRaw<IntervalRow[]>`
    SELECT k."host" AS host_id, 'b' AS kind, i."appointment_id", i."start_min", i."blocked_from", i."blocked_to", NULL::int AS rr_count, NULL::int AS priority, i."minutes"
    FROM unnest(${keys}::int[]) AS k("host")
    CROSS JOIN LATERAL (
      SELECT ("seat_key" >> 32)::int AS appointment_id, ("seat_key" & 4294967295)::int AS start_min, "blocked_from", "blocked_to", ${minutes} AS "minutes"
      FROM "booking_hosts"
      WHERE "host_id" = k."host" AND "active" AND ("hold_until" IS NULL OR "hold_until" > now())
        AND tstzrange("blocked_from", "blocked_to") && tstzrange(${window.start}::timestamptz, ${window.end}::timestamptz)
        AND "booking_id" <> ${except}
      LIMIT 5000
    ) i
    UNION ALL
    SELECT k."host", 'x', 0, 0, x."starts_at", x."ends_at", x."cover_host_id", NULL, NULL
    FROM unnest(${keys}::int[]) AS k("host")
    CROSS JOIN LATERAL (
      SELECT bb."starts_at", bb."ends_at", bb."cover_host_id" FROM "busy_blocks" bb
      WHERE bb."host_id" = k."host" AND tstzrange(bb."starts_at", bb."ends_at") && tstzrange(${window.start}::timestamptz, ${window.end}::timestamptz)
        AND ${blocksService(a.id, Prisma.sql`bb`)}
      LIMIT 5000
    ) x
    ${held}
    ${yearly}
    ${counts}`;
  const intervals = new Map<number, Interval[]>(keys.map(k => [k, []]));
  const standings: RrStanding[] = [];
  const years: LoadedIntervals['years'] = all.some(l => l?.year) ? new Map(keys.map(k => [k, {}])) : new Map();
  const covered: LoadedIntervals['covered'] = [];
  const loaded: LoadedIntervals = {intervals, standings, years, covered, kept: []};
  const offers: Parameters<typeof addKept>[2][] = [];
  for (const r of rows) {
    if (r.kind === 'r') {
      standings.push({userId: r.host_id, priority: Number(r.priority), rrCount: Number(r.rr_count), lastAssignedAt: r.blocked_from ? new Date(r.blocked_from).getTime() : null, share: Number(r.minutes)});
      continue;
    }
    if (r.kind === 'y') {
      years.get(r.host_id)![Number(r.appointment_id)] = {all: Number(r.rr_count), own: Number(r.priority)};
      continue;
    }
    const [from, to] = [new Date(r.blocked_from!).getTime(), new Date(r.blocked_to!).getTime()];
    if (r.kind === 'h' && r.rr_count) {
      offers.push({hostId: r.host_id, appointmentId: Number(r.appointment_id), startMs: Number(r.start_min) * 60_000, from, to, minutes: Number(r.minutes), counts: Number(r.rr_count) === KEPT.meeting});
      continue;
    }
    if (r.kind === 'x' && r.rr_count) covered.push({hostId: r.host_id, from, to, by: Number(r.rr_count)});
    intervals.get(r.host_id)?.push({
      appointmentId: Number(r.appointment_id),
      startMs: Number(r.start_min) * 60_000,
      from,
      to,
      ...(r.kind === 'x' ? {busy: true} : r.kind === 'h' ? {held: true} : {}),
      ...(r.minutes === null ? {} : {minutes: Number(r.minutes)}),
    });
  }
  // Last: the years they are added to are read by now.
  for (const k of offers) addKept(loaded, a, k);
  return loaded;
}

/** The free slots of `a` in `range` from what `loadIntervals` read: its host's, or the pool's union / intersection. */
export function slotsOf(a: LiveAppointment, loaded: LoadedIntervals, range: {start: Date; end: Date}, now: Date, durationMin = a.durationMin) {
  const rules = slotRulesOf(a, durationMin);
  if (isPooled(a)) return computePoolSlots(rules, a.assignment, poolMembers(a, loaded), loaded.intervals, range, now);
  const key = hostKeyOf(a);
  return computeSlots({...rules, years: loaded.years.get(key)}, loaded.intervals.get(key) ?? [], range, now);
}

/** A rotating service where a host has their own place of this kind: which one it is, is known once it is booked. */
export const hasOwnPlace = (a: LiveAppointment, kind: LocationKind): boolean =>
  isPooled(a) && a.assignment !== 'COLLECTIVE' && a.pool.some(p => (p.ownPlaces as readonly LocationKind[]).includes(kind));

/** Who the booking page names as the host: round robin none (picked per booking); collective its organizer. */
function hostOnPage(a: LiveAppointment): {name: string} | null {
  if (!isPooled(a)) {
    const own = hostNameFor(a.hostName);
    return own ? {name: own} : null;
  }
  if (a.assignment === 'ROUND_ROBIN') return null;
  if (a.assignment === 'FIXED_ROTATING') {
    // Who is there for sure; the other one is known once it is booked.
    const names = joinNames(a.pool.filter(p => p.fixed).flatMap(p => hostNameFor(p.name) ?? []));
    return names ? {name: names} : null;
  }
  if (chooseOf(a)) return null;
  const organizer = organizerOf(a);
  const name = hostNameFor(a.pool.find(p => p.userId === organizer)?.name);
  return name ? {name} : null;
}

/** The day a pause ends, in the service's zone. */
const pauseDay = (until: Date | string | null | undefined, zone: string) => (until ? dateIn(new Date(until), zone) : null);

/** The public view: never the meeting link, the host's id or the redirect. */
export function publicAppointment(a: LiveAppointment, settings: Pick<BookingSettings, 'guestBookingEnabled' | 'guestPayEnabled'>, extras: readonly LiveAppointment[] = []): PublicAppointment {
  return {
    slug: a.slug,
    tag: a.tag ?? null,
    title: a.title,
    description: a.description,
    ...textsOf(a.texts, ['title', 'description', 'policyText', ...(a.paused ? ['pausedText'] : [])]),
    durationMin: a.durationMin,
    durationOptions: a.durationOptions,
    // Only an address, unless it is kept for people who booked: never the host's link or number.
    locations: a.locations.map((l, position) =>
      l.kind === 'IN_PERSON' && (a.hideAddress || hasOwnPlace(a, l.kind)) ? {position, kind: l.kind, value: null, later: true} : {position, kind: l.kind, value: l.kind === 'IN_PERSON' ? l.value : null, ...(l.kind === 'IN_PERSON' && l.value && l.pin ? {pin: l.pin} : {})}
    ),
    timezone: a.timezone,
    capacity: a.capacity,
    bookingWindowDays: a.bookingWindowDays,
    // An entry cached before this existed has none.
    windowWeekdays: a.windowWeekdays ?? false,
    minNoticeMin: a.minNoticeMin,
    host: hostOnPage(a),
    assignment: a.assignment ?? 'SINGLE',
    choose: chooseOf(a),
    repeatMax: repeatMax(a),
    combos: comboViews(extras),
    hosts: isPooled(a) && a.assignment === 'COLLECTIVE' ? a.pool.map(p => ({name: p.name})) : [],
    visibility: a.visibility ?? 'PUBLIC',
    questions: a.questions,
    priceKeys: a.priceKeys,
    lengthPrices: a.lengthPrices,
    payWhere: a.payWhere,
    free: !isPriced(a),
    packages: isPriced(a) && a.packages,
    coupons: isPriced(a) && a.coupons === true,
    // Said by the page's own read, which asks whether a reminder goes to its clients.
    textReminder: false,
    guestBookingAllowed: guestMayBook(a, settings),
    // Their names, and the keys that lead to joining. What a membership includes means nothing on a service nobody pays for.
    members: a.members && (a.members.only || isPriced(a)) ? {...a.members, free: a.members.free && isPriced(a), plans: a.members.plans.map(p => p.name), keys: a.members.plans.map(p => p.key)} : null,
    allowGuests: guestsAllowed(a),
    cancelCutoffMin: cutoffMinOf(a),
    allowCancel: a.allowCancel,
    allowMove: a.allowMove,
    bookingFrom: a.bookingFrom,
    bookingUntil: a.bookingUntil,
    lockTimezone: a.lockTimezone,
    recorded: Boolean(a.recordMeeting) && a.locations.some(l => l.kind === 'PLATFORM_MEETING'),
    policyText: a.policyText,
    paused: a.paused === true,
    pausedText: a.paused ? a.pausedText : '',
    pausedUntil: pauseDay(a.paused ? a.pausedUntil : null, a.timezone),
    bannerUrl: a.bannerUrl,
    approval: approvalOf(a),
    approvalNoticeMin: a.approvalNoticeMin,
    offerTimes: offersAllowed(a),
    holdMin: a.holdMin,
    connectNow: connectAllowed(a, settings),
    waitMin: waitOf(a),
    bookingLayout: a.bookingLayout,
    ...(a.match ? {match: {questionId: a.match.questionId}} : {}),
  };
}

/** Paid online, and only after its host said yes (approve-pay.ts). */
export const approvesThenPays = (a: Pick<LiveAppointment, 'priceKeys' | 'lengthPrices' | 'payWhere' | 'approveThenPay'>) => a.approveThenPay && a.payWhere === 'ONLINE' && isPriced(a);

/** When a booking of it really waits for its host: a paid one only where the client pays after the yes. */
const approvalOf = (a: Parameters<typeof approvesThenPays>[0] & {approval: ApprovalRule}): ApprovalRule => (approvesThenPays(a) ? 'ALWAYS' : isPriced(a) ? 'OFF' : a.approval);

/** Somebody without an account may book it: the site and the service allow it, and, when it is paid online, paying as a guest too. */
export const guestMayBook = (a: Pick<LiveAppointment, 'priceKeys' | 'lengthPrices' | 'payWhere' | 'requireAccount' | 'members'>, s: Pick<BookingSettings, 'guestBookingEnabled' | 'guestPayEnabled'>) =>
  s.guestBookingEnabled && !a.requireAccount && !a.members?.only && (!isPriced(a) || a.payWhere === 'LOCATION' || s.guestPayEnabled);

/**
 * "Connect now" is offered: one host talks to one client, free of charge, in the site's own room, without signing in first.
 * Whether anybody is there is asked each time (connect.ts).
 */
export const connectAllowed = (a: LiveAppointment, s: Pick<BookingSettings, 'guestBookingEnabled'>) =>
  a.connectNow && !a.paused && !a.oneOff && !a.match && s.guestBookingEnabled && !a.requireAccount && !a.members?.only && !isPriced(a) && a.capacity === 1 && a.assignment !== 'COLLECTIVE' && a.assignment !== 'FIXED_ROTATING' && a.locations.some(l => l.kind === 'PLATFORM_MEETING');

/** Minutes a time is kept for the first who waits; 0 = no waiting list. None where clients choose who joins, or their answer picks the host: nobody knows yet whose time to keep. */
export const waitOf = (a: LiveAppointment): number => (a.paused || a.oneOff || a.match || chooseOf(a) ? 0 : a.waitMin);

/** How many times a client may offer at once (0 = one time only): never on a paid service or a group session. */
export const offersAllowed = (a: Pick<LiveAppointment, 'offerTimes' | 'priceKeys' | 'lengthPrices' | 'capacity'>) => (isPriced(a) || a.capacity > 1 ? 0 : a.offerTimes);

/** Guests may be added: the appointment allows them and is one-to-one (a group slot's seats are its guests). */
export const guestsAllowed = (a: Pick<LiveAppointment, 'allowGuests' | 'capacity'>) => a.allowGuests && a.capacity === 1;

/** Minutes before the start the invitee's own cancel and reschedule close: the appointment's, else 240. */
export const cutoffMinOf = (a: {cancelCutoffMin: number | null}) => a.cancelCutoffMin ?? L.changeCutoffMin;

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

export {slugify};

export interface AppointmentInput {
  /** The `updatedAt` it was read with: refused when somebody saved it since. Left out = not checked. */
  seen?: string;
  tag?: number | null;
  title?: string;
  slug?: string;
  /** An edit that empties the address: made from the title again (`slugOfTitle`). */
  remakeSlug?: true;
  durationMin?: number;
  /** Durations offered as sent (the default is `durationMin`, else the first of these); merged by `durationPlan`. */
  durationOptions?: number[];
  slotStepMin?: number | null;
  /** The locations in order: replaces them all when sent. */
  locations?: StoredLocation[];
  /**
   * The one location the old way (`locationKind`, `locationText`, `meetingUrl`; before step 2.4): still
   * accepted when `locations` is not sent, and made into one location (`legacyLocation`).
   */
  legacyLocation?: {locationKind?: LegacyLocationKind; locationText?: string | null; meetingUrl?: string | null};
  hostId?: number;
  /** The team it belongs to; null = none. */
  groupId?: number | null;
  /** Only when it is made: a template hosts get a copy of (`managed.ts`). */
  isTemplate?: boolean;
  description?: string;
  bufferBeforeMin?: number;
  bufferAfterMin?: number;
  timezone?: string;
  bookingWindowDays?: number;
  windowWeekdays?: boolean;
  minNoticeMin?: number;
  capacity?: number;
  confirmationRedirectUrl?: string | null;
  notifyCancelled?: boolean;
  notifyNoShow?: boolean;
  allowGuests?: boolean;
  allowRepeat?: boolean;
  maxUpcoming?: number | null;
  chooseMin?: number | null;
  chooseMax?: number | null;
  seriesMax?: number;
  combos?: number[];
  allowCancel?: boolean;
  allowMove?: boolean;
  movePastDays?: number;
  cancelCutoffMin?: number | null;
  /** Both dates (`YYYY-MM-DD`), or null for "days ahead". */
  bookingDates?: {from: string; until: string} | null;
  lockTimezone?: boolean;
  policyText?: string;
  paused?: boolean;
  pausedText?: string;
  /** The day it resumes (`YYYY-MM-DD`), with `paused`. */
  pausedUntil?: string | null;
  emailRule?: EmailRule;
  emailDomains?: string[];
  hideAddress?: boolean;
  recordMeeting?: boolean;
  recordingFor?: RecordingFor;
  roomPeople?: number | null;
  calendarTitle?: string;
  calendarText?: string;
  replyTo?: string | null;
  redirectDetails?: boolean;
  requireAccount?: boolean;
  members?: MemberRulesInput | null;
  approval?: ApprovalRule;
  approvalNoticeMin?: number;
  approveThenPay?: boolean;
  payWithinHours?: number;
  offerTimes?: number;
  holdMin?: number;
  connectNow?: boolean;
  waitMin?: number;
  bookingLayout?: BookingLayout;
  payWhere?: PayWhere;
  /** An uploaded banner (`/site-api/banners`), null = none. */
  bannerFileId?: string | null;
  reminderMin?: number | null;
  hostReminders?: boolean;
  maxPerDay?: number | null;
  maxPerWeek?: number | null;
  maxPerMonth?: number | null;
  maxPerYear?: number | null;
  maxMinutesPerDay?: number | null;
  maxMinutesPerWeek?: number | null;
  maxMinutesPerMonth?: number | null;
  startTimes?: StartTimes;
  /** A team service's own windows: replaces them all when sent. */
  extraHours?: ExtraRange[];
  /** A schedule of the appointment's host; null = its own hours. */
  scheduleId?: number | null;
  assignment?: Assignment;
  rrMode?: RrMode;
  /** The pool (round robin, collective): replaces the whole pool when sent. */
  hosts?: ({userId: number; priority: number; share: number; active: boolean; fixed: boolean} & HostPlaces)[];
  status?: AppointmentStatus;
  visibility?: AppointmentVisibility;
  position?: number;
  weeklyHours?: {weekday: number; startMin: number; endMin: number}[];
  dateOverrides?: {date: string; startMin: number | null; endMin: number | null}[];
  /** `id`: the stored question this one is (an edit keeps it); none = matched by label, then by place. */
  questions?: {id?: number; label: string; kind: QuestionKind; required: boolean; options: string[]; showIf: ShowIf | null; texts?: OwnTexts}[];
  /** What it says in other languages: each field sent replaces that field in all of them. */
  texts?: OwnTexts;
  priceKeys?: string[];
  lengthPrices?: LengthPrice[];
}

/**
 * Locations as sent (`[{kind, value}]`, 1 to `locations`), checked: an address (1 to 300 characters), the
 * host's number (E.164, stored as `+442079460000`), the host's https link; the invitee's number and a
 * platform meeting take no value. An address may have a `pin`: {lat, lng}, or text `parsePin` reads. Each once; at most one platform meeting and one "invitee's number". Pure.
 */
export function parseLocations(raw: unknown, fields: Fields): StoredLocation[] | undefined {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > L.locations) {
    fields.locations = `Add 1 to ${L.locations} locations.`;
    return undefined;
  }
  const out: StoredLocation[] = [];
  for (const item of raw as Array<Record<string, unknown> | null>) {
    const kind = item?.kind;
    if (!isLocationKind(kind)) {
      fields.locations = 'Choose a kind of location for each one.';
      return undefined;
    }
    const given = typeof item?.value === 'string' ? item.value.trim() : '';
    let value: string | null = null;
    let pin: Pin | undefined;
    if (kind === 'IN_PERSON') {
      if (!given || given.length > L.locationText) {
        fields.locations = `Add the address for an in-person location (at most ${L.locationText} characters).`;
        return undefined;
      }
      value = given;
      const sent = item?.pin as {lat?: unknown; lng?: unknown} | string | null | undefined;
      if (sent !== undefined && sent !== null && sent !== '') {
        const at = typeof sent === 'object' ? (typeof sent.lat === 'number' && typeof sent.lng === 'number' ? pinText({lat: sent.lat, lng: sent.lng}) : '') : String(sent);
        const read = parsePin(at);
        if ('problem' in read) {
          fields.locations = `Map pin: ${PIN_PROBLEMS[read.problem]}`;
          return undefined;
        }
        pin = read.pin;
      }
    } else if (kind === 'PHONE_HOST') {
      value = normalizePhone(given);
      if (!value) {
        fields.locations = 'Add the number to call with its country code, like +44 20 7946 0000.';
        return undefined;
      }
    } else if (kind === 'LINK') {
      value = given.length <= L.url ? safeHttpsUrl(given) : null;
      if (!value) {
        fields.locations = 'The meeting link must be an https:// link.';
        return undefined;
      }
    }
    out.push({kind, value, ...(pin ? {pin} : {})});
  }
  if (new Set(out.map(l => `${l.kind}|${l.value ?? ''}`)).size !== out.length) {
    fields.locations = 'Add each location once.';
    return undefined;
  }
  return out;
}

/**
 * The durations an appointment WILL offer (stored values merged with the edit): the default first, then
 * the other options, each once, at most `durationOptions`; stored as `[]` when there is no choice.
 * `durationMin` (sent) is the default; else the first of the sent options; else the stored default. A
 * choice of durations is for one-to-one appointments only (a group slot's seats share one interval).
 */
export function durationPlan(
  sent: {durationMin?: number; durationOptions?: number[]},
  stored: {durationMin: number; options: number[]},
  capacity: number
): {durationMin: number; durationOptions: number[]} | {fields: Fields} {
  const durationMin = sent.durationMin ?? sent.durationOptions?.[0] ?? stored.durationMin;
  const others = sent.durationOptions ?? stored.options;
  const all = [...new Set([durationMin, ...others])];
  if (all.length > L.durationOptions) return {fields: {durationOptions: `Offer at most ${L.durationOptions} durations.`}};
  if (all.length > 1 && capacity !== 1) return {fields: {durationOptions: 'Several durations are for one-to-one appointments (1 seat per time).'}};
  return {durationMin, durationOptions: all.length > 1 ? all : []};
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

/** A team service's extra windows as sent (`[{date, start, end}]`), checked as date changes with hours are. */
export function parseExtraHours(raw: unknown, fields: Fields): ExtraRange[] | undefined {
  if (!Array.isArray(raw) || raw.length > L.extraHours) {
    fields.extraHours = `Add at most ${L.extraHours} extra times.`;
    return undefined;
  }
  const problems: Fields = {};
  const out = parseDateOverrides(raw.map(r => ({...(r as object), closed: false})), problems);
  if (!out) {
    fields.extraHours = /overlap/.test(problems.dateOverrides ?? '') ? 'Extra times on the same date must not overlap.' : 'Each extra time needs a date, and a start before its end.';
    return undefined;
  }
  return out as ExtraRange[];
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

/**
 * A pool as sent (`[{userId, priority?, active?}]`, undefined = none), checked: at most `poolHosts`
 * different users, priority 1–5 (default 3), share 1–100 (default 50), active by default. Pure.
 */
export function parsePool(raw: unknown, fields: Fields): NonNullable<AppointmentInput['hosts']> | undefined {
  const list = raw === undefined || raw === null ? [] : raw;
  if (!Array.isArray(list) || list.length > L.poolHosts) {
    fields.hosts = `Add at most ${L.poolHosts} hosts.`;
    return undefined;
  }
  const out: NonNullable<AppointmentInput['hosts']> = [];
  for (const item of list as Array<Record<string, unknown> | null>) {
    const userId = item?.userId;
    const priority = item?.priority ?? L.priority.default;
    const share = item?.share ?? L.share.default;
    const active = item?.active ?? true;
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId < 1) {
      fields.hosts = 'Choose a person for each host.';
      return undefined;
    }
    if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < L.priority.min || priority > L.priority.max) {
      fields.hosts = `Each host's priority is ${L.priority.min} (lowest) to ${L.priority.max} (highest).`;
      return undefined;
    }
    if (typeof share !== 'number' || !Number.isInteger(share) || share < L.share.min || share > L.share.max) {
      fields.hosts = `Each host's share is a whole number from ${L.share.min} to ${L.share.max}.`;
      return undefined;
    }
    if (typeof active !== 'boolean') {
      fields.hosts = 'Choose whether each host takes bookings.';
      return undefined;
    }
    const place = parseHostPlaces(item?.place);
    if ('error' in place) {
      fields.hosts = place.error;
      return undefined;
    }
    const fixed = item?.fixed ?? false;
    if (typeof fixed !== 'boolean') {
      fields.hosts = 'Choose whether each host is always there.';
      return undefined;
    }
    out.push({userId, priority, share, active, fixed, ...place});
  }
  if (new Set(out.map(h => h.userId)).size !== out.length) {
    fields.hosts = 'Add each person once.';
    return undefined;
  }
  return out;
}

/**
 * The pool rules that span fields, on what the appointment WILL be (stored values merged with the
 * edit): a pooled appointment is one-to-one and needs an active host; a one-host one has no pool.
 */
/** A room with a limit of its own still takes everybody booked at one time and their hosts. Pure. */
export const roomProblem = (roomPeople: number | null | undefined, capacity: number, hosts: number): Fields | null =>
  roomPeople && roomPeople < capacity + hosts ? {roomPeople: `Allow at least ${capacity + hosts} people: ${capacity === 1 ? 'the client' : `${capacity} seats`} and ${hosts === 1 ? 'the host' : `${hosts} hosts`}.`} : null;

/** How many hosts are in the room at once. */
export const roomHosts = (assignment: Assignment, hosts: readonly {fixed?: boolean}[]): number =>
  assignment === 'COLLECTIVE' ? Math.max(1, hosts.length) : assignment === 'FIXED_ROTATING' ? hosts.filter(h => h.fixed).length + 1 : 1;

export function poolProblems(assignment: Assignment, capacity: number, hosts: readonly {active: boolean; fixed?: boolean}[], hostsSent: boolean): Fields {
  const fields: Fields = {};
  if (assignment === 'SINGLE') {
    if (hostsSent && hosts.length) fields.hosts = 'Only an appointment for a team has a pool of hosts.';
    return fields;
  }
  if (capacity !== 1) fields.capacity = 'An appointment with a team of hosts has one seat per time.';
  if (!hosts.some(h => h.active)) fields.hosts = 'Add at least one host who takes bookings.';
  else if (assignment === 'FIXED_ROTATING') {
    if (!hosts.some(h => h.active && h.fixed)) fields.hosts = 'Choose who is always there.';
    else if (!hosts.some(h => h.active && !h.fixed)) fields.hosts = 'Add at least one host who takes turns.';
  }
  return fields;
}

/** The most a service's own texts take in other languages: as what they typed. */
export const SERVICE_TEXT_RULES = {
  title: {max: L.title},
  description: {max: L.description, long: true},
  policyText: {max: L.policyText, long: true},
  pausedText: {max: L.pausedText, long: true},
  calendarTitle: {max: L.calendarTitle},
  calendarText: {max: L.calendarText, long: true},
  matchText: {max: TAG_LIMITS.nobodyText, long: true},
} satisfies Record<(typeof SERVICE_TEXTS)[number], FieldRule>;

export function questionTexts(raw: unknown, choices: readonly string[]): {texts: OwnTexts} | {error: string} {
  const keys = new Set(['label', ...choices.map(choiceKey)]);
  const sent = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith('=') || keys.has(key))) : raw;
  return parseTexts(sent, Object.fromEntries([...keys].map(key => [key, {max: key === 'label' ? L.questionLabel : L.optionLength}])));
}

/** All of a service's texts in other languages, its questions' too: over the limit, what to say. */
export const tooManyTexts = (texts: unknown, questions: readonly {texts?: unknown}[]): Fields | null =>
  bytesOf(texts) + questions.reduce((sum, q) => sum + (q.texts ? bytesOf(q.texts) : 0), 0) > OWN_TEXTS_BYTES ? {texts: TOO_MUCH} : null;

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

  if (partial && typeof v.seen === 'string') input.seen = v.seen;
  if (has('tag')) input.tag = optionalInt('tag', L.tag.min, L.tag.max, `Choose a colour tag from ${L.tag.min} to ${L.tag.max}.`);
  if (need('title')) input.title = text('title', L.title, 1, `A title needs 1 to ${L.title} characters.`);
  if (has('slug') && v.slug !== '' && v.slug !== null) {
    const slug = typeof v.slug === 'string' ? v.slug.trim().toLowerCase() : '';
    if (!SLUG_RE.test(slug) || slug.length > L.slug) fields.slug = 'Use lower-case letters, digits and dashes, like intro-call.';
    else if (RESERVED_SLUGS.has(slug)) fields.slug = 'That address is reserved. Choose another.';
    else input.slug = slug;
  } else if (partial && v.slug === '') input.remakeSlug = true;
  if (has('durationOptions')) {
    const list = v.durationOptions === null ? [] : v.durationOptions;
    const d = L.durationMin;
    if (
      !Array.isArray(list) ||
      list.length > L.durationOptions ||
      list.some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < d.min || n > d.max) ||
      new Set(list).size !== list.length
    ) {
      fields.durationOptions = `Offer up to ${L.durationOptions} different durations, each ${d.min} to ${d.max} minutes.`;
    } else input.durationOptions = list as number[];
  }
  // The default duration: sent, or (a create) the first of the options sent.
  if (has('durationMin') || (!partial && !input.durationOptions?.length && !fields.durationOptions)) {
    input.durationMin = int('durationMin', L.durationMin.min, L.durationMin.max, `Choose a duration from ${L.durationMin.min} to ${L.durationMin.max} minutes.`);
  } else if (!partial && input.durationOptions?.length) input.durationMin = input.durationOptions[0];
  if (has('slotStepMin')) {
    input.slotStepMin = optionalInt('slotStepMin', L.slotStepMin.min, L.slotStepMin.max, `Start times step by ${L.slotStepMin.min} to ${L.slotStepMin.max} minutes.`);
  }
  if (has('locations')) {
    const out = parseLocations(v.locations, fields);
    if (out) input.locations = out;
  } else if (has('locationKind') || has('locationText') || has('meetingUrl') || !partial) {
    // The old way: one location (`legacyLocation`). A create with none meets on the platform, as before.
    const legacy: NonNullable<AppointmentInput['legacyLocation']> = {};
    if (has('locationKind') || !partial) {
      const kind = v.locationKind ?? 'ONLINE';
      if (!(LEGACY_LOCATION_KINDS as readonly unknown[]).includes(kind)) fields.locationKind = 'Choose in person or online.';
      else legacy.locationKind = kind as LegacyLocationKind;
    }
    if (has('locationText')) {
      if (v.locationText === null || v.locationText === '') legacy.locationText = null;
      else legacy.locationText = text('locationText', L.locationText, 1, `An address needs at most ${L.locationText} characters.`);
    }
    if (has('meetingUrl')) legacy.meetingUrl = url('meetingUrl', 'The meeting link must be an https:// link.');
    input.legacyLocation = legacy;
    if (!partial && legacy.locationKind) {
      if (legacy.locationKind === 'IN_PERSON' && !legacy.locationText) {
        if (!fields.locationText) fields.locationText = 'Add the address for an in-person appointment.';
      } else {
        input.locations = [legacyLocation({locationKind: legacy.locationKind, locationText: legacy.locationText ?? null, meetingUrl: legacy.meetingUrl ?? null})];
      }
    }
  }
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
    if (need(key)) input[key] = int(key, L.bufferMin.min, L.bufferMin.max, `A gap is 0 to ${L.bufferMin.max} minutes.`, 0);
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
  if (need('windowWeekdays')) input.windowWeekdays = bool('windowWeekdays', false);
  // One of the two alone is checked against the other as stored, in the edit itself.
  if (tooManyWeekdays(input)) fields.bookingWindowDays = TOO_MANY_WEEKDAYS;
  if (need('minNoticeMin')) {
    const n = L.minNoticeMin;
    input.minNoticeMin = int('minNoticeMin', n.min, n.max, `Minimum notice is 0 to ${n.max} minutes.`, n.default);
  }
  if (need('capacity')) {
    const cap = L.capacity;
    input.capacity = int('capacity', cap.min, cap.max, `Seats per time are ${cap.min} to ${cap.max}.`, cap.default);
  }
  if (has('confirmationRedirectUrl')) input.confirmationRedirectUrl = url('confirmationRedirectUrl', 'Your thank-you page must be an https:// link.');
  if (need('notifyCancelled')) input.notifyCancelled = bool('notifyCancelled', true);
  if (need('notifyNoShow')) input.notifyNoShow = bool('notifyNoShow', true);
  // Guests and the invitee's cutoff (step 2.5): guests on by default (as Calendly); an empty cutoff = 240.
  if (need('allowGuests')) input.allowGuests = bool('allowGuests', true);
  if (need('allowRepeat')) input.allowRepeat = bool('allowRepeat', false);
  if (has('maxUpcoming')) {
    const n = L.maxUpcoming;
    input.maxUpcoming = optionalInt('maxUpcoming', n.min, n.max, `Allow ${n.min} to ${n.max} upcoming bookings for one client, or no limit.`);
    if (input.maxUpcoming && v.allowRepeat === false) fields.maxUpcoming = 'A limit needs clients who may book several times.';
    // A limit of several says several are allowed.
    else if (input.maxUpcoming) input.allowRepeat = true;
  }
  if (has('seriesMax')) input.seriesMax = v.seriesMax === 0 ? 0 : int('seriesMax', SERIES_LIMITS.min, SERIES_LIMITS.max, `Clients may book ${SERIES_LIMITS.min} to ${SERIES_LIMITS.max} appointments at once.`, 0);
  if (has('combos')) {
    input.combos = parseComboIds(v.combos);
    if (!input.combos) fields.combos = `Choose at most ${COMBOS_MAX} services.`;
  }
  if (has('chooseMin') || has('chooseMax')) {
    const range = `Clients choose 1 to ${L.poolHosts} people.`;
    input.chooseMin = optionalInt('chooseMin', 1, L.poolHosts, range);
    input.chooseMax = optionalInt('chooseMax', 1, L.poolHosts, range);
    if ((input.chooseMin === null) !== (input.chooseMax === null)) fields.chooseMax = 'Say how few and how many people clients may choose.';
    else if (input.chooseMin && input.chooseMax && input.chooseMax < input.chooseMin) fields.chooseMax = '“At most” can’t be less than “At least”.';
  }
  // One at a time: a limit kept from before would say something else.
  if (input.allowRepeat === false && (has('allowRepeat') || !partial)) input.maxUpcoming = null;
  for (const key of ['allowCancel', 'allowMove'] as const) if (has(key)) input[key] = bool(key, true);
  if (has('movePastDays')) {
    if ((MOVE_PAST_DAYS as readonly unknown[]).includes(v.movePastDays)) input.movePastDays = v.movePastDays as number;
    else fields.movePastDays = `Choose ${MOVE_PAST_DAYS.join(', ')} days.`;
  }
  if (has('cancelCutoffMin')) {
    const n = L.cancelCutoffMin;
    input.cancelCutoffMin = optionalInt('cancelCutoffMin', n.min, n.max, `Changes close 0 to ${n.max} minutes (30 days) before the start, or leave it empty for ${L.changeCutoffMin}.`);
  }
  if (has('bookingFrom') || has('bookingUntil')) {
    const blank = (x: unknown) => x === undefined || x === null || x === '';
    const {bookingFrom: from, bookingUntil: until} = v;
    if (blank(from) && blank(until)) input.bookingDates = null;
    else if (!isCalendarDate(from)) fields.bookingFrom = 'Choose the first day people can book.';
    else if (!isCalendarDate(until)) fields.bookingUntil = 'Choose the last day people can book.';
    else if (until < from) fields.bookingUntil = 'The last day comes before the first one.';
    else if (daysBetween(from, until) >= L.bookingRangeDays) fields.bookingUntil = 'Choose dates at most a year apart.';
    else input.bookingDates = {from, until};
  }
  for (const key of ['lockTimezone', 'paused', 'hideAddress', 'redirectDetails', 'requireAccount'] as const) if (has(key)) input[key] = bool(key, false);
  if (has('pausedUntil')) {
    if (v.pausedUntil === null || v.pausedUntil === '') input.pausedUntil = null;
    else if (isCalendarDate(v.pausedUntil)) input.pausedUntil = v.pausedUntil;
    else fields.pausedUntil = 'Choose the day clients can book again, or leave it empty.';
  }
  if (has('members')) {
    const members = parseMembers(v.members);
    if (members && 'error' in members) fields.members = members.error;
    else input.members = members;
  }
  if (has('recordMeeting')) input.recordMeeting = bool('recordMeeting', false);
  if (has('recordingFor')) {
    if ((RECORDING_FOR as readonly unknown[]).includes(v.recordingFor)) input.recordingFor = v.recordingFor as RecordingFor;
    else fields.recordingFor = 'Choose who can watch the recording.';
  }
  if (has('roomPeople')) {
    const n = L.roomPeople;
    input.roomPeople = optionalInt('roomPeople', n.min, n.max, `A room takes ${n.min} to ${n.max} people, or leave it empty.`);
  }
  if (has('approval')) {
    if ((APPROVAL_RULES as readonly unknown[]).includes(v.approval)) input.approval = v.approval as ApprovalRule;
    else fields.approval = 'Choose when you approve bookings.';
  }
  if (has('approvalNoticeMin')) {
    const n = L.approvalNoticeMin;
    input.approvalNoticeMin = int('approvalNoticeMin', n.min, n.max, 'Choose between 1 hour and 30 days.', n.default);
  }
  if (has('approveThenPay')) input.approveThenPay = bool('approveThenPay', false);
  if (has('payWithinHours')) {
    if ((L.payWithinHours as readonly unknown[]).includes(v.payWithinHours)) input.payWithinHours = v.payWithinHours as number;
    else fields.payWithinHours = 'Choose how long clients have to pay.';
  }
  if (has('offerTimes')) {
    const n = L.offerTimes;
    input.offerTimes = v.offerTimes === 0 ? 0 : int('offerTimes', n.min, n.max, `Clients may offer ${n.min} to ${n.max} times.`, 0);
  }
  if (has('connectNow')) input.connectNow = v.connectNow === true;
  if (has('waitMin')) {
    if ((L.waitMin as readonly number[]).includes(v.waitMin as number)) input.waitMin = v.waitMin as number;
    else fields.waitMin = 'Choose how long the time is kept.';
  }
  if (has('holdMin')) input.holdMin = int('holdMin', L.holdMin.min, L.holdMin.max, `Keep a time for at most ${L.holdMin.max} minutes.`, 0);
  if (has('bookingLayout')) {
    if ((BOOKING_LAYOUTS as readonly unknown[]).includes(v.bookingLayout)) input.bookingLayout = v.bookingLayout as BookingLayout;
    else fields.bookingLayout = 'Choose how the times are laid out.';
  }
  if (has('payWhere')) {
    if ((PAY_WHERE as readonly unknown[]).includes(v.payWhere)) input.payWhere = v.payWhere as PayWhere;
    else fields.payWhere = 'Choose where clients pay.';
  }
  for (const [key, what] of [['policyText', 'A policy'], ['pausedText', 'This text'], ['calendarTitle', 'A calendar title'], ['calendarText', 'A calendar text']] as const) {
    if (has(key)) input[key] = v[key] === null ? '' : text(key, L[key], 0, `${what} needs at most ${L[key]} characters.`);
  }
  if (has('replyTo')) {
    const blank = v.replyTo === null || (typeof v.replyTo === 'string' && !v.replyTo.trim());
    const email = blank ? null : normalizeEmail(v.replyTo);
    if (email || blank) input.replyTo = email;
    else fields.replyTo = 'Enter an email address like name@example.com, or leave it empty.';
  }
  // The rule and its domains go together: a rule with no domains would let nobody, or everybody, in.
  if (has('emailRule')) {
    const list = v.emailDomains === undefined || v.emailDomains === null ? [] : v.emailDomains;
    const domains = Array.isArray(list) ? list.map(d => (typeof d === 'string' ? normalizeDomain(d) : null)) : [null];
    if (!(EMAIL_RULES as readonly unknown[]).includes(v.emailRule)) fields.emailRule = 'Choose which email addresses may book.';
    else if (v.emailRule === 'ANY') Object.assign(input, {emailRule: 'ANY', emailDomains: []});
    else if (!domains.length) fields.emailDomains = 'Add at least one domain, like example.com.';
    else if (domains.includes(null)) fields.emailDomains = 'Write each domain like example.com.';
    else if (domains.length > L.emailDomains) fields.emailDomains = `Add at most ${L.emailDomains} domains.`;
    else Object.assign(input, {emailRule: v.emailRule, emailDomains: [...new Set(domains)]});
  } else if (has('emailDomains')) fields.emailRule = 'Send the rule with its domains.';
  if (has('bannerFileId')) {
    if (v.bannerFileId === null || v.bannerFileId === '') input.bannerFileId = null;
    else if (typeof v.bannerFileId !== 'string' || !BANNER_ID_RE.test(v.bannerFileId)) fields.bannerFileId = 'Upload the picture again.';
    else input.bannerFileId = v.bannerFileId;
  }
  // The reminder an appointment STARTS with (its first automations, step 2.2). After that its reminders
  // are automations (`/site-api/automations`): an edit can't set them here.
  if (partial && (has('reminderMin') || has('hostReminders'))) {
    fields[has('reminderMin') ? 'reminderMin' : 'hostReminders'] = 'Reminders are changed on the Emails screen.';
  } else {
    if (has('reminderMin')) {
      input.reminderMin = optionalInt('reminderMin', L.reminderMin.min, L.reminderMin.max, `A reminder goes ${L.reminderMin.min} to ${L.reminderMin.max} minutes before.`);
    }
    if (need('hostReminders')) input.hostReminders = bool('hostReminders', false);
  }
  for (const f of LIMIT_FIELDS) if (has(f.key)) input[f.key] = optionalInt(f.key, f.min, f.max, limitMessage(f));
  if (has('startTimes')) {
    if (!(START_TIMES as readonly unknown[]).includes(v.startTimes)) fields.startTimes = 'Choose how the start times are set.';
    else input.startTimes = v.startTimes as StartTimes;
  }
  if (has('extraHours')) {
    const out = parseExtraHours(v.extraHours, fields);
    if (out) input.extraHours = out;
  }
  if (!partial && v.isTemplate === true) input.isTemplate = true;
  if (has('groupId')) {
    if (v.groupId === null || v.groupId === '') input.groupId = null;
    else if (typeof v.groupId !== 'number' || !Number.isSafeInteger(v.groupId) || v.groupId < 1) fields.groupId = 'Choose a team.';
    else input.groupId = v.groupId;
  }
  if (has('scheduleId')) {
    if (v.scheduleId === null || v.scheduleId === '') input.scheduleId = null;
    else if (typeof v.scheduleId !== 'number' || !Number.isSafeInteger(v.scheduleId) || v.scheduleId < 1) fields.scheduleId = 'Choose a schedule.';
    else input.scheduleId = v.scheduleId;
  }
  if (need('assignment')) {
    const assignment = v.assignment ?? 'SINGLE';
    if (!(ASSIGNMENTS as readonly unknown[]).includes(assignment)) fields.assignment = 'Choose one host, round robin or collective.';
    else input.assignment = assignment as Assignment;
  }
  if (need('rrMode')) {
    const mode = v.rrMode ?? 'AVAILABILITY';
    if (!(RR_MODES as readonly unknown[]).includes(mode)) fields.rrMode = 'Choose availability, equal distribution or shares.';
    else input.rrMode = mode as RrMode;
  }
  if (need('hosts')) {
    const out = parsePool(v.hosts, fields);
    if (out) input.hosts = out;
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

  if (has('texts')) {
    const parsed = parseTexts(v.texts, SERVICE_TEXT_RULES);
    if ('error' in parsed) fields[parsed.lang ? `texts.${parsed.field}.${parsed.lang}` : 'texts'] = parsed.error;
    else input.texts = parsed.texts;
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
        if (item.id !== undefined && item.id !== null && !idOf(item.id)) {
          fields.questions = "Send each question's id as it came, or leave it out.";
          break;
        }
        const id = idOf(item.id ?? undefined);
        // A follow-on question names an EARLIER question of this list and one of the answers it can have.
        const rule = item.showIf as {position?: unknown; answer?: unknown} | null | undefined;
        const parent = rule && typeof rule === 'object' && typeof rule.position === 'number' ? out[rule.position] : undefined;
        if (rule && (!parent || typeof rule.answer !== 'string' || !answersOf(parent).includes(rule.answer))) {
          fields.questions = 'A follow-on question needs an earlier question and one of its answers.';
          break;
        }
        const choices = isChoiceKind(String(kind)) ? (options as string[]).map(o => o.trim()) : [];
        // Its texts in other languages; those of a choice that is gone go with it.
        const written = item.texts === undefined ? null : questionTexts(item.texts, choices);
        if (written && 'error' in written) {
          fields.questions = `“${label}”, in ${written.error}`;
          break;
        }
        out.push({
          ...(id ? {id} : {}),
          label,
          kind: kind as QuestionKind,
          required: item.required === true,
          options: choices,
          showIf: rule ? {position: rule.position as number, answer: rule.answer as string} : null,
          ...(written ? {texts: written.texts} : {}),
        });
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
  if (need('lengthPrices')) {
    const list = v.lengthPrices === undefined || v.lengthPrices === null ? [] : v.lengthPrices;
    const d = L.durationMin;
    const ok = (p: unknown): p is LengthPrice => {
      const x = (p ?? {}) as Partial<Record<keyof LengthPrice, unknown>>;
      return typeof x.minutes === 'number' && Number.isInteger(x.minutes) && x.minutes >= d.min && x.minutes <= d.max && typeof x.priceKey === 'string' && PRICE_KEY_RE.test(x.priceKey);
    };
    if (!Array.isArray(list) || list.length > L.durationOptions || !list.every(ok) || new Set(list.map(p => p.minutes)).size !== list.length) {
      fields.lengthPrices = 'Choose one price for each length, or none.';
    } else input.lengthPrices = list.map(({minutes, priceKey}) => ({minutes, priceKey}));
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

/** The list's `type` filter: the one-off meetings, left out of the list otherwise. */
const ONE_OFF = 'ONE_OFF';
/** The list's `status` filter: DRAFT, LIVE, or the ones that are paused. */
const PAUSED = 'PAUSED';

const listQuery = validator('query', value => ({
  before: typeof value.before === 'string' ? value.before : '',
  status: typeof value.status === 'string' && [...APPOINTMENT_STATUSES, PAUSED].includes(value.status) ? value.status : '',
  type: typeof value.type === 'string' && value.type === ONE_OFF ? ONE_OFF : '',
  hostId: typeof value.hostId === 'string' ? value.hostId : '',
  length: isLengthFilter(value.length) ? value.length : null,
  place: isPlaceFilter(value.place) ? value.place : null,
  search: typeof value.search === 'string' ? value.search.trim().slice(0, 80) : '',
}));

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
  texts: true,
  matchQuestionId: true,
  matchText: true,
  status: true,
  visibility: true,
  position: true,
  durationMin: true,
  durationOptions: true,
  slotStepMin: true,
  ...legacySelect,
  locations: locationsSelect,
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
  allowGuests: true,
  allowRepeat: true,
  cancelCutoffMin: true,
  ...pageSelect,
  banner: {select: {fileId: true, url: true}},
  ...limitSelect,
  startTimes: true,
  extraHours: {select: {date: true, startMin: true, endMin: true}, orderBy: [{date: 'asc' as const}, {startMin: 'asc' as const}], take: L.extraHours},
  scheduleId: true,
  groupId: true,
  group: {select: {name: true}},
  schedule: {select: {timezone: true}},
  ...managedSelect,
  assignment: true,
  rrMode: true,
  createdAt: true,
  updatedAt: true,
  pool: {
    select: {userId: true, priority: true, share: true, fixed: true, ...hostPlaceSelect, active: true, rrCount: true, lastAssignedAt: true},
    orderBy: [{priority: 'desc' as const}, {userId: 'asc' as const}],
    take: L.poolHosts,
  },
  weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, orderBy: [{weekday: 'asc' as const}, {startMin: 'asc' as const}], take: L.weeklyHours},
  dateOverrides: {select: {date: true, startMin: true, endMin: true}, orderBy: [{date: 'asc' as const}, {startMin: 'asc' as const}], take: L.dateOverrides},
  questions: {select: questionSelect, orderBy: {position: 'asc' as const}, take: L.questions},
  ...priceSelect,
  combos: comboSelect,
} satisfies Prisma.AppointmentSelect;

const summarySelect = {
  id: true,
  tag: true,
  slug: true,
  title: true,
  status: true,
  visibility: true,
  position: true,
  durationMin: true,
  durationOptions: true,
  ...legacySelect,
  locations: locationsSelect,
  capacity: true,
  hostId: true,
  assignment: true,
  updatedAt: true,
  oneOff: true,
  paused: true,
  pausedUntil: true,
  timezone: true,
  schedule: {select: {timezone: true}},
  waitMin: true,
  membersOnly: true,
  approval: true,
  approveThenPay: true,
  payWhere: true,
  // The payment plans, in the same query (a join).
  ...priceSelect,
} satisfies Prisma.AppointmentSelect;

type SummaryRow = {
  id: number;
  tag: number | null;
  slug: string;
  title: string;
  status: string;
  visibility: string;
  position: number;
  durationMin: number;
  durationOptions: Prisma.JsonValue;
  locationKind: string;
  locationText: string | null;
  meetingUrl: string | null;
  locations: {kind: string; value: string | null}[];
  capacity: number;
  hostId: number | null;
  assignment: string;
  updatedAt: Date;
  oneOff: boolean;
  paused: boolean;
  pausedUntil: Date | null;
  timezone: string;
  schedule: {timezone: string} | null;
  waitMin: number;
  membersOnly: boolean;
  approval: string;
  approveThenPay: boolean;
  payWhere: string;
  prices: {priceKey: string}[];
  lengthPrices: {durationMin: number; priceKey: string}[];
};

const toSummary = (row: SummaryRow, hosts: Map<number, string>): AppointmentSummary => ({
  id: row.id,
  tag: row.tag,
  slug: row.slug,
  title: row.title,
  status: row.status as AppointmentStatus,
  visibility: row.visibility as AppointmentVisibility,
  position: row.position,
  durationMin: row.durationMin,
  durationOptions: durationsOf(row),
  locationKinds: locationsOf(row).map(l => l.kind),
  capacity: row.capacity,
  host: row.hostId && hosts.has(row.hostId) ? {id: row.hostId, name: hosts.get(row.hostId)!} : null,
  assignment: row.assignment as Assignment,
  updatedAt: row.updatedAt.toISOString(),
  oneOff: row.oneOff,
  paused: isPaused(row),
  pausedUntil: pauseDay(isPaused(row) ? row.pausedUntil : null, row.schedule?.timezone ?? row.timezone),
  waitMin: row.waitMin,
  membersOnly: row.membersOnly,
  approval: approvalOf({
    approval: row.approval as ApprovalRule,
    approveThenPay: row.approveThenPay,
    payWhere: row.payWhere as PayWhere,
    priceKeys: row.prices.map(p => p.priceKey),
    lengthPrices: lengthPricesOf(row),
  }),
  priceKeys: row.prices.map(p => p.priceKey),
  lengthPrices: lengthPricesOf(row),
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
    locations: locationsOf(row),
    description: row.description,
    bufferBeforeMin: row.bufferBeforeMin,
    bufferAfterMin: row.bufferAfterMin,
    timezone: row.timezone,
    bookingWindowDays: row.bookingWindowDays,
    minNoticeMin: row.minNoticeMin,
    confirmationRedirectUrl: row.confirmationRedirectUrl,
    notifyCancelled: row.notifyCancelled,
    notifyNoShow: row.notifyNoShow,
    allowGuests: row.allowGuests,
    allowRepeat: row.allowRepeat,
    cancelCutoffMin: row.cancelCutoffMin,
    ...pageOf(row),
    pausedUntil: pauseDay(isPaused(row) ? row.pausedUntil : null, row.schedule?.timezone ?? row.timezone),
    banner: row.banner?.url ? {fileId: row.banner.fileId, url: row.banner.url} : null,
    ...limitFieldsOf(row),
    startTimes: row.startTimes as StartTimes,
    extraHours: row.extraHours.map(e => ({date: dayOf(e.date)!, start: minutesToTime(e.startMin), end: minutesToTime(e.endMin)})),
    scheduleId: row.scheduleId,
    group: row.groupId ? {id: row.groupId, name: row.group?.name ?? ''} : null,
    isTemplate: row.isTemplate,
    managed: copyOf(row),
    rrMode: row.rrMode as RrMode,
    hosts: row.pool.map(
      (p): PoolHost => ({
        userId: p.userId,
        name: hosts.get(p.userId) ?? `User ${p.userId}`,
        priority: p.priority,
        share: p.share,
        place: {link: p.placeLink, phone: p.placePhone, address: p.placeAddress},
        fixed: p.fixed,
        active: p.active,
        rrCount: p.rrCount,
        lastAssignedAt: p.lastAssignedAt?.toISOString() ?? null,
      })
    ),
    ...hoursOut(row),
    questions: row.questions.map(questionOf),
    ...textsOf(row.texts),
    ...(row.matchQuestionId && row.matchText ? {matchText: row.matchText} : {}),
    combos: row.combos.map(x => x.otherId),
    priceKeys: row.prices.map(p => p.priceKey),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Unknown or recurring price keys → a field message; null when every key is a one-time price in the catalogue
 * the owner picked (the built-in payments', or their own provider's in the mode its keys are in now).
 */
async function checkPrices(db: PrismaClient, requestUrl: string, sent: {priceKeys?: string[]; lengthPrices?: LengthPrice[]}): Promise<{fields?: Fields; unavailable?: string} | null> {
  const lengths = (sent.lengthPrices ?? []).map(p => p.priceKey);
  if (!sent.priceKeys?.length && !lengths.length) return null;
  const catalogue = await sellingCatalogue(db, requestUrl, {now: true});
  if (!catalogue.ok) return {unavailable: catalogue.message};
  const byKey = new Map(catalogue.prices.map(p => [p.key, p]));
  const unknown = (keys: readonly string[] = []) => keys.find(k => byKey.get(k)?.interval !== 'one_time');
  const fields: Fields = {};
  for (const [name, bad] of [['priceKeys', unknown(sent.priceKeys)], ['lengthPrices', unknown(lengths)]] as const) {
    if (bad) fields[name] = `"${bad}" is not a one-time price in the catalogue.`;
  }
  return Object.keys(fields).length ? {fields} : null;
}

/** A question as stored: its choices in the `choices` JSON column (never the old `options` array). */
/**
 * The same rows, compared by `key`: in order when `ordered` (questions, prices, locations), else as a set
 * (weekly hours, date overrides: stored sorted, sent in any order). Pure.
 */
export function sameRows<A, B>(stored: readonly A[], sent: readonly B[], key: (row: A | B) => unknown[], ordered = false): boolean {
  if (stored.length !== sent.length) return false;
  const keys = (rows: readonly (A | B)[]) => {
    const list = rows.map(r => JSON.stringify(key(r)));
    return ordered ? list : list.sort();
  };
  const a = keys(stored);
  const b = keys(sent);
  return a.every((k, i) => k === b[i]);
}

type SentQuestion = NonNullable<AppointmentInput['questions']>[number];
const questionRow = ({id: _id, options, showIf, texts, ...q}: SentQuestion, position: number) => ({
  ...q,
  ...(texts ? {texts: mergeTexts({}, texts)} : {}),
  choices: options,
  position,
  showIfPosition: showIf?.position ?? null,
  showIfAnswer: showIf?.answer ?? null,
});

/** A question as stored, read under the appointment's row lock. */
interface StoredQuestion {
  id: number;
  label: string;
  kind: string;
  required: boolean;
  choices: Prisma.JsonValue;
  position: number;
  showIfPosition: number | null;
  showIfAnswer: string | null;
  texts: Prisma.JsonValue;
}

/**
 * Which stored question each sent one is, so it keeps its id (answers, and a booking page already open,
 * refer to questions by id): by `id` when the client sends ids; else the same label first (a question
 * moved), then the same place (a question edited). null = a new question. Each stored question is used
 * once; those left over are removed. Pure.
 */
export function matchQuestions(stored: readonly StoredQuestion[], sent: readonly SentQuestion[]): Array<number | null> {
  const free = new Map(stored.map(q => [q.id, q]));
  const take = (q: StoredQuestion | undefined) => (q && free.delete(q.id) ? q.id : null);
  if (sent.some(q => q.id !== undefined)) return sent.map(q => (q.id !== undefined ? take(free.get(q.id)) : null));
  const byLabel = sent.map(q => take([...free.values()].find(s => s.label === q.label)));
  return byLabel.map((id, i) => id ?? take(free.get(stored[i]?.id ?? 0)));
}

/**
 * The questions' nested write: only the questions that changed. A matched question is updated in place
 * (its id kept) when anything about it changed, a new one inserted, a dropped one deleted. undefined =
 * nothing to write.
 */
function questionWrites(stored: readonly StoredQuestion[], sent: readonly SentQuestion[]): Prisma.InviteeQuestionUpdateManyWithoutAppointmentNestedInput | undefined {
  const ids = matchQuestions(stored, sent);
  const byId = new Map(stored.map(q => [q.id, q]));
  const same = (q: SentQuestion, position: number, old: StoredQuestion) =>
    JSON.stringify([old.label, old.kind, old.required, choicesOf(old.choices), old.position, old.showIfPosition, old.showIfAnswer]) ===
    JSON.stringify([q.label, q.kind, q.required, q.options, position, q.showIf?.position ?? null, q.showIf?.answer ?? null]) &&
    (q.texts === undefined || sameTexts(old.texts, q.texts));
  const update = sent.flatMap((q, i) => {
    const old = byId.get(ids[i] ?? 0);
    return old && !same(q, i, old) ? [{where: {id: old.id}, data: questionRow(q, i)}] : [];
  });
  const create = sent.flatMap((q, i) => (ids[i] ? [] : [questionRow(q, i)]));
  const removed = stored.filter(q => !ids.includes(q.id)).map(q => q.id);
  if (!update.length && !create.length && !removed.length) return undefined;
  return {...(removed.length ? {deleteMany: {id: {in: removed}}} : {}), ...(update.length ? {update} : {}), ...(create.length ? {create} : {})};
}

/** A question's stored choices, as strings (anything else in the JSON is dropped). */
const choicesOf = (json: Prisma.JsonValue): string[] => (Array.isArray(json) ? json.filter((c): c is string => typeof c === 'string') : []);

type ExtraRow = {date: Date; startMin: number; endMin: number};

const lengthPriceRows = (list: readonly LengthPrice[]) => list.map(p => ({durationMin: p.minutes, priceKey: p.priceKey}));

/** Prices sent for lengths the service doesn't offer: said, never dropped quietly. */
const lengthPriceProblem = (sent: readonly LengthPrice[] | undefined, lengths: readonly number[]): Fields | null =>
  sent && keepOffered(sent, lengths).length !== sent.length ? {lengthPrices: 'A price for a length needs that length among several.'} : null;

export const childData = (input: AppointmentInput) => ({
  ...(input.hosts?.length && input.assignment && input.assignment !== 'SINGLE' ? {pool: {create: input.hosts.map(h => ({...h, fixed: input.assignment === 'FIXED_ROTATING' && h.fixed}))}} : {}),
  ...(input.weeklyHours ? {weeklyHours: {create: input.weeklyHours}} : {}),
  ...(input.dateOverrides ? {dateOverrides: {create: overrideData(input.dateOverrides)}} : {}),
  ...(input.extraHours?.length && input.assignment && input.assignment !== 'SINGLE' ? {extraHours: {create: overrideData(input.extraHours) as ExtraRow[]}} : {}),
  ...(input.questions ? {questions: {create: input.questions.map(questionRow)}} : {}),
  ...(input.priceKeys ? {prices: {create: input.priceKeys.map((priceKey, position) => ({priceKey, position}))}} : {}),
  ...(input.lengthPrices ? {lengthPrices: {create: lengthPriceRows(input.lengthPrices)}} : {}),
  ...(input.locations ? {locations: {create: locationRows(input.locations)}} : {}),
  ...(input.combos?.length ? {combos: {create: comboRows(input.combos)}} : {}),
});

/**
 * A new appointment's first automations: its reminder (`reminderMin` before the start) to the guest,
 * and to the host too with `hostReminders`, in the old reminder's words (`DEFAULT_TEXTS`).
 */
export function startingReminders(input: Pick<AppointmentInput, 'reminderMin' | 'hostReminders'>) {
  if (!input.reminderMin) return [];
  const rule = (recipient: 'guest' | 'host', position: number) => ({
    trigger: 'before_start',
    offsetMin: input.reminderMin!,
    recipient,
    subject: DEFAULT_TEXTS[recipient].subject,
    body: DEFAULT_TEXTS[recipient].body,
    position,
  });
  return input.hostReminders ? [rule('guest', 0), rule('host', 1)] : [rule('guest', 0)];
}

/** The scalar columns of an input (children go through `childData`; the reminder is automations; the day a pause ends through `pauseEnd`; durations through `durationPlan`; the banner through `bannerFor`). */
export function scalarData(input: AppointmentInput) {
  const {
    seen: _seen,
    weeklyHours: _w,
    dateOverrides: _d,
    extraHours: _e,
    questions: _q,
    priceKeys: _p,
    lengthPrices: _lp,
    members: _m,
    hosts: _h,
    combos: _c,
    reminderMin: _r,
    hostReminders: _hr,
    locations: _l,
    legacyLocation: _ll,
    durationOptions: _do,
    durationMin: _dm,
    texts: _t,
    remakeSlug: _rs,
    pausedUntil: _pu,
    bookingDates,
    bannerFileId: _b,
    ...scalars
  } = input;
  const day = (date: string | undefined) => (date ? new Date(`${date}T00:00:00Z`) : null);
  return {...scalars, ...(bookingDates === undefined ? {} : {bookingFrom: day(bookingDates?.from), bookingUntil: day(bookingDates?.until)})};
}

/** The moment a pause ends: the start of the day sent, in the zone of the hours the service will have. Read only when a day is sent. */
async function pauseEnd(db: PrismaClient, input: AppointmentInput, scheduleId: number | null, own: string): Promise<{until?: Date | null} | {error: string}> {
  if (!input.pausedUntil || input.paused === false) return {until: input.pausedUntil === undefined ? undefined : null};
  const schedule = scheduleId ? await db.availabilitySchedule.findUnique({where: {id: scheduleId}, select: {timezone: true}}) : null;
  const until = zonedToUtc(input.pausedUntil, 0, schedule?.timezone ?? own);
  if (until.getTime() <= Date.now()) return {error: 'Choose a day after today, or leave it empty.'};
  if (until.getTime() > Date.now() + 731 * DAY_SECONDS * 1000) return {error: 'Choose a day in the next two years.'};
  return {until};
}

/** Locations as stored (`position` = their order). */
const locationRows = (list: readonly StoredLocation[]) => list.map((l, position) => ({position, kind: l.kind, value: LOCATION_HAS_VALUE.has(l.kind) ? l.value : null, pinLat: l.pin?.lat ?? null, pinLng: l.pin?.lng ?? null}));

/**
 * Another appointment has this address: a duplicate on `appointments_slug_key` itself, told apart by the
 * index's name, never any other unique clash (a child row's key is a bug, not a taken address).
 */
export function isSlugTaken(error: unknown): boolean {
  const e = error as {code?: unknown; meta?: {target?: unknown; driverAdapterError?: {cause?: {constraint?: {index?: unknown; fields?: unknown}}}}; message?: unknown} | null;
  if (e?.code !== 'P2002') return false;
  const constraint = e.meta?.driverAdapterError?.cause?.constraint;
  if (constraint?.index !== undefined) return constraint.index === 'appointments_slug_key';
  if (Array.isArray(constraint?.fields)) return constraint.fields.length === 1 && constraint.fields[0] === 'slug';
  if (e.meta?.target !== undefined) return /^(appointments_slug_key|slug)$/.test(String(e.meta.target));
  return typeof e.message === 'string' && /appointments_slug_key/.test(e.message);
}

/** The address a service gets from its title: the plain one when it is free, else the one like it that it has, or a new one. */
async function slugOfTitle(tx: Prisma.TransactionClient, title: string, now: {id: number; slug: string}): Promise<string> {
  const made = slugify(title);
  const base = RESERVED_SLUGS.has(made) ? `${made}-1` : made;
  const other = await tx.appointment.findUnique({where: {slug: base}, select: {id: true}});
  if (!other || other.id === now.id) return base;
  return now.slug.startsWith(`${base}-`) && /^[0-9a-f]{6}$/.test(now.slug.slice(base.length + 1)) ? now.slug : `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

/** Postgres refused an overlap (`23P01`, the `booking_hosts_no_overlap` exclusion constraint), however the driver reports it. */
export function isOverlapError(error: unknown): boolean {
  const e = error as {code?: unknown; meta?: {code?: unknown; driverAdapterError?: {cause?: {originalCode?: unknown}}}; message?: unknown} | null;
  return (
    e?.meta?.code === '23P01' ||
    e?.meta?.driverAdapterError?.cause?.originalCode === '23P01' ||
    (typeof e?.message === 'string' && /23P01|booking_hosts_no_overlap|exclusion constraint/i.test(e.message))
  );
}

export const NOT_HOSTS_SCHEDULE = "Choose one of the host's schedules, or this appointment's own hours.";

/** True when `scheduleId` is null (its own hours) or a schedule `hostId` owns. One indexed read. */
export async function scheduleOf(db: PrismaClient, hostId: number | null, scheduleId: number | null | undefined): Promise<boolean> {
  if (!scheduleId) return true;
  if (!hostId) return false;
  return Boolean(await db.availabilitySchedule.findFirst({where: {id: scheduleId, ownerId: hostId}, select: {id: true}}));
}

/**
 * A pool's people: anyone but me needs `site:appointment:manage` (all), as a host does, or to be in a team I am an admin
 * of (`reach.ts`; who is in the pool already, `kept`, stays); each must be able to host. `forbidden`, a field message,
 * or null. One indexed read (none for a pool of me only).
 */
async function poolPeople(db: PrismaClient, hosts: readonly {userId: number}[], reach: Reach, kept: readonly {userId: number}[] = []): Promise<'forbidden' | string | null> {
  const others = hosts.map(h => h.userId).filter(id => id !== reach.me);
  if (!others.length) return null;
  if (!others.every(id => reachesHost(reach, id) || (reach.groups.length > 0 && kept.some(k => k.userId === id)))) return 'forbidden';
  const found = await bookableHosts(db, others);
  return found.length === others.length ? null : `Choose people who can host. ${CANT_HOST}`;
}

/**
 * May the viewer put a service of team `from` in team `to`? With `site:appointment:manage`, any team; an admin of a team,
 * out of and into their own only. A field message, `forbidden`, or null.
 */
async function groupChange(db: PrismaClient, reach: Reach, from: number | null, to: number | null | undefined): Promise<'forbidden' | string | null> {
  if (to === undefined || to === from) return null;
  if (!reach.all && [from, to].some(id => id !== null && !reach.groups.includes(id))) return 'forbidden';
  return to === null || (await db.hostGroup.findUnique({where: {id: to}, select: {id: true}})) ? null : 'That team is gone. Choose another.';
}

const poolIds = (row: {hostId: number | null; pool: {userId: number}[]}) => [row.hostId, ...row.pool.map(p => p.userId)];

/** What an edit compares with: read again under the appointment's row lock (and, before it, for the checks). */
const editSelect = {
  ...adminSelect,
  pool: {select: {userId: true, priority: true, share: true, fixed: true, ...hostPlaceSelect, active: true}, take: L.poolHosts},
  questions: {
    select: {...questionSelect, position: true},
    orderBy: [{position: 'asc' as const}, {id: 'asc' as const}],
    take: L.questions,
  },
  bannerFileId: true,
} satisfies Prisma.AppointmentSelect;

/** What an edit changed, in the Activity screen's words, and the columns and lists each stands for; the rest: "other settings". */
const EDIT_PARTS: Record<string, readonly string[]> = {
  name: ['title', 'slug'],
  texts: ['description', 'texts', 'policyText', 'pausedText', 'calendarTitle', 'calendarText'],
  price: ['prices', 'lengthPrices', 'payWhere', 'memberPlans', 'membersOnly', 'memberFree', 'memberVisits'],
  length: ['durationMin', 'durationOptions'],
  hours: ['weeklyHours', 'dateOverrides', 'extraHours', 'scheduleId', 'timezone', 'startTimes', 'slotStepMin', 'bookingFrom', 'bookingUntil', 'bookingWindowDays', 'windowWeekdays', 'minNoticeMin', 'bufferBeforeMin', 'bufferAfterMin'],
  limits: ['capacity', 'maxUpcoming', ...Object.keys(limitSelect)],
  place: ['locations', 'hideAddress'],
  recording: ['recordMeeting', 'recordingFor'],
  questions: ['questions', 'matchQuestionId', 'matchText'],
  approval: ['approval', 'approvalNoticeMin', 'approveThenPay', 'payWithinHours'],
  'status or who sees it': ['status', 'visibility'],
  host: ['hostId'],
  team: ['groupId'],
  picture: ['bannerFileId'],
};
/** Said on lines of their own (hosts, a pause), or not a setting. */
const NOT_PARTS = new Set(['id', 'updatedAt', 'createdAt', 'paused', 'pausedUntil', 'pool', 'assignment', 'rrMode', 'banner', 'group', 'schedule', 'isTemplate', 'templateId', 'template', 'locationKind', 'locationText', 'meetingUrl']);
function editedParts(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const said = (value: unknown) => JSON.stringify(value, (key, v: unknown) => (key === 'position' ? undefined : v));
  const changed = Object.keys(before).filter(key => !NOT_PARTS.has(key) && said(before[key]) !== said(after[key]));
  const parts = Object.keys(EDIT_PARTS).filter(part => changed.some(key => EDIT_PARTS[part]!.includes(key)));
  return changed.some(key => !Object.values(EDIT_PARTS).some(keys => keys.includes(key))) ? [...parts, 'other settings'] : parts;
}

/** A host of a pool as stored. */
type PoolRow = NonNullable<AppointmentInput['hosts']>[number];
const poolRow = ({userId: _u, ...row}: PoolRow) => row;

/** The assignment, mode and pool an edit leaves: a one-host appointment keeps no pool; a sent pool replaces it. */
function poolPlan(input: AppointmentInput, stored: {assignment: string; rrMode: string; pool: PoolRow[]}) {
  const assignment = input.assignment ?? (stored.assignment as Assignment);
  return {assignment, rrMode: input.rrMode ?? (stored.rrMode as RrMode), pool: assignment === 'SINGLE' ? [] : (input.hosts ?? stored.pool).map(h => ({...h, fixed: assignment === 'FIXED_ROTATING' && h.fixed}))};
}

/** Weekdays reach further than calendar days: fewer of them fit in the year anything is bookable. */
const tooManyWeekdays = (a: {windowWeekdays?: boolean; bookingWindowDays?: number}) => Boolean(a.windowWeekdays) && (a.bookingWindowDays ?? 0) > L.windowWeekdays;
const TOO_MANY_WEEKDAYS = `People can book 1 to ${L.windowWeekdays} weekdays ahead.`;

/** Why an edit's transaction was given up (rolled back): the appointment is gone, or the new host is busy. */
class EditRefused extends Error {
  constructor(readonly reason: 'gone' | 'changed' | 'host_busy' | 'managed' | 'texts' | 'weekdays') {
    super(reason);
  }
}

/**
 * A one-host appointment's new host takes over its bookings still to come, inside the edit's transaction.
 * The old and new calendars' advisory locks first, ascending, as every booking takes them, so nothing is
 * booked on either meanwhile. Then ONE statement moves them only when none falls on time the new host has
 * taken (their bookings and holds, time off, outside calendars; buffers included), gives each a new
 * version and queues its effects (its platform meeting is made again for the new host; the client and both
 * hosts are told who has it now). False, and nothing moved, on a clash.
 */
async function takeOverBookings(tx: Prisma.TransactionClient, appointmentId: number, from: number, to: number): Promise<boolean> {
  await tx.$executeRaw(lockCalendars([from, to]));
  const [row] = await tx.$queryRaw<{clashes: number}[]>`
    WITH up AS (
      SELECT b."id", tstzrange(COALESCE(h."blocked_from", b."starts_at"), COALESCE(h."blocked_to", b."ends_at")) AS "span",
        -- A request that offers several times keeps none of them.
        (b."status" <> 'PENDING_APPROVAL' OR COALESCE(h."active", true)) AS "kept"
      FROM "bookings" b
      LEFT JOIN "booking_hosts" h ON h."booking_id" = b."id" AND h."host_id" = ${from}
      WHERE b."appointment_id" = ${appointmentId} AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')
        AND b."starts_at" > now() - interval '1 day' AND b."ends_at" > now()
        -- One already handed to somebody else stays with them.
        AND (b."host_id" IS NULL OR b."host_id" = ${from})
    ),
    clash AS (
      SELECT count(*)::int AS "n" FROM up
      WHERE up."kept" AND (EXISTS (
          SELECT 1 FROM "booking_hosts" x
          WHERE x."host_id" = ${to} AND x."active" AND tstzrange(x."blocked_from", x."blocked_to") && up."span")
        OR EXISTS (
          SELECT 1 FROM "busy_blocks" y
          WHERE y."host_id" = ${to} AND tstzrange(y."starts_at", y."ends_at") && up."span" AND ${blocksService(appointmentId, Prisma.sql`y`)}))
    ),
    moved AS (
      -- Who had it, until everyone was told (booking-notices.ts).
      UPDATE "bookings" b SET "host_id" = ${to}, "handed_from_host_id" = COALESCE(b."handed_from_host_id", NULLIF(${from}::int, 0)),
        "version" = b."version" + 1, "updated_at" = now()
      FROM up WHERE b."id" = up."id" AND (SELECT "n" FROM clash) = 0
      RETURNING b."id", b."version", b."status"
    ),
    h AS (
      UPDATE "booking_hosts" SET "host_id" = ${to}
      WHERE "booking_id" IN (SELECT "id" FROM moved) AND "host_id" = ${from}
      RETURNING "booking_id"
    ),
    fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM moved WHERE "status" IN ('CONFIRMED', 'PENDING_APPROVAL'))`)})
    SELECT (SELECT "n" FROM clash) AS "clashes", (SELECT count(*) FROM h)::int AS "intervals"`;
  return row?.clashes === 0;
}

/** The kinds whose value is the host's own: an address, a number, a link. */
const PLACE_KINDS = ['IN_PERSON', 'PHONE_HOST', 'LINK'] as const;

/**
 * What an edit of the locations left behind: for each kind whose old address, number or link is gone and that has ONE
 * now, the old values and the new one. (With two addresses nobody can say which one a booking should get.) Pure.
 */
export function movedPlaces(before: readonly {kind: string; value: string | null}[], after: readonly {kind: string; value: string | null}[]): PlaceChange[] {
  return PLACE_KINDS.flatMap(kind => {
    const now = after.flatMap(l => (l.kind === kind && l.value ? [l.value] : []));
    const from = before.flatMap(l => (l.kind === kind && l.value && !now.includes(l.value) ? [l.value] : []));
    return from.length && now.length === 1 ? [{kind, from, to: now[0]!}] : [];
  });
}

/** This service's bookings still to come that meet at one of `from`. */
const stillAt = (appointmentId: number, change: Pick<PlaceChange, 'kind' | 'from'>) => ({
  appointmentId,
  // One still at the checkout too: its confirmation must give the new place.
  status: {in: ['CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL']},
  endsAt: {gt: new Date()},
  locationKind: change.kind,
  locationValue: {in: change.from},
});

/** `{kind, from}`: which bookings to bring to the service's address, number or link of that kind. */
const placesBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const kind = PLACE_KINDS.find(k => k === v.kind);
  const from = Array.isArray(v.from) ? v.from.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= L.url).slice(0, L.locations) : [];
  if (!kind || !from.length) return c.json(invalid({from: 'Choose what to change.'}), 422);
  return {kind, from};
});

/** Bookings brought to a new place in one go. */
const PLACES_MAX = 2000;

/* ------------------------------ host limits ------------------------------ */

const limitsBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const out: {hostId?: number} & LimitFields = limitFieldsOf(null);
  if (v.hostId !== undefined && v.hostId !== null) {
    if (typeof v.hostId !== 'number' || !Number.isSafeInteger(v.hostId) || v.hostId < 1) fields.hostId = 'Choose a host.';
    else out.hostId = v.hostId;
  }
  for (const f of LIMIT_FIELDS) {
    const n = v[f.key];
    if (n === undefined || n === null || n === '') continue;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < f.min || n > f.max) fields[f.key] = limitMessage(f);
    else out[f.key] = n;
  }
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return out;
});

export const hostQuery = validator('query', (value, c) => {
  if (value.hostId === undefined || value.hostId === '') return {hostId: undefined};
  const hostId = idOf(value.hostId);
  return hostId ? {hostId} : c.json(problem('not_found', 'No such host.'), 404);
});

/**
 * The host a limits request is about: mine by default; another user only for holders of
 * `site:appointment:manage` (all; on the GET, `reading`, `site:setup:read` too) and for an admin of their team, and only
 * an active user. Anything else is a 404 (no oracle).
 */
export async function limitsHost(c: Context, db: PrismaClient, asked: number | undefined, reading = false): Promise<number | null> {
  const me = (c.var as {viewer: Viewer}).viewer.id!;
  if (asked === undefined || asked === me) return me;
  const reach = reading ? await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE) : await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
  if (!reachesHost(reach, asked)) return null;
  const user = await db.user.findFirst({where: {id: asked, status: 'active'}, select: {id: true}});
  return user?.id ?? null;
}

const hostLimitsOf = (hostId: number, row: LimitFields | null): HostLimits => ({hostId, ...limitFieldsOf(row)});

/** Why a service can't be deleted, one at a time or many at once (`bulk-services.ts`): what it is, or its bookings (their history stays). */
export const HAS_BOOKINGS = problem('has_bookings', 'This appointment has bookings, so it cannot be deleted. Set it to Draft to hide it.');
export const undeletable = (row: {isTemplate: boolean; templateId: number | null}) =>
  row.isTemplate
    ? problem('template', 'Delete a template in Templates: its copies are looked after there.')
    : row.templateId
      ? problem('managed', 'Your admin gave this service to its host. Set it to Draft to hide it, or take the host off the template.')
      : null;

export const appointmentRoutes = new Hono()
  // ---- staff (registered before `/:slug` so `manage` is never a slug) ----
  .get('/prices', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    // The catalogue the owner picked (built-in, or their own provider's); recurring prices left out: a booking is paid once.
    const catalogue = await sellingCatalogue(c.var.db, c.req.url, {now: true});
    if (!catalogue.ok) return c.json(problem('payments_unavailable', catalogue.message), 503);
    const prices: PriceOption[] = catalogue.prices;
    return c.json({prices, ready: catalogue.ready, mode: catalogue.mode, provider: catalogue.provider});
  })

  .get('/host-limits', hostQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const hostId = await limitsHost(c, c.var.db, c.req.valid('query').hostId, true);
    if (!hostId) return c.json(problem('not_found', 'No such host.'), 404);
    const row = await c.var.db.hostProfile.findUnique({where: {userId: hostId}, select: limitSelect});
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
        select: limitSelect,
      }),
      // Every cached appointment of this host, or with this host in its pool, carries its limits (bounded).
      db.appointment.findMany({where: {OR: [{hostId}, {pool: {some: {userId: hostId}}}]}, select: {slug: true}, orderBy: {id: 'desc'}, take: 500}),
    ]);
    await Promise.all(slugs.map(a => cache.del(cacheKey(a.slug))));
    await audit(db, {actorUserId: c.var.viewer.id, action: 'host_limits_changed', target: ['user', hostId], meta: limits});
    return c.json({limits: hostLimitsOf(hostId, row)});
  })

  .get('/manage', listQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {before, status, type, hostId, length, place, search} = c.req.valid('query');
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    const host = idOf(hostId);
    // Somebody they don't look after is a 404, as for a host's limits (no oracle).
    if (hostId && (!host || !reachesHost(reach, host))) return c.json(problem('not_found', 'No such host.'), 404);
    const cursor = idOf(before);
    const rows = await c.var.db.appointment.findMany({
      select: summarySelect,
      where: {
        // Each may be an OR of its own: all of them must hold.
        AND: [servicesOfWho(reach), ...(host ? [ofHost(host)] : []), ...(length ? [ofLength(length)] : []), ...(place ? [ofPlace(place)] : []), ...(status === PAUSED ? [pausedNow()] : [])],
        // Templates have their own list (`routes/managed.ts`).
        isTemplate: false,
        ...(cursor ? {id: {lt: cursor}} : {}),
        ...(status && status !== PAUSED ? {status} : {}),
        // A meeting poll's own service is seen in the poll.
        ...(type === ONE_OFF ? {oneOff: true, poll: {is: null}} : {oneOff: false}),
        ...(type && type !== ONE_OFF ? {type} : {}),
        ...(search ? {title: {contains: search, mode: 'insensitive' as const}} : {}),
      },
      orderBy: {id: 'desc'},
      take: PAGE_SIZE + 1,
    });
    const page = rows.slice(0, PAGE_SIZE);
    const live = page.filter(r => r.status === 'LIVE').map(r => r.id);
    const [hosts, hostless] = await Promise.all([
      hostNames(c.var.db, page.map(r => r.hostId)),
      live.length ? c.var.db.$queryRaw<{id: number}[]>`SELECT a."id" FROM "appointments" a WHERE a."id" = ANY(${live}::int[]) AND NOT ${HAS_HOST}` : [],
    ]);
    const noHost = new Set(hostless.map(r => r.id));
    const answer: AppointmentsPage = {
      items: page.map(r => ({...toSummary(r, hosts), noHost: noHost.has(r.id)})),
      nextBefore: rows.length > PAGE_SIZE ? page.at(-1)!.id : null,
    };
    return c.json(answer);
  })

  // Whom the list can be filtered by: who has a service in it, somebody who left too. Names, as the list's own rows have them.
  .get('/manage/hosts', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    const items = await c.var.db.$queryRaw<ServiceHost[]>`
      SELECT u."id", u."name", u."status" = 'active' AS "active" FROM "users" u
      WHERE u."id" IN (
        SELECT a."host_id" FROM "appointments" a WHERE a."host_id" IS NOT NULL AND NOT a."is_template" AND ${serviceSql(reach)}
        UNION SELECT h."user_id" FROM "appointment_hosts" h JOIN "appointments" a ON a."id" = h."appointment_id" WHERE NOT a."is_template" AND ${serviceSql(reach)}
      ) AND ${reach.all ? Prisma.sql`true` : Prisma.sql`u."id" = ANY(${peopleOf(reach)}::int[])`}
      ORDER BY lower(u."name"), u."id" LIMIT 500`;
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  // How many live services of theirs clients can't book now: paused, or with nobody who can host. The overview's lines, each counted to 100.
  .get('/manage/paused', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    const [services, [none]] = await Promise.all([
      c.var.db.appointment.count({where: {AND: [servicesOfWho(reach), pausedNow()], status: 'LIVE', isTemplate: false, oneOff: false}, take: 100}),
      c.var.db.$queryRaw<{n: number}[]>`
        SELECT count(*)::int AS n FROM (
          SELECT 1 FROM "appointments" a WHERE a."status" = 'LIVE' AND NOT a."is_template" AND NOT a."one_off" AND ${serviceSql(reach)} AND NOT ${HAS_HOST} LIMIT 100) x`,
    ]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({services, noHost: none?.n ?? 0});
  })

  .get('/manage/:id', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    const row = id
      ? await c.var.db.appointment.findFirst({where: {id, ...servicesOfWho(reach)}, select: adminSelect})
      : null;
    if (!row) return c.json(problem('not_found', 'No such appointment.'), 404);
    const hosts = await hostNames(c.var.db, poolIds(row));
    return c.json({appointment: toAdmin(row, hosts)});
  })

  .post('/manage', appointmentBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    // Hosts with `_own` only create appointments they (or their team) host; staff may name any active user.
    // A template has no host: whoever manages every service makes one, or a team's admin one of their team's.
    if (input.isTemplate) {
      const fields = managedProblems({isTemplate: true, templateId: null, template: null}, {...input, status: undefined}, {hostId: null, groupId: input.groupId ?? null});
      if (Object.keys(fields).length) return c.json(invalid(fields), 422);
      if (!reach.all && !(input.groupId && reach.groups.includes(input.groupId))) return forbidden(c);
      if ((await db.managedTemplate.count()) >= MANAGED_LIMITS.templates) return c.json(problem('too_many_templates', `A site has at most ${MANAGED_LIMITS.templates} templates. Delete one first.`), 409);
      input.status = 'DRAFT';
    }
    const hostId = input.isTemplate ? null : (input.hostId ?? me);
    if (hostId !== null && !reachesHost(reach, hostId)) return forbidden(c);
    const pooling = poolProblems(input.assignment!, input.capacity!, input.hosts ?? [], input.hosts !== undefined);
    if (Object.keys(pooling).length) return c.json(invalid(pooling), 422);
    const small = roomProblem(input.roomPeople, input.capacity!, roomHosts(input.assignment!, input.hosts ?? []));
    if (small) return c.json(invalid(small), 422);
    const durations = durationPlan(input, {durationMin: input.durationMin!, options: []}, input.capacity!);
    if ('fields' in durations) return c.json(invalid(durations.fields), 422);
    const wrongLengths = lengthPriceProblem(input.lengthPrices, durationsOf(durations));
    if (wrongLengths) return c.json(invalid(wrongLengths), 422);
    const wordy = tooManyTexts(input.texts, input.questions ?? []);
    if (wordy) return c.json(invalid(wordy), 422);
    const [combos, host, prices, scheduleOk, people, banner, group, members] = await Promise.all([
      comboProblem(db, input.combos, hostId, 0),
      hostId === null || hostId === me ? Promise.resolve({id: me}) : bookableHosts(db, [hostId]).then(found => found[0]),
      checkPrices(db, c.req.url, input),
      scheduleOf(db, hostId, input.scheduleId),
      input.assignment !== 'SINGLE' ? poolPeople(db, input.hosts ?? [], reach) : null,
      bannerFor(db, input.bannerFileId, me, null),
      groupChange(db, reach, null, input.groupId),
      memberColumns(db, c.req.url, input.members, []),
    ]);
    if (group === 'forbidden') return forbidden(c);
    if (group) return c.json(invalid({groupId: group}), 422);
    if (!banner) return c.json(invalid({bannerFileId: BANNER_GONE}), 422);
    if (combos) return c.json(invalid({combos}), 422);
    if (people === 'forbidden') return forbidden(c);
    if (people) return c.json(invalid({hosts: people}), 422);
    if (!host) return c.json(invalid({hostId: `Choose somebody who can host. ${CANT_HOST}`}), 422);
    if (!scheduleOk) return c.json(invalid({scheduleId: NOT_HOSTS_SCHEDULE}), 422);
    if (prices?.unavailable) return c.json(problem('payments_unavailable', prices.unavailable), 503);
    if (prices?.fields) return c.json(invalid(prices.fields), 422);
    if ('unavailable' in members) return c.json(invalid({members: members.unavailable}), 422);
    if ('field' in members) return c.json(invalid({members: members.field}), 422);

    const pause = await pauseEnd(db, input, input.scheduleId ?? null, input.timezone ?? 'UTC');
    if ('error' in pause) return c.json(invalid({pausedUntil: pause.error}), 422);

    const base = input.slug ?? slugify(input.title!);
    const startSlug = RESERVED_SLUGS.has(base) ? `${base}-1` : base;
    const reminders = startingReminders(input);
    const data = {
      ...scalarData(input),
      ...pauseColumns(null, {paused: input.paused, until: pause.until}),
      ...members.data,
      ...banner,
      title: input.title!,
      ...(input.texts ? {texts: mergeTexts({}, input.texts)} : {}),
      durationMin: durations.durationMin,
      durationOptions: durations.durationOptions,
      hostId,
      createdBy: me,
      ...childData(input),
      ...(reminders.length ? {automations: {create: reminders}} : {}),
      ...(input.isTemplate ? {managed: {create: {locks: [...DEFAULT_LOCKS]}}} : {}),
    } satisfies Omit<Prisma.AppointmentUncheckedCreateInput, 'slug'>;
    let row;
    try {
      row = await db.appointment.create({data: {...data, slug: startSlug}, select: adminSelect});
    } catch (error) {
      if (!isSlugTaken(error)) throw error;
      // A chosen slug that is taken is the person's to change; a generated one gets a suffix.
      if (input.slug) return c.json(invalid({slug: 'That address is taken. Choose another.'}), 409);
      row = await db.appointment.create({data: {...data, slug: `${base.slice(0, 80)}-${crypto.randomUUID().slice(0, 6)}`}, select: adminSelect});
    }
    await cache.del(SITEMAP_KEY);
    await audit(db, {actorUserId: me, action: 'appointment_created', target: ['appointment', row.id], meta: {assignment: row.assignment}});
    const hosts = await hostNames(db, poolIds(row));
    return c.json({appointment: toAdmin(row, hosts)}, 201);
  })

  .patch('/manage/:id', appointmentBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const owned = {id: id ?? 0, ...servicesOfWho(reach)};
    const found = id
      ? await db.appointment.findFirst({
          where: owned,
          select: {
            id: true,
            slug: true,
            hostId: true,
            groupId: true,
            durationMin: true,
            durationOptions: true,
            ...legacySelect,
            locations: locationsSelect,
            scheduleId: true,
            timezone: true,
            assignment: true,
            rrMode: true,
            capacity: true,
            roomPeople: true,
            pool: editSelect.pool,
            prices: adminSelect.prices,
            lengthPrices: adminSelect.lengthPrices,
            bannerFileId: true,
            memberPlans: true,
            oneOff: true,
            ...managedSelect,
          },
        })
      : null;
    if (!found) return c.json(problem('not_found', 'No such appointment.'), 404);
    const managed = managedProblems(found, {...input}, found);
    if (Object.keys(managed).length) return c.json(invalid(managed), 422);
    if (found.oneOff && input.visibility === 'PUBLIC') return c.json(invalid({visibility: 'A one-off meeting is only booked through its own link, so it can’t be public.'}), 422);
    if (input.hostId !== undefined && input.hostId !== found.hostId && !reachesHost(reach, input.hostId)) return forbidden(c);
    // Locations: the list sent replaces them all; the old fields (one location) are merged with the
    // appointment's first location and replace them with that one.
    let locations = input.locations;
    if (!locations && input.legacyLocation) {
      const current = locationsOf(found)[0]!;
      const l = input.legacyLocation;
      const kind = l.locationKind ?? (current.kind === 'IN_PERSON' ? 'IN_PERSON' : 'ONLINE');
      const text = l.locationText !== undefined ? l.locationText : current.kind === 'IN_PERSON' ? current.value : null;
      const link = l.meetingUrl !== undefined ? l.meetingUrl : current.kind === 'LINK' ? current.value : null;
      if (kind === 'IN_PERSON' && !text) return c.json(invalid({locationText: 'Add the address for an in-person appointment.'}), 422);
      locations = [withPin(legacyLocation({locationKind: kind, locationText: text, meetingUrl: link}), locationsOf(found))];
    }
    const storedOptions = Array.isArray(found.durationOptions) && found.durationOptions.length ? durationsOf(found) : [];
    const durations = durationPlan(input, {durationMin: found.durationMin, options: storedOptions}, input.capacity ?? found.capacity);
    if ('fields' in durations) return c.json(invalid(durations.fields), 422);
    const lengths = durationsOf(durations);
    const wrongLengths = lengthPriceProblem(input.lengthPrices, lengths);
    if (wrongLengths) return c.json(invalid(wrongLengths), 422);

    const planned = poolPlan(input, found);
    const pooling = poolProblems(planned.assignment, input.capacity ?? found.capacity, planned.pool, input.hosts !== undefined);
    if (Object.keys(pooling).length) return c.json(invalid(pooling), 422);
    const small = roomProblem(input.roomPeople === undefined ? found.roomPeople : input.roomPeople, input.capacity ?? found.capacity, roomHosts(planned.assignment, planned.pool));
    if (small) return c.json(invalid(small), 422);

    // A linked schedule must be the (new) host's: checked when either changes.
    const hostChanged = input.hostId !== undefined && input.hostId !== found.hostId;
    const scheduleId = input.scheduleId !== undefined ? input.scheduleId : found.scheduleId;
    const checkSchedule = hostChanged || (input.scheduleId !== undefined && input.scheduleId !== found.scheduleId);
    const newPrices = input.priceKeys !== undefined && !sameRows(found.prices.map(p => p.priceKey), input.priceKeys, k => [k], true);
    const [combos, host, prices, scheduleOk, people, banner, group, members] = await Promise.all([
      comboProblem(db, input.combos, input.hostId ?? found.hostId, found.id),
      input.hostId === undefined || input.hostId === found.hostId || input.hostId === me
        ? Promise.resolve({id: 0})
        : bookableHosts(db, input.hostId ? [input.hostId] : []).then(found => found[0]),
      checkPrices(db, c.req.url, {
        priceKeys: newPrices ? input.priceKeys : undefined,
        lengthPrices: input.lengthPrices?.filter(p => !found.lengthPrices.some(s => s.durationMin === p.minutes && s.priceKey === p.priceKey)),
      }),
      // A team's admin picks among the hours of the team's people, never of somebody else its service is with.
      checkSchedule ? (!scheduleId || reachesHost(reach, input.hostId ?? found.hostId)) && scheduleOf(db, input.hostId ?? found.hostId, scheduleId) : true,
      input.hosts && planned.assignment !== 'SINGLE' ? poolPeople(db, input.hosts, reach, found.pool) : null,
      bannerFor(db, input.bannerFileId, me, found.bannerFileId),
      groupChange(db, reach, found.groupId, input.groupId),
      memberColumns(db, c.req.url, input.members, plansOf(found.memberPlans)),
    ]);
    if (group === 'forbidden') return forbidden(c);
    if (group) return c.json(invalid({groupId: group}), 422);
    if (!banner) return c.json(invalid({bannerFileId: BANNER_GONE}), 422);
    if (combos) return c.json(invalid({combos}), 422);
    if (people === 'forbidden') return forbidden(c);
    if (people) return c.json(invalid({hosts: people}), 422);
    if (!host) return c.json(invalid({hostId: `Choose somebody who can host. ${CANT_HOST}`}), 422);
    if (!scheduleOk) return c.json(invalid({scheduleId: NOT_HOSTS_SCHEDULE}), 422);
    if (prices?.unavailable) return c.json(problem('payments_unavailable', prices.unavailable), 503);
    if (prices?.fields) return c.json(invalid(prices.fields), 422);
    if ('unavailable' in members) return c.json(invalid({members: members.unavailable}), 422);
    if ('field' in members) return c.json(invalid({members: members.field}), 422);
    const pause = await pauseEnd(db, input, scheduleId, input.timezone ?? found.timezone);
    if ('error' in pause) return c.json(invalid({pausedUntil: pause.error}), 422);

    let saved;
    try {
      saved = await db.$transaction(async tx => {
        // The row lock first: a second edit of this appointment waits here, then compares its lists with
        // what the first one wrote, so two edits at once never write the same child rows twice. NO KEY
        // UPDATE: a booking's foreign-key check on this row (KEY SHARE) is not held up by it.
        const locked = await tx.$queryRaw<{updated_at: Date}[]>`SELECT "updated_at" FROM "appointments" WHERE "id" = ${found.id} FOR NO KEY UPDATE`;
        const fresh = locked.length ? await tx.appointment.findFirst({where: owned, select: editSelect}) : null;
        if (!fresh) throw new EditRefused('gone');
        if (input.seen !== undefined && input.seen !== new Date(locked[0]!.updated_at).toISOString()) throw new EditRefused('changed');
        // A part locked, or a copy let go, while this was being saved.
        const link = found.isTemplate || found.templateId ? await managedNow(tx, fresh.id) : null;
        if (link && Object.keys(managedProblems(link, {...input}, fresh)).length) throw new EditRefused('managed');
        if (tooManyWeekdays({windowWeekdays: input.windowWeekdays ?? fresh.windowWeekdays, bookingWindowDays: input.bookingWindowDays ?? fresh.bookingWindowDays})) throw new EditRefused('weekdays');
        const {assignment, rrMode, pool} = poolPlan(input, fresh);
        // Round robin's counts start over when the pool's people (or who is on) change, or the mode or the
        // assignment does (`poolChanged`); a new priority alone keeps them.
        const reset = assignment !== 'SINGLE' && (assignment !== fresh.assignment || poolChanged(fresh.pool, pool, fresh.rrMode, rrMode));
        const poolWrite: Prisma.AppointmentUncheckedUpdateInput['pool'] =
          assignment === 'SINGLE'
            ? fresh.pool.length
              ? {deleteMany: {}}
              : undefined
            : reset
              ? {deleteMany: {}, create: pool.map(h => ({userId: h.userId, ...poolRow(h)}))}
              : input.hosts
                ? {update: pool.map(h => ({where: {appointmentId_userId: {appointmentId: fresh.id, userId: h.userId}}, data: poolRow(h)}))}
                : undefined;
        // Only the child lists sent AND different from what is stored now are written; questions question
        // by question (`questionWrites`), the others replaced as a whole.
        const questions = input.questions !== undefined ? questionWrites(fresh.questions, input.questions) : undefined;
        const texts = input.texts ? mergeTexts(fresh.texts, input.texts) : null;
        if ((texts || input.questions?.some(q => q.texts)) && tooManyTexts(texts ?? fresh.texts, input.questions ?? fresh.questions)) throw new EditRefused('texts');
        const children = {
          ...(input.weeklyHours !== undefined && !sameRows(fresh.weeklyHours, input.weeklyHours, h => [h.weekday, h.startMin, h.endMin])
            ? {weeklyHours: {deleteMany: {}, create: input.weeklyHours}}
            : {}),
          ...(input.dateOverrides !== undefined &&
          !sameRows(
            fresh.dateOverrides.map(o => ({...o, date: o.date.toISOString().slice(0, 10)})),
            input.dateOverrides,
            o => [o.date, o.startMin ?? null, o.endMin ?? null]
          )
            ? {dateOverrides: {deleteMany: {}, create: overrideData(input.dateOverrides)}}
            : {}),
          // Only a team has them: a service that goes back to one host keeps none.
          ...(assignment === 'SINGLE'
            ? fresh.extraHours.length
              ? {extraHours: {deleteMany: {}}}
              : {}
            : input.extraHours !== undefined &&
                !sameRows(
                  fresh.extraHours.map(o => ({...o, date: o.date.toISOString().slice(0, 10)})),
                  input.extraHours,
                  o => [o.date, o.startMin, o.endMin]
                )
              ? {extraHours: {deleteMany: {}, create: overrideData(input.extraHours) as ExtraRow[]}}
              : {}),
          ...(questions ? {questions} : {}),
          ...(input.priceKeys !== undefined && !sameRows(fresh.prices.map(p => p.priceKey), input.priceKeys, k => [k], true)
            ? {prices: {deleteMany: {}, create: input.priceKeys.map((priceKey, position) => ({priceKey, position}))}}
            : {}),
          // Not sent: the prices of lengths this edit takes away go with them.
          ...(!sameRows(lengthPricesOf(fresh), keepOffered(input.lengthPrices ?? lengthPricesOf(fresh), lengths), p => [p.minutes, p.priceKey])
            ? {lengthPrices: {deleteMany: {}, create: lengthPriceRows(keepOffered(input.lengthPrices ?? lengthPricesOf(fresh), lengths))}}
            : {}),
          ...(locations !== undefined && !sameRows(fresh.locations, locationRows(locations), l => [l.kind, l.value ?? null, pinOf(l)], true)
            ? {locations: {deleteMany: {}, create: locationRows(locations)}}
            : {}),
          ...(input.combos !== undefined && !sameRows(fresh.combos.map(x => x.otherId), input.combos, id => [id], true)
            ? {combos: {deleteMany: {}, create: comboRows(input.combos)}}
            : {}),
        };
        // A pooled appointment's host is its owner: its bookings stay with the pool hosts they were given to.
        const moving = input.hostId !== undefined && input.hostId !== fresh.hostId && assignment === 'SINGLE' && fresh.assignment === 'SINGLE';
        if (moving && !(await takeOverBookings(tx, fresh.id, hostKeyOf(fresh), input.hostId!))) throw new EditRefused('host_busy');
        const row = await tx.appointment.update({
          where: {id: fresh.id},
          data: {
            ...scalarData(input),
            ...(input.remakeSlug ? {slug: await slugOfTitle(tx, input.title ?? fresh.title, fresh)} : {}),
            ...pauseColumns(fresh, {paused: input.paused, until: pause.until}),
            ...members.data,
            ...(texts ? {texts} : {}),
            ...banner,
            durationMin: durations.durationMin,
            durationOptions: durations.durationOptions,
            ...children,
            ...(poolWrite ? {pool: poolWrite} : {}),
            // Only a round robin picks among its hosts.
            ...(isRotating(assignment) ? {} : {matchQuestionId: null}),
          } satisfies Prisma.AppointmentUncheckedUpdateInput,
          select: adminSelect,
        });
        const copies = found.isTemplate ? await pushTemplate(tx, fresh.id) : [];
        return {row, assignment, rrMode, pool, reset, before: fresh, moving, copies};
      });
    } catch (error) {
      if (error instanceof EditRefused && error.reason === 'managed') return c.json(problem('changed', 'Your admin just changed what is the same for everybody. Reload the page and try again.'), 409);
      if (error instanceof EditRefused && error.reason === 'changed') return c.json(problem('changed', 'Somebody changed this appointment since you opened it. Load the newest, then make your change again.'), 409);
      if (error instanceof EditRefused && error.reason === 'weekdays') return c.json(invalid({bookingWindowDays: TOO_MANY_WEEKDAYS}), 422);
      if (error instanceof EditRefused && error.reason === 'texts') return c.json(invalid({texts: TOO_MUCH}), 422);
      if (error instanceof EditRefused && error.reason === 'gone') return c.json(problem('not_found', 'No such appointment.'), 404);
      if ((error instanceof EditRefused && error.reason === 'host_busy') || isOverlapError(error)) {
        return c.json(invalid({hostId: 'That host already has bookings or time off at times this appointment has bookings. Choose another host.'}), 409);
      }
      if (isSlugTaken(error)) return c.json(invalid({slug: input.remakeSlug ? 'Somebody just took that address. Save again for another one.' : 'That address is taken. Choose another.'}), 409);
      throw error;
    }
    const {row, assignment, rrMode, pool, reset, before} = saved;
    // The moved bookings' effects are queued with them; the kick after the answer (a refused one loses nothing).
    if (saved.moving) background(c, kickEffects(c.req.url));
    // The picture it had is on no page any more.
    if (before.bannerFileId && before.bannerFileId !== row.banner?.fileId) background(c, dropBanners(db, c.req.url, [before.bannerFileId]));
    // The form sends its hosts with every save: only other ones, or another way to share the bookings, are a change.
    const poolKey = (h: PoolRow) => [h.userId, h.active, h.fixed, h.priority, h.share, h.placeLink, h.placePhone, h.placeAddress];
    const hostsChanged = assignment !== before.assignment || (assignment !== 'SINGLE' && (rrMode !== before.rrMode || !sameRows<PoolRow, PoolRow>(before.pool, row.pool, poolKey)));
    const parts = editedParts(before, {...row, bannerFileId: row.banner?.fileId ?? null});
    // The cache, the audit lines and the host names side by side: one round trip after the write.
    const [hosts] = await Promise.all([
      hostNames(db, poolIds(row)),
      cache.del(cacheKey(before.slug)),
      row.slug !== before.slug ? cache.del(cacheKey(row.slug)) : null,
      ...saved.copies.map(slug => cache.del(cacheKey(slug))),
      found.isTemplate ? audit(db, {actorUserId: me, action: 'template_changed', target: ['appointment', row.id], meta: {copies: saved.copies.length}}) : null,
      cache.del(SITEMAP_KEY),
      isPaused(row) !== isPaused(before) ? audit(db, {actorUserId: me, action: isPaused(row) ? 'appointment_paused' : 'appointment_resumed', target: ['appointment', row.id]}) : null,
      // A template's edit has its own line.
      parts.length && !found.isTemplate ? audit(db, {actorUserId: me, action: 'appointment_changed', target: ['appointment', row.id], meta: {parts}}) : null,
      hostsChanged
        ? audit(db, {
            actorUserId: me,
            action: 'appointment_pool_changed',
            target: ['appointment', row.id],
            meta: {assignment, rrMode, hosts: pool.map(h => String(h.userId)), countsReset: reset},
          })
        : null,
    ]);
    // Bookings keep the place they were made with: say how many are still at one that is gone.
    const moved = locations === undefined ? [] : movedPlaces(before.locations, row.locations);
    const counts = await Promise.all(moved.map(m => db.booking.count({where: stillAt(row.id, m), take: PLACES_MAX})));
    const places = moved.flatMap((m, i) => (counts[i] ? [{...m, bookings: counts[i]}] : []));
    return c.json({appointment: toAdmin(row, hosts), places});
  })

  // How many bookings are still to come: asked before a new host takes them all over.
  .get('/manage/:id/upcoming', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const found = id ? await db.appointment.findFirst({where: {id, ...servicesOfWho(reach)}, select: {id: true, hostId: true}}) : null;
    if (!found) return c.json(problem('not_found', 'No such appointment.'), 404);
    // The ones `takeOverBookings` moves: one already handed to somebody else stays with them.
    const bookings = await db.booking.count({
      where: {appointmentId: found.id, status: 'CONFIRMED', endsAt: {gt: new Date()}, OR: [{hostId: null}, {hostId: found.hostId}]},
      take: 1000,
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({bookings});
  })

  // The service moved: its bookings still at the old address, number or link get the new one, and each client is told.
  .post('/manage/:id/places', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), placesBody, withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const {kind, from} = c.req.valid('json');
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const found = id
      ? await db.appointment.findFirst({where: {id, ...servicesOfWho(reach)}, select: {id: true, locations: {where: {kind}, select: {value: true}, take: L.locations}}})
      : null;
    if (!found) return c.json(problem('not_found', 'No such appointment.'), 404);
    const to = found.locations[0]?.value;
    if (found.locations.length !== 1 || !to) return c.json(problem('not_allowed', 'This service has no single place of that kind now. Change each booking on its own instead.'), 409);
    const [row] = await db.$queryRaw<{changed: number}[]>`
      WITH p AS (
        UPDATE "bookings" b SET "location_value" = ${to}, "updated_at" = now(),
          -- Unpaid: nobody was told the old place yet.
          "place_changed" = CASE WHEN b."status" = 'CONFIRMED' THEN GREATEST(b."place_changed", 1) ELSE b."place_changed" END,
          "version" = b."version" + CASE WHEN b."status" = 'CONFIRMED' THEN 1 ELSE 0 END
        WHERE b."id" IN (
          SELECT x."id" FROM "bookings" x
          WHERE x."appointment_id" = ${found.id} AND x."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL') AND x."ends_at" > now()
            AND x."location_kind" = ${kind} AND x."location_value" = ANY(${from}::text[]) AND x."location_value" <> ${to}
          ORDER BY x."starts_at" LIMIT ${PLACES_MAX}
        ) AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')
        RETURNING b."id", b."version", b."status"
      ),
      fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM p WHERE "status" = 'CONFIRMED')`)})
      SELECT (SELECT count(*) FROM p)::int AS changed`;
    const changed = row?.changed ?? 0;
    if (changed) {
      await audit(db, {actorUserId: me, action: 'booking_places_changed', target: ['appointment', found.id], meta: {kind, bookings: changed}});
      background(c, kickEffects(c.req.url));
    }
    return c.json({changed});
  })

  .delete('/manage/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const where = {id: id ?? 0, ...servicesOfWho(reach)};
    const found = id ? await db.appointment.findFirst({where, select: {id: true, slug: true, title: true, bannerFileId: true, isTemplate: true, templateId: true}}) : null;
    if (!found) return c.json(problem('not_found', 'No such appointment.'), 404);
    const kept = undeletable(found);
    if (kept) return c.json(kept, 409);
    try {
      const {count} = await db.appointment.deleteMany({where});
      if (!count) return c.json(problem('not_found', 'No such appointment.'), 404);
    } catch (error) {
      // P2003: bookings point at it (Restrict). Their history stays; the appointment can go to Draft.
      if ((error as {code?: unknown} | null)?.code === 'P2003') {
        return c.json(HAS_BOOKINGS, 409);
      }
      throw error;
    }
    await Promise.all([cache.del(cacheKey(found.slug)), cache.del(SITEMAP_KEY)]);
    if (found.bannerFileId) background(c, dropBanners(db, c.req.url, [found.bannerFileId]));
    await audit(db, {actorUserId: me, action: 'appointment_deleted', target: ['appointment', found.id], meta: {name: found.title}});
    return c.json({ok: true});
  })

  // ---- public ----
  // Registered before `/:slug`. Only what is listed: LIVE, PUBLIC (an UNLISTED one is reached by its link
  // only); the host pages listing at least one.
  // Both reads together on a miss (one round trip). Indexes: appointments(status, id); appointments(host_id, id).
  .get('/sitemap', withDb, async c => {
    const db = c.var.db;
    const items = await cache.getOrSet(SITEMAP_KEY, DAY_SECONDS, async () => {
      const [rows, hosts, teams] = await Promise.all([
        db.appointment.findMany({
          where: {status: 'LIVE', visibility: 'PUBLIC'},
          select: {slug: true, updatedAt: true},
          orderBy: {id: 'desc'},
          take: SITEMAP_LIMIT,
        }),
        db.$queryRaw<{slug: string; updated_at: Date}[]>`
          SELECT hp."slug", GREATEST(hp."updated_at", max(a."updated_at")) AS "updated_at"
          FROM "host_profiles" hp
          JOIN "users" u ON u."id" = hp."user_id" AND u."status" = 'active' AND ${CAN_HOST}
          JOIN "appointments" a ON a."status" = 'LIVE' AND a."visibility" = 'PUBLIC'
            AND (a."host_id" = hp."user_id" OR EXISTS (
              SELECT 1 FROM "appointment_hosts" ah WHERE ah."appointment_id" = a."id" AND ah."user_id" = hp."user_id" AND ah."active"))
          WHERE hp."slug" IS NOT NULL AND hp."page_on" AND hp."in_search" AND NOT hp."hidden_services" @> to_jsonb(a."id")
          GROUP BY hp."user_id"
          ORDER BY hp."user_id"
          LIMIT ${SITEMAP_LIMIT}`,
        // A team's page while it is on, with at least one service listed on it (as `listed-services.ts`).
        db.$queryRaw<{slug: string; updated_at: Date}[]>`
          SELECT g."slug", GREATEST(g."updated_at", max(a."updated_at")) AS "updated_at"
          FROM "host_groups" g JOIN "appointments" a ON a."group_id" = g."id" AND a."status" = 'LIVE' AND a."visibility" = 'PUBLIC'
          WHERE g."page_on" GROUP BY g."id" ORDER BY g."id" LIMIT 50`,
      ]);
      return {
        appointments: rows.map(r => ({slug: r.slug, updatedAt: r.updatedAt.toISOString()})),
        hosts: hosts.map(h => ({slug: h.slug, updatedAt: new Date(h.updated_at).toISOString()})),
        teams: teams.map(t => ({slug: t.slug, updatedAt: new Date(t.updated_at).toISOString()})),
      };
    });
    return c.json(items);
  })

  .get('/:slug', withDb, async c => {
    const [appointment, settings] = await Promise.all([loadLiveAppointment(c.var.db, c.req.param('slug')), loadBookingSettings(c.var.db)]);
    if (!appointment || appointment.hostGone || !(await mayOpen(c, c.var.db, appointment))) return c.json(problem('not_found', 'No such appointment.'), 404);
    if (appointment.visibility === 'UNLISTED') {
      // Reachable by its link only: kept out of search, and no shared cache may keep or replay it
      // (Event `routes/events.ts`). Its link still books.
      c.header('X-Robots-Tag', 'noindex');
      c.header('Cache-Control', 'private, no-store');
    }
    const [rating, extras, textReminder] = await Promise.all([
      settings.ratingsEnabled && settings.ratingsPublic ? publicRating(c.var.db, appointment.id) : null,
      extrasOf(c.var.db, appointment),
      textsOn(settings) && remindsClients(c.var.db, appointment.id),
    ]);
    return c.json({appointment: {...publicAppointment(appointment, settings, extras), rating, textReminder}});
  })

  .get('/:slug/slots', slotsQuery, withDb, async c => {
    const {from, to, tz, duration, hosts, extras: added, first, match} = c.req.valid('query');
    const t = answerIn(c);
    const live = await loadLiveAppointment(c.var.db, c.req.param('slug'));
    if (!live || live.hostGone || !(await mayOpen(c, c.var.db, live))) return c.json(problem('not_found', t('err.noSuch')), 404);
    if (live.paused) {
      c.header('Cache-Control', 'no-store');
      return c.json({tag: live.tag ?? null, timezone: tz, from, to, days: [], paused: true} satisfies SlotsAnswer);
    }
    const chosen = withChosen(live, hosts, t);
    if ('error' in chosen) return c.json(invalid({hosts: chosen.error}), 422);
    const durationMin = duration ?? chosen.durationMin;
    if (!chosen.durationOptions.includes(durationMin)) return c.json(invalid({duration: t('err.durationOffered')}), 422);
    c.header('Cache-Control', 'no-store');
    const matched = await narrow(c.var.db, chosen, matchOption(chosen, match), t);
    if ('nobody' in matched) {
      // Ours: as the owner corrected it (read only now, and never for English).
      const nobody = matched.nobody === t('err.nobody') ? (await answerWith(c, () => loadBookingSettings(c.var.db)))('err.nobody') : matched.nobody;
      return c.json({tag: chosen.tag ?? null, timezone: tz, from, to, days: [], nobody} satisfies SlotsAnswer);
    }
    const appointment = matched.a;
    const now = new Date();
    const range = {start: zonedToUtc(from, 0, tz), end: zonedToUtc(addDays(to, 1), 0, tz)};
    // Services added to it: the starts where all of them fit, one after the other.
    if (added.length) {
      const extras = await chosenExtras(c.var.db, appointment, added, false, t);
      if ('error' in extras) return c.json(invalid({extras: extras.error}), 422);
      const slots = await chainSlots(c.var.db, linksOf(appointment, durationMin, extras), range, now, {withHolds: true});
      c.header('Cache-Control', 'no-store');
      return c.json({tag: appointment.tag ?? null, timezone: tz, from, to, days: groupByDate(slots, tz)} satisfies SlotsAnswer);
    }
    const {opens, closes} = bookingSpan(slotRulesOf(appointment), now);
    // Wholly outside notice + window: no database read. Otherwise ONE query, then the in-memory sweep.
    const loaded = range.end.getTime() <= opens || range.start.getTime() >= closes ? null : await loadIntervals(c.var.db, appointment, range, 0, true);
    const slots = loaded ? slotsOf(appointment, loaded, range, now, durationMin) : [];
    // The page's first look, and nothing at all: counted for the owner who asked to hear of it, after the answer.
    if (first && !slots.length && range.end.getTime() > now.getTime()) background(c, noteEmptySearch(c.var.db, appointment.id));
    const away = loaded?.covered.length ? await awayNotice(c.var.db, appointment, loaded, range, now) : null;
    const answer: SlotsAnswer = {tag: appointment.tag ?? null, timezone: tz, from, to, days: groupByDate(slots, tz), ...(away ? {away} : {})};
    return c.json(answer);
  });
