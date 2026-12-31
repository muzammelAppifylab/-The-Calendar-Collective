import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {
  ANSWER_EMAIL_RE,
  ANSWER_LINE_MAX,
  ANSWER_NUMBER_RE,
  ANSWER_URL_RE,
  type BookingAnswer,
  type CalendarBookings,
  type ComingBooking,
  BOOKING_FILTERS,
  BOOKING_LIMITS as L,
  BOOKING_STATUSES,
  changeKind,
  changeWindowText,
  cutoffIn,
  type BookingAdminDetail,
  type BookingAdminRow,
  type BookingAttention,
  type BookingFilter,
  type BookingsPage,
  type BookingStatus,
  type RecordingFor,
  type BookingView,
  type Utm,
  isLocationKind,
  LINK_TOKEN_RE,
  type MyBooking,
  normalizePhone,
  QUESTION_KINDS,
  type QuestionKind,
  type HandoverHosts,
  type HostLeaving,
  PRICE_KEY_RE,
  type SlotsAnswer,
  SLUG_RE,
  isRotating,
} from '../../lib/booking';
import {STATS_TIMEZONE} from '../../lib/analytics';
import {cleanHostNote, CONTACT_LIMITS} from '../../lib/contacts';
import {audit, normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {background} from '../../platform/auth/kit';
import {subjectHash} from '../../platform/auth/keys';
import {config} from '../../platform/config';
import type {PrismaClient} from '../../platform/db';
import {forbidden, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import {meetingLink, startMeeting} from '../../platform/meetings';
import {ezypayGateways, inCurrentMode} from '../../platform/payment-providers';
import {createCheckout, isSitePath, listGateways} from '../../platform/payments';
import type {Viewer} from '../../platform/types';
import {bookingIcs} from '../../domain/ics';
import {formatWhen, isRequestEnd, joinPath, keptLink, managePath, MANAGE_TOKEN_RE, neverBooked, PLATFORM_MEETING, newManageToken, resendLink, sendClientMessage, sendMyLinks} from '../booking-notices';
import {appointmentLocationSelect, bookingLocationOf, calendarLocation, clientLocationSelect, forInvitee, isPlatformMeeting, locationsOf, type StoredLocation, withPin} from '../locations';
import {enqueueFrom, kickEffects} from '../effects';
import {cancelledQuietly, EMAIL_CLIENT_WRONG, emailClientOf} from '../cancel-quietly';
import {cancelBookings, cancelRefusal, declineBookings, declineRefusal, markNoShow, noShowRefusal} from '../booking-actions';
import {freshenBusy} from '../calendar-sync';
import {keepTags, matchAnswer, matchOption, narrow, narrowMove} from '../match';
import {isLinkOf} from '../one-off-access';
import {hostsOfBookings} from '../booking-hosts';
import {afterBookingUrl, calendarView, calendarWords, cleanUtm, emailRefusal, isAsked} from '../../lib/booking-page';
import {inLanguage, ownText, textsOf, titleIn} from '../../lib/own-texts';
import {bookableHosts, hostsOnlyBy, takesBookings} from '../host-people';
import {hostNameFor, joinNames} from '../owner-address';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {payAmountOf, payApproved} from '../approve-pay';
import {finishPaying} from '../finish-paying';
import {keptBack} from '../claims';
import {confirmUnpaid, giveMoreTime} from '../unpaid';
import {payDeadline, paysAfterYes, TO_BE_PAID, toBePaid} from '../to-be-paid';
import {comingBooking} from '../attending';
import {isBlocked} from '../blocked';
import {claimCookie, claimedBooking} from '../claims';
import {answerIn, answerWith, bookingLanguage, english, localeOf} from '../client-language';
import {sayYes} from '../consents';
import {keepNewsTick} from '../news-link';
import {needsApproval} from '../../lib/approval';
import {formatDate, formatMoney} from '../../lib/format';
import {isLang, languageOf, offered, offeredOne, SOURCE} from '../../lib/i18n/languages';
import type {Say} from '../../lib/i18n/translate';
import {isPriced, PAID_HOW, type PaidHow, pricesOf} from '../../lib/prices';
import {chargesOf, chargeState, type Due, dueOf, dueText, type MoneyRow, paidOf, refundOwed} from '../booking-money';
import {addDays, bookingSpan, daysBetween, dateIn, freeHostsAt, freeRotatingAt, groupByDate, hasLimit, hasMinuteLimit, isCalendarDate, isStart, isTimeZone, periodsOf, rankHosts, zonedToUtc} from '../slots';
import {linkUsesBack} from '../link-uses';
import {mineSql, mineWhere} from '../my-bookings';
import {endsBefore, joinTo, lastsUntil, type Member, memberFrom, memberLasts, membershipFor, moveEnds, takeMemberVisit, visitBackUntil, visitsLeft} from '../member-booking';
import {packageProblem, takeVisit, visitsBack} from '../packages';
import {openCoupon, takeCoupon} from '../coupons';
import {textsOn} from '../texts';
import {couponCode} from '../../lib/coupons';
import {bookingCheckoutId, type ProviderPriceRow, startProviderCheckout} from '../payments/provider-checkout';
import {pickedProvider} from '../payments/settings';
import {withChosen, withOwnHosts, withStaffChoice} from '../choose-hosts';
import {parseHostKeys} from '../../lib/choose-hosts';
import {parseExtras} from '../../lib/combos';
import {slotsQuery} from '../slots-query';
import {isPaused, pausedSql} from '../paused';
import {releaseHosts} from '../pool';
import {bookSet, parseRepeat, planSet, setProblem, setView} from '../booking-sets';
import {CHAIN_GONE, type Chain, chainMoveSlots, chainOf, chainSpan, chainStart, keptByChain, moveChain, seatsOf} from '../chain-moves';
import {chainFits, chainProblems, chainSet, chosenExtras, linksOf, visitsAt, wholeOf} from '../chains';
import {placeAfter, placeWith} from '../pool-places';
import {CLIENT_LOCK, lockAll, lockArgs} from '../host-locks';
import {POLL_LIMITS} from '../../lib/polls';
import {maskEmail, parseAdminFilter, adminSelect, type AdminSelectRow, userEmails, storedAnswers, maskedAnswers, answersExcerpt, staffScopeSql, adminBookingsWhere, afterBooking, tellsEverybody} from '../booking-queries';
import {
  calendarKeysOf,
  cutoffMinOf,
  approvesThenPays,
  guestMayBook,
  guestsAllowed,
  fixedKeysOf,
  hasOwnPlace,
  isOverlapError,
  isPooled,
  type LiveAppointment,
  blocksService,
  heldMinutes,
  isKeptOffer,
  loadIntervals,
  memberOf,
  loadBookableAppointment,
  offersAllowed,
  parseLocations,
  publicAppointment,
  organizerOf,
  poolMembers,
  rotatingOf,
  slotRulesOf,
  slotsOf,
} from './appointments';
import {handleOf} from '../contact-queries';
import {contactScope, detailsOf, followAddress, lockContacts} from '../contact-store';
import type {KeptState} from '../../lib/recordings';
import {toSaveSql} from '../recordings';
import {bookingSql, bookingsOfWho, handsOver, peopleOf, reachesBooking, reachesHost, reachOf, serviceSql, servicesOfWho, type Who} from '../reach';
import {amongHosts, forStaff, hostChoices, moveTarget, onlyHost, outsideHours, staffReach, staffServices} from '../staff-bookings';
import {FROM_LIST} from '../booking-notices';
import {bookOffList, keptAmong, type KeptFor, releaseKept, type TakenTime, tellTaken, waitingPerson} from '../waitlist';
import {ratePath} from '../ratings';
import {rateState} from '../../lib/ratings';
import {loadBookingSettings} from './booking-settings';
import {type LinkProblem, linkProblem} from './one-off-links';

/**
 * Bookings (docs/API.md has every request and answer).
 *
 * Public (rate limited per IP; a signed-in booker per account):
 *   POST /site-api/bookings                                  book a slot (guest or signed in; paid → checkout)
 *   POST /site-api/bookings/hold                             keep a time while the form is filled in, or let it go
 *   GET  /site-api/bookings/coming/:ref                      the reminder's "Yes, I'm coming" page; POST says so
 *   GET  /site-api/bookings/by-token/:token                  the invitee's booking (the emailed manage link)
 *   POST /site-api/bookings/by-token/:token/cancel           cancel {reason?} (until the appointment's cutoff, default 4 h before the start)
 *   POST /site-api/bookings/by-token/:token/reschedule       move to another free slot (same cutoff)
 *   POST /site-api/bookings/by-token/:token/pay              pay for one its host approved {gateway?} (approve-pay.ts)
 *   GET  /site-api/bookings/by-token/:token/invite.ics       the calendar file (the invitee's token, or a guest's)
 *   GET  /site-api/bookings/by-token/:token/join             the platform meeting (the invitee's token, or a guest's)
 * Signed in:
 *   GET  /site-api/bookings/mine?when=&cursor=               my bookings (upcoming, past, or all)
 *   GET  /site-api/bookings/mine/:id/join                    a fresh link into my booking's meeting
 *   POST /site-api/bookings/mine/:id/cancel                  cancel one of mine {reason?, unpaidOnly?} (same cutoff; `unpaidOnly`: 409 once it is confirmed)
 * Staff (`site:booking:read` / `_own`; changes `site:booking:manage` / `_own`; own = appointments they host):
 *   GET  /site-api/bookings/admin?when=&from=&to=&tz=&type=&status=&appointmentId=&search=&cursor=
 *   GET  /site-api/bookings/admin/:id
 *   GET  /site-api/bookings/admin/services                   the services I may book for a client
 *   GET  /site-api/bookings/admin/services/:id/slots?from=&to=&tz=&duration=&hostId=   their free times, by staff's rules
 *   POST /site-api/bookings/admin                            book for a client (confirmed at once, no payment taken)
 *   GET  /site-api/bookings/admin/:id/slots?from=&to=&tz=&hostId=   where a booking could move to
 *   GET  /site-api/bookings/admin/:id/hosts                  who it may be handed to (`site:booking:manage`)
 *   POST /site-api/bookings/admin/:id/move                   {start?, hostId?}: another time (no cutoff), another host (`site:booking:manage`)
 *   GET  /site-api/bookings/admin/attention                  refunds owed, bookings whose host has left
 *   GET  /site-api/bookings/admin/leaving/:userId            what a host leaves behind (`site:booking:manage`)
 *   POST /site-api/bookings/admin/:id/approve                {start?, free?}: a request becomes a booking (one of the times offered), or waits to be paid
 *   POST /site-api/bookings/admin/:id/decline                {reason?}: it doesn't
 *   PUT  /site-api/bookings/admin/:id/email                  {email}: a mistyped address; the confirmation goes again
 *   POST /site-api/bookings/admin/:id/resend                 email the client their link again
 *   POST /site-api/bookings/admin/:id/refunded               the payment went back
 *   POST /site-api/bookings/admin/:id/no-show
 *   POST /site-api/bookings/admin/:id/attended               a no-show marked by mistake
 *   POST /site-api/bookings/admin/:id/cancel-session         everyone in a group session {reason?}
 *   POST /site-api/bookings/admin/:id/message                an email to the client {message}
 *   PUT  /site-api/bookings/admin/:id/place                  another address, number or link {value}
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
 * they are inserted by the booking's own statement (`booking_guests`). Guests are never emailed (an address
 * typed for someone else, `email.md`): the invitee's confirmation lists each guest's own calendar and join
 * links to forward, never the manage link. A public form must not become a way to reach strangers:
 * each guest address counts toward its own limit (`guestInvite`, 3 an hour, whoever adds it) and the
 * guests of one request toward the IP's budget (`guests`, 20 an hour, one row with `weight`), in the SAME
 * rate-limit statement as the booking's own. The invitee's own cancel and reschedule close
 * `appointments.cancel_cutoff_min` minutes before the start (null = 240), read in the statement that
 * makes the change; staff cancel at any time. A cancel may carry a reason (`reason`, 500 characters,
 * kept in `bookings.cancel_note`; `cancel_reason` keeps who cancelled).
 */

const PAGE_SIZE = 25;

/** `can` for a route context (its variables are wider than the guard expects). */
const MINUTE = 60_000;
const HOLD_MS = L.paymentHoldMin * MINUTE;
const ACTIVE_STATUSES = ['CONFIRMED', 'PENDING_PAYMENT'];
/** Still open for the client: a request too. */
const OPEN_STATUSES = [...ACTIVE_STATUSES, 'PENDING_APPROVAL'];
const PHONE_RE = /^[+()0-9\s.-]{5,32}$/;

type Fields = Record<string, string>;
export const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

export const idOf = (value: unknown) => {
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
  /** Bookings one staff account makes for clients: each may email an address typed by them. */
  staffBook: {max: 60, windowMin: 10},
  /** Asking for the links to one's own bookings: from one IP, and for one address (each may send it an email). */
  findLink: {max: 10, windowMin: 10},
  findEmail: {max: 3, windowMin: 60},
  /** One account connecting a Google calendar: each try asks Google (routes/calendars.ts). */
  calendar: {max: 10, windowMin: 10},
  /** Emails one staff account writes to clients. */
  message: {max: 30, windowMin: 60},
  /** Times kept while a form is filled in, from one IP (each new time chosen is one). */
  hold: {max: 30, windowMin: 10},
  /** Ticking "Email me if I don't finish", or opening the link of that email. */
  unfinished: {max: 30, windowMin: 10},
  export: {max: 30, windowMin: 60},
  /** Coupon codes tried from one IP (routes/coupons.ts). */
  code: {max: 20, windowMin: 10},
} as const;
/** `weight`: how many sends it stands for (1 by default). `account`: counted for that signed-in account, not the IP. */
/** `repeats`: the service (its slug) being booked; one that allows several bookings per person takes `REPEAT_MAX`. */
type Attempt = {kind: keyof typeof LIMITS; key?: string; account?: number; weight?: number; repeats?: string};
const REPEAT_MAX = 10;

async function ipHashOf(c: Context): Promise<string> {
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const secret = config.jwtSecret;
  return secret ? subjectHash(secret, 'ip', ip) : sha256Hex(`booking-ip:${ip}`);
}

/**
 * A limit row's keyed fingerprint of an account or an address, `<kind>:<value>` like `subjectHash` (managed:
 * typed for 'email' | 'ip' only, the HMAC takes any prefix); the same hash as before for existing rows.
 */
const limitHash = async (kind: 'booking-account' | 'booking-email', value: string) =>
  config.jwtSecret ? subjectHash(config.jwtSecret, kind as 'email', value) : sha256Hex(`${kind}:${value}`);

/**
 * Records these attempts and says whether any is over its limit. ONE statement, however many.
 * `key` (a guest's email, lowercased) limits per address, so one person can't be mailed in bulk
 * through this form; without it the attempt counts for the IP.
 */
export async function overLimit(c: Context, db: PrismaClient, ...attempts: Attempt[]): Promise<boolean> {
  const rows = await Promise.all(
    attempts.map(async ({kind, key, account, repeats}) => ({
      kind,
      hash:
        account !== undefined
          ? await limitHash('booking-account', String(account))
          : key === undefined
            ? await ipHashOf(c)
            : await limitHash('booking-email', key),
      since: new Date(Date.now() - LIMITS[kind].windowMin * MINUTE),
      // Read in the same statement: no round trip of its own.
      max: repeats
        ? Prisma.sql`(CASE WHEN EXISTS (SELECT 1 FROM "appointments" WHERE "slug" = ${repeats} AND "allow_repeat") THEN ${REPEAT_MAX}::int ELSE ${LIMITS[kind].max}::int END)`
        : Prisma.sql`${LIMITS[kind].max}::int`,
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

export const tooMany = (c: Context) => {
  c.header('Retry-After', '600');
  return c.json(problem('rate_limited', answerIn(c)('err.tooMany')), 429);
};

/** So many people are booking this host right now that the wait ran out: nothing was booked, try again. */
const busy = (c: Context) => {
  c.header('Retry-After', '2');
  return c.json(problem('booking_busy', answerIn(c)('err.busy')), 503);
};

/** Someone else changed the booking between reading it and moving it: nothing was moved. */
export const changed = (c: Context) => c.json(problem('booking_changed', answerIn(c)('err.changed')), 409);

/* ---------------------------- seats, atomically ---------------------------- */

/** The advisory lock of a calendar: a host's (`users.id`), or an appointment's own when it has no host (key = −id). */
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

export interface NewBooking {
  start: Date;
  end: Date;
  userId: number | null;
  email: string | null;
  firstName: string;
  lastName: string;
  status: 'CONFIRMED' | 'PENDING_PAYMENT' | 'PENDING_APPROVAL';
  timezone: string;
  /** The language it is booked in; none = the owner's default. */
  locale?: string | null;
  answers: BookingAnswer[];
  priceKey: string | null;
  /** Paid at the location: what it costs, as it is now; none = paid here, or free. */
  due?: Due | null;
  holdExpiresAt: Date | null;
  /** SHA-256 of the single-use link it is booked through; null = the appointment's own page. */
  linkHash: string | null;
  /** The location chosen, with its value as it is now (the invitee's number for PHONE_INVITEE). */
  location: StoredLocation;
  /** The guests' addresses (lower-cased, each once, at most 10), in order. */
  guests: string[];
  /** The campaign tags of the link it is booked through; null = none. */
  utm: Utm | null;
  /** A request with several times to pick from (the first is `start`); none of them is kept. */
  offers?: Date[];
  /** SHA-256 of the time this browser holds: not in its own way, and let go with the booking. */
  holdHash?: string | null;
  /** The unpaid booking this browser made before, for a guest who left the checkout (`claims.ts`). */
  claimed?: number | null;
  /** Staff booked it for the client: who, and the hosts' own note. */
  staff?: {createdById: number; note: string | null};
  /** Booked with a slot of this package of theirs (`client_packages.id`), taken in the statement that books. */
  packageId?: number | null;
  /** Included in this membership of theirs (`memberships.id`), counted in the statement that books. */
  membership?: {id: number; who: Member} | null;
  /** The coupon that opened `priceKey` (coupons.ts); one of its uses is taken in the statement that books. */
  couponId?: number | null;
  /** They ticked "Text me a reminder": the number for it (texts.ts); null = no tick. */
  textPhone?: string | null;
  /** Made with others in one go (`booking-sets.ts`). `again`: the same service again, on purpose: "one upcoming per person" is about the set. */
  series?: {id: number; position: number; again: boolean};
}

/** What a booking takes one of, beside its time: a slot of a package or a membership, or a use of a coupon. */
type Spent = 'package' | 'member' | 'coupon';
const spentBy = (b: NewBooking): Spent | null => (b.packageId ? 'package' : b.membership ? 'member' : b.couponId ? 'coupon' : null);

/** Why a booking or a move was refused inside its transaction (thrown: it rolls the attempt and its key back). */
export class Refused extends Error {
  /** Which of several bookings made in one go it is about. */
  at?: {start: Date; title: string};
  /** `changed`: the time is free, but the booking was changed (moved, cancelled) meanwhile. `many`: the client has as many upcoming bookings of it as they may. `nobody`: no host is free at every one of several times. `gone`: no longer on the waiting list. `paused`: clients can’t book the service for now. */
  constructor(readonly reason: 'slot' | 'paused' | 'nobody' | 'limit' | 'already' | 'many' | 'busy' | 'changed' | 'gone' | Spent | LinkProblem) {
    super(reason);
  }
}

/** `link`: the single-use link as the statement found it (before its own use): `ok`, `used`, `expired`; null = none. */
type CheckRow = {id: number | null; has_seat: boolean | null; clash: boolean | null; over_limit: boolean | null; dup: boolean | null; many?: boolean | null; paused?: boolean | null; link?: string | null};

const MINUTE_MASK = 4294967295;

type Db = PrismaClient | Prisma.TransactionClient;
// Prisma 7's transaction client has `$transaction` too (nested); it lacks `$connect`.
const isClient = (db: Db): db is PrismaClient => typeof (db as {$connect?: unknown}).$connect === 'function';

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
 * `covering`: the host isn't the appointment's own, staff handed them this one booking. The rest: `SeatOptions`.
 */
/** The time a meeting at [start, end) blocks: its buffers included. */
const spanOf = (a: LiveAppointment, start: Date, end: Date) => ({
  lo: new Date(start.getTime() - a.bufferBeforeMin * MINUTE),
  hi: new Date(end.getTime() + a.bufferAfterMin * MINUTE),
});

/**
 * Before the seat of `a` at [start, end) is taken: what is in its hosts' Google calendars for that time right now
 * (calendar-sync.ts). Outside the locks; free where no key is set up.
 */
export const checkCalendars = (db: PrismaClient, a: LiveAppointment, start: Date, end: Date) => {
  const {lo, hi} = spanOf(a, start, end);
  return freshenBusy(db, calendarKeysOf(a), lo, hi);
};

/** Somebody's upcoming booking (or request) of this appointment, for a client who may have one. `all`: confirmed ones too (a request is outside the unique indexes). */
const upcomingOf = (appointmentId: number, who: Pick<Booker, 'userId' | 'email'>, all: boolean, except: number) => Prisma.sql`(NOT (SELECT "allow_repeat" FROM ap) AND EXISTS (
        SELECT 1 FROM "bookings" x
        WHERE x."appointment_id" = ${appointmentId} AND (x."user_id" = ${who.userId}::int OR x."email" = ${who.email}) AND x."ends_at" > now()
          AND ((x."status" = 'PENDING_APPROVAL' AND x."hold_expires_at" > now() AND x."released_at" IS NULL)
            -- The later visits of a repeat are outside those indexes too (never the ones of the booking being moved).
            OR (x."status" = 'CONFIRMED' AND x."series_id" IS NOT NULL AND x."series_id" IS DISTINCT FROM (SELECT o."series_id" FROM "bookings" o WHERE o."id" = ${except}))
            OR (${all} AND x."released_at" IS NULL AND (x."status" = 'CONFIRMED' OR (x."status" = 'PENDING_PAYMENT' AND x."hold_expires_at" > now()))))))`;

/**
 * SQL: this client has as many upcoming bookings of the appointment as it allows (`max_upcoming`): confirmed ones, unpaid
 * holds and requests still waiting, under their account and their address, whichever they book with now.
 */
const manyOf = (appointmentId: number, who: Pick<Booker, 'userId' | 'email'>, except: number) => Prisma.sql`COALESCE((SELECT (
        SELECT count(*) FROM "bookings" x
        WHERE x."appointment_id" = ${appointmentId} AND x."id" <> ${except} AND x."ends_at" > now()
          AND (x."user_id" = ${who.userId}::int OR x."email" = ${who.email} OR x."user_id" IN (SELECT u."id" FROM "users" u WHERE u."email" = ${who.email})
            OR x."email" = (SELECT u."email" FROM "users" u WHERE u."id" = ${who.userId}::int))
          AND (x."status" = 'CONFIRMED' OR (x."status" IN ('PENDING_PAYMENT', 'PENDING_APPROVAL') AND x."hold_expires_at" > now()))
      ) >= ap."max_upcoming" FROM ap WHERE ap."max_upcoming" IS NOT NULL), false)`;

/**
 * Taken BEFORE any host's lock, and only where a client may have so many bookings: two of theirs at once, with different
 * hosts, would otherwise both count the same ones. By their address, so an account and a guest with one address are one client.
 */
export async function lockClient(tx: Prisma.TransactionClient, a: LiveAppointment, who: Pick<Booker, 'userId' | 'email'>): Promise<void> {
  if (a.maxUpcoming === null || (!who.userId && !who.email)) return;
  await backstop(
    () => tx.$executeRaw`
      WITH t AS (SELECT set_config('lock_timeout', ${`${LOCK_WAIT.ms}ms`}, true) AS v)
      SELECT pg_advisory_xact_lock(${CLIENT_LOCK}::int, hashtext(${`${a.id}:`} || COALESCE(${who.email}::text, (SELECT u."email" FROM "users" u WHERE u."id" = ${who.userId}::int), ${String(who.userId ?? '')}::text)))
      FROM t WHERE t.v IS NOT NULL`
  );
}

/**
 * `o.guestEmail`: a guest booker's address. `o.who`: whose other requests count (`o.request`: this is one itself).
 * `o.again`: another visit of a repeat, whose first one was checked.
 * `o.holds`: a client is booking, so times other people are filling the form in for are taken (`mine`: not their own), and
 * those kept from a waiting-list offer count as meetings for every limit, as the page shows it (`isKeptOffer`).
 */
type SeatOptions = {guestEmail?: string | null; covering?: boolean; who?: Booker | null; request?: boolean; again?: boolean; holds?: {mine: string | null} | null};

function seatChecks(a: LiveAppointment, keys: readonly number[], start: Date, end: Date, except: number, o: SeatOptions = {}) {
  const {guestEmail = null, covering = false, who = null, request = false, again = false, holds = null} = o;
  const {lo, hi} = spanOf(a, start, end);
  const seat = Prisma.sql`((${a.id}::bigint << 32) | ${Math.floor(start.getTime() / MINUTE)}::bigint)`;
  const live = Prisma.sql`h."host_id" = k."host" AND h."active" AND (h."hold_until" IS NULL OR h."hold_until" > now()) AND h."booking_id" <> ${except}`;
  const near = Prisma.sql`tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)`;
  const rules = slotRulesOf(a);
  const hosts = isPooled(a) ? a.pool : [{hostLimits: rules.hostLimits ?? null, groups: a.groups}];
  // Which limits there are comes from the cached rules; what they are is read fresh below.
  const own = [rules.limits, ...hosts.map(h => h.hostLimits)];
  const grouped = hosts.some(h => h.groups.length);
  let overLimitSql = Prisma.sql`false`;
  if (own.some(hasLimit) || grouped) {
    const counts = {minutes: own.some(hasMinuteLimit), year: own.some(l => l?.year)};
    // Meetings (distinct seats) that START in the day, week, month and year of `start`, in the appointment's zone.
    const p = periodsOf(dateIn(start, a.timezone), a.timezone);
    const min = (d: Date) => Math.floor(d.getTime() / MINUTE);
    const spans = [p.week, p.month, ...(counts.year ? [p.year] : [])];
    const from = new Date(Math.min(...spans.map(s => s.start.getTime())));
    const to = new Date(Math.max(...spans.map(s => s.end.getTime())));
    const within = (only: Prisma.Sql, period: {start: Date; end: Date}) => Prisma.sql`FILTER (WHERE ${only} AND x."m" >= ${min(period.start)} AND x."m" < ${min(period.end)})`;
    const n = (only: Prisma.Sql, period: {start: Date; end: Date}) => Prisma.sql`count(*) ${within(only, period)}`;
    const sum = (only: Prisma.Sql, period: {start: Date; end: Date}) => (counts.minutes ? Prisma.sql`COALESCE(sum(x."minutes") ${within(only, period)}, 0)` : Prisma.sql`0`);
    const mine = Prisma.sql`x."appt" = ${a.id}`;
    const all = Prisma.sql`true`;
    const adds = Math.round((end.getTime() - start.getTime()) / MINUTE);
    const minutes = counts.minutes
      ? Prisma.sql`max((SELECT EXTRACT(EPOCH FROM b."ends_at" - b."starts_at") / 60 FROM "bookings" b WHERE b."id" = h."booking_id"))::int`
      : Prisma.sql`0`;
    // One limit over several services: this one is in it, and those services together are at its most.
    const groups = grouped
      ? Prisma.sql`OR EXISTS (
        SELECT 1 FROM "limit_groups" g JOIN "limit_group_services" gs ON gs."group_id" = g."id" AND gs."appointment_id" = ${a.id}
        CROSS JOIN LATERAL (
          SELECT ${n(all, p.day)} AS g_day, ${n(all, p.week)} AS g_week, ${n(all, p.month)} AS g_month
          FROM x WHERE x."appt" IN (SELECT o."appointment_id" FROM "limit_group_services" o WHERE o."group_id" = g."id")
        ) c
        WHERE g."host_id" = k."host" AND (c.g_day >= g."max_per_day" OR c.g_week >= g."max_per_week" OR c.g_month >= g."max_per_month")
      )`
      : Prisma.empty;
    // Kept in this same session: joining it is no new meeting. In one people booked already: counted with them (one row a seat).
    const offers = holds
      ? Prisma.sql`UNION ALL
          SELECT sh."seat_key", ${counts.minutes ? heldMinutes(Prisma.sql`sh`) : Prisma.sql`0`}
          FROM "slot_holds" sh
          WHERE sh."host_id" = k."host" AND sh."expires_at" > now() AND sh."token_hash" <> ${holds.mine ?? ''} AND sh."seat_key" <> ${seat}
            AND sh."blocked_from" < ${to}::timestamptz AND sh."blocked_to" > ${from}::timestamptz AND ${isKeptOffer(Prisma.sql`sh`)}`
      : Prisma.empty;
    overLimitSql = Prisma.sql`EXISTS (
      WITH x AS MATERIALIZED (
        SELECT u."seat_key" >> 32 AS "appt", u."seat_key" & ${MINUTE_MASK}::bigint AS "m", max(u."minutes") AS "minutes"
        FROM (
          SELECT h."seat_key", ${minutes} AS "minutes"
          FROM "booking_hosts" h
          WHERE ${live} AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${from}::timestamptz, ${to}::timestamptz)
          GROUP BY h."seat_key"
          ${offers}
        ) u
        GROUP BY u."seat_key"
      )
      SELECT 1 FROM (
        SELECT ${n(mine, p.day)} AS a_day, ${n(mine, p.week)} AS a_week, ${n(mine, p.month)} AS a_month, ${n(mine, p.year)} AS a_year,
          ${n(all, p.day)} AS h_day, ${n(all, p.week)} AS h_week, ${n(all, p.month)} AS h_month, ${n(all, p.year)} AS h_year,
          ${sum(mine, p.day)} AS a_day_min, ${sum(mine, p.week)} AS a_week_min, ${sum(mine, p.month)} AS a_month_min,
          ${sum(all, p.day)} AS h_day_min, ${sum(all, p.week)} AS h_week_min, ${sum(all, p.month)} AS h_month_min
        FROM x
      ) n
      LEFT JOIN "host_profiles" hp ON hp."user_id" = k."host"
      WHERE n.a_day >= ap."max_per_day" OR n.a_week >= ap."max_per_week" OR n.a_month >= ap."max_per_month"
        OR n.h_day >= hp."max_per_day" OR n.h_week >= hp."max_per_week" OR n.h_month >= hp."max_per_month"
        ${counts.year ? Prisma.sql`OR n.a_year >= ap."max_per_year" OR n.h_year >= hp."max_per_year"` : Prisma.empty}
        ${
          counts.minutes
            ? Prisma.sql`OR n.a_day_min + ${adds}::int > ap."max_minutes_per_day" OR n.a_week_min + ${adds}::int > ap."max_minutes_per_week" OR n.a_month_min + ${adds}::int > ap."max_minutes_per_month"
        OR n.h_day_min + ${adds}::int > hp."max_minutes_per_day" OR n.h_week_min + ${adds}::int > hp."max_minutes_per_week" OR n.h_month_min + ${adds}::int > hp."max_minutes_per_month"`
            : Prisma.empty
        }
        ${groups}
    )`;
  }
  const dup = guestEmail
    ? Prisma.sql`(NOT (SELECT "allow_repeat" FROM ap) AND EXISTS (
        SELECT 1 FROM "users" u JOIN "bookings" x ON x."user_id" = u."id"
        WHERE u."email" = ${guestEmail} AND x."appointment_id" = ${a.id} AND x."ends_at" > now()
          AND (x."status" = 'CONFIRMED' OR (x."status" = 'PENDING_PAYMENT' AND x."hold_expires_at" > now()))))`
    : Prisma.sql`false`;
  const dupRequest = who && !again ? upcomingOf(a.id, who, request, except) : Prisma.sql`false`;
  const heldBy = Prisma.sql`"slot_holds" sh WHERE sh."host_id" = k."host" AND sh."expires_at" > now() AND sh."token_hash" <> ${holds?.mine ?? ''}`;
  const held = holds ? Prisma.sql`(SELECT count(*) FROM ${heldBy} AND sh."seat_key" = ${seat})::int` : Prisma.sql`0`;
  const heldClash = holds
    ? Prisma.sql`OR EXISTS (SELECT 1 FROM ${heldBy} AND sh."seat_key" <> ${seat} AND sh."blocked_from" < ${hi}::timestamptz AND sh."blocked_to" > ${lo}::timestamptz)`
    : Prisma.empty;
  const current = isPooled(a)
    ? Prisma.sql`EXISTS (SELECT 1 FROM "appointment_hosts" m WHERE m."appointment_id" = ${a.id} AND m."user_id" = k."host" AND m."active") AND ${takesBookings(Prisma.sql`k."host"`)}`
    : covering
      ? takesBookings(Prisma.sql`k."host"`)
      : Prisma.sql`(ap."host_id" IS NOT DISTINCT FROM ${a.hostId}::int
          AND (ap."host_id" IS NULL OR ${takesBookings(Prisma.sql`ap."host_id"`)}))`;
  const ctes = Prisma.sql`
    ap AS (SELECT "capacity", "max_per_day", "max_per_week", "max_per_month", "max_per_year",
      "max_minutes_per_day", "max_minutes_per_week", "max_minutes_per_month", "cancel_cutoff_min", "host_id", "allow_repeat", "max_upcoming", "allow_move", "move_past_days", "members_only", ${pausedSql()} AS "paused" FROM "appointments" WHERE "id" = ${a.id}),
    s AS (
      SELECT k."host", ap."capacity",
        (SELECT count(*) FROM "booking_hosts" h WHERE ${live} AND h."seat_key" = ${seat} AND ${near})::int AS taken,
        EXISTS (SELECT 1 FROM "booking_hosts" h WHERE ${live} AND h."seat_key" <> ${seat} AND ${near})
          OR EXISTS (
            SELECT 1 FROM "busy_blocks" bb
            WHERE bb."host_id" = k."host" AND tstzrange(bb."starts_at", bb."ends_at") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)
              AND ${blocksService(a.id, Prisma.sql`bb`)}
          ) ${heldClash} AS clash,
        ${held} AS held,
        ${overLimitSql} AS over,
        -- Still this appointment's host (or an active pool member), read fresh under the lock: a booking made
        -- from a cached appointment while its host was being changed, or has left, never lands on the old host.
        ${current} AS current
      FROM unnest(${[...keys]}::int[]) AS k("host") CROSS JOIN ap
    ),
    chk AS (
      SELECT bool_and(s.taken + s.held < s."capacity" AND s.current) AS has_seat, bool_or(s.clash) AS clash, bool_or(s.taken = 0 AND s.over) AS over_limit, (${dup} OR ${dupRequest}) AS dup, ${who ? manyOf(a.id, who, except) : Prisma.sql`false`} AS many, (SELECT "paused" FROM ap) AS paused
      FROM s
    )`;
  return {ctes, lo, hi, seat};
}

/** What these hosts still have here: the bookings to hand over, and the one-host services that stop. Two reads, together. */
async function leftBehind(db: PrismaClient, ids: number[]): Promise<HostLeaving> {
  if (!ids.length) return {upcoming: 0, next: [], services: []};
  const [rows, services] = await Promise.all([
    db.booking.findMany({
      where: {
        endsAt: {gt: new Date()},
        // A request that offers several times keeps none of them: it has a host, but no time of theirs yet.
        OR: [{status: {in: ['CONFIRMED', 'PENDING_APPROVAL']}, hosts: {some: {hostId: {in: ids}, active: true}}}, {status: 'PENDING_APPROVAL', hostId: {in: ids}}],
      },
      select: {id: true, startsAt: true, firstName: true, lastName: true, appointment: {select: {title: true}}},
      orderBy: [{startsAt: 'asc'}, {id: 'asc'}],
      take: 100,
    }),
    db.appointment.findMany({where: {hostId: {in: ids}, assignment: 'SINGLE', status: 'LIVE', oneOff: false}, select: {id: true, title: true, templateId: true}, orderBy: {title: 'asc'}, take: 100}),
  ]);
  return {
    upcoming: rows.length,
    next: rows.slice(0, 5).map(r => ({id: r.id, startsAt: r.startsAt.toISOString(), name: [r.firstName, r.lastName].filter(Boolean).join(' ') || 'A client', title: r.appointment.title})),
    services: services.map(({templateId, ...s}) => ({...s, copy: templateId !== null})),
  };
}

/** Who is booking, and the time they want. */
type Booker = {userId: number | null; email: string | null; start: Date; claimed?: number | null};

/**
 * SQL (common table expressions): frees the holds that ran out on these calendars where they would be in
 * the way of [lo, hi) (the exclusion constraint can't look at the clock), and the booker's own lapsed
 * (or left) holds on this appointment (so the "one per email" index lets them book again; a round-robin one gives
 * its count back). Only while `gate` is true (round robin: the try-lock was won).
 */
function freeHolds(a: LiveAppointment, keys: readonly number[], lo: Date, hi: Date, who: Booker | null, gate = Prisma.sql`true`) {
  const mine = who
    ? Prisma.sql`
      mine AS (
        UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'payment_timeout', "cancelled_at" = now(),
          "hold_expires_at" = NULL, "version" = "version" + 1, "updated_at" = now()
        WHERE "status" = 'PENDING_PAYMENT' AND "appointment_id" = ${a.id} AND ("user_id" = ${who.userId}::int OR "email" = ${who.email} OR "id" = ${who.claimed ?? null}::int)
          -- Or their own hold still running: they left the checkout and book again. (Its payment, should it still arrive,
          -- confirms it and lets this new hold go, else it is a refund owed: payments-hooks.ts.) Where a client may book
          -- several times, only the hold on this same time.
          -- A guest's running hold is let go only from the browser that made it (claims.ts), never by typing their address.
          -- One its host approved is never let go by booking again: it is theirs to pay, or to take back.
          AND ("hold_expires_at" < now() OR ("pay_asked_at" IS NULL AND ("user_id" = ${who.userId}::int OR "id" = ${who.claimed ?? null}::int)
            AND ("starts_at" = ${who.start} OR NOT (SELECT "allow_repeat" FROM "appointments" WHERE "id" = ${a.id}))))
          AND ${gate}
        RETURNING "id", "version", "pay_asked_at"
      ),
      ${releaseHosts(Prisma.sql`mine`)},
      ${linkUsesBack(Prisma.sql`mine`)},
      -- One its host had approved: they are told it wasn't paid in time, as in the cleanup.
      told AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM mine WHERE "pay_asked_at" IS NOT NULL)`)}),
      -- The booker's own bookings of this appointment whose meeting has ended: released from "one upcoming
      -- booking per person" (the partial unique indexes skip them), so a repeat client books again.
      released AS (
        UPDATE "bookings" SET "released_at" = now()
        WHERE "appointment_id" = ${a.id} AND ("user_id" = ${who.userId}::int OR "email" = ${who.email})
          AND "status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND "released_at" IS NULL AND "ends_at" <= now() AND ${gate}
        RETURNING "id"
      ),`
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
      -- Checked again on h itself: the statement's snapshot may predate the lock, and only h's own
      -- conditions are re-read when its row was changed meanwhile (a late payment confirmed it).
      WHERE h."booking_id" = f."booking_id" AND h."host_id" = f."host_id" AND h."active" AND h."hold_until" <= now()
        AND ${gate} ${notMine}
      RETURNING h."booking_id"
    )`;
}

/** The gate of a sweep that runs in the same statement as its lock (CTE `l`): true once the lock is held. */
const LOCKED = Prisma.sql`EXISTS (SELECT 1 FROM l)`;

/**
 * SQL: blocking locks on `keys` (CTE `l`), then the hold sweep `free` (built with `LOCKED` as its gate),
 * in ONE statement. Safe although its snapshot is taken before the lock is granted: the sweep only
 * frees holds that ran out, and every condition it relies on is on the row it updates, so a row the
 * previous lock holder changed is re-read before it is touched (READ COMMITTED). Rows written after the
 * snapshot are new and not lapsed. The seat check runs in the NEXT statement, with a fresh snapshot.
 */
// The main query reads `l`, so the lock is taken first: the data-modifying CTEs nobody reads run after it.
// The wait for the lock is bounded (`lock_timeout`, set first in the same statement, for this transaction
// only): a host so busy that the wait passes it answers "busy, try again" (`Refused('busy')`, 503) instead of
// holding the request until the transaction's own timeout (15 s) and failing it as an error.
const lockAndSweep = (keys: readonly number[], free: Prisma.Sql) =>
  Prisma.sql`WITH t AS (SELECT set_config('lock_timeout', ${`${LOCK_WAIT.ms}ms`}, true) AS v),
    -- t.v read inside: the lock is asked for only after the timeout is set.
    l AS (SELECT x.* FROM t CROSS JOIN LATERAL (${lockAll(keys)} WHERE t.v IS NOT NULL) x),
    ${free} SELECT (SELECT count(*) FROM l)`;

/** How long a booking waits for a busy host's lock (tests shorten it). */
export const LOCK_WAIT = {ms: 8000};

/** Postgres gave up waiting for a lock (`55P03`, `lock_timeout`). */
const isLockTimeout = (error: unknown) => {
  const e = error as {meta?: {code?: unknown; driverAdapterError?: {cause?: {originalCode?: unknown}}}; message?: unknown} | null;
  return e?.meta?.code === '55P03' || e?.meta?.driverAdapterError?.cause?.originalCode === '55P03' || (typeof e?.message === 'string' && /55P03|lock timeout/i.test(e.message));
};

/** The backstop: another path made the time overlap after all (`23P01`) → refused as taken. */
export async function backstop<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isOverlapError(error)) throw new Refused('slot');
    if (isLockTimeout(error)) throw new Refused('busy');
    throw error;
  }
}

/**
 * Blocking locks on `keys` with the hold sweep (`free`, gated by `LOCKED`), then the CTE: two statements
 * in one transaction (or the caller's), its row. Two round trips while the hosts are locked, not three.
 */
async function underLocks(db: Db, a: LiveAppointment, keys: readonly number[], free: Prisma.Sql, cte: Prisma.Sql): Promise<CheckRow | undefined> {
  const locked = lockAndSweep(keys, free);
  return backstop(async () => {
    if (isClient(db)) {
      const [, rows] = await db.$transaction([db.$executeRaw(locked), db.$queryRaw<CheckRow[]>(cte)]);
      return rows[0];
    }
    // Already inside a transaction (an idempotent attempt): the locks last until it commits.
    await db.$executeRaw(locked);
    return (await db.$queryRaw<CheckRow[]>(cte))[0];
  });
}

/**
 * Round robin, race-safe (design §4): the free hosts in `order`, each behind `pg_try_advisory_xact_lock`
 * (one statement with its hold sweep): a host someone else is booking right now is skipped, never
 * waited for, so round robin can't deadlock. The first whose CTE takes the seat wins; all taken or
 * locked → `Refused` (409 "just taken"). One transaction (or the caller's). `fixed`: hosts every booking has: theirs and
 * the free hosts' locks are waited for instead, all in one statement and ascending, as a collective booking takes them.
 */
async function firstFree(
  db: Db,
  a: LiveAppointment,
  order: readonly number[],
  span: {lo: Date; hi: Date},
  who: Booker | null,
  cte: (key: number) => Prisma.Sql,
  viaLink = false,
  spends: Spent | null = null,
  fixed: readonly number[] = []
): Promise<number> {
  if (!order.length) throw new Refused('slot');
  return backstop(() =>
    inTransaction(db, async tx => {
      let last: Refused['reason'] = 'slot';
      /** Hosts someone else was booking right then (try-lock lost): not known to be taken. */
      const busy: number[] = [];
      /** The highest host whose lock this transaction holds. */
      let held = -Infinity;
      const tryHost = async (key: number): Promise<number | null> => {
        const row = (await tx.$queryRaw<CheckRow[]>(cte(key)))[0];
        if (row?.id) return row.id;
        if (row?.paused) throw new Refused('paused');
        const bad = (spends ? spentRefusal(row, spends) : null) ?? (viaLink ? linkRefusal(row) : null);
        if (bad) throw bad;
        if (row?.many) throw new Refused('many');
        if (row?.dup) throw new Refused('already');
        if (!viaLink && row?.has_seat && !row.clash && !row.over_limit) throw new Refused('changed');
        if (row?.over_limit) last = 'limit';
        return null;
      };
      const tries = order.slice(0, ROUND_ROBIN_TRIES);
      if (fixed.length) {
        const keys = [...fixed, ...tries];
        await tx.$executeRaw(lockAndSweep(keys, freeHolds(a, keys, span.lo, span.hi, who, LOCKED)));
        for (const key of tries) {
          const id = await tryHost(key);
          if (id) return id;
        }
        throw new Refused(last);
      }
      for (const key of tries) {
        const [k1, k2] = lockArgs(key);
        const [lock] = await tx.$queryRaw<{got: boolean}[]>`
          WITH l AS (SELECT pg_try_advisory_xact_lock(${k1}::int, ${k2}::int) AS got),
          ${freeHolds(a, [key], span.lo, span.hi, who, Prisma.sql`(SELECT got FROM l)`)}
          SELECT got FROM l`;
        if (!lock?.got) {
          busy.push(key);
          continue;
        }
        held = Math.max(held, key);
        const id = await tryHost(key);
        if (id) return id;
      }
      // Every host tried was taken or busy. A busy one is only being booked by someone else, maybe at
      // another time: wait for it (in ranked order) instead of answering "just taken". No deadlock:
      // only a host above every lock held is waited for, the same ascending order collective bookings use.
      for (const key of busy) {
        if (key <= held) continue;
        await tx.$executeRaw(lockAndSweep([key], freeHolds(a, [key], span.lo, span.hi, who, LOCKED)));
        held = key;
        const id = await tryHost(key);
        if (id) return id;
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
  const free = row.has_seat && !row.clash && !row.over_limit && !row.dup && !row.many;
  return free ? new Refused('link_used') : null;
}

/** With a package or a coupon and the time was free, but nothing was booked: no visit or use could be taken (or the link was used meanwhile: the route looks). */
const spentRefusal = (row: CheckRow | undefined, spends: Spent): Refused | null =>
  row?.has_seat && !row.clash && !row.over_limit && !row.dup && !row.many && (row.link === null || row.link === undefined || row.link === 'ok') ? new Refused(spends) : null;

const refusal = (row: CheckRow | undefined, viaLink = false, spends: Spent | null = null): Refused =>
  (row?.paused ? new Refused('paused') : null) ??
  (spends ? spentRefusal(row, spends) : null) ??
  (viaLink ? linkRefusal(row) : null) ??
  new Refused(row?.many ? 'many' : row?.dup ? 'already' : row?.over_limit ? 'limit' : row?.has_seat && !row.clash ? 'changed' : 'slot');

/**
 * Round robin's order for a meeting at `start` (read fresh, ONE query: the pool's intervals and counts):
 * the free hosts that may be given it (`EQUAL`: not 3+ ahead), by priority, then least recently given
 * one, then at random. With fixed hosts: only when all of them are free too. `keep`: a booking being moved stays with its host when that host is free then.
 */
async function roundRobinOrder(db: Db, a: LiveAppointment, start: Date, end: Date, now: Date, except = 0, keep: number | null = null): Promise<number[]> {
  const loaded = await loadIntervals(db as PrismaClient, a, {start, end}, except);
  const rules = slotRulesOf(a, Math.round((end.getTime() - start.getTime()) / MINUTE));
  const members = poolMembers(a, loaded);
  const fixed = fixedKeysOf(a).length ? members.filter(m => m.fixed) : null;
  const freeAt = (who: typeof members) => (fixed ? freeRotatingAt(rules, [...fixed, ...who.filter(m => !m.fixed)], loaded.intervals, start, now) : freeHostsAt(rules, who, loaded.intervals, start, now));
  const free = new Set(freeAt(members));
  const turns = rotatingOf(a);
  const standings = loaded.standings.filter(s => turns.some(p => p.userId === s.userId));
  const ranked = rankHosts(standings.filter(s => free.has(s.userId)), Math.random, a.rrMode === 'SHARE' ? standings : null).map(s => s.userId);
  const keeps = keep && turns.find(p => p.userId === keep);
  if (keeps && freeAt([memberOf(keeps, loaded.years)]).length) return [keep, ...ranked.filter(k => k !== keep)];
  // Chosen next to the booking's own old time (the client's page shows it as taken): `isOffered` allowed it, so do we.
  if (!ranked.length && except && a.startTimes === 'FIT') return roundRobinOrder(db, a, start, end, now, 0, keep);
  return ranked;
}

/** The hosts from whom nobody loses a time or a place kept for them, before the others; each part in its order. */
async function unheldFirst(db: Db, a: LiveAppointment, order: readonly number[], start: Date, end: Date): Promise<number[]> {
  const loaded = await loadIntervals(db as PrismaClient, a, {start, end}, 0, true);
  const rules = slotRulesOf(a, Math.round((end.getTime() - start.getTime()) / MINUTE));
  const members = poolMembers(a, loaded);
  const free = new Set((fixedKeysOf(a).length ? freeRotatingAt : freeHostsAt)(rules, members, loaded.intervals, start, new Date()));
  return [...order.filter(k => free.has(k)), ...order.filter(k => !free.has(k))];
}

/**
 * Inserts the booking and its interval(s) if the seat is still free and no limit is reached; its id,
 * else `Refused`. One host: its lock. Collective: every pool host's lock (ascending) and ONE statement
 * that checks them all and writes a `booking_hosts` row per host. Round robin: `firstFree`, and the
 * winner's count (+1, `last_assigned_at`) in the same statement.
 */
export async function insertIfFree(db: Prisma.TransactionClient, a: LiveAppointment, b: NewBooking): Promise<number> {
  const who: Booker = {userId: b.userId, email: b.email, start: b.start, claimed: b.claimed};
  await lockClient(db, a, who);
  const request = b.status === 'PENDING_APPROVAL';
  const offers = b.offers && b.offers.length > 1 ? b.offers : null;
  const insert = (keys: readonly number[], bookingHost: number | null, roundRobin: boolean) => {
    const {ctes, lo, hi, seat} = seatChecks(a, keys, b.start, b.end, 0, {guestEmail: b.userId || b.series?.again ? null : b.email, who, request, again: b.series?.again, holds: b.staff ? null : {mine: b.holdHash ?? null}});
    const now = new Date();
    const counted = roundRobin ? now : null;
    // A paused service: decided here, under the locks, for every way a client books. Staff still may.
    const paused = b.staff ? Prisma.sql`false` : Prisma.sql`chk.paused`;
    const free = Prisma.sql`chk.has_seat AND NOT chk.clash AND NOT chk.over_limit AND NOT chk.dup AND NOT chk.many AND NOT ${paused}`;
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
          id: Prisma.sql`(SELECT "id" FROM lk)`,
          state: Prisma.sql`(SELECT CASE WHEN l."uses" >= l."max_uses" THEN 'used' WHEN l."expires_at" <= now() THEN 'expired' ELSE 'ok' END
        FROM "one_off_links" l WHERE l."token_hash" = ${b.linkHash} AND l."appointment_id" = ${a.id})`,
        }
      : {cte: Prisma.empty, gate: Prisma.empty, state: Prisma.sql`NULL::text`, id: Prisma.sql`NULL::int`};
    const visit = b.packageId && b.userId ? takeVisit(b.packageId, b.userId, a.id, lastOf(b.start, b.offers), Prisma.sql`(SELECT ${free} ${link.gate} FROM chk)`) : null;
    const member = b.membership ? takeMemberVisit(b.membership.id, b.membership.who, a.id, lastOf(b.start, b.offers), Prisma.sql`(SELECT ${free} ${link.gate} FROM chk)`) : null;
    const coupon = b.couponId ? takeCoupon(b.couponId, a.id, b.priceKey, Prisma.sql`(SELECT ${free} ${link.gate} FROM chk)`) : null;
    const sql = Prisma.sql`
      WITH ${ctes},
      ${link.cte}
      ${visit?.cte ?? Prisma.empty}
      ${member?.cte ?? Prisma.empty}
      ${coupon?.cte ?? Prisma.empty}
      b AS (
        INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "user_id", "email", "first_name", "last_name",
          "status", "timezone", "answers", "price_key", "hold_expires_at", "host_id", "location_kind", "location_value", "one_off_link_id", "created_by_id", "host_note", "utm", "due_minor", "due_currency", "client_package_id", "membership_use_id", "coupon_id", "text_phone", "text_yes_at", "hosts_chosen", "series_id", "series_position", "released_at", "locale", "created_at", "updated_at")
        SELECT ${a.id}, ${b.start}, ${b.end}, ${b.userId}::int, ${b.email}, ${b.firstName}, ${b.lastName},
          ${b.status}, ${b.timezone}, ${JSON.stringify(b.answers)}::jsonb, ${b.priceKey}, ${b.holdExpiresAt}::timestamptz, ${bookingHost}::int,
          ${b.location.kind}, ${roundRobin ? placeWith(a.id, bookingHost!, b.location) : Prisma.sql`${b.location.value}`}, ${link.id}, ${b.staff?.createdById ?? null}::int, ${b.staff?.note ?? null}, ${b.utm ? JSON.stringify(b.utm) : null}::jsonb, ${b.due?.minor ?? null}::int, ${b.due?.currency ?? null}, ${visit ? b.packageId! : null}::int, ${member?.id ?? Prisma.sql`NULL::int`}, ${b.couponId ?? null}::int, ${b.textPhone ?? null}, ${b.textPhone ? now : null}::timestamptz, ${a.chosen === true}, ${b.series?.id ?? null}::int, ${b.series?.position ?? null}::smallint,
          -- Several bookings per person allowed (or more visits of one repeat): made already released from the "one upcoming" indexes.
          (SELECT CASE WHEN "allow_repeat" OR ${b.series?.again === true} THEN ${now}::timestamptz END FROM ap), ${b.locale ?? null}, ${now}, ${now}
        FROM chk WHERE ${free} ${link.gate} ${visit?.gate ?? Prisma.empty} ${member?.gate ?? Prisma.empty} ${coupon?.gate ?? Prisma.empty}
        RETURNING "id", "version", "status"
      ),
      hb AS (
        INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active", "hold_until", "counted_at")
        -- Several times offered: none is kept, the host picks one and takes it then.
        SELECT b."id", k."host", ${a.id}, ${lo}, ${hi}, ${seat}, ${!offers}, ${b.holdExpiresAt}::timestamptz, CASE WHEN k."host" = ${bookingHost}::int THEN ${counted}::timestamptz END
        FROM b CROSS JOIN unnest(${[...keys]}::int[]) AS k("host")
        RETURNING "booking_id"
      ),${visit?.entry ?? Prisma.empty}${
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
      }${
        offers
          ? Prisma.sql`
      ofr AS (
        INSERT INTO "booking_offers" ("booking_id", "position", "starts_at")
        SELECT b."id", o."position" - 1, o."starts_at"
        FROM b CROSS JOIN unnest(${offers}::timestamptz[]) WITH ORDINALITY AS o("starts_at", "position")
        RETURNING "booking_id"
      ),`
          : Prisma.empty
      }${
        b.holdHash
          ? Prisma.sql`
      -- The time it was kept for is booked now.
      sh AS (DELETE FROM "slot_holds" WHERE "token_hash" = ${b.holdHash} AND EXISTS (SELECT 1 FROM b) RETURNING 1),`
          : Prisma.empty
      }
      ${
        roundRobin
          ? Prisma.sql`rr AS (
        UPDATE "appointment_hosts" SET "rr_count" = "rr_count" + 1, "last_assigned_at" = ${now}
        WHERE "appointment_id" = ${a.id} AND "user_id" = ${bookingHost} AND EXISTS (SELECT 1 FROM b)
        RETURNING "user_id"
      ),`
          : Prisma.empty
      }
      -- Its effects (meeting, emails, reminder) are queued with it; a paid one's once it is paid.
      fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM b WHERE "status" IN ('CONFIRMED', 'PENDING_APPROVAL'))`)})
      SELECT (SELECT "id" FROM b) AS id, chk.has_seat, chk.clash, chk.over_limit, chk.dup, chk.many, ${paused} AS paused, ${link.state} AS link FROM chk`;
    return {sql, lo, hi};
  };

  if (isRotating(a.assignment)) {
    // Inside the caller's transaction when there is one: a replayed key never reaches here.
    const ranked = await roundRobinOrder(db, a, b.start, b.end, new Date());
    // Staff may book over a time kept for a client: a host without one goes first.
    const order = b.staff && ranked.length > 1 ? await unheldFirst(db, a, ranked, b.start, b.end) : ranked;
    const fixed = fixedKeysOf(a);
    return firstFree(db, a, order, spanOf(a, b.start, b.end), who, key => insert([...fixed, key], key, true).sql, b.linkHash !== null, spentBy(b), fixed);
  }
  const keys = calendarKeysOf(a);
  if (!keys.length) throw new Refused('slot');
  const {sql, lo, hi} = insert(keys, isPooled(a) ? organizerOf(a) : a.hostId, false);
  const row = await underLocks(db, a, keys, freeHolds(a, keys, lo, hi, who, LOCKED), sql);
  if (!row?.id) throw refusal(row, b.linkHash !== null, spentBy(b));
  return row.id;
}

/**
 * Moves a CONFIRMED booking if the new seat is free, no limit is reached and the old start is past the
 * cutoff, in ONE statement: the booking (version + 1, its host, `rescheduled_at` for analytics) and its interval(s). One host: its lock.
 * Collective: every pool host's lock; the booking's rows follow the pool as it is now. Round robin: its
 * host keeps it when free at the new time, else the next free host by the usual order takes it (the
 * count moves with it: −1 for the old host when it was counted since the reset, +1 for the new one).
 * Only the version the caller read is moved: of two changes at once, the second is refused (`changed`).
 * When the host changes, the one before is kept in `handed_from_host_id` until both have been told.
 * `staff`: they move it at any time until it ends (no cutoff), also to another host at the same time;
 * `covering`: that host isn't the appointment's own. `approve`: a request is confirmed instead, at its own time or at
 * one of those the client offered: the same checks, and it wasn't "moved". `payBy`: it isn't confirmed yet, its time is kept
 * until then for the client to pay (approve-pay.ts). `free`: nothing is to pay for it any more, and its coupon gets its use back.
 * `past`: the client moves a visit that is over (`move_past_days`); it becomes an upcoming booking of theirs again, so the
 * rules about those count too.
 */
export async function moveIfFree(
  db: Db,
  a: LiveAppointment,
  booking: {id: number; hostId: number | null; version: number},
  start: Date,
  end: Date,
  timezone: string | null,
  staff: {covering: boolean; approve?: boolean; payBy?: Date | null; free?: boolean} | null = null,
  past: Booker | null = null
): Promise<void> {
  if (past && a.maxUpcoming !== null && isClient(db)) {
    return db.$transaction(async tx => {
      await lockClient(tx, a, past);
      await moveIfFree(tx, a, booking, start, end, timezone, staff, past);
    });
  }
  const approve = staff?.approve === true;
  const payBy = (approve && staff?.payBy) || null;
  const free = approve && staff?.free === true;
  const move = (keys: readonly number[], bookingHost: number | null, roundRobin: boolean) => {
    const {ctes, lo, hi, seat} = seatChecks(a, keys, start, end, booking.id, {covering: staff?.covering, holds: staff ? null : {mine: null}, who: past, request: past !== null});
    /** Rotating: the one whose turn it is (the fixed hosts are never counted). */
    const key = bookingHost ?? keys[0]!;
    const counted = roundRobin ? Prisma.sql`CASE WHEN k."host" = ${key} THEN now() END` : Prisma.sql`NULL::timestamptz`;
    const sql = Prisma.sql`
      WITH ${ctes},
      m AS (
        UPDATE "bookings" SET "starts_at" = ${start}, "ends_at" = ${end}, "timezone" = COALESCE(${timezone}, "timezone"),
          "status" = ${payBy ? 'PENDING_PAYMENT' : 'CONFIRMED'}, "hold_expires_at" = ${payBy}::timestamptz,
          "pay_asked_at" = CASE WHEN ${payBy !== null} THEN now() ELSE "pay_asked_at" END,
          ${free ? Prisma.sql`"price_key" = NULL, "coupon_id" = NULL,` : Prisma.empty}
          "attending_at" = CASE WHEN "starts_at" = ${start} THEN "attending_at" END,
          -- Asked to choose a new time: one was chosen. And nobody has missed the new one.
          "move_asked_at" = CASE WHEN "starts_at" = ${start} THEN "move_asked_at" END,
          "host_no_show_at" = CASE WHEN "starts_at" = ${start} THEN "host_no_show_at" END,
          "approved_at" = CASE WHEN ${approve && !payBy} THEN now() ELSE "approved_at" END,
          "released_at" = CASE WHEN ${approve} AND (SELECT "allow_repeat" FROM ap) THEN COALESCE("released_at", now()) ELSE "released_at" END,
          "handed_from_host_id" = CASE WHEN ${approve} THEN NULL WHEN "host_id" IS DISTINCT FROM ${bookingHost}::int THEN COALESCE("handed_from_host_id", "host_id") ELSE "handed_from_host_id" END,
          ${roundRobin ? Prisma.sql`"location_value" = ${placeAfter(a.id, bookingHost!)},` : Prisma.empty}
          "host_id" = ${bookingHost}::int, "version" = "version" + 1, "updated_at" = now(),
          -- Handed over at the same time: it wasn't moved.
          "reminder_sent_at" = CASE WHEN "starts_at" = ${start} THEN "reminder_sent_at" END,
          "rescheduled_at" = CASE WHEN ${approve} OR "starts_at" = ${start} THEN "rescheduled_at" ELSE now() END
        WHERE "id" = ${booking.id} AND "status" = ${approve ? 'PENDING_APPROVAL' : 'CONFIRMED'} AND "version" = ${booking.version}
          AND ${
            approve
              ? Prisma.sql`"hold_expires_at" > now() AND ${start}::timestamptz > now()`
              : staff
              ? Prisma.sql`"ends_at" > now()`
              : past
                ? // Over, for no longer than the appointment allows; never one that was paid for, or that they replaced since.
                  Prisma.sql`"ends_at" <= now() AND "ends_at" > now() - make_interval(days => (SELECT "move_past_days" FROM ap)) AND (SELECT "allow_move" AND NOT "members_only" AND NOT "paused" FROM ap)
                    AND "price_key" IS NULL AND "checkout_id" IS NULL AND "client_package_id" IS NULL AND "membership_use_id" IS NULL AND ("released_at" IS NULL OR (SELECT "allow_repeat" FROM ap))
                    AND NOT EXISTS (SELECT 1 FROM "booking_syncs" rs WHERE rs."booking_id" = ${booking.id} AND rs."target" = ${PLATFORM_MEETING} AND rs."status" = 'active'
                      AND rs."recording_for" IS NOT NULL AND COALESCE(rs."recording_state", '') NOT IN ('none', 'gone'))`
                : // The invitee's cutoff, read fresh from the appointment (null = 240 minutes); asked by the host, until it ends.
                  Prisma.sql`(("move_asked_at" IS NOT NULL AND "ends_at" > now())
                    OR (${memberLasts(start)} AND (SELECT "allow_move" FROM ap) AND "starts_at" > now() + make_interval(mins => COALESCE((SELECT "cancel_cutoff_min" FROM ap), ${L.changeCutoffMin}))))`
          }
          AND (SELECT chk.has_seat AND NOT chk.clash AND NOT chk.over_limit AND NOT chk.dup AND NOT chk.many FROM chk)
        RETURNING "id", "version"
      ),
      ${
        free
          ? Prisma.sql`cu AS (
        UPDATE "coupons" SET "uses" = GREATEST("uses" - 1, 0)
        WHERE "id" = (SELECT o."coupon_id" FROM "bookings" o WHERE o."id" = ${booking.id}) AND EXISTS (SELECT 1 FROM m)
        RETURNING "id"
      ),`
          : Prisma.empty
      }
      came AS (
        UPDATE "booking_guests" SET "no_show_at" = NULL
        WHERE "booking_id" IN (SELECT "id" FROM m) AND "no_show_at" IS NOT NULL AND EXISTS (SELECT 1 FROM "bookings" o WHERE o."id" = ${booking.id} AND o."starts_at" <> ${start})
        RETURNING "booking_id"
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
          "seat_key" = ${seat}, "active" = true, "hold_until" = ${payBy}::timestamptz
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
        INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active", "counted_at", "hold_until")
        SELECT m."id", k."host", ${a.id}, ${lo}, ${hi}, ${seat}, true, ${counted}, ${payBy}::timestamptz
        FROM m CROSS JOIN unnest(${[...keys]}::int[]) AS k("host")
        WHERE NOT EXISTS (SELECT 1 FROM "booking_hosts" x WHERE x."booking_id" = m."id" AND x."host_id" = k."host")
        RETURNING "booking_id"
      )
      SELECT (SELECT "id" FROM m) AS id, chk.has_seat, chk.clash, chk.over_limit, chk.dup, chk.many FROM chk`;
    return {sql, lo, hi};
  };

  if (isRotating(a.assignment)) {
    const order = await roundRobinOrder(db, a, start, end, new Date(), booking.id, booking.hostId);
    const fixed = fixedKeysOf(a);
    await firstFree(db, a, order, spanOf(a, start, end), null, key => move([...fixed, key], key, true).sql, false, null, fixed);
    return;
  }
  const keys = calendarKeysOf(a);
  if (!keys.length) throw new Refused('slot');
  const {sql, lo, hi} = move(keys, isPooled(a) ? organizerOf(a) : a.hostId, false);
  const row = await underLocks(db, a, keys, freeHolds(a, keys, lo, hi, null, LOCKED), sql);
  if (!row?.id) throw refusal(row);
}

/**
 * True when each of `starts` is one of the appointment's start times right now for a meeting of `durationMin` (hours,
 * notice, window). From the rules alone, no database; except where start times fit around other meetings (`FIT`), which
 * reads them once. `except`: a booking being moved, whose own time may or may not have been in the way when it was chosen.
 */
export async function isOffered(db: PrismaClient, a: LiveAppointment, starts: readonly Date[], now: Date, durationMin: number, except = 0): Promise<boolean> {
  const rules = slotRulesOf(a, durationMin);
  if (a.startTimes !== 'FIT') return starts.every(s => isStart(rules, [], s, now));
  const at = starts.map(s => s.getTime());
  // Before anything is read: a start no rule could allow (its notice, or years away).
  const {opens, closes} = bookingSpan(rules, now);
  if (at.some(t => t < opens || t >= closes)) return false;
  const range = {start: new Date(Math.min(...at)), end: new Date(Math.max(...at) + durationMin * MINUTE)};
  const fits = async (skip: number) => {
    const {intervals} = await loadIntervals(db, a, range, skip);
    // Round robin: one of its hosts' own times (with the fixed ones'). Collective: around everybody's meetings.
    const fixed = fixedKeysOf(a).flatMap(k => intervals.get(k) ?? []);
    const around = isRotating(a.assignment) ? rotatingOf(a).map(p => [...fixed, ...(intervals.get(p.userId) ?? [])]) : [[...intervals.values()].flat()];
    return starts.every(s => around.some(list => isStart(rules, list, s, now)));
  };
  return (await fits(except)) || (except > 0 && (await fits(0)));
}

/* ------------------------------- input ------------------------------- */

type Answers = NewBooking['answers'];

/**
 * The booking form's answers, checked against the appointment's questions. A follow-on question whose condition isn't met
 * was never asked: nothing sent for it is kept, or missed.
 */
export function parseAnswers(questions: LiveAppointment['questions'], raw: unknown, t: Say = english): {answers: Answers; fields: Fields} {
  const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const answers: Answers = [];
  const fields: Fields = {};
  /** What each question was answered, by place; null = not asked. */
  const said: (string[] | null)[] = [];
  for (const [place, q] of questions.entries()) {
    said[place] = null;
    if (!isAsked(q, said)) continue;
    said[place] = [];
    const key = `answers.${q.id}`;
    const value = given[String(q.id)];
    const base = {questionId: q.id, label: q.label, kind: q.kind};
    if (q.kind === 'checkbox') {
      const checked = value === true || value === 'true';
      said[place] = [checked ? 'Yes' : 'No'];
      if (q.required && !checked) fields[key] = t('form.tick');
      else if (value !== undefined) answers.push({...base, value: checked ? 'Yes' : 'No'});
      continue;
    }
    if (q.kind === 'checkboxes') {
      const list = value === undefined || value === null || value === '' ? [] : Array.isArray(value) ? value : [value];
      if (list.length > q.options.length || list.some(v => typeof v !== 'string' || !q.options.includes(v))) {
        fields[key] = t('err.options');
        continue;
      }
      // Kept in the host's order, each once.
      const ticked = q.options.filter(o => (list as string[]).includes(o));
      if (!ticked.length) {
        if (q.required) fields[key] = t('form.chooseSome');
        continue;
      }
      said[place] = ticked;
      answers.push({...base, value: ticked.join(', '), values: ticked});
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
      if (q.required) fields[key] = q.kind === 'select' || q.kind === 'radio' ? t('form.chooseOne') : t('form.answer');
      continue;
    }
    const max = q.kind === 'long_text' ? L.answer : q.kind === 'url' ? L.url : ANSWER_LINE_MAX;
    const error =
      text.length > max
        ? t('form.max', {max})
        : q.kind === 'phone' && !PHONE_RE.test(text)
          ? t('form.anyPhone')
          : q.kind === 'email' && (text.length > L.email || !ANSWER_EMAIL_RE.test(text))
            ? t('form.anyEmail')
            : q.kind === 'number' && !ANSWER_NUMBER_RE.test(text)
              ? t('form.number')
              : q.kind === 'date' && !isCalendarDate(text)
                ? t('form.date')
                : q.kind === 'url' && !ANSWER_URL_RE.test(text)
                  ? t('form.link')
                  : (q.kind === 'select' || q.kind === 'radio') && !q.options.includes(text)
                    ? t('form.chooseOne')
                    : null;
    if (error) fields[key] = error;
    else {
      said[place] = [text];
      answers.push({...base, value: text});
    }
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
  phone: string | null,
  t: Say = english
): {location: StoredLocation} | {fields: Fields} {
  let index = 0;
  if (asked === null) {
    if (locations.length !== 1) return {fields: {location: t('form.place')}};
  } else index = typeof asked === 'number' ? asked : locations.findIndex(l => l.kind === asked);
  const chosen = locations[index];
  if (!chosen) return {fields: {location: t('err.placeOffered')}};
  if (chosen.kind === 'PHONE_INVITEE') {
    const number = normalizePhone(phone ?? '');
    if (!number) return {fields: {phone: t('form.phone')}};
    return {location: {kind: 'PHONE_INVITEE', value: number}};
  }
  return {location: {kind: chosen.kind, value: chosen.value}};
}

/**
 * The guests a booking names: at most `L.guests` entries (more is refused, before anything else), each an
 * email address (lower-cased), blank entries skipped, each address once (a repeat is dropped). Pure.
 */
export function parseGuests(raw: unknown, t: Say = english): {guests: string[]} | {fields: Fields} {
  if (raw === undefined || raw === null) return {guests: []};
  if (!Array.isArray(raw) || raw.length > L.guests) return {fields: {guests: t('form.guestsMax', {max: L.guests})}};
  const guests: string[] = [];
  for (const [i, value] of raw.entries()) {
    if (typeof value === 'string' && !value.trim()) continue;
    const email = typeof value === 'string' ? normalizeEmail(value.trim()) : null;
    if (!email) return {fields: {[`guests.${i}`]: t('err.guestEmails')}};
    if (!guests.includes(email)) guests.push(email);
  }
  return {guests};
}

/** A cancel's reason: trimmed, at most `L.cancelNote` characters; empty = none. */
export const cancelBody = validator('json', (value, c) => {
  const t = answerIn(c);
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  // They let go of a time they haven't paid for: a booking confirmed meanwhile stays.
  const unpaidOnly = v.unpaidOnly === true;
  if (v.reason === undefined || v.reason === null) return {reason: null as string | null, unpaidOnly};
  if (typeof v.reason !== 'string') return c.json(invalid({reason: t('err.reasonText')}), 422);
  const reason = v.reason.trim();
  if (reason.length > L.cancelNote) return c.json(invalid({reason: t('form.max', {max: L.cancelNote})}), 422);
  return {reason: reason || null, unpaidOnly};
});

/** Staff cancelling or declining: `{reason?, emailClient?}`. Without `emailClient` the service's own setting decides (a request declined: told). */
export const staffCancelBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
  const emailClient = emailClientOf(v);
  const fields: Record<string, string> = {};
  if (v.reason !== undefined && v.reason !== null && typeof v.reason !== 'string') fields.reason = answerIn(c)('err.reasonText');
  if (reason.length > L.cancelNote) fields.reason = answerIn(c)('form.max', {max: L.cancelNote});
  if (emailClient === 'wrong') return c.json(invalid({...fields, emailClient: EMAIL_CLIENT_WRONG}), 422);
  if (fields.reason) return c.json(invalid(fields), 422);
  return {reason: reason || null, emailClient};
});

/** `{note}`: the host note, at most 2,000 characters; empty or blank clears it. */
const noteBody = validator('json', (value, c) => {
  const raw = (value as {note?: unknown} | null)?.note;
  if (raw !== null && raw !== undefined && typeof raw !== 'string') return c.json(invalid({note: 'Write the note as text.'}), 422);
  const note = cleanHostNote(typeof raw === 'string' ? raw : '');
  if (note && note.length > CONTACT_LIMITS.hostNote) return c.json(invalid({note: `Keep the note to ${CONTACT_LIMITS.hostNote.toLocaleString('en')} characters.`}), 422);
  return {note};
});

/** `{message}`: what a host writes to the client of a booking. */
const messageBody = validator('json', (value, c) => {
  const raw = (value as {message?: unknown} | null)?.message;
  const message = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : '';
  if (!message) return c.json(invalid({message: 'Write your message.'}), 422);
  if (message.length > L.clientMessage) return c.json(invalid({message: `Keep the message to ${L.clientMessage.toLocaleString('en')} characters.`}), 422);
  return {message};
});

const placeBody = validator('json', value => ({value: (value as {value?: unknown} | null)?.value}));

const name = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '').slice(0, max + 1);

export const readBooking = (value: unknown, c: Context) => {
  const t = answerIn(c);
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const appointment = typeof v.appointment === 'string' ? v.appointment : '';
  if (!SLUG_RE.test(appointment) || appointment.length > L.slug) fields.appointment = t('err.service');
  const start = typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : new Date(NaN);
  if (Number.isNaN(start.getTime())) fields.start = t('err.time');
  const timezone = v.timezone === undefined ? 'UTC' : v.timezone;
  if (!isTimeZone(timezone)) fields.timezone = t('err.zone');
  const firstName = name(v.firstName, L.firstName);
  const lastName = name(v.lastName, L.lastName);
  if (firstName.length > L.firstName) fields.firstName = t('form.max', {max: L.firstName});
  if (lastName.length > L.lastName) fields.lastName = t('form.max', {max: L.lastName});
  let email: string | null = null;
  if (v.email !== undefined && v.email !== '') {
    email = normalizeEmail(v.email);
    if (!email) fields.email = t('form.anyEmail');
  }
  const priceKey = typeof v.priceKey === 'string' && v.priceKey ? v.priceKey : null;
  const gateway = typeof v.gateway === 'string' && /^[a-z0-9_-]{1,40}$/.test(v.gateway) ? v.gateway : undefined;
  const successPath = v.successPath === undefined ? '/thanks/' : v.successPath;
  const cancelPath = v.cancelPath === undefined ? null : v.cancelPath;
  if (!isSitePath(successPath) || (cancelPath !== null && !isSitePath(cancelPath))) fields.successPath = 'Return pages are paths on this site.';
  if (v.answers !== undefined && (typeof v.answers !== 'object' || v.answers === null || Object.keys(v.answers).length > 50)) {
    fields.answers = t('err.answers');
  }
  // Where (a position in the appointment's list, or a kind) and how long (one of its durations): checked
  // against the appointment in the route.
  let location: number | string | null = null;
  if (v.location !== undefined && v.location !== null && v.location !== '') {
    if (typeof v.location === 'number' && Number.isSafeInteger(v.location) && v.location >= 0 && v.location < L.locations) location = v.location;
    else if (isLocationKind(v.location)) location = v.location;
    else fields.location = t('err.placeOffered');
  }
  const phone = typeof v.phone === 'string' && v.phone.trim() ? v.phone.slice(0, 40) : null;
  if (v.phone !== undefined && v.phone !== null && typeof v.phone !== 'string') fields.phone = t('form.phone');
  let duration: number | null = null;
  if (v.duration !== undefined && v.duration !== null && v.duration !== '') {
    if (typeof v.duration === 'number' && Number.isSafeInteger(v.duration) && v.duration >= L.durationMin.min && v.duration <= L.durationMin.max) duration = v.duration;
    else fields.duration = t('err.durationOffered');
  }
  // Other times that suit the client too, for a service that lets them offer several (checked in the route).
  let offers: Date[] = [];
  if (v.offers !== undefined && v.offers !== null) {
    const list = Array.isArray(v.offers) && v.offers.length <= L.offerTimes.max ? v.offers : null;
    offers = (list ?? []).map(o => (typeof o === 'string' && o.length <= 40 ? new Date(o) : new Date(NaN)));
    if (!list || offers.some(o => Number.isNaN(o.getTime()))) fields.offers = t('err.timesAgain');
  }
  // One of their packages pays for it (`GET /packages/mine`): whose it is, and whether it has a visit left, is the statement's to say.
  const usePackage = v.package === undefined || v.package === null ? null : typeof v.package === 'number' ? idOf(v.package) : undefined;
  if (usePackage === undefined) fields.package = t('err.packageAgain');
  // A coupon's code: which price it opens is the server's to say.
  const coupon = typeof v.coupon === 'string' && v.coupon.trim() ? couponCode(v.coupon.slice(0, 80)) : null;
  const hold = typeof v.hold === 'string' && LINK_TOKEN_RE.test(v.hold) ? v.hold : null;
  // Only a tick is a yes; anything else is none.
  const news = v.news === true;
  const textMe = v.textMe === true;
  const textPhone = typeof v.textPhone === 'string' && v.textPhone.trim() ? v.textPhone.slice(0, 40) : null;
  const hosts = parseHostKeys(v.hosts);
  if (hosts === undefined) fields.hosts = t('err.hostsAgain');
  const repeat = parseRepeat(v.repeat);
  if (repeat === undefined) fields.repeat = t('err.datesAgain');
  const extras = parseExtras(v.extras);
  if (!extras) fields.extras = t('err.servicesAgain');
  const guestList = parseGuests(v.guests, t);
  if ('fields' in guestList) Object.assign(fields, guestList.fields);
  // A single-use link's token (from the page's address fragment); anything else is a link that doesn't work.
  const link = v.link === undefined || v.link === null || v.link === '' ? null : v.link;
  if (link !== null && (typeof link !== 'string' || !LINK_TOKEN_RE.test(link))) return linkProblem(c, 'link_not_found');
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {
    link: link as string | null,
    offers,
    hold,
    news,
    textMe,
    textPhone,
    hosts: hosts ?? null,
    repeat: repeat ?? null,
    extras: extras ?? [],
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
    // Cleaned, never refused: a campaign's bad tag doesn't stop its booking.
    utm: cleanUtm(v.utm),
    priceKey,
    package: usePackage ?? null,
    /** Book it with their membership, which includes it. */
    member: v.member === true,
    coupon,
    /** Where they pay, on a service that lets them choose. */
    payAt: v.payAt === 'ONLINE' || v.payAt === 'LOCATION' ? v.payAt : null,
    gateway,
    successPath: successPath as string,
    cancelPath: cancelPath as string | null,
  };
};
export const bookBody = validator('json', readBooking);

const languageBody = validator('json', value => ({language: (value as {language?: unknown} | null)?.language}));

const rescheduleBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const start = typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : new Date(NaN);
  if (Number.isNaN(start.getTime())) return c.json(invalid({start: answerIn(c)('err.newTime')}), 422);
  if (v.timezone !== undefined && !isTimeZone(v.timezone)) return c.json(invalid({timezone: answerIn(c)('err.zone')}), 422);
  return {start, timezone: (v.timezone as string | undefined) ?? null};
});

/** `?hostId=` of the staff slot routes. */
const hostParam = (c: Context): number | null => idOf(c.req.query('hostId')) ?? null;

/** The people named in a list of ids; null = none sent, or not such a list. */
const idList = (raw: unknown): number[] | null => {
  const ids = Array.isArray(raw) && raw.length <= L.poolHosts ? raw.map(idOf) : [];
  return ids.length && ids.every(id => id !== undefined) ? [...new Set(ids as number[])] : null;
};

/** Staff book for a client: only a first name is required (someone on the phone may have no email). */
const staffBookBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const appointmentId = typeof v.appointmentId === 'number' ? idOf(v.appointmentId) : undefined;
  if (!appointmentId) fields.appointmentId = 'Choose a service.';
  const start = typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : new Date(NaN);
  if (Number.isNaN(start.getTime())) fields.start = 'Choose a time.';
  const timezone = v.timezone === undefined ? 'UTC' : v.timezone;
  if (!isTimeZone(timezone)) fields.timezone = 'Choose the client’s time zone.';
  const firstName = name(v.firstName, L.firstName);
  const lastName = name(v.lastName, L.lastName);
  // Somebody on the waiting list: their name, address, zone and language are the list's.
  const waiting = v.waiting === undefined || v.waiting === null ? null : typeof v.waiting === 'number' ? idOf(v.waiting) : undefined;
  if (waiting === undefined) fields.waiting = 'Choose somebody on the waiting list.';
  if (!firstName && !waiting) fields.firstName = 'Enter the client’s first name.';
  else if (firstName.length > L.firstName) fields.firstName = `Use at most ${L.firstName} characters.`;
  if (lastName.length > L.lastName) fields.lastName = `Use at most ${L.lastName} characters.`;
  const blank = (x: unknown) => x === undefined || x === null || x === '';
  const email = blank(v.email) ? null : normalizeEmail(v.email);
  if (!blank(v.email) && !email) fields.email = 'Enter an email address like name@example.com.';
  const phone = blank(v.phone) ? null : normalizePhone(v.phone);
  if (!blank(v.phone) && !phone) fields.phone = 'Enter the phone number with its country code, like +44 20 7946 0000.';
  let location: number | null = null;
  if (!blank(v.location)) {
    if (typeof v.location === 'number' && Number.isSafeInteger(v.location) && v.location >= 0 && v.location < L.locations) location = v.location;
    else fields.location = 'Choose one of the places offered.';
  }
  const duration = blank(v.duration) ? null : typeof v.duration === 'number' ? v.duration : NaN;
  const hostId = blank(v.hostId) ? null : typeof v.hostId === 'number' ? idOf(v.hostId) : undefined;
  if (hostId === undefined) fields.hostId = 'Choose one of the hosts.';
  const priceKey = blank(v.priceKey) ? null : v.priceKey;
  if (priceKey !== null && (typeof priceKey !== 'string' || !PRICE_KEY_RE.test(priceKey))) fields.priceKey = 'Choose one of the prices.';
  if (!blank(v.note) && typeof v.note !== 'string') fields.note = 'Write the note as text.';
  const note = cleanHostNote(typeof v.note === 'string' ? v.note : '');
  if (note && note.length > CONTACT_LIMITS.hostNote) fields.note = `Keep the note to ${CONTACT_LIMITS.hostNote.toLocaleString('en')} characters.`;
  // Booked from a contact whose address or number this person only sees partly: which of them to take from it.
  const from = (v.contact && typeof v.contact === 'object' ? v.contact : null) as {id?: unknown; email?: unknown; phone?: unknown} | null;
  const contact = from && typeof from.id === 'string' ? {id: from.id.slice(0, 12), email: from.email === true && !email, phone: from.phone === true && !phone} : null;
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {
    contact,
    appointmentId: appointmentId!,
    start,
    timezone: timezone as string,
    firstName,
    lastName,
    email,
    phone,
    location,
    duration,
    hostId: hostId ?? null,
    priceKey: priceKey as string | null,
    note: note || null,
    outside: v.outside === true,
    ...(waiting ? {waiting} : {}),
    /** They were asked: the time is kept for somebody on a waiting list. */
    ...(v.takeKept === true ? {takeKept: true as const} : {}),
    /** Who joins, where whoever books chooses. */
    hostIds: idList(v.hostIds),
  };
});

/** `{email}`: an address, as every booking stores it. */
const emailBody = (message: 'err.findEmail' | 'form.anyEmail') =>
  validator('json', (value, c) => {
    const email = normalizeEmail((value as {email?: unknown} | null)?.email);
    return email ? {email} : c.json(invalid({email: answerIn(c)(message)}), 422);
  });
const findBody = emailBody('err.findEmail');
const correctBody = emailBody('form.anyEmail');

/** `{start?, hostId?}`: at least one of them. */
const moveBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const start = v.start === undefined || v.start === null ? null : typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : new Date(NaN);
  if (start && Number.isNaN(start.getTime())) fields.start = 'Choose a new time.';
  const hostId = v.hostId === undefined || v.hostId === null ? null : typeof v.hostId === 'number' ? idOf(v.hostId) : undefined;
  if (hostId === undefined) fields.hostId = 'Choose a host.';
  if (!start && hostId === null) fields.start = 'Choose a new time or another host.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  // The new host's own link or number, when it isn't the one the client has (checked against the booking's kind).
  const place = typeof v.place === 'string' && v.place.trim() ? v.place.trim() : null;
  return {start, hostId: hostId ?? null, place, outside: v.outside === true, takeKept: v.takeKept === true};
});

/** `{start?, free?, takeKept?}`: which of the times the client offered; `free`: nothing is charged, it is booked at once. */
const approveBody = validator('json', (value, c) => {
  const {start: raw, free: unpaid, takeKept: take} = (value ?? {}) as {start?: unknown; free?: unknown; takeKept?: unknown};
  if (unpaid !== undefined && typeof unpaid !== 'boolean') return c.json(invalid({free: 'Choose yes or no.'}), 422);
  const free = unpaid === true;
  const takeKept = take === true;
  if (raw === undefined || raw === null) return {start: null, free, takeKept};
  const start = typeof raw === 'string' && raw.length <= 40 ? new Date(raw) : new Date(NaN);
  return Number.isNaN(start.getTime()) ? c.json(invalid({start: 'Choose one of the times the client offered.'}), 422) : {start, free, takeKept};
});

/** The kinds of place whose value is the host's (an address, a number, a link), so staff may change it on a booking. */
const isHostsPlace = (kind: string) => kind === 'IN_PERSON' || kind === 'PHONE_HOST' || kind === 'LINK';

/** What staff typed as a booking's new address, number or link, checked as on a service. */
function newPlace(kind: StoredLocation['kind'], value: unknown): {value: string} | {error: string} {
  const fields: Fields = {};
  const next = parseLocations([{kind, value}], fields)?.[0]?.value;
  return next ? {value: next} : {error: fields.locations ?? 'Check this.'};
}

/** Gives a confirmed booking another address, number or link, and queues the emails about it. False: it changed meanwhile. */
async function setPlace(db: PrismaClient, booking: {id: number; version?: number}, kind: string, value: string): Promise<boolean> {
  const [done] = await db.$queryRaw<{changed: boolean}[]>`
    WITH p AS (
      UPDATE "bookings" b SET "location_kind" = ${kind}, "location_value" = ${value}, "place_changed" = 2, "version" = b."version" + 1, "updated_at" = now()
      WHERE b."id" = ${booking.id} AND b."status" = 'CONFIRMED' AND (${booking.version ?? null}::int IS NULL OR b."version" = ${booking.version ?? null}::int)
      RETURNING b."id", b."version"
    ),
    fx AS (${enqueueFrom(Prisma.sql`p`)})
    SELECT EXISTS (SELECT 1 FROM p) AS changed`;
  return Boolean(done?.changed);
}

/** Why a booking can't be handed to that person, in words. */
const HANDOVER_REFUSED = {
  collective: 'Every host attends this meeting, so it can’t be handed to one person.',
  group: 'A group session keeps one host for everyone in it. Change the host on the service instead.',
  not_host: 'That person isn’t an active host for this service. Choose somebody else.',
  host_gone: 'This booking’s host can’t take bookings any more. Hand it to somebody else.',
} as const;

export const tokenParam = validator('param', (value, c) => {
  const token = typeof value.token === 'string' ? value.token : '';
  if (!MANAGE_TOKEN_RE.test(token)) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
  return {token};
});

/* ------------------------------- views ------------------------------- */

export const viewSelect = {
  id: true,
  version: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  locale: true,
  firstName: true,
  appointmentId: true,
  hostId: true,
  userId: true,
  email: true,
  priceKey: true,
  checkoutId: true,
  dueMinor: true,
  dueCurrency: true,
  duePaidAt: true,
  clientPackageId: true,
  membershipUseId: true,
  releasedAt: true,
  moveAskedAt: true,
  payAskedAt: true,
  holdExpiresAt: true,
  locationKind: true,
  locationValue: true,
  appointment: {select: {slug: true, title: true, texts: true, cancelCutoffMin: true, allowCancel: true, allowMove: true, movePastDays: true, membersOnly: true, paused: true, pausedUntil: true, allowRepeat: true, allowGuests: true, oneOff: true, capacity: true, policyText: true, calendarTitle: true, calendarText: true, ...clientLocationSelect}},
  // Its platform meeting, when one is set up (joined through `/b/<token>/join`, never a stored link).
  syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {id: true, recordingFor: true, recordingState: true}, take: 1},
  guests: {select: {email: true}, orderBy: {position: 'asc'}, take: L.guests},
} as const;

export type ViewRow = Prisma.BookingGetPayload<{select: typeof viewSelect}>;

/** When the invitee's own cancel and reschedule close: the start minus the appointment's cutoff (null = 240 minutes). */
const changesCloseAt = (row: {startsAt: Date}, cutoffMin: number | null) => new Date(row.startsAt.getTime() - (cutoffMin ?? L.changeCutoffMin) * MINUTE);

const changeable = (row: {status: string; startsAt: Date}, cutoffMin: number | null) =>
  ACTIVE_STATUSES.includes(row.status) && changesCloseAt(row, cutoffMin).getTime() > Date.now();

type Changing = {status: string; startsAt: Date; endsAt: Date; moveAskedAt: Date | null; payAskedAt?: Date | null; priceKey: string | null; checkoutId: string | null; clientPackageId: number | null; membershipUseId: number | null; releasedAt: Date | null; syncs?: {recordingFor: string | null; recordingState: string | null}[]};
type ChangeRules = {cancelCutoffMin: number | null; allowCancel: boolean; allowMove: boolean; movePastDays: number; membersOnly: boolean; paused: boolean; pausedUntil?: Date | string | null; allowRepeat: boolean; allowGuests: boolean; capacity: number};

/** The host asked them to choose a new time: until it ends, whatever the cutoff and the service say. */
export const askedToMove = (row: Changing) => row.status === 'CONFIRMED' && row.moveAskedAt !== null && row.endsAt.getTime() > Date.now();

/** A visit that is over and may still be moved (`move_past_days`): the statement that moves it checks the same again.
 * It is a new visit, so not while the service is paused, nor on one for members (their membership may have ended). */
const pastMovable = (row: Changing, a: ChangeRules) =>
  row.status === 'CONFIRMED' && a.allowMove && !a.membersOnly && !isPaused(a) && row.endsAt.getTime() <= Date.now() && row.endsAt.getTime() > Date.now() - a.movePastDays * 1440 * MINUTE &&
  !row.priceKey && !row.checkoutId && !row.clientPackageId && !row.membershipUseId && (row.releasedAt === null || a.allowRepeat) &&
  // Its room was recorded (or nobody knows yet): moving it would make another room, and lose the way to the recording.
  !(row.syncs?.[0]?.recordingFor && !['none', 'gone'].includes(row.syncs[0].recordingState ?? ''));

/** What the invitee may do to their booking themselves right now. Pure, but for the clock. */
export function changesOf(row: Changing, a: ChangeRules) {
  const open = row.status === 'CONFIRMED' && changeable(row, a.cancelCutoffMin);
  const moveAsked = askedToMove(row);
  return {
    // Approved and not paid yet is still a request they may take back.
    canCancel: row.status === 'PENDING_APPROVAL' || toBePaid(row) || (open && a.allowCancel),
    canMove: moveAsked || (open && a.allowMove) || pastMovable(row, a),
    canEditGuests: open && a.allowGuests && a.capacity === 1,
    moveAsked,
    allowCancel: a.allowCancel,
    allowMove: a.allowMove,
  };
}

/** The service doesn't let clients do this by themselves. */
const turnedOff = (what: 'cancelled' | 'moved', t: Say) => problem('not_allowed', t(`err.notOnline.${what}`));

/** The refusal when the invitee's change comes too late. */
const tooLate = (what: 'cancelled' | 'changed', cutoffMin: number | null, t: Say) => {
  const min = cutoffMin ?? L.changeCutoffMin;
  const text = what === 'cancelled' ? 'err.lateCancel' : 'err.lateChange';
  return problem('too_late', min > 0 ? t(text, {length: cutoffIn(min, t)}) : t(`${text}Started`));
};

/** For the money in a booking's view: its own language's way of writing it. */
const tagOf = (locale: string | null) => languageOf(isLang(locale) ? locale : SOURCE).tag;

/** A booking's own length in minutes (the duration it was booked for). */
export const minutesOf = (row: {startsAt: Date; endsAt: Date}) => Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / MINUTE);

/** What a client reads about their recording: whether staff still have to save it is not their business. */
function watchOf(sync: {recordingFor: string | null; recordingState: string | null}, endsAt: Date): Pick<BookingView, 'canWatch' | 'watch'> {
  const {recordingFor, recordingState: state} = sync;
  const watch = recordingFor !== 'CLIENT' || endsAt.getTime() > Date.now() || state === 'none' ? null : state === 'saved' ? 'ready' : state === 'gone' ? 'gone' : 'later';
  return {canWatch: watch === 'ready', watch};
}

/** For its own client's list: what they paid. `charges`: `chargesOf`. */
function chargedOf(row: MoneyRow, charges: Map<string, {amountMinor: number; currency: string}>): Pick<MyBooking, 'charged'> {
  const state = chargeState(row);
  if (!state) return {};
  const amount = paidOf(row, charges);
  const back = state !== 'refunded' && row.partRefundMinor && row.partRefundCurrency ? {amountMinor: row.partRefundMinor, currency: row.partRefundCurrency} : null;
  return {charged: {amount, state, ...(back ? {back} : {})}};
}

/** Their own unpaid hold, while its time is kept: the checkout they left goes on. Only the account that booked it is given its address. An approved one has its own page (`payPath`). */
function finishOf(row: ViewRow, viewerId: number | null): Pick<MyBooking, 'finish'> {
  if (row.status !== 'PENDING_PAYMENT' || toBePaid(row) || !row.holdExpiresAt || row.holdExpiresAt.getTime() <= Date.now()) return {};
  const path = row.userId === viewerId && row.checkoutId?.startsWith('pcs_') ? `/checkout/?id=${encodeURIComponent(row.checkoutId)}` : null;
  return {finish: {until: row.holdExpiresAt.toISOString(), path, ...(row.userId === viewerId && row.checkoutId?.startsWith('ppc_') ? {again: true as const} : {})}};
}

/** Why it isn't on, when nobody cancelled a booking that was. */
function whyOf(row: {status: string; cancelReason: string | null}): Pick<MyBooking, 'why'> {
  const reason = row.status === 'CANCELLED' ? row.cancelReason : null;
  if (isRequestEnd(reason)) return {why: reason};
  return reason === 'payment_timeout' ? {why: 'not_paid'} : reason === 'payment_failed' ? {why: 'payment_failed'} : reason === 'paid_slot_taken' ? {why: 'taken'} : {};
}

/** For its manage page: how it ended, and what became of (or would become of) the money paid for it. */
function endOf(row: ViewRow & {cancelReason: string | null; needsRefund: boolean; refundedAt: Date | null}): Pick<BookingView, 'paid' | 'ended' | 'refund'> {
  if (row.status !== 'CANCELLED') return row.status === 'CONFIRMED' && (row.checkoutId || row.duePaidAt) && !row.refundedAt ? {paid: true} : {};
  const ended = isRequestEnd(row.cancelReason) ? row.cancelReason : row.cancelReason === 'payment_timeout' && row.payAskedAt ? 'not_paid' : null;
  return {...(ended ? {ended} : {}), ...(row.refundedAt ? {refund: 'sent'} : row.needsRefund ? {refund: 'owed'} : {})};
}

function toView(row: ViewRow, host: string | null = null, tag = tagOf(row.locale)): BookingView {
  const a = row.appointment;
  return {
    status: row.status as BookingStatus,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    timezone: row.timezone,
    firstName: row.firstName,
    appointment: {slug: a.slug, title: a.title, ...textsOf(a.texts, ['title']), bookAgain: !a.oneOff, durationMin: minutesOf(row)},
    location: forInvitee(withPin(bookingLocationOf(row, a), locationsOf(a)), row.status === 'CONFIRMED', a.hideAddress),
    canChange: changeable(row, a.cancelCutoffMin),
    changesCloseAt: changesCloseAt(row, a.cancelCutoffMin).toISOString(),
    ...changesOf(row, a),
    guests: row.guests.map(g => g.email),
    platformMeeting: row.status === 'CONFIRMED' && row.syncs.length > 0,
    ...(row.status === 'CONFIRMED' && row.syncs[0]?.recordingFor ? {recorded: true, ...watchOf(row.syncs[0], row.endsAt)} : {}),
    host: host || null,
    toPay: row.status === 'CONFIRMED' && !row.duePaidAt ? dueText(row, tag) : null,
    ...(toBePaid(row) && row.holdExpiresAt ? {payUntil: row.holdExpiresAt.toISOString()} : {}),
    ...(paysAfterYes(row) ? {paysAfter: true} : {}),
    fromPackage: row.clientPackageId !== null,
    fromMembership: row.membershipUseId !== null,
    policyText: a.policyText,
    ...textsOf(a.texts, ['policyText']),
    calendar: calendarView(a, {client: a.capacity > 1 ? null : row.firstName, host}),
    ...(row.locale ? {language: row.locale} : {}),
  };
}

/** A booking's view, read in raw SQL after a cancel (the columns of `viewSelect`). */
const VIEW_COLUMNS = Prisma.sql`b."id", b."version", b."status", b."starts_at", b."ends_at", b."timezone", b."locale", b."first_name", b."appointment_id", b."host_id", b."user_id", b."email", b."price_key", b."checkout_id", b."due_minor", b."due_currency", b."due_paid_at", b."client_package_id", b."membership_use_id", b."released_at", b."pay_asked_at", b."hold_expires_at",
  b."location_kind" AS "booking_location_kind", b."location_value",
  a."slug", a."title", a."texts", a."location_kind", a."location_text", a."meeting_url", a."cancel_cutoff_min", a."allow_cancel", a."allow_move", a."move_past_days", a."members_only", ${pausedSql(Prisma.sql`a`)} AS "paused", a."allow_repeat", a."allow_guests", a."one_off",
  a."capacity", a."policy_text", a."calendar_title", a."calendar_text", a."hide_address",
  ARRAY(SELECT g."email" FROM "booking_guests" g WHERE g."booking_id" = b."id" ORDER BY g."position") AS "guests",
  (SELECT l."kind" FROM "appointment_locations" l WHERE l."appointment_id" = a."id" ORDER BY l."position" LIMIT 1) AS "first_kind",
  (SELECT l."value" FROM "appointment_locations" l WHERE l."appointment_id" = a."id" ORDER BY l."position" LIMIT 1) AS "first_value"`;

type ViewSqlRow = {
  id: number;
  version: number;
  status: string;
  starts_at: Date;
  ends_at: Date;
  timezone: string;
  locale: string | null;
  first_name: string;
  appointment_id: number;
  host_id: number | null;
  user_id: number | null;
  email: string | null;
  price_key: string | null;
  checkout_id: string | null;
  due_minor: number | null;
  due_currency: string | null;
  due_paid_at: Date | null;
  client_package_id: number | null;
  membership_use_id: number | null;
  released_at: Date | null;
  pay_asked_at: Date | null;
  hold_expires_at: Date | null;
  booking_location_kind: string | null;
  location_value: string | null;
  slug: string;
  title: string;
  texts: Prisma.JsonValue;
  location_kind: string;
  location_text: string | null;
  meeting_url: string | null;
  cancel_cutoff_min: number | null;
  allow_cancel: boolean;
  allow_move: boolean;
  move_past_days: number;
  members_only: boolean;
  paused: boolean;
  allow_repeat: boolean;
  allow_guests: boolean;
  one_off: boolean;
  capacity: number;
  policy_text: string;
  calendar_title: string;
  calendar_text: string;
  hide_address: boolean;
  guests: string[] | null;
  first_kind: string | null;
  first_value: string | null;
  /** The cancel in the same statement changed this row (the read still sees it as it was). */
  changed: boolean;
};

const viewRowOf = (r: ViewSqlRow): ViewRow => ({
  id: r.id,
  version: r.version,
  status: r.changed ? 'CANCELLED' : r.status,
  startsAt: new Date(r.starts_at),
  endsAt: new Date(r.ends_at),
  timezone: r.timezone,
  locale: r.locale,
  firstName: r.first_name,
  appointmentId: r.appointment_id,
  hostId: r.host_id,
  userId: r.user_id,
  email: r.email,
  priceKey: r.price_key,
  checkoutId: r.checkout_id,
  dueMinor: r.due_minor,
  dueCurrency: r.due_currency,
  duePaidAt: r.due_paid_at,
  clientPackageId: r.client_package_id,
  membershipUseId: r.membership_use_id,
  releasedAt: r.released_at,
  // Read after a cancel: nothing is asked any more.
  moveAskedAt: null,
  payAskedAt: r.pay_asked_at && new Date(r.pay_asked_at),
  holdExpiresAt: r.hold_expires_at && new Date(r.hold_expires_at),
  locationKind: r.booking_location_kind,
  locationValue: r.location_value,
  appointment: {
    slug: r.slug,
    title: r.title,
    texts: r.texts,
    cancelCutoffMin: r.cancel_cutoff_min === null ? null : Number(r.cancel_cutoff_min),
    allowCancel: r.allow_cancel,
    allowMove: r.allow_move,
    movePastDays: Number(r.move_past_days),
    membersOnly: r.members_only,
    paused: r.paused,
    pausedUntil: null,
    allowRepeat: r.allow_repeat,
    allowGuests: r.allow_guests,
    oneOff: r.one_off,
    capacity: Number(r.capacity),
    policyText: r.policy_text,
    calendarTitle: r.calendar_title,
    calendarText: r.calendar_text,
    hideAddress: r.hide_address,
    locationKind: r.location_kind,
    locationText: r.location_text,
    meetingUrl: r.meeting_url,
    locations: r.first_kind ? [{kind: r.first_kind, value: r.first_value, pinLat: null, pinLng: null}] : [],
  },
  // Read after a cancel: a cancelled booking has no meeting to join.
  syncs: [],
  guests: (r.guests ?? []).map(email => ({email})),
});

/** This site's own address (calendar files and their links): the platform's name for it, else the request's. */
const siteOrigin = (c: Context) => new URL(config.siteUrl ?? c.req.url).origin;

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

const adminQuery = validator('query', (value, c) => {
  const parsed = parseAdminFilter(value);
  if ('fields' in parsed) return c.json(invalid(parsed.fields), 422);
  const cursor = typeof value.cursor === 'string' && /^\d{1,15}\.\d{1,10}$/.test(value.cursor) ? value.cursor : '';
  return {...parsed, cursor};
});

const mineQuery = validator('query', (value, c) => {
  const m = /^(\d{1,15})\.(\d{1,10})$/.exec(typeof value.cursor === 'string' ? value.cursor : '');
  // `from` and `to`: a calendar's days instead of a page of the list.
  const range = value.from !== undefined || value.to !== undefined ? dayRange(value) : null;
  if (range && 'fields' in range) return c.json(invalid(range.fields), 422);
  return {when: value.when === 'past' || value.when === 'upcoming' ? value.when : null, cursor: m ? {at: new Date(Number(m[1])), id: Number(m[2])} : null, range};
});

/** The days a calendar shows, in the viewer's zone, or what is wrong with them. */
function dayRange(value: Record<string, string | string[]>): {tz: string; from: string; to: string} | {fields: Fields} {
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
  return Object.keys(fields).length ? {fields} : {tz, from, to};
}

const calendarQuery = validator('query', (value, c) => {
  const range = dayRange(value);
  return 'fields' in range ? c.json(invalid(range.fields), 422) : range;
});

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
      group: row.appointment.capacity > 1,
      notifyCancelled: row.appointment.notifyCancelled,
    },
    // In full: staff and hosts call the invitee's number and use the host's link.
    location: bookingLocationOf(row, row.appointment),
    answersExcerpt: answersExcerpt(row.answers, fullEmails),
    invitee: {kind: row.userId ? 'user' : 'guest', userId: row.userId, name, email: email ? (fullEmails ? email : maskEmail(email)) : null},
    priceKey: row.priceKey,
    due:
      row.dueMinor === null || !row.dueCurrency
        ? null
        : {amountMinor: row.dueMinor, currency: row.dueCurrency, paidAt: row.duePaidAt?.toISOString() ?? null, how: row.duePaidHow as PaidHow | null},
    fromPackage: row.clientPackageId !== null,
    fromMembership: row.membershipUseId !== null,
    cancelReason: row.cancelReason,
    cancelNote: row.cancelNote,
    guestCount: row.guests.length,
    everybodyEmailed: row.guests.length > 0 && tellsEverybody(row),
    needsRefund: row.needsRefund,
    refundedAt: row.refundedAt?.toISOString() ?? null,
    partRefund: row.partRefundMinor && row.partRefundCurrency && !row.refundedAt ? {amountMinor: row.partRefundMinor, currency: row.partRefundCurrency} : null,
    createdAt: row.createdAt.toISOString(),
    platformMeeting: row.status === 'CONFIRMED' && row.syncs.length > 0,
    recordingFor: row.erasedAt ? null : ((row.syncs[0]?.recordingFor ?? null) as RecordingFor | null),
    recordingState: row.erasedAt ? null : ((row.syncs[0]?.recordingState ?? null) as KeptState | null),
    recordingDeletesAt: (row.erasedAt ? null : row.syncs[0]?.recordingDeletesAt?.toISOString()) ?? null,
    hosts: row.hosts.map(h => ({id: h.hostId, name: hostNamesOf.get(h.hostId) ?? `User ${h.hostId}`})),
    staffMade: row.createdById !== null,
    erased: row.erasedAt !== null,
    attending: row.attendingAt !== null,
    moveAsked: askedToMove(row),
    toPay: toBePaid(row),
    set: row.seriesId ? {id: row.seriesId, position: (row.seriesPosition ?? 0) + 1} : null,
    payUntil: toBePaid(row) ? (row.holdExpiresAt?.toISOString() ?? null) : null,
  };
}

/** `where` for a staff action on one booking: it is one of mine, or my team's (`reach.ts`), when only `_own` is held. */
export async function staffWhere(c: Context, codename: string, id: number): Promise<Prisma.BookingWhereInput> {
  return {id, ...bookingsOfWho(await reachOf(c, codename))};
}

/** The free times of `a` in the asked days (`GET …/slots` for staff): one read of the calendars, then in memory. */
export async function staffSlots(db: PrismaClient, a: LiveAppointment, q: {from: string; to: string; tz: string}, durationMin: number, except = 0, chain: Chain | null = null, kept: {who: Who; own?: number | null} | null = null): Promise<SlotsAnswer> {
  const now = new Date();
  const range = {start: zonedToUtc(q.from, 0, q.tz), end: zonedToUtc(addDays(q.to, 1), 0, q.tz)};
  const slots = range.end.getTime() <= now.getTime() ? [] : chain ? await chainMoveSlots(db, chain, range, now, false) : slotsOf(a, await loadIntervals(db, a, range, except), range, now, durationMin);
  // Marked: those kept by email for somebody on a waiting list. Staff may take them, once asked.
  const starts = slots.map(s => new Date(s.start));
  const taken = kept && (await (chain ? keptByChain(db, chain, starts, kept.who, now) : keptAmong(db, a, starts, durationMin, kept.who, now, {own: kept.own, except})));
  return {
    tag: a.tag ?? null,
    timezone: q.tz,
    from: q.from,
    to: q.to,
    days: groupByDate(slots, q.tz),
    ...(taken?.size ? {kept: [...taken].map(([at, k]) => ({start: new Date(at).toISOString(), name: k.name, until: k.until.toISOString()}))} : {}),
    ...(chain ? {together: chain.parts.length} : {}),
  };
}

/** 409: the time is kept for somebody on a waiting list; the same request with `takeKept` takes it. */
const timeKept = (c: Context, k: KeptFor) =>
  c.json({...problem('time_kept', `This time is kept for ${k.name ?? 'somebody'} from a waiting list. Choose another, or take it anyway.`), fields: {kept: k.name ?? 'somebody else', keptUntil: k.until.toISOString()}}, 409);

/** Each service of a chain as staff may move it; only the booking they opened (`id`) goes to the host they name. */
const staffTarget = (db: PrismaClient, id: number, hostId: number | null) => async (live: LiveAppointment, part: ViewRow) => {
  const found = await moveTarget(db, live, part, part.id === id ? hostId : null);
  return 'refused' in found ? null : found;
};

/** The LIVE service `id` when this person may book it for a client, narrowed to the host asked for (or to them). */
async function staffService(c: Context, db: PrismaClient, id: number, hostId: number | null, joining: number[] | null = null): Promise<LiveAppointment | 'not_found' | 'not_host'> {
  const [who, found] = await Promise.all([
    reachOf(c, PERMISSIONS.BOOKING_MANAGE),
    db.appointment.findFirst({where: {id, status: 'LIVE'}, select: {slug: true, groupId: true}}),
  ]);
  const live = found ? await loadBookableAppointment(db, found.slug) : null;
  if (!live) return 'not_found';
  const reach = staffReach(live, who.all, who, found!.groupId);
  if (reach === 'no') return 'not_found';
  const a = withStaffChoice(forStaff(live), joining);
  if ('error' in a) return 'not_host';
  if (hostId === null) return reach === 'any' ? a : amongHosts(a, reach);
  const host = hostId;
  if (reach !== 'any' && !reach.includes(host)) return 'not_host';
  if (!isRotating(a.assignment)) return host === a.hostId ? a : 'not_host';
  return onlyHost(a, host) ?? 'not_host';
}

/** Why this client can't have another booking of `a`, for staff. */
const manyText = (a: LiveAppointment) =>
  `This client already has ${a.maxUpcoming ?? 'the most'} upcoming bookings for this service, which is the most allowed. Move or cancel one first, or raise the limit in the service’s settings.`;

/** Why the client can't move this booking themselves now. */
export const noMove = (c: Context, row: ViewRow, t: Say) =>
  c.json(row.status === 'CANCELLED' ? problem('not_active', t('manage.isCancelled')) : row.status === 'CONFIRMED' && !row.appointment.allowMove ? turnedOff('moved', t) : tooLate('changed', row.appointment.cancelCutoffMin, t), 409);

/** The invitee moves their own booking (through its link, or signed in), until the appointment's cutoff. */
/** The latest of the times asked for: a membership has to run until then. */
const lastOf = (start: Date, ...more: (readonly Date[] | null | undefined)[]) => new Date(Math.max(start.getTime(), ...more.flatMap(list => (list ?? []).map(d => d.getTime()))));
/** Their membership is over before the visit would start. */
const memberEnded = (ends: Date, a: Pick<LiveAppointment, 'members'>, t: Say) => problem('membership_ends', t(a.members?.only ? 'err.member.endsOnly' : 'err.member.ends', {date: formatDate(ends.toISOString(), t.tag)}));

async function moveMine(c: Context, db: PrismaClient, row: ViewRow, start: Date, timezone: string | null) {
  const t = await answerWith(c, () => loadBookingSettings(db));
  if (!changesOf(row, row.appointment).canMove) return noMove(c, row, t);
  const past: Booker | null = row.endsAt.getTime() <= Date.now() ? {userId: row.userId, email: row.email, start} : null;
  const live = await loadBookableAppointment(db, row.appointment.slug);
  const own = live && (await withOwnHosts(db, live, row.id));
  if (!own || own.id !== row.appointmentId) return c.json(problem('not_bookable', t('err.notBookable')), 409);
  if (start.getTime() === row.startsAt.getTime()) return c.json({booking: toView(row)});
  // Booked back to back with others: they all move, so each must still be the client's to move (asked by the host, they are).
  const chain = await chainOf(db, row.id, async (service, part) => ({a: (await withOwnHosts(db, service, part.id)) ?? service, covering: false}));
  if (chain === 'gone') return c.json(problem('not_bookable', t('err.chainGone')), 409);
  const late = askedToMove(row) ? undefined : chain?.parts.find(p => !changesOf(p, p.appointment).canMove);
  if (late) return noMove(c, late, t);
  // Taken from a membership that ends: moved within it, unless the host asked for another time.
  const ends = askedToMove(row) ? null : await endsBefore(db, row.membershipUseId, start, row.clientPackageId);
  if (ends) return c.json(problem('membership_ends', t('err.member.endsMove', {date: formatDate(ends.toISOString(), t.tag)})), 409);
  // Only for members: a booking isn't moved to where they couldn't make one.
  const over = askedToMove(row) || row.membershipUseId || !own.members?.only ? null : await lastsUntil(db, own.id, row.userId, start);
  if (over) return c.json(memberEnded(over, own, t), 409);
  const a = await narrowMove(db, own, row.id, row.hostId);
  // The same length as booked (and the same location: the move leaves both alone).
  const durationMin = minutesOf(row);
  const offered = chain ? await chainFits(db, chain.links, chainStart(chain, start), new Date(), seatsOf(chain)) : await isOffered(db, a, [start], new Date(), durationMin, row.id);
  if (!offered) return c.json(problem('slot_unavailable', t('err.notAvailable')), 409);
  const end = new Date(start.getTime() + durationMin * MINUTE);
  try {
    // Lock, hold sweep, then ONE statement that moves the booking (and its time zone) and its interval.
    if (chain) {
      const whole = chainSpan(chain, chainStart(chain, start));
      await checkCalendars(db, a, whole.start, whole.end);
      await moveChain(db, chain, whole.start, timezone, i => i !== chain.at && askedToMove(row));
    } else {
      await checkCalendars(db, a, start, end);
      await moveIfFree(db, a, {id: row.id, hostId: row.hostId, version: row.version}, start, end, timezone, null, past);
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.reason === 'busy') return busy(c);
    if (error.reason === 'changed') return changed(c);
    if (error.reason === 'already') return c.json(problem('already_booked', t('err.another')), 409);
    if (error.reason === 'many') return c.json(problem('too_many_bookings', t('err.many', {count: a.maxUpcoming ?? 0})), 409);
    const message = error.reason === 'limit' ? t('err.limit') : t('time.taken');
    return c.json(problem('slot_unavailable', message), 409);
  }
  background(c, kickEffects(c.req.url));
  // Read after the move: a round-robin booking may have gone to another host.
  const host = (await hostsOfBookings(db, [row.id])).get(row.id);
  return c.json({booking: toView({...row, startsAt: start, endsAt: end, moveAskedAt: null, timezone: timezone ?? row.timezone}, host)});
}

const joinSelect = {
  id: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  locale: true,
  userId: true,
  firstName: true,
  lastName: true,
  locationKind: true,
  locationValue: true,
  appointment: {select: appointmentLocationSelect},
  syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {externalId: true}, take: 1},
} satisfies Prisma.BookingSelect;

/** A fresh link into the booking's meeting, for its client or one of their guests; only while it is CONFIRMED. */
async function joinAnswer(c: Context, row: Prisma.BookingGetPayload<{select: typeof joinSelect}>, guest: {position: number} | null) {
  // The page says it in the booking's language (`/b/<token>/join`), by the code.
  const language = row.locale ? {language: row.locale} : {};
  if (row.status !== 'CONFIRMED') return c.json({...problem('not_active', 'This booking is not active, so there is no meeting to join.'), ...language}, 409);
  // The host's own link (as the manage page shows it).
  const where = bookingLocationOf(row, row.appointment);
  if (where.kind === 'LINK' && where.value) return c.json({url: where.value, expiresAt: null});
  const meeting = row.syncs[0]?.externalId;
  if (!meeting) return c.json({...problem('no_meeting', 'This booking has no online meeting here. The host will send the joining link.'), ...language}, 409);
  // A guest joins as themselves (their own participant id), never as the invitee.
  const name = guest ? 'Guest' : [row.firstName, row.lastName].filter(Boolean).join(' ') || 'Guest';
  const participant = guest ? `guest-${row.id}-${guest.position}` : row.userId ? `user-${row.userId}` : `booking-${row.id}`;
  let link: Awaited<ReturnType<typeof meetingLink>>;
  try {
    link = await meetingLink(c.req.url, meeting, {id: participant, name: name.slice(0, 80)}, 'attendee');
  } catch {
    return c.json({...problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), ...language}, 503);
  }
  if (link.ok) return c.json({url: link.data.url, expiresAt: link.data.expiresAt});
  // Never opened, and its time is over: nobody is told to come back for it.
  const now = new Date();
  if (link.code === 'E_MEETING_OVER' || (link.code === 'E_MEETING_NOT_LIVE' && row.endsAt <= now)) return c.json({...problem('meeting_over', 'This session has ended.'), ...language}, 410);
  const starts = formatWhen(row.startsAt, row.timezone);
  if (link.code === 'E_MEETING_NOT_LIVE') return c.json({...problem('not_live', row.startsAt > now ? `The session hasn’t started yet. It starts ${starts}.` : `The host hasn’t started the session yet. It was due to start ${starts}. Try again in a minute.`), startsAt: row.startsAt.toISOString(), timezone: row.timezone, ...language}, 409);
  return c.json({...problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), ...language}, 503);
}

/** What staff move: the booking, when it is one of theirs to manage. */
const moveSelect = {
  id: true,
  version: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  hostId: true,
  appointmentId: true,
  locationKind: true,
  locationValue: true,
  appointment: {select: {slug: true, ...appointmentLocationSelect}},
} as const;

/** One step of the booking form as sent. */
type BookInput = Exclude<Awaited<ReturnType<typeof readBooking>>, Response>;

/** Whose attempt it is: an account, or a guest's address, never in clear. */
const bookingScope = async (userId: number | null, email: string | null) => `booking:${userId ?? `guest:${await sha256Hex(email!)}`}`;
async function madeBefore(c: Context, db: PrismaClient, userId: number | null, email: string | null): Promise<boolean> {
  const key = idempotencyKeyOf(c.req.raw);
  if (!key || (userId === null && !email)) return false;
  return (await db.idempotencyKey.count({where: {scope: await bookingScope(userId, email), key}})) > 0;
}

/**
 * Books a time for `viewer` (`POST /`), or for nobody in particular: inside another website's frame the browser sends no
 * cookies, so `/embed-bookings` always books as a guest.
 */
export async function book(c: Context, db: PrismaClient, input: BookInput, viewer: Viewer, framed = false) {
  if (viewer.state === 'returning') return c.json(problem('token_expired', 'Your session needs refreshing.'), 401);
  const signedIn = viewer.state === 'user' && viewer.id !== null;
  // ONE statement for every limit: this IP, a guest booker's address, and each added guest's address
  // with the IP's guest budget (step 2.5: guests are never emailed, but each one gets links of their own).
  // A signed-in booker counts for their account, not the IP: a whole office or campus behind one address
  // isn't 10 bookings in 10 minutes between them. A guest still counts for the IP.
  const attempts: Attempt[] = [signedIn ? {kind: 'book', account: viewer.id!} : {kind: 'book'}];
  if (!signedIn && input.email) attempts.push({kind: 'guestEmail', key: input.email.trim().toLowerCase(), repeats: input.appointment});
  if (input.guests.length) {
    attempts.push({kind: 'guests', weight: input.guests.length}, ...input.guests.map(g => ({kind: 'guestInvite' as const, key: g})));
  }
  // The limits and the appointment side by side (one round trip): an attempt over the limit is still counted.
  const [over, live, settings] = await Promise.all([overLimit(c, db, ...attempts), loadBookableAppointment(db, input.appointment), loadBookingSettings(db)]);
  if (over) return tooMany(c);
  const t = answerIn(c, settings);
  // A one-off meeting without its link answers like an address nobody has.
  if (!live || (live.oneOff && !(await isLinkOf(db, live.id, input.link, {any: true})))) return c.json(problem('not_found', t('err.noService')), 404);
  // Said at once; `insertIfFree` decides. The same attempt sent again gets the booking it made before the pause (its checkout too).
  if (live.paused && !(await madeBefore(c, db, signedIn ? viewer.id! : null, input.email))) return c.json(problem('paused', t('err.paused')), 409);
  // Where the client says who joins: with those hosts, from here on.
  const a = withChosen(live, input.hosts ?? [], t);
  if ('error' in a) return c.json(invalid({hosts: a.error}), 422);
  const durationMin = input.duration ?? a.durationMin;
  // What THIS length costs: its own price, or one of the service's (src/lib/prices.ts).
  const priceKeys = pricesOf(a, durationMin);
  const paid = priceKeys.length > 0;
  // Inside another website's frame nobody can sign in, and the claim to an unpaid booking couldn't be kept.
  if (framed && (isPriced(a) || !guestMayBook(a, settings))) return c.json(problem('open_site', t('err.openSite')), 409);
  if (!signedIn && !guestMayBook(a, settings)) {
    return c.json(problem('sign_in_required', t(a.members?.only ? 'err.member.signIn' : paid ? 'err.signInPaid' : 'err.signInBook')), 401);
  }
  // Booked with a slot of a package of theirs: no price to choose, and no checkout.
  const packageId = paid ? input.package : null;
  if (packageId && !signedIn) return c.json(problem('sign_in_required', t('err.signInPackage')), 401);
  // Members: nobody else books it, or their membership includes it. Whether a visit is left is decided in the statement that books.
  const included = paid && !packageId && input.member && a.members?.free === true;
  if (included && !signedIn) return c.json(problem('sign_in_required', t('err.member.use')), 401);
  if (paid && !packageId && input.member && !included) return c.json(problem('membership_unavailable', t('err.member.notIncluded')), 409);
  const latest = lastOf(input.start, input.offers, input.repeat?.starts);
  const membership = included || a.members?.only ? await membershipFor(db, viewer, a.id, latest) : null;
  if (!membership && (included || a.members?.only)) return c.json({...problem('members_only', t(a.members!.only ? 'err.member.only' : 'err.member.none')), join: joinTo(a)}, 403);
  if (membership?.ends) return c.json(memberEnded(membership.ends, a, t), 409);
  const covered = packageId !== null || included;

  const fields: Fields = {};
  const [viewerFirst = '', ...viewerRest] = (viewer.name ?? '').split(' ');
  const firstName = input.firstName || (signedIn ? viewerFirst.slice(0, L.firstName) : '');
  const lastName = input.lastName || (signedIn ? viewerRest.join(' ').slice(0, L.lastName) : '');
  if (!signedIn) {
    if (!firstName) fields.firstName = t('form.firstName');
    if (!lastName) fields.lastName = t('form.lastName');
    if (!input.email) fields.email = t('form.emailNeeded');
  }
  // Said on their address, before anything else about it: the server decides, the page only repeats it.
  const refused = emailRefusal(a.emailRule, a.emailDomains, signedIn ? viewer.email : input.email, t);
  if (refused && !fields.email) fields.email = refused;
  // The client's times, each once, the chosen one first.
  const offers = [input.start, ...input.offers].filter((o, i, all) => all.findIndex(x => x.getTime() === o.getTime()) === i);
  const offerMax = offersAllowed(a);
  if (offers.length > 1 && offers.length > offerMax) fields.offers = offerMax ? t('err.offerMax', {max: offerMax}) : t('err.oneTime');
  const parsed = parseAnswers(a.questions, input.answers, t);
  Object.assign(fields, parsed.fields);
  const where = chooseLocation(a.locations, input.location, input.phone, t);
  if ('fields' in where) Object.assign(fields, where.fields);
  if (!a.durationOptions.includes(durationMin)) fields.duration = t('err.durationOffered');
  if (input.guests.length) {
    const booker = (signedIn ? viewer.email : input.email)?.trim().toLowerCase() ?? null;
    if (!guestsAllowed(a)) fields.guests = t('err.noGuests');
    else if (booker && input.guests.includes(booker)) fields.guests = t('err.yourself');
  }
  // A text beside each reminder email, to the number they are called on or the one they gave for it. Turned off meanwhile: none.
  let textPhone: string | null = null;
  if (input.textMe && textsOn(settings)) {
    const called = 'location' in where && where.location.kind === 'PHONE_INVITEE' ? where.location.value : null;
    textPhone = normalizePhone(called ?? input.textPhone);
    if (!textPhone && !fields.phone) fields.textPhone = t(input.textPhone ? 'form.phone' : 'form.phoneNeeded');
  }
  let priceKey: string | null = null;
  let couponId: number | null = null;
  if (paid && !covered) {
    const coupon = input.coupon ? await openCoupon(db, a.id, durationMin, input.coupon) : null;
    if (coupon) {
      if ('problem' in coupon) fields.coupon = t(coupon.problem);
      else [couponId, priceKey] = [coupon.id, coupon.priceKey];
    } else {
      priceKey = input.priceKey ?? (priceKeys.length === 1 ? priceKeys[0]! : null);
      if (!priceKey || !priceKeys.includes(priceKey)) fields.priceKey = t('err.price');
    }
    if (a.payWhere === 'CHOICE' && !input.payAt) fields.payAt = t('pay.choose');
  }
  // Paid at the visit: booked at once, with what it costs written on it. Everything about a checkout is only for `pays`.
  const atLocation = paid && !covered && (a.payWhere === 'LOCATION' || (a.payWhere === 'CHOICE' && input.payAt === 'LOCATION'));
  // Approved first, paid after (approve-pay.ts): now it is only a request, whatever it costs.
  const first = approvesThenPays(a);
  const pays = paid && !covered && !atLocation && !first;
  // Several visits at once, or several services back to back: null for an ordinary booking.
  const added = await chosenExtras(db, a, input.extras, true, t);
  const chain = 'error' in added || !added.length ? null : linksOf(a, durationMin, added);
  if ('error' in added) fields.extras = added.error;
  else if (chain) Object.assign(fields, chainProblems(added, input, signedIn ? viewer.email : input.email, t));
  const set = chain ? chainSet(chain, input.start) : planSet(a, input, durationMin, t);
  if (set && 'fields' in set) Object.assign(fields, set.fields);
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  // A round robin that matches its clients (match.ts): only the hosts who have what this one asked for.
  const matched = await narrow(db, a, matchAnswer(a, parsed.answers), t);
  if ('nobody' in matched) return c.json(problem('no_match', matched.nobody), 409);
  const among = matched.a;
  const together = set && !('fields' in set) ? {...set, visits: set.visits.map(v => (v.a === a ? {...v, a: among} : v))} : null;

  const userId = signedIn ? viewer.id! : null;
  const email = signedIn ? null : input.email!;
  const now = new Date();
  // From the cached rules: is this one of its start times (hours, notice, window)? Whether it is
  // still free, and under the meeting limits, is decided in the transaction.
  const offered = chain ? await chainFits(db, chain, input.start, now) : await isOffered(db, among, together ? together.visits.map(v => v.start) : offers, now, durationMin);
  if (!offered) return c.json(problem('slot_unavailable', t('err.noLonger')), 409);
  const bookerEmail = signedIn ? viewer.email : email;
  // The same answer whatever the reason, and only once the form is right: it tells nobody who is on the list.
  if (await isBlocked(db, bookerEmail)) return c.json(problem('not_allowed', t('err.blocked')), 403);
  const request = needsApproval({approval: a.approval, approvalNoticeMin: a.approvalNoticeMin, paid: isPriced(a), approveThenPay: first}, {start: input.start, now, email: bookerEmail, offers: offers.length});
  const claimed = signedIn || framed ? null : await claimedBooking(c);

  const due = atLocation ? await dueOf(db, c.req.url, priceKey!) : null;
  if (atLocation && !due) return c.json(problem('price_unavailable', t('err.priceUnread')), 409);
  // Nobody asks for something they could not pay for afterwards.
  if (first && priceKey && !(await dueOf(db, c.req.url, priceKey))) return c.json(problem('price_unavailable', t('err.priceGone')), 409);

  // Who takes the money is the owner's pick (src/server/payments/settings.ts): the built-in payments, or
  // their own Ezypay, Stripe or PayPal. With a provider, the price KEY is its stored row for the mode its
  // keys are in now: the amount is that row's, never anything the browser sent.
  const picked = pays ? await pickedProvider(db) : null;
  let providerPrice: ProviderPriceRow | null = null;
  if (picked) {
    providerPrice = picked.mode
      ? await db.providerPrice.findFirst({
          where: {provider: picked.provider, mode: picked.mode, key: priceKey!, archivedAt: null},
          select: {id: true, provider: true, mode: true, providerPriceId: true, amountMinor: true, currency: true, interval: true},
        })
      : null;
    if (!providerPrice || !inCurrentMode(providerPrice)) {
      return c.json(problem('price_unavailable', t('err.priceGone')), 409);
    }
  }

  // A paid booking pays as the person: with several ways to pay, they choose first.
  let gateway = input.gateway;
  if (pays && !gateway && !picked) {
    const ways = await listGateways(c.req.url, priceKey!);
    if (ways.ok && ways.data.length > 1) {
      return c.json({...problem('choose_gateway', t('err.choosePay')), gateways: ways.data}, 409);
    }
    if (ways.ok && ways.data.length === 1) gateway = ways.data[0]!.slug;
  }
  // Ezypay with several gateways connected (Stripe, Xendit, Razorpay, PayPal): the buyer picks, the same way.
  if (picked?.provider === 'ezypay' && !gateway) {
    const ways = await ezypayGateways();
    if (ways.ok && ways.data.length > 1) {
      return c.json({...problem('choose_gateway', t('err.choosePay')), gateways: ways.data}, 409);
    }
    if (ways.ok && ways.data.length === 1) gateway = ways.data[0]!.slug;
  }

  // A booking attempt carries a key from the browser: a double click, a retry or a reload gets the SAME
  // booking (`idempotent` answers a repeat from the stored answer, without checking the slot again).
  // Required (orders-and-stock.md rule 1). The scope never holds the address (AGENTS.md: never copy emails
  // into your own tables): a guest's is its SHA-256, which also keeps any valid address under 120 characters.
  const key = idempotencyKeyOf(c.req.raw);
  if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each booking attempt.'), 400);
  const scope = await bookingScope(userId, email);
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
    status: pays ? 'PENDING_PAYMENT' : request ? 'PENDING_APPROVAL' : 'CONFIRMED',
    timezone: input.timezone,
    locale: localeOf(c, settings),
    answers: parsed.answers,
    priceKey,
    due,
    // A request waits until the last time offered would start.
    holdExpiresAt: pays ? new Date(now.getTime() + HOLD_MS) : request ? new Date(Math.max(...offers.map(o => o.getTime()))) : null,
    linkHash: input.link ? await sha256Hex(input.link) : null,
    location,
    guests: input.guests,
    utm: input.utm,
    offers,
    holdHash: input.hold ? await sha256Hex(input.hold) : null,
    claimed,
    packageId,
    membership: included ? {id: membership!.id, who: memberFrom(viewer)!} : null,
    couponId,
    textPhone,
  };
  const already = () => c.json(problem('already_booked', t('err.already')), 409);
  await checkCalendars(db, among, input.start, together?.visits.at(-1)!.end ?? end);
  try {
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
          ...(atLocation ? {payAt: 'LOCATION'} : {}),
          ...(packageId ? {package: packageId} : {}),
          ...(included ? {member: true} : {}),
          ...(couponId ? {coupon: couponId} : {}),
          ...(textPhone ? {textPhone} : {}),
          ...(input.guests.length ? {guests: input.guests} : {}),
          ...(offers.length > 1 ? {offers: offers.map(o => o.toISOString())} : {}),
          ...(a.chosen ? {hosts: calendarKeysOf(a)} : {}),
          ...(together ? {set: together.visits.map(v => [v.a.id, v.start.toISOString()])} : {}),
        },
      },
      async tx => {
        const ids = together ? await bookSet(tx, together, draft) : [await insertIfFree(tx, among, draft)];
        for (const booked of ids) await keepTags(tx, booked, matched.tags);
        // The words are the owner's as they are now (or ours, in the page's language), not what the page says it showed.
        if (input.news && settings.newsEnabled && bookerEmail) {
          const wording = ownText(settings.texts, 'newsText', t.lang) || settings.newsText || t('news.default');
          // A yes at once only from an address known to be theirs; a typed one says so from its own mailbox (news-link.ts).
          if (signedIn && viewer.emailVerified) await sayYes(tx, {email: bookerEmail, kind: 'news', wording, source: 'booking'});
          else await keepNewsTick(tx, ids, bookerEmail, wording);
        }
        return {id: ids[0]!};
      }
    );
    id = done.value.id;
  } catch (error) {
    if (error instanceof Refused) {
      const about = together?.visits.find(v => v.a.title === error.at?.title)?.a ?? a;
      if (error.reason === 'already') return about.id === a.id ? already() : c.json(problem('already_booked', t('err.alreadyOther', {title: titleIn(about, t.lang)})), 409);
      if (error.reason === 'many') return c.json(problem('too_many_bookings', t('err.many', {count: about.maxUpcoming ?? 0})), 409);
      if (error.reason === 'paused') return c.json(problem('paused', t('err.paused')), 409);
      if (error.reason === 'busy') return busy(c);
      if (error.reason === 'package') {
        const why = await packageProblem(db, packageId!, userId!, a.id, input.start, t);
        // Only this time is too late for it: an earlier one can still use it.
        if (why && (await endsBefore(db, null, input.start, packageId))) return c.json(problem('package_ends', why), 409);
        // Nothing is wrong with it: the single-use link was used in the same moment.
        return why ? c.json(problem('package_unavailable', why), 409) : input.link ? linkProblem(c, 'link_used') : c.json(problem('package_unavailable', t('err.package')), 409);
      }
      if (error.reason === 'member') {
        const now = await membershipFor(db, viewer, a.id, latest);
        if (now?.ends) return c.json(memberEnded(now.ends, a, t), 409);
        const why = !now ? 'err.member.none' : visitsLeft(a.members!, now.used) === 0 ? 'err.member.used' : null;
        // Nothing is wrong with it: the single-use link was used in the same moment.
        return !why && input.link ? linkProblem(c, 'link_used') : c.json(problem('membership_unavailable', t(why ?? 'err.member.used')), 409);
      }
      if (error.reason === 'coupon') {
        // Its last use went to somebody else in the same moment (or staff stopped it); else it was the link's.
        const now = await openCoupon(db, a.id, durationMin, input.coupon!);
        if (!('problem' in now) && !now.full && input.link) return linkProblem(c, 'link_used');
        const why = t('problem' in now ? now.problem : 'err.coupon.used');
        return c.json({...problem('coupon_unavailable', why), fields: {coupon: why}}, 409);
      }
      if (error.reason === 'link_not_found' || error.reason === 'link_used' || error.reason === 'link_expired') return linkProblem(c, error.reason);
      // Of several in one go: which one, for the page to mark it.
      if (together) return c.json({...problem('set_unavailable', setProblem(together, error, input.timezone, t)), at: error.at?.start.toISOString() ?? null}, 409);
      const message = error.reason === 'limit' ? t('err.limit') : t('time.taken');
      return c.json(problem('slot_unavailable', message), 409);
    }
    if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different booking.'), 409);
    if (isUniqueViolation(error)) return already();
    throw error;
  }

  // At their host's own link, number or address, when they have one.
  const place: StoredLocation = hasOwnPlace(a, location.kind)
    ? {kind: location.kind, value: (await db.booking.findUnique({where: {id}, select: {locationValue: true}}))?.locationValue ?? location.value}
    : location;
  // Known from the service, except whose turn it was in a round robin.
  const host =
    isRotating(a.assignment)
      ? ((await hostsOfBookings(db, [id])).get(id) ?? null)
      : joinNames((isPooled(a) ? a.pool.map(p => p.name) : [a.hostName]).flatMap(n => hostNameFor(n) ?? [])) || null;
  /** The page shows its answer in the language it is in. */
  const said = inLanguage({title: a.title, policyText: a.policyText, calendarTitle: a.calendarTitle, calendarText: a.calendarText, texts: a.texts}, t.lang);
  const view: BookingView = {
    status: draft.status,
    startsAt: input.start.toISOString(),
    endsAt: end.toISOString(),
    timezone: input.timezone,
    firstName,
    appointment: {slug: a.slug, title: said.title, bookAgain: !a.oneOff, durationMin},
    // The host's link only for a confirmed (free) booking; a paid one gets it once it is paid.
    location: forInvitee(withPin(place, a.locations), draft.status === 'CONFIRMED', a.hideAddress),
    canChange: changeable({status: 'CONFIRMED', startsAt: input.start}, a.cancelCutoffMin),
    changesCloseAt: changesCloseAt({startsAt: input.start}, a.cancelCutoffMin).toISOString(),
    ...changesOf({status: draft.status, startsAt: input.start, endsAt: end, moveAskedAt: null, priceKey, checkoutId: null, clientPackageId: packageId, membershipUseId: included ? 1 : null, releasedAt: null}, {...a, membersOnly: Boolean(a.members?.only), allowRepeat: false}),
    guests: input.guests,
    // Made by the outbox drain, after this answer.
    platformMeeting: false,
    host,
    toPay: due ? formatMoney(due.minor, due.currency, t.tag) : null,
    ...(first && paid && !covered && draft.status === 'PENDING_APPROVAL' ? {paysAfter: true} : {}),
    fromPackage: packageId !== null,
    fromMembership: included,
    policyText: said.policyText,
    calendar: calendarWords(said, {client: a.capacity > 1 ? null : firstName, host}),
    ...(together ? {set: setView(together, t.lang)} : {}),
    ...(draft.locale ? {language: draft.locale} : {}),
  };

  const redirectUrl = afterBookingUrl(a.confirmationRedirectUrl, a.redirectDetails, {
    service: a.title,
    startsAt: view.startsAt,
    endsAt: view.endsAt,
    timezone: input.timezone,
    host,
    firstName,
    lastName,
    email: signedIn ? viewer.email : email,
    utm: input.utm,
  });
  if (!pays) {
    // The booking's effects are queued with it: ask for a run now (a refused ask loses nothing).
    background(c, kickEffects(c.req.url));
    // The owner's thank-you page is for a booking: a request isn't one yet.
    return c.json({booking: view, redirectUrl: request ? null : redirectUrl, checkout: null}, 201);
  }

  // A guest has no account to find this booking by: their browser keeps a claim to it.
  const claim = signedIn ? null : await claimCookie(c.req.url, id);
  if (claim) c.header('Set-Cookie', claim, {append: true});

  // The checkout never started: the hold is cancelled and its time freed, the single-use link and the coupon get their use
  // back (nothing was booked), and the attempt's key is freed with it: a retry (the page keeps the key after a
  // 5xx) makes a NEW attempt, never a checkout for this cancelled booking whose payment nothing would accept.
  const releaseHold = () => db.$executeRaw`
      WITH c AS (
        UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'payment_failed', "cancelled_at" = now(),
          "hold_expires_at" = NULL, "version" = "version" + 1, "updated_at" = now()
        WHERE "id" = ${id} AND "status" = 'PENDING_PAYMENT'
        RETURNING "id"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      ${linkUsesBack(Prisma.sql`c`)},
      k AS (
        DELETE FROM "idempotency_keys" WHERE "scope" = ${scope} AND "key" = ${key} AND EXISTS (SELECT 1 FROM c)
        RETURNING "id"
      )
      SELECT count(*) FROM h`;

  if (providerPrice) {
    // The owner's own provider: a checkout row for this hold, then the provider's checkout for the STORED price.
    const started = await startProviderCheckout(db, {
      bookingId: id,
      userId,
      price: providerPrice,
      origin: new URL(c.req.url).origin,
      cancelPath: input.cancelPath ?? `/book/${a.slug}/`,
      gateway: gateway ?? null,
    });
    if (!started.ok) {
      if (started.code === 'not_pending') return c.json(problem('booking_not_pending', t('err.notPending')), 409);
      await releaseHold();
      const status = started.status === 422 ? 422 : started.status === 0 ? 503 : 502;
      return c.json(problem('checkout_failed', t('err.checkout')), status);
    }
    return c.json(
      {
        booking: view,
        redirectUrl,
        checkout: {
          id: bookingCheckoutId(started.checkoutId),
          ref: started.checkoutId,
          provider: providerPrice.provider,
          mode: providerPrice.mode,
          embedded: started.step,
          redirectUrl: null,
        },
      },
      201
    );
  }

  // Paid: the platform's checkout for the price KEY (it charges the catalogue's amount).
  const started = await createCheckout(c.req.url, {
    price: priceKey!,
    successPath: input.successPath,
    cancelPath: input.cancelPath ?? `/book/${a.slug}/`,
    metadata: {bookingId: String(id), appointment: a.slug},
    // One checkout per hold: a retry for this booking gets the same checkout, never a second charge.
    idempotencyKey: `booking-hold-${String(id).padStart(8, '0')}`,
    // A guest's payment finds its booking by the metadata above (payments-hooks.ts), never by an address.
    ...(userId ? {customerRef: String(userId)} : {}),
    ...(bookerEmail ? {email: bookerEmail} : {}),
    ...(signedIn ? (viewer.name ? {name: viewer.name} : {}) : {name: [firstName, lastName].filter(Boolean).join(' ')}),
    ...(gateway ? {gateway} : {}),
  });
  if (!started.ok) {
    await releaseHold();
    const status = started.status === 422 ? 422 : started.status === 0 ? 503 : 502;
    return c.json(problem(started.code.toLowerCase(), t.lang === SOURCE ? started.message : t('err.checkout')), status);
  }
  await db.booking.update({where: {id}, data: {checkoutId: started.data.id}, select: {id: true}});
  return c.json(
    {
      booking: view,
      redirectUrl,
      checkout: {
        id: started.data.id,
        mode: started.data.mode,
        embedded: started.data.embedded ?? null,
        redirectUrl: `/checkout/?id=${encodeURIComponent(started.data.id)}`,
      },
    },
    201
  );
}

/** What the page sends to keep a time: the service, the time, and the hold it has already (`hold`), which moves. */
export const holdBody = validator('json', (value, c) => {
  const t = answerIn(c);
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const start = typeof v.start === 'string' && v.start.length <= 40 ? new Date(v.start) : null;
  if (typeof v.appointment !== 'string' || !SLUG_RE.test(v.appointment) || (start && Number.isNaN(start.getTime()))) return c.json(invalid({start: t('err.time')}), 422);
  const hosts = parseHostKeys(v.hosts);
  if (hosts === undefined) return c.json(invalid({hosts: t('err.hostsAgain')}), 422);
  const extras = parseExtras(v.extras);
  if (!extras) return c.json(invalid({extras: t('err.servicesAgain')}), 422);
  return {
    hosts,
    extras,
    appointment: v.appointment,
    /** None: the hold is let go. */
    start,
    duration: typeof v.duration === 'number' ? v.duration : null,
    /** Which answer was given to the question that picks a host (match.ts). */
    match: typeof v.match === 'number' && Number.isInteger(v.match) && v.match >= 0 ? v.match : null,
    hold: typeof v.hold === 'string' && LINK_TOKEN_RE.test(v.hold) ? v.hold : null,
    /** The single-use link it is opened with: a one-off meeting has no times without it. */
    link: typeof v.link === 'string' && LINK_TOKEN_RE.test(v.link) ? v.link : null,
  };
});

interface HoldInput {
  appointment: string;
  start: Date | null;
  duration: number | null;
  hold: string | null;
  link: string | null;
  /** Who joins, where the client chooses. */
  hosts: string[] | null;
  /** Services added to it: the time of all of them is kept. */
  extras: string[];
  /** Which answer was given to the question that picks a host (match.ts). */
  match?: number | null;
}

/** Keeps one time on these calendars (`slot_holds`) until `until`, under their locks as a booking is. `forClient`: not while the service is paused. False: it isn't free. */
export async function holdSeat(db: Db, a: LiveAppointment, on: readonly number[], {start, end, hash, until}: {start: Date; end: Date; hash: string; until: Date}, forClient = false): Promise<boolean> {
  const {ctes, lo, hi, seat} = seatChecks(a, on, start, end, 0, {holds: {mine: hash}});
  const row = await underLocks(db, a, on, freeHolds(a, on, lo, hi, null, LOCKED), Prisma.sql`
    WITH ${ctes},
    old AS (DELETE FROM "slot_holds" WHERE "token_hash" = ${hash} AND NOT ("host_id" = ANY(${[...on]}::int[])) RETURNING 1),
    ins AS (
      INSERT INTO "slot_holds" ("token_hash", "appointment_id", "host_id", "blocked_from", "blocked_to", "seat_key", "expires_at")
      SELECT ${hash}, ${a.id}, k."host", ${lo}, ${hi}, ${seat}, ${until}
      FROM unnest(${[...on]}::int[]) AS k("host") CROSS JOIN chk
      WHERE chk.has_seat AND NOT chk.clash AND NOT chk.over_limit AND NOT (${forClient} AND chk.paused)
      ON CONFLICT ("token_hash", "host_id") DO UPDATE SET "appointment_id" = EXCLUDED."appointment_id", "blocked_from" = EXCLUDED."blocked_from",
        "blocked_to" = EXCLUDED."blocked_to", "seat_key" = EXCLUDED."seat_key", "expires_at" = EXCLUDED."expires_at"
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM ins)::int AS id, chk.has_seat, chk.clash, chk.over_limit, false AS dup FROM chk`);
  return Boolean(row?.id);
}

/** Undoes the transaction of a time that isn't kept after all. */
class NotKept extends Error {}

/**
 * `holdSeat` on whoever would be booked: their calendars, or null when it isn't free. Round robin: one host of those free then,
 * as the booking would choose; the others stay open to other people. `claim`: written with it, both or neither, and before the
 * hosts' locks (as `bookOffList` takes its entry); false: nothing is kept.
 */
export async function keepSeat(db: PrismaClient, a: LiveAppointment, seat: {start: Date; end: Date; hash: string; until: Date}, claim?: (tx: Prisma.TransactionClient) => Promise<boolean>): Promise<number[] | null> {
  const hold = async (on: readonly number[]) => {
    if (!claim) return holdSeat(db, a, on, seat, true);
    try {
      await db.$transaction(async tx => {
        if (!(await claim(tx)) || !(await holdSeat(tx, a, on, seat, true))) throw new NotKept();
      });
      return true;
    } catch (error) {
      if (error instanceof NotKept) return false;
      throw error;
    }
  };
  const rotating = isRotating(a.assignment);
  const keys = rotating ? (await roundRobinOrder(db, a, seat.start, seat.end, new Date())).slice(0, ROUND_ROBIN_TRIES) : calendarKeysOf(a);
  for (const on of rotating ? keys.map(k => [...fixedKeysOf(a), k]) : keys.length ? [keys] : []) if (await hold(on)) return on;
  return null;
}

/**
 * Keeps a time for a browser while its visitor fills the form in (`appointments.hold_min`), or lets it go. Under the
 * hosts' locks, like a booking: of two people choosing the last seat at once, one gets it. One browser keeps one time.
 */
export async function keepTime(c: Context, db: PrismaClient, input: HoldInput, viewer: Viewer) {
  const t = answerIn(c);
  const letGo = async () => void (input.hold && (await db.slotHold.deleteMany({where: {tokenHash: await sha256Hex(input.hold)}})));
  if (!input.start) {
    await letGo();
    return c.json({hold: null, until: null});
  }
  const [over, live] = await Promise.all([overLimit(c, db, {kind: 'hold'}), loadBookableAppointment(db, input.appointment)]);
  if (!live || (live.oneOff && !(await isLinkOf(db, live.id, input.link)))) return c.json(problem('not_found', t('err.noService')), 404);
  if (live.paused) {
    await letGo();
    return c.json(problem('paused', t('err.paused')), 409);
  }
  // Members only: nobody else can keep its times from them.
  if (live.members?.only) {
    if (viewer.state === 'returning') return c.json(problem('token_expired', 'Your session needs refreshing.'), 401);
    if (viewer.state !== 'user') return c.json(problem('sign_in_required', t('err.member.signIn')), 401);
    const mine = await membershipFor(db, viewer, live.id, input.start);
    if (!mine) return c.json({...problem('members_only', t('err.member.only')), join: joinTo(live)}, 403);
    if (mine.ends) {
      await letGo();
      return c.json(memberEnded(mine.ends, live, t), 409);
    }
  }
  const found = withChosen(live, input.hosts, t);
  if ('error' in found) return c.json(invalid({hosts: found.error}), 422);
  const added = await chosenExtras(db, found, input.extras, false, t);
  if ('error' in added) return c.json(invalid({extras: added.error}), 422);
  // Not kept, but still theirs to book: the form works the same without a hold.
  if (over || !found.holdMin) {
    await letGo();
    return c.json({hold: null, until: null});
  }
  const matched = await narrow(db, found, matchOption(found, input.match ?? null), t);
  if ('nobody' in matched) {
    await letGo();
    return c.json(problem('no_match', matched.nobody), 409);
  }
  const durationMin = input.duration ?? found.durationMin;
  const chain = added.length ? linksOf(matched.a, durationMin, added) : null;
  const a = chain ? wholeOf(chain) : matched.a;
  const start = input.start;
  const gone = () => c.json(problem('slot_unavailable', t('time.taken')), 409);
  if (!a.durationOptions.includes(durationMin) || !(chain ? await chainFits(db, chain, start, new Date()) : await isOffered(db, a, [start], new Date(), durationMin))) return gone();
  const end = new Date(start.getTime() + durationMin * MINUTE);
  const {token, hash} = input.hold ? {token: input.hold, hash: await sha256Hex(input.hold)} : await newManageToken();
  const until = new Date(Date.now() + a.holdMin * MINUTE);
  try {
    if (await keepSeat(db, a, {start, end, hash, until})) return c.json({hold: token, until: until.toISOString()});
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.reason === 'busy') return busy(c);
  }
  await letGo();
  return gone();
}

type ComingRow = NonNullable<Awaited<ReturnType<typeof comingBooking>>>;
const comingView = (row: ComingRow): ComingBooking => ({
  status: row.status as BookingStatus,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  timezone: row.timezone,
  title: row.appointment.title,
  ...textsOf(row.appointment.texts, ['title']),
  tag: row.appointment.tag ?? null,
  attending: row.attendingAt !== null,
  allowCancel: row.appointment.allowCancel,
  allowMove: row.appointment.allowMove,
  cancelCutoffMin: row.appointment.cancelCutoffMin,
  ...(row.locale ? {language: row.locale} : {}),
});

/**
 * A request becomes a booking: at its time, or at one of those the client offered (`asked`), by the same statement as a move.
 * One with a price to pay online isn't confirmed by it: its time is kept until `payUntil` and the client gets a link to pay
 * (approve-pay.ts), unless `free`. `refused`: the answer that says why not. The caller writes the audit row and asks for the emails.
 */
export async function approveRequest(
  c: Context,
  db: PrismaClient,
  id: number,
  asked: Date | null,
  free = false,
  takeKept = false
): Promise<{refused: Response} | {changed: boolean; startsAt: string; endsAt: string; payUntil: string | null}> {
  const row = await db.booking.findFirst({
    where: await staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id),
    select: {...moveSelect, holdExpiresAt: true, payAskedAt: true, priceKey: true, dueMinor: true, clientPackageId: true, membershipUseId: true, offers: {select: {startsAt: true}, orderBy: {position: 'asc'}, take: L.offerTimes.max}},
  });
  if (!row) return {refused: c.json(problem('not_found', 'No such booking.'), 404)};
  // Pressed twice: the same answer.
  if (row.status === 'CONFIRMED' || (toBePaid(row) && !free)) {
    return {changed: false, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString(), payUntil: toBePaid(row) ? (row.holdExpiresAt?.toISOString() ?? null) : null};
  }
  if (toBePaid(row)) return {refused: c.json(problem('not_allowed', 'You approved it already, and the client was asked to pay.'), 409)};
  if (row.status !== 'PENDING_APPROVAL' || !row.holdExpiresAt || row.holdExpiresAt.getTime() <= Date.now()) {
    return {refused: c.json(problem('not_allowed', 'This request isn’t waiting for an answer any more.'), 409)};
  }
  const times = row.offers.length ? row.offers.map(o => o.startsAt) : [row.startsAt];
  if (!asked && times.length > 1) return {refused: c.json(invalid({start: 'Choose one of the times the client offered.'}), 422)};
  const start = asked ?? times[0]!;
  if (!times.some(t => t.getTime() === start.getTime())) return {refused: c.json(invalid({start: 'Choose one of the times the client offered.'}), 422)};
  if (start.getTime() <= Date.now()) return {refused: c.json(problem('slot_unavailable', 'That time has passed. Choose another.'), 409)};
  const live = await loadBookableAppointment(db, row.appointment.slug, {forStaff: true});
  if (!live || live.id !== row.appointmentId) return {refused: c.json(problem('not_bookable', 'This service can’t be booked right now. Reload the page and try again.'), 409)};
  // Round robin: its own host when they are free then, else a colleague who is (the client was offered anybody's times).
  const target = await moveTarget(db, await narrowMove(db, live, row.id, row.hostId), isRotating(live.assignment) ? {id, hostId: null} : row, null);
  if ('refused' in target) {
    return {refused: c.json(problem('not_allowed', target.refused === 'host_gone' ? 'This service’s host can’t take bookings any more. Give the service another host, then approve the request.' : HANDOVER_REFUSED[target.refused]), 409)};
  }
  const end = new Date(start.getTime() + minutesOf(row) * MINUTE);
  // What it cost is written on the request (its price; a visit from a package or a membership is paid for), not read from the service as it is now.
  const payBy = !free && paysAfterYes(row) ? payDeadline(start, live.payWithinHours) : null;
  // Its price may have gone since it was asked for: nobody could pay, and the time would be kept for nothing.
  if (payBy && !(await dueOf(db, c.req.url, row.priceKey!))) {
    return {refused: c.json(problem('price_unavailable', 'This can’t be paid online right now: its price may no longer be on sale. Approve it without payment, or decline it.'), 409)};
  }
  // One of several offered times: none was kept for them, so it may be kept for somebody on a waiting list by now.
  const kept = (await keptAmong(db, target.a, [start], minutesOf(row), await reachOf(c, PERMISSIONS.BOOKING_MANAGE), new Date(), {except: id})).get(start.getTime());
  if (kept && !takeKept) return {refused: timeKept(c, kept)};
  try {
    await checkCalendars(db, target.a, start, end);
    await moveIfFree(db, target.a, row, start, end, null, {covering: target.covering, approve: true, payBy, free});
    if (kept) background(c, tellTaken(db, await releaseKept(db, id, kept)));
  } catch (error) {
    if (isUniqueViolation(error)) return {refused: c.json(problem('already_booked', 'This client has another upcoming booking for this service by now. Decline this request, or cancel that booking first.'), 409)};
    if (!(error instanceof Refused)) throw error;
    if (error.reason === 'busy') return {refused: busy(c)};
    if (error.reason === 'changed') return {refused: changed(c)};
    return {refused: c.json(problem('slot_unavailable', error.reason === 'limit' ? 'The meeting limit for that period is reached.' : 'You aren’t free at that time any more.'), 409)};
  }
  return {changed: true, startsAt: start.toISOString(), endsAt: end.toISOString(), payUntil: payBy?.toISOString() ?? null};
}

/* -------------------------------- routes -------------------------------- */

/** `{hours}`: how long from now a client may still pay for an approved booking. */
/** `{paid?}`: how they paid outside the site; left out or null = they don't pay. */
const confirmUnpaidBody = validator('json', (value, c) => {
  const paid = (value as {paid?: unknown} | null)?.paid ?? null;
  return paid === null || (PAID_HOW as readonly unknown[]).includes(paid) ? {paid: paid as PaidHow | null} : c.json(invalid({paid: 'Say how they paid.'}), 422);
});
const moreTimeBody = validator('json', (value, c) => {
  const hours = (value as {hours?: unknown} | null)?.hours;
  return (L.payWithinHours as readonly unknown[]).includes(hours) ? {hours: hours as number} : c.json(invalid({hours: `Choose one of ${L.payWithinHours.join(', ')} hours.`}), 422);
});

/** `{gateway?}`: the way to pay for an approved booking, when there are several. */
const payBody = validator('json', value => {
  const gateway = (value as {gateway?: unknown} | null)?.gateway;
  return {gateway: typeof gateway === 'string' && /^[a-z0-9_-]{1,40}$/.test(gateway) ? gateway : null};
});

export const bookingRoutes = new Hono()
  // ---- book ----
  .post('/', bookBody, withViewer, refuseDemo, withDb, async c => book(c, c.var.db, c.req.valid('json'), c.var.viewer))

  // Keeps the chosen time while the form is filled in; `start: null` lets it go. The viewer only for a service for members.
  .post('/hold', holdBody, withViewer, withDb, async c => keepTime(c, c.var.db, c.req.valid('json'), c.var.viewer))

  // ---- "Yes, I'm coming" (attending.ts) ----
  .get('/coming/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const row = await comingBooking(c.var.db, c.req.param('ref'));
    return row ? c.json({booking: comingView(row)}) : c.json(problem('not_found', answerIn(c)('err.linkOld')), 404);
  })
  .post('/coming/:ref', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const row = await comingBooking(db, c.req.param('ref'));
    if (!row) return c.json(problem('not_found', answerIn(c)('err.linkOld')), 404);
    const now = new Date();
    if (row.status !== 'CONFIRMED' || row.endsAt <= now) return c.json(problem('not_active', answerIn(c)('err.notOn')), 409);
    // At this same time only: one moved meanwhile is asked again.
    if (!row.attendingAt) await db.booking.updateMany({where: {id: row.id, status: 'CONFIRMED', startsAt: row.startsAt, attendingAt: null}, data: {attendingAt: now}});
    return c.json({booking: comingView({...row, attendingAt: now})});
  })

  // ---- the invitee's manage link ----
  .get('/by-token/:token', tokenParam, withDb, async c => {
    const hash = await sha256Hex(c.req.valid('param').token);
    const row = await c.var.db.booking.findUnique({
      where: {manageTokenHash: hash},
      select: {...viewSelect, seriesId: true, cancelReason: true, needsRefund: true, refundedAt: true, offers: {select: {startsAt: true}, orderBy: {position: 'asc'}, take: L.offerTimes.max}},
    });
    c.header('Cache-Control', 'private, no-store');
    if (!row) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    const offers = row.status === 'PENDING_APPROVAL' && row.offers.length ? {offers: row.offers.map(o => o.startsAt.toISOString())} : {};
    const [hosts, settings, pack] = await Promise.all([
      hostsOfBookings(c.var.db, [row.id]),
      loadBookingSettings(c.var.db),
      row.clientPackageId ? c.var.db.clientPackage.findUnique({where: {id: row.clientPackageId}, select: {membershipId: true}}) : null,
    ]);
    const booking: BookingView = {...toView(row, hosts.get(row.id), bookingLanguage(row.locale, settings).t.tag), ...endOf(row), ...offers, ...(row.seriesId ? {inSet: true} : {}), ...(await payAmountOf(c.var.db, c.req.url, row, bookingLanguage(row.locale, settings).t.tag)), ...(row.membershipUseId ? {visitBackUntil: await visitBackUntil(c.var.db, row.membershipUseId)} : {}), ...(pack?.membershipId ? {packageMonthly: true} : {})};
    // The service it moves within, for the calendar: read here, since a one-off meeting's own page answers nobody without its link.
    const a = booking.canMove ? await loadBookableAppointment(c.var.db, row.appointment.slug) : null;
    const service = a && a.id === row.appointmentId ? publicAppointment(a, await loadBookingSettings(c.var.db)) : null;
    // Where its calendar ends, when their membership does so within the days ahead that can be booked at all.
    const ends = a && service && !askedToMove(row) ? await moveEnds(c.var.db, row, a, new Date(Date.now() + (L.bookingWindowDays.max + 1) * 86_400_000)) : null;
    if (ends) booking.moveEndsAt = ends.toISOString();
    return c.json({booking, service});
  })

  // The client reads their booking in another language: its page, and every email from now on. Of several booked in one go,
  // all of them: they share their emails.
  .post('/by-token/:token/language', tokenParam, languageBody, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const lang = offeredOne(c.req.valid('json').language, offered(await loadBookingSettings(db)));
    if (!lang) return c.json(invalid({language: 'Choose one of the languages offered.'}), 422);
    const hash = await sha256Hex(c.req.valid('param').token);
    const count = await db.$executeRaw`
      UPDATE "bookings" x SET "locale" = ${lang}, "updated_at" = now()
      FROM "bookings" b WHERE b."manage_token_hash" = ${hash} AND (x."id" = b."id" OR x."series_id" = b."series_id")`;
    return count ? c.json({ok: true}) : c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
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
        UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = CASE WHEN b."status" = 'CONFIRMED' THEN 'invitee' ELSE 'withdrawn' END,
          "cancel_note" = ${reason}, "cancelled_at" = now(), "hold_expires_at" = NULL, "move_asked_at" = NULL,
          "needs_refund" = b."needs_refund" OR (b."status" = 'CONFIRMED' AND ${refundOwed}), "version" = b."version" + 1, "updated_at" = now()
        FROM "appointments" ap
        WHERE b."manage_token_hash" = ${hash} AND (b."status" IN ('CONFIRMED', 'PENDING_APPROVAL') OR ${TO_BE_PAID}) AND ap."id" = b."appointment_id"
          -- The cutoff is for a confirmed one: a request, approved or not, can be taken back until it is paid.
          AND (b."status" <> 'CONFIRMED' OR (ap."allow_cancel" AND b."starts_at" > now() + make_interval(mins => COALESCE(ap."cancel_cutoff_min", ${L.changeCutoffMin}))))
        RETURNING b."id", b."version", b."cancel_reason"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      -- A request taken back gives its single-use link the use back (nothing was booked).
      ${linkUsesBack(Prisma.sql`(SELECT "id" FROM c WHERE "cancel_reason" = 'withdrawn')`)},
      ${visitsBack(Prisma.sql`c`)},
      fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM c)`)})
      SELECT ${VIEW_COLUMNS}, EXISTS (SELECT 1 FROM c) AS changed
      FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE b."manage_token_hash" = ${hash}`;
    c.header('Cache-Control', 'private, no-store');
    if (!found) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    const row = viewRowOf(found);
    if (!found.changed) {
      if (row.status === 'CANCELLED') return c.json({booking: toView(row)}); // already done: same answer
      const t = await answerWith(c, () => loadBookingSettings(db));
      return c.json(row.status === 'CONFIRMED' && !row.appointment.allowCancel ? turnedOff('cancelled', t) : tooLate('cancelled', row.appointment.cancelCutoffMin, t), 409);
    }
    background(c, kickEffects(c.req.url));
    return c.json({booking: toView(row)});
  })

  // Approved, and waiting for the client to pay: the checkout for it (approve-pay.ts).
  .post('/by-token/:token/pay', tokenParam, payBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const {token} = c.req.valid('param');
    return payApproved(c, db, token, await sha256Hex(token), c.var.viewer, c.req.valid('json').gateway);
  })

  // Back from the payment of an approved booking, without paying: to its own page, by the link this browser kept (claims.ts).
  // Another browser gets no answer about it: "Find my booking" sends the link to the client's own address.
  .get('/pay-back/:id', c => {
    const id = idOf(c.req.param('id'));
    const token = id ? keptBack(c, id) : null;
    c.header('Cache-Control', 'private, no-store');
    c.header('Referrer-Policy', 'no-referrer');
    return c.redirect(token ? managePath(token) : '/book/manage/', 303);
  })

  .post('/by-token/:token/reschedule', tokenParam, rescheduleBody, withDb, async c => {
    const db = c.var.db;
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const {start, timezone} = c.req.valid('json');
    const hash = await sha256Hex(c.req.valid('param').token);
    const row = await db.booking.findUnique({where: {manageTokenHash: hash}, select: viewSelect});
    c.header('Cache-Control', 'private, no-store');
    if (!row) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    return moveMine(c, db, row, start, timezone);
  })

  // ---- the calendar file: always the booking's newest version (SEQUENCE = version) ----
  // The invitee's token, or a guest's (their own file: no manage link, only themselves as attendee).
  .get('/by-token/:token/invite.ics', tokenParam, withDb, async c => {
    const token = c.req.valid('param').token;
    const found = await byToken(c.var.db, await sha256Hex(token), {
      id: true,
      status: true,
      cancelReason: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      locale: true,
      version: true,
      locationKind: true,
      locationValue: true,
      firstName: true,
      appointment: {select: {title: true, texts: true, capacity: true, allowCancel: true, allowMove: true, cancelCutoffMin: true, calendarTitle: true, calendarText: true, ...appointmentLocationSelect}},
      syncs: {where: {target: PLATFORM_MEETING}, select: {status: true}, take: 1},
      guests: {select: {email: true}, orderBy: {position: 'asc'}, take: L.guests},
    });
    c.header('Cache-Control', 'private, no-store');
    const row = found?.booking;
    // Nor for a request that never became a booking: its file would say where (a hidden address, the host's link).
    if (!found || !row || neverBooked(row)) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    const site = siteOrigin(c);
    const a = row.appointment;
    const where = bookingLocationOf(row, a);
    // Our join page when it meets on the platform (unless meetings aren't set up), else the host's own link.
    const platform = isPlatformMeeting(where) && row.syncs[0]?.status !== 'skipped';
    const joinUrl = platform ? `${site}${joinPath(token)}` : where.kind === 'LINK' ? where.value : null;
    const {lang, t} = bookingLanguage(row.locale, await loadBookingSettings(c.var.db));
    const own = inLanguage(a, lang);
    // Asked for only when the owner's words name the host.
    const named = `${own.calendarTitle}${own.calendarText}`.includes('{host}') ? ((await hostsOfBookings(c.var.db, [row.id])).get(row.id) ?? null) : null;
    const words = calendarWords(own, {client: a.capacity > 1 ? null : row.firstName, host: named});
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
        title: words.title,
        text: words.text,
        location: calendarLocation(where, joinUrl, undefined, t),
        joinUrl,
        t,
        manageUrl: found.guest ? null : `${site}${managePath(token)}`,
        changes: row.status === 'CONFIRMED' ? changeKind(a, row.startsAt) : null,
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
      ...joinSelect,
    });
    if (!found) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    return joinAnswer(c, found.booking, found.guest);
  })

  // ---- signed in: my own bookings (whose they are: my-bookings.ts) ----
  // `when=upcoming`: what is still to come, the next one first. `when=past`: the rest (over or cancelled), newest first.
  // Neither: all of them, newest first. `from`, `to`, `tz`: the ones that start on those days, whatever their status, in one answer.
  .get('/mine', mineQuery, withViewer, requireAuth, withDb, async c => {
    const {when, cursor, range} = c.req.valid('query');
    const upcoming = {status: {in: OPEN_STATUSES}, endsAt: {gt: new Date()}};
    const order = range || when === 'upcoming' ? 'asc' : 'desc';
    const size = range ? L.myCalendarMax : PAGE_SIZE;
    const rows = await c.var.db.booking.findMany({
      where: range ? {...mineWhere(c.var.viewer), startsAt: {gte: zonedToUtc(range.from, 0, range.tz), lt: zonedToUtc(addDays(range.to, 1), 0, range.tz)}} : {AND: [mineWhere(c.var.viewer), when === 'upcoming' ? upcoming : when === 'past' ? {NOT: upcoming} : {}, cursor ? afterBooking(order, cursor.at, cursor.id) : {}]},
      select: {...viewSelect, manageTokenHash: true, erasedAt: true, cancelReason: true, needsRefund: true, refundedAt: true, partRefundMinor: true, partRefundCurrency: true, rating: {select: {stars: true, createdAt: true}}, offers: {select: {startsAt: true}, orderBy: {position: 'asc'}, take: L.offerTimes.max}},
      orderBy: [{startsAt: order}, {id: order}],
      take: size + 1,
    });
    const page = rows.slice(0, size);
    const last = page.at(-1);
    const [hosts, settings, charges] = await Promise.all([
      hostsOfBookings(c.var.db, page.map(r => r.id)),
      loadBookingSettings(c.var.db),
      chargesOf(c.var.db, page.flatMap(r => (chargeState(r) && r.checkoutId ? [r.checkoutId] : []))),
    ]);
    // Over, and it can still be rated: the page the email after it links to (routes/ratings.ts asks the same again).
    const rateAt = new Map(
      await Promise.all(
        page
          .filter(row => settings.ratingsEnabled && row.status === 'CONFIRMED' && !row.erasedAt && rateState({endsAt: row.endsAt, ratedAt: row.rating?.createdAt ?? null}) === 'open')
          .map(async row => [row.id, await ratePath(row.id)] as const)
      )
    );
    // Approved and to be paid: on the booking's own page, the one its email links to.
    const payAt = new Map(
      await Promise.all(
        page.filter(toBePaid).map(async row => {
          const kept = await keptLink(row);
          return [row.id, kept && managePath(kept.token)] as const;
        })
      )
    );
    const items: MyBooking[] = page.map(row => {
      const view = toView(row, hosts.get(row.id));
      const rate = rateAt.get(row.id);
      return {
        id: row.id,
        status: view.status,
        startsAt: view.startsAt,
        endsAt: view.endsAt,
        timezone: view.timezone,
        appointment: view.appointment,
        location: view.location,
        canChange: view.canChange && view.status === 'CONFIRMED',
        canCancel: view.canCancel,
        canMove: view.canMove,
        canEditGuests: view.canEditGuests,
        moveAsked: view.moveAsked,
        allowCancel: view.allowCancel,
        allowMove: view.allowMove,
        guests: view.guests,
        platformMeeting: view.platformMeeting,
        ...(view.recorded ? {recorded: true, canWatch: view.canWatch, watch: view.watch} : {}),
        host: view.host,
        ...(row.status === 'PENDING_APPROVAL' && row.offers.length ? {offers: row.offers.map(o => o.startsAt.toISOString())} : {}),
        fromMembership: view.fromMembership,
        fromPackage: view.fromPackage,
        ...(row.status === 'CONFIRMED' && (row.checkoutId || row.duePaidAt) ? {paid: true as const} : {}),
        ...chargedOf(row, charges),
        ...finishOf(row, c.var.viewer.id),
        ...whyOf(row),
        ...(view.toPay ? {toPay: view.toPay} : {}),
        ...(view.payUntil ? {payUntil: view.payUntil, payPath: payAt.get(row.id) ?? null} : {}),
        ...(row.status === 'CONFIRMED' && row.endsAt.getTime() > Date.now() ? {calendar: view.calendar} : {}),
        ...(rate ? {rate: {path: rate, stars: row.rating?.stars ?? null}} : {}),
      };
    });
    c.header('Cache-Control', 'private, no-store');
    if (range) return c.json({items, nextCursor: null, truncated: rows.length > size});
    return c.json({items, nextCursor: rows.length > size && last ? `${last.startsAt.getTime()}.${last.id}` : null});
  })

  .get('/mine/:id/join', withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage', account: c.var.viewer.id!})) return tooMany(c);
    const id = idOf(c.req.param('id'));
    const row = id ? await db.booking.findFirst({where: {id, ...mineWhere(c.var.viewer)}, select: joinSelect}) : null;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    return joinAnswer(c, row, null);
  })

  // Their own unpaid hold at the owner's provider: its checkout, opened again (finish-paying.ts).
  .post('/mine/:id/pay', withViewer, requireAuth, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage', account: c.var.viewer.id!})) return tooMany(c);
    const id = idOf(c.req.param('id'));
    return id ? finishPaying(c, db, id, c.var.viewer.id!) : c.json(problem('not_found', 'No such booking.'), 404);
  })

  .post('/mine/:id/cancel', withViewer, requireAuth, refuseDemo, cancelBody, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const mine = mineSql(c.var.viewer);
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const {reason, unpaidOnly} = c.req.valid('json');
    // ONE statement. Walking away from an unpaid hold is the same as the hold running out: the checkout may still be
    // open, and a payment that arrives later confirms the booking again (confirmPaidBooking) instead of taking money
    // for nothing. A paid, confirmed one is flagged for a refund.
    const [found] = await db.$queryRaw<ViewSqlRow[]>`
      WITH c AS (
        UPDATE "bookings" b SET "status" = 'CANCELLED',
          "cancel_reason" = CASE WHEN b."status" = 'CONFIRMED' THEN 'invitee' WHEN b."status" = 'PENDING_APPROVAL' OR ${TO_BE_PAID} THEN 'withdrawn' ELSE 'payment_timeout' END,
          "cancel_note" = CASE WHEN b."status" <> 'PENDING_PAYMENT' OR ${TO_BE_PAID} THEN ${reason} END,
          "needs_refund" = b."needs_refund" OR (b."status" = 'CONFIRMED' AND ${refundOwed}),
          "cancelled_at" = now(), "hold_expires_at" = NULL, "move_asked_at" = NULL, "version" = b."version" + 1, "updated_at" = now()
        FROM "appointments" ap
        WHERE b."id" = ${id} AND ${mine} AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL') AND ap."id" = b."appointment_id"
          AND (NOT ${unpaidOnly}::boolean OR b."status" = 'PENDING_PAYMENT')
          -- The cutoff is for a confirmed one: a hold nobody paid for, and a request, can be let go at any time.
          AND (b."status" <> 'CONFIRMED' OR (ap."allow_cancel" AND b."starts_at" > now() + make_interval(mins => COALESCE(ap."cancel_cutoff_min", ${L.changeCutoffMin}))))
        RETURNING b."id", b."version", b."cancel_reason"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      -- An unpaid hold walked away from, or a request taken back, gives its single-use link the use back (nothing was booked).
      ${linkUsesBack(Prisma.sql`(SELECT "id" FROM c WHERE "cancel_reason" <> 'invitee')`)},
      ${visitsBack(Prisma.sql`c`)},
      fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM c)`)})
      SELECT ${VIEW_COLUMNS}, EXISTS (SELECT 1 FROM c) AS changed
      FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE b."id" = ${id} AND ${mine}`;
    if (!found) return c.json(problem('not_found', 'No such booking.'), 404);
    const row = viewRowOf(found);
    if (!found.changed) {
      if (row.status === 'CANCELLED') return c.json({booking: toView(row)});
      if (unpaidOnly) return c.json(problem('not_unpaid', answerIn(c)('checkout.noNeed')), 409);
      return c.json(row.status === 'CONFIRMED' && !row.appointment.allowCancel ? turnedOff('cancelled', answerIn(c)) : tooLate('cancelled', row.appointment.cancelCutoffMin, answerIn(c)), 409);
    }
    background(c, kickEffects(c.req.url));
    return c.json({booking: toView(row)});
  })

  // The same as moving it through the emailed link, for the person whose it is.
  .post('/mine/:id/reschedule', withViewer, requireAuth, refuseDemo, rescheduleBody, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (await overLimit(c, db, {kind: 'manage', account: c.var.viewer.id!})) return tooMany(c);
    const {start, timezone} = c.req.valid('json');
    const row = id ? await db.booking.findFirst({where: {id, ...mineWhere(c.var.viewer)}, select: viewSelect}) : null;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    return moveMine(c, db, row, start, timezone);
  })

  // ---- a client lost the email with the link ----
  // Always the same answer, whoever has or hasn't booked, and the lookup runs after it: nobody learns who booked
  // here. What is found goes only to the address itself.
  .post('/find-links', findBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    const {email} = c.req.valid('json');
    if (await overLimit(c, db, {kind: 'findLink'}, {kind: 'findEmail', key: email})) return tooMany(c);
    background(c, sendMyLinks(db, email));
    return c.json({ok: true, message: answerIn(c)('err.findSent', {email})}, 202);
  })

  // ---- staff ----
  // The calendar: every active booking (not cancelled) in a range of days, in the admin's zone.
  // Before `/admin/:id`. Names only: the calendar shows no emails and no answers, only whether there is an address.
  .get('/admin/calendar', calendarQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const [read, manages, manage] = await Promise.all([
      reachOf(c, PERMISSIONS.BOOKING_READ),
      permissionScope(c, PERMISSIONS.BOOKING_MANAGE),
      reachOf(c, PERMISSIONS.BOOKING_MANAGE),
    ]);
    const rows = await db.booking.findMany({
      where: {
        startsAt: {gte: zonedToUtc(q.from, 0, q.tz), lt: zonedToUtc(addDays(q.to, 1), 0, q.tz)},
        status: {not: 'CANCELLED'},
        ...bookingsOfWho(read),
      },
      select: {
        id: true,
        status: true,
        startsAt: true,
        endsAt: true,
        userId: true,
        email: true,
        firstName: true,
        lastName: true,
        erasedAt: true,
        appointment: {select: {id: true, title: true, tag: true, hostId: true, groupId: true, poll: {select: {bookingId: true}}}},
        hosts: {where: {hostId: {in: peopleOf(manage)}}, select: {hostId: true}, take: L.poolHosts},
      },
      orderBy: [{startsAt: 'asc'}, {id: 'asc'}],
      take: L.calendarMax + 1,
    });
    const page = rows.slice(0, L.calendarMax);
    // Account names for signed-in bookers who left the name fields empty (one query, never per row).
    const users = await userEmails(db, page.filter(r => !r.firstName && !r.lastName).map(r => r.userId), false);
    // The rule of `POST /admin/:id/move`, which decides again.
    const mine = (r: (typeof page)[number]) => manages !== 'none' && reachesBooking(manage, r.appointment, r.hosts.map(h => h.hostId));
    const now = Date.now();
    c.header('Cache-Control', 'private, no-store');
    const answer: CalendarBookings = {
      items: page.map(r => ({
        id: r.id,
        status: r.status as BookingStatus,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        appointment: {id: r.appointment.id, title: r.appointment.title, tag: r.appointment.tag},
        invitee: {name: [r.firstName, r.lastName].filter(Boolean).join(' ') || (r.userId ? users.get(r.userId)?.name : '') || 'Unknown'},
        canMove: r.status === 'CONFIRMED' && r.endsAt.getTime() > now && mine(r),
        emailed: Boolean(r.email || r.userId) || tellsEverybody(r),
      })),
      truncated: rows.length > L.calendarMax,
    };
    return c.json(answer);
  })

  .get('/admin', adminQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const db = c.var.db;
    const [reach, fullEmails, manage] = await Promise.all([reachOf(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_EMAILS), reachOf(c, PERMISSIONS.BOOKING_MANAGE)]);
    const {where, order} = await adminBookingsWhere(db, q, {all: reach.all, me: reach, fullEmails, now: new Date()});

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
    // Bookers and hosts in ONE read (a host's email is never sent: only their name). A client's is always read: masked for
    // staff who may not see it in full, never missing, or the dashboard says they can't be emailed.
    const users = await userEmails(db, [...page.map(r => r.userId), ...page.flatMap(r => r.hosts.map(h => h.hostId))], true);
    const names = new Map([...users].map(([id, u]) => [id, u.name]));
    const last = page.at(-1);
    const answer: BookingsPage = {
      // `reach`: somebody may see everybody's bookings and act on their own only.
      items: page.map(r => ({...toAdminRow(r, users, fullEmails, names), reach: reachesBooking(manage, r.appointment, r.hosts.map(h => h.hostId))})),
      nextCursor: rows.length > PAGE_SIZE && last ? `${last.startsAt.getTime()}.${last.id}` : null,
    };
    return c.json(answer);
  })

  // ---- staff book for a client (before `/admin/:id`) ----
  .get('/admin/services', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const reach = await reachOf(c, PERMISSIONS.BOOKING_MANAGE);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await staffServices(c.var.db, reach.all, reach, idOf(c.req.query('id'))));
  })

  .get('/admin/services/:id/slots', slotsQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const q = c.req.valid('query');
    const a = id ? await staffService(c, c.var.db, id, hostParam(c), idList(c.req.query('hostIds')?.split(','))) : 'not_found';
    if (a === 'not_found') return c.json(problem('not_found', 'No such service.'), 404);
    if (a === 'not_host') return c.json(invalid({hostId: 'Choose one of the hosts.'}), 422);
    const durationMin = q.duration ?? a.durationMin;
    if (!a.durationOptions.includes(durationMin)) return c.json(invalid({duration: 'Choose one of the durations offered.'}), 422);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await staffSlots(c.var.db, a, q, durationMin, 0, null, {who: await reachOf(c, PERMISSIONS.BOOKING_MANAGE), own: idOf(c.req.query('waiting')) ?? null}));
  })

  // What waits for staff, each counted to 100 at most: ONE statement, the refunds on their partial index.
  .get('/admin/attention', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const [scope, reach] = await Promise.all([staffScopeSql(c, PERMISSIONS.BOOKING_READ), reachOf(c, PERMISSIONS.BOOKING_READ)]);
    const [row] = await c.var.db.$queryRaw<{refunds: number; hostless: number; requests: number; recordings: number; waiting: number}[]>`
      SELECT
        ${toSaveSql(scope)} AS recordings,
        (SELECT count(*) FROM (SELECT 1 FROM "bookings" b WHERE b."needs_refund" AND ${scope} LIMIT 100) x)::int AS refunds,
        (SELECT count(*) FROM (
          SELECT 1 FROM "bookings" b
          WHERE b."starts_at" > now() - interval '1 day' AND b."ends_at" > now() AND b."status" = 'CONFIRMED' AND b."host_id" IS NOT NULL AND ${scope}
            -- Nobody left to meet the client: a team's meeting goes on with the hosts who are still here.
            AND NOT EXISTS (
              SELECT 1 FROM "booking_hosts" h
              WHERE h."booking_id" = b."id" AND h."active" AND ${takesBookings(Prisma.sql`h."host_id"`)})
            AND NOT ${takesBookings(Prisma.sql`b."host_id"`)}
          LIMIT 100) x)::int AS hostless,
        (SELECT count(*) FROM (
          SELECT 1 FROM "bookings" b WHERE b."status" = 'PENDING_APPROVAL' AND b."hold_expires_at" > now() AND ${scope} LIMIT 100) x)::int AS requests,
        (SELECT count(*) FROM (
          SELECT 1 FROM "waitlist_entries" w JOIN "appointments" a ON a."id" = w."appointment_id"
          WHERE w."until_date" >= current_date AND ${serviceSql(reach, 'a')} LIMIT 100) x)::int AS waiting`;
    c.header('Cache-Control', 'private, no-store');
    return c.json({refunds: row?.refunds ?? 0, hostless: row?.hostless ?? 0, requests: row?.requests ?? 0, recordings: row?.recordings ?? 0, waiting: row?.waiting ?? 0} satisfies BookingAttention);
  })

  // Before a role is deleted, or hosts no more: what the people who host only by it leave behind.
  .get('/admin/leaving-role/:slug', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb, async c => {
    const hosts = await hostsOnlyBy(c.var.db, c.req.param('slug'));
    c.header('Cache-Control', 'private, no-store');
    return c.json(await leftBehind(c.var.db, hosts.map(h => h.id)));
  })

  // Before somebody is suspended, or loses a role (`without`: nothing when another role of theirs hosts too): the same.
  .get('/admin/leaving/:userId', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb, async c => {
    const userId = idOf(c.req.param('userId'));
    if (!userId) return c.json(problem('not_found', 'No such person.'), 404);
    const without = c.req.query('without');
    const leaves = !without || (await hostsOnlyBy(c.var.db, without, userId)).length > 0;
    c.header('Cache-Control', 'private, no-store');
    return c.json(await leftBehind(c.var.db, leaves ? [userId] : []));
  })

  // Confirmed at once, whatever the service costs: staff take the money themselves (`priceKey` says what is owed).
  // The questions are the client's to answer: staff write what matters in the note.
  .post('/admin', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), staffBookBody, withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each booking attempt.'), 400);
    const [over, service] = await Promise.all([overLimit(c, db, {kind: 'staffBook', account: me}), staffService(c, db, input.appointmentId, input.hostId, input.hostIds ?? [])]);
    if (over) return tooMany(c);
    if (service === 'not_found') return c.json(problem('not_found', 'This service is not taking bookings.'), 404);
    if (service === 'not_host') return c.json(invalid({hostId: 'Choose one of the hosts.'}), 422);
    // Outside the hours: everything else still stands (other bookings, busy calendars, seats, limits, the future).
    const a = input.outside ? outsideHours(service, input.start) : service;

    if (input.contact && !input.waiting) {
      const handle = handleOf(input.contact.id);
      const known = handle && (await detailsOf(db, handle, await contactScope(c, PERMISSIONS.BOOKING_MANAGE)));
      if (!known) return c.json(problem('not_found', 'No such contact.'), 404);
      if (input.contact.email) input.email = known.email;
      // Somebody who may only see part of the number gets it onto the booking only where the host has to call the client.
      const calls = (input.location === null ? a.locations[0] : a.locations[input.location])?.kind === 'PHONE_INVITEE';
      if (input.contact.phone && (calls || (await can(c, PERMISSIONS.BOOKING_EMAILS)))) input.phone = known.phone;
    }

    const fields: Fields = {};
    const where = chooseLocation(a.locations, input.location, input.phone);
    if ('fields' in where) Object.assign(fields, where.fields);
    const durationMin = input.duration ?? a.durationMin;
    if (!a.durationOptions.includes(durationMin)) fields.duration = 'Choose one of the durations offered.';
    const priceKeys = pricesOf(a, durationMin);
    const priceKey = input.priceKey ?? (priceKeys.length === 1 ? priceKeys[0]! : null);
    if (priceKey ? !priceKeys.includes(priceKey) : priceKeys.length > 0) fields.priceKey = 'Choose one of the prices.';
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    // Paid at the location: staff see and mark it like one a client booked. A price nobody can read stays "what they owe".
    const due = priceKey && a.payWhere !== 'ONLINE' ? await dueOf(db, c.req.url, priceKey) : null;
    const now = new Date();
    const reach = await reachOf(c, PERMISSIONS.BOOKING_MANAGE);
    const waiting = input.waiting ? await waitingPerson(db, {id: input.waiting, appointmentId: a.id, appointment: servicesOfWho(reach)}) : null;
    // No longer on the list: pressed twice, the key below answers with the booking already made; anything else is a 404.
    const gone = Boolean(input.waiting && !waiting);
    if (!gone && !(await isOffered(db, a, [input.start], now, durationMin))) return c.json(problem('slot_unavailable', 'That time is not available. Choose another.'), 409);
    const kept = gone ? undefined : (await keptAmong(db, a, [input.start], durationMin, reach, now, {own: waiting?.id})).get(input.start.getTime());
    if (kept && !input.takeKept) return timeKept(c, kept);

    const [waitingFirst, ...waitingLast] = (waiting?.name ?? '').split(' ');
    const location = (where as {location: StoredLocation}).location;
    const draft: NewBooking = {
      start: input.start,
      end: new Date(input.start.getTime() + durationMin * MINUTE),
      userId: null,
      email: waiting ? waiting.email : input.email,
      firstName: waiting ? waitingFirst! : input.firstName,
      lastName: waiting ? waitingLast.join(' ') : input.lastName,
      status: 'CONFIRMED',
      timezone: waiting ? waiting.timezone : input.timezone,
      locale: waiting?.locale ?? null,
      // Their number, where staff read a booking's answers (the location already holds it when the host calls them).
      answers: input.phone && location.kind !== 'PHONE_INVITEE' ? [{questionId: 0, label: 'Phone', kind: 'phone', value: input.phone}] : [],
      priceKey,
      due,
      holdExpiresAt: null,
      linkHash: null,
      location,
      guests: [],
      utm: null,
      staff: {createdById: me, note: input.note},
    };
    if (!gone) await checkCalendars(db, a, draft.start, draft.end);
    let done: {value: {id: number}; replayed: boolean};
    let taken: TakenTime[] = [];
    try {
      done = await idempotent(
        db,
        {scope: `staff-booking:${me}`, key, request: {...input, ...(input.outside ? {} : {outside: undefined}), start: input.start.toISOString(), durationMin, priceKey}},
        async tx => {
          const book = async () => {
            const id = await insertIfFree(tx, a, draft);
            if (kept) taken = await releaseKept(tx, id, kept);
            return id;
          };
          if (!input.waiting) return {id: await book()};
          const id = waiting && (await bookOffList(tx, waiting.id, book));
          if (!id) throw new Refused('gone');
          return {id};
        }
      );
    } catch (error) {
      const already = () => c.json(problem('already_booked', 'This client already has an upcoming booking for this service. Move that one, or let clients book this service more than once in its settings.'), 409);
      if (error instanceof Refused) {
        if (error.reason === 'gone') return c.json(problem('not_found', 'They are no longer on the waiting list.'), 404);
        if (error.reason === 'already') return already();
        if (error.reason === 'many') return c.json(problem('too_many_bookings', manyText(a)), 409);
        if (error.reason === 'busy') return busy(c);
        return c.json(problem('slot_unavailable', error.reason === 'limit' ? 'The meeting limit for that period is reached. Choose another time.' : 'That time was just taken. Choose another.'), 409);
      }
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different booking.'), 409);
      if (isUniqueViolation(error)) return already();
      throw error;
    }
    if (!done.replayed) await audit(db, {actorUserId: me, action: 'booking_made', target: ['booking', done.value.id], ...(input.waiting ? {meta: FROM_LIST} : {})});
    background(c, tellTaken(db, taken));
    background(c, kickEffects(c.req.url));
    return c.json({id: done.value.id, startsAt: draft.start.toISOString(), endsAt: draft.end.toISOString()}, 201);
  })

  // ---- staff move a booking, or hand it to another host ----
  .get('/admin/:id/hosts', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const reach = await reachOf(c, PERMISSIONS.BOOKING_MANAGE);
    // Whose booking it is, is for managers and a team's admins (among the team).
    if (!handsOver(reach)) return forbidden(c);
    const row = id
      ? await db.booking.findFirst({
          where: {id, ...bookingsOfWho(reach)},
          select: {
            appointment: {
              select: {assignment: true, capacity: true, pool: {where: {active: true, fixed: false}, select: {userId: true}, orderBy: {userId: 'asc'}, take: L.poolHosts}},
            },
          },
        })
      : null;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const {assignment, capacity, pool} = row.appointment;
    c.header('Cache-Control', 'private, no-store');
    const fixed = assignment === 'COLLECTIVE' ? 'collective' : assignment === 'SINGLE' && capacity > 1 ? 'group' : null;
    if (fixed) return c.json({hosts: [], fixed} satisfies HandoverHosts);
    const hosts =
      isRotating(assignment)
        ? (await bookableHosts(db, pool.map(p => p.userId).filter(p => reachesHost(reach, p)))).sort((x, y) => x.name.localeCompare(y.name))
        : await hostChoices(db, reach.all ? null : peopleOf(reach));
    return c.json({hosts, fixed: null} satisfies HandoverHosts);
  })

  .get('/admin/:id/slots', slotsQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const hostId = hostParam(c);
    const [where, reach] = await Promise.all([staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id), reachOf(c, PERMISSIONS.BOOKING_MANAGE)]);
    const row = await db.booking.findFirst({where, select: moveSelect});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (hostId !== null && hostId !== row.hostId && !(handsOver(reach) && reachesHost(reach, hostId))) return c.json(problem('forbidden', 'Only staff who manage every booking can hand one over.'), 403);
    const live = await loadBookableAppointment(db, row.appointment.slug, {forStaff: true});
    if (!live) return c.json(problem('not_bookable', 'This booking can’t be moved right now. Reload the page and try again.'), 409);
    const target = await moveTarget(db, live, row, hostId);
    if ('refused' in target) return c.json(invalid({hostId: HANDOVER_REFUSED[target.refused]}), 422);
    c.header('Cache-Control', 'private, no-store');
    const chain = row.status === 'CONFIRMED' ? await chainOf(db, row.id, staffTarget(db, row.id, hostId), true) : null;
    if (chain === 'gone') return c.json(problem('not_bookable', CHAIN_GONE), 409);
    return c.json(await staffSlots(db, target.a, c.req.valid('query'), minutesOf(row), row.id, chain, {who: reach}));
  })

  .post('/admin/:id/move', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), moveBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const input = c.req.valid('json');
    const [where, reach] = await Promise.all([staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id), reachOf(c, PERMISSIONS.BOOKING_MANAGE)]);
    const row = await db.booking.findFirst({where, select: moveSelect});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const start = input.start ?? row.startsAt;
    const moves = start.getTime() !== row.startsAt.getTime();
    const hands = input.hostId !== null && input.hostId !== row.hostId;
    // Whose booking it is, is the managers' decision (a team's admin: among the team): a host moves their own in time only.
    if (hands && !(handsOver(reach) && reachesHost(reach, input.hostId))) return c.json(problem('forbidden', 'Only staff who manage every booking can hand one over.'), 403);
    if (row.status !== 'CONFIRMED' || row.endsAt.getTime() <= Date.now()) {
      return c.json(problem('not_allowed', row.status === 'PENDING_PAYMENT' ? 'This booking is waiting for payment. Move it once it is paid.' : row.status === 'PENDING_APPROVAL' ? 'This is a request. Approve it first.' : 'Only a confirmed booking that isn’t over can be moved.'), 409);
    }
    const at = bookingLocationOf(row, row.appointment);
    const place = hands && input.place && isHostsPlace(at.kind) ? newPlace(at.kind, input.place) : null;
    if (place && 'error' in place) return c.json(invalid({place: place.error}), 422);
    if (!moves && !hands) return c.json({ok: true, startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString()});
    const live = await loadBookableAppointment(db, row.appointment.slug, {forStaff: true});
    if (!live || live.id !== row.appointmentId) return c.json(problem('not_bookable', 'This booking can’t be moved right now. Reload the page and try again.'), 409);
    const found = await moveTarget(db, live, row, input.hostId);
    if ('refused' in found) return c.json(invalid({hostId: HANDOVER_REFUSED[found.refused]}), 422);
    const target = moves && input.outside ? {...found, a: outsideHours(found.a, start)} : found;
    const durationMin = minutesOf(row);
    // Booked back to back with others: a new time is one for all of them.
    const chain = moves ? await chainOf(db, id, staffTarget(db, id, input.hostId), true) : null;
    if (chain === 'gone') return c.json(problem('not_bookable', CHAIN_GONE), 409);
    // One of them was handed to a colleague: not a host's own to move (nor a team's admin's, outside the team).
    if (chain && chain.parts.some(p => p.hostId !== row.hostId && !reachesHost(reach, p.hostId))) return c.json(problem('not_allowed', 'One of the services booked together is with a colleague. Ask someone who manages every booking to move them.'), 409);
    const whole = chain && chainSpan(chain, chainStart(chain, start));
    if (chain && whole && input.outside) chain.links = visitsAt(chain.links, whole.start).map((v, i) => ({...chain.links[i]!, a: outsideHours(v.a, v.start)}));
    // The same time stays allowed whatever the hours are now.
    const offered = !moves || (chain && whole ? await chainFits(db, chain.links, whole.start, new Date(), seatsOf(chain)) : await isOffered(db, target.a, [start], new Date(), durationMin, id));
    if (!offered) return c.json(problem('slot_unavailable', 'That time is not available. Choose another.'), 409);
    const kept = (await (chain ? keptByChain(db, chain, [start], reach, new Date()) : keptAmong(db, target.a, [start], durationMin, reach, new Date(), {except: id}))).get(start.getTime());
    if (kept && !input.takeKept) return timeKept(c, kept);
    const end = new Date(start.getTime() + durationMin * MINUTE);
    try {
      await checkCalendars(db, target.a, whole?.start ?? start, whole?.end ?? end);
      if (chain && whole) await moveChain(db, chain, whole.start, null, () => true);
      else await moveIfFree(db, target.a, row, start, end, null, {covering: target.covering});
      if (kept) for (const part of chain?.parts ?? [{id}]) background(c, tellTaken(db, await releaseKept(db, part.id, kept)));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (error.reason === 'busy') return busy(c);
      if (error.reason === 'changed') return changed(c);
      const message =
        error.reason === 'limit'
          ? 'The meeting limit for that period is reached. Choose another time or host.'
          : hands && !moves
            ? 'That host isn’t free at this time. Choose another host, or another time.'
            : 'That time was just taken. Choose another.';
      return c.json(problem('slot_unavailable', message), 409);
    }
    // With the move, before its emails go out: they then say the new host's own link or number.
    if (place && place.value !== at.value) await setPlace(db, {id}, at.kind, place.value);
    await audit(db, {
      actorUserId: c.var.viewer.id,
      action: hands ? 'booking_handed_over' : 'booking_moved',
      target: ['booking', id],
      meta: {...(moves ? {from: row.startsAt.toISOString(), to: start.toISOString()} : {}), ...(chain ? {together: chain.parts.map(p => String(p.id))} : {}), ...(hands ? {fromHost: row.hostId, toHost: input.hostId} : {})},
    });
    background(c, kickEffects(c.req.url));
    return c.json({ok: true, startsAt: start.toISOString(), endsAt: end.toISOString()});
  })

  // ---- a request: the host says yes or no ----
  // Yes: confirmed at its time, or at one of those the client offered (`start`), by the same statement as a move: the
  // host's calendar, limits and seats are checked again, since none of several offered times was kept for them.
  // One to be paid online isn't confirmed yet: the client is sent a link to pay, and its time is kept until `payUntil`.
  .post('/admin/:id/approve', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), approveBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const {start, free, takeKept} = c.req.valid('json');
    const done = await approveRequest(c, c.var.db, id, start, free, takeKept);
    if ('refused' in done) return done.refused;
    if (done.changed) {
      await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'booking_approved', target: ['booking', id], ...(free ? {meta: {free: true}} : {})});
      background(c, kickEffects(c.req.url));
    }
    return c.json({ok: true, startsAt: done.startsAt, endsAt: done.endsAt, payUntil: done.payUntil});
  })

  // Approved, and not paid here: booked without it (they paid in cash or by bank transfer), or given longer (unpaid.ts).
  .post('/admin/:id/confirm-unpaid', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), confirmUnpaidBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {paid} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    // Paid outside the site: what it costs is written on the booking, like a payment at the location.
    const [asked] = paid ? await db.$queryRaw<{price_key: string | null}[]>`SELECT b."price_key" FROM "bookings" b WHERE b."id" = ${id} AND b."status" = 'PENDING_PAYMENT' AND ${scope}` : [];
    const due = asked?.price_key ? await dueOf(db, c.req.url, asked.price_key) : null;
    if (asked && !due) return c.json(problem('price_unavailable', 'The price can’t be read right now, so the payment can’t be written down. Try again in a moment.'), 409);
    const row = await confirmUnpaid(db, id, scope, paid && due ? {...due, how: paid, by: c.var.viewer.id!} : null);
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    // Pressed twice, or their payment came in at the same moment: it is booked either way.
    if (!row.changed && row.status !== 'CONFIRMED') return c.json(problem('not_allowed', 'This booking isn’t waiting for payment any more.'), 409);
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_confirmed_unpaid', target: ['booking', id], ...(paid ? {meta: {how: paid}} : {})});
      background(c, kickEffects(c.req.url));
    }
    return c.json({ok: true, changed: row.changed});
  })
  .post('/admin/:id/more-time', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), moreTimeBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {hours} = c.req.valid('json');
    const [over, scope] = await Promise.all([overLimit(c, db, {kind: 'staffBook', account: c.var.viewer.id!}), staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE)]);
    if (over) return tooMany(c);
    const row = await giveMoreTime(db, id, hours, scope);
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed) {
      const waits = row.status === 'PENDING_PAYMENT' && row.until !== null && row.until.getTime() > Date.now();
      return waits ? c.json(invalid({hours: 'They already have at least that long.'}), 422) : c.json(problem('not_allowed', 'This booking isn’t waiting for payment any more.'), 409);
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_pay_extended', target: ['booking', id], meta: {hours}});
    background(c, kickEffects(c.req.url));
    return c.json({ok: true, payUntil: row.until!.toISOString()});
  })

  // No: its time is free again, a single-use link gets its use back, and the client is told (with the reason, if any).
  .post('/admin/:id/decline', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), staffCancelBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {reason, emailClient} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const [row] = await declineBookings(db, [id], reason, scope, emailClient);
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && !(row.status === 'CANCELLED' && row.cancel_reason === 'declined')) return c.json(problem('not_allowed', declineRefusal), 409);
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_declined', target: ['booking', id], ...(emailClient === null ? {} : {meta: {emailClient}})});
      background(c, kickEffects(c.req.url));
    }
    return c.json({ok: true, status: 'CANCELLED' as const});
  })

  // ---- the client's email: correct it, send the link again ----
  // A mistyped address: the booking takes the right one, the link that went to the wrong one stops working, and the
  // confirmation goes out again with a new link (the drain sees no confirmation sent). An account's address is its own.
  .put('/admin/:id/email', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), correctBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {email} = c.req.valid('json');
    const [over, scope] = await Promise.all([overLimit(c, db, {kind: 'staffBook', account: c.var.viewer.id!}), staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE)]);
    if (over) return tooMany(c);
    let row: {status: string; user_id: number | null; over: boolean; changed: boolean} | undefined;
    try {
      row = await db.$transaction(async tx => {
        // What staff saved about the client follows the address. The contacts' lock first, as an erase takes them.
        await lockContacts(tx);
        const before = await tx.booking.findUnique({where: {id}, select: {email: true}});
        const [done] = await tx.$queryRaw<NonNullable<typeof row>[]>`
        WITH e AS (
          UPDATE "bookings" b SET "email" = ${email}, "manage_token_hash" = NULL, "confirmation_sent_at" = NULL,
            -- Approved, and to be paid: the right address is asked to pay, with a new link.
            "last_notice" = CASE WHEN ${TO_BE_PAID} THEN 'requested:again' ELSE b."last_notice" END, "pay_asked_at" = CASE WHEN ${TO_BE_PAID} THEN now() ELSE b."pay_asked_at" END, "pay_reminded_at" = NULL,
            "version" = b."version" + 1, "updated_at" = now()
          -- Booked with others in one go: all of those still to come.
          WHERE (b."id" = ${id} OR b."series_id" = (SELECT o."series_id" FROM "bookings" o WHERE o."id" = ${id}))
            AND ((b."status" = 'CONFIRMED' AND b."ends_at" > now()) OR (${TO_BE_PAID} AND b."hold_expires_at" > now())) AND b."user_id" IS NULL AND b."email" IS DISTINCT FROM ${email} AND ${scope}
          RETURNING b."id", b."version"
        ),
        fx AS (${enqueueFrom(Prisma.sql`e`)})
        SELECT b."status", b."user_id", CASE WHEN ${TO_BE_PAID} THEN b."hold_expires_at" <= now() ELSE b."status" <> 'CONFIRMED' OR b."ends_at" <= now() END AS over, EXISTS (SELECT 1 FROM e) AS changed FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`;
        if (done?.changed && before?.email) await followAddress(tx, before.email, email);
        return done;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return c.json(problem('already_booked', 'That address already has an upcoming booking for this service.'), 409);
      throw error;
    }
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (row.user_id !== null) return c.json(problem('account_email', 'This client booked with their account, so they change the address there.'), 409);
    if (row.over) return c.json(problem('not_allowed', 'Only a confirmed booking still to come, or one you approved that waits for payment, can get a new address.'), 409);
    if (!row.changed) return c.json(invalid({email: 'That is the address it has now. Use “Send the link again” instead.'}), 422);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_email_changed', target: ['booking', id]});
    background(c, kickEffects(c.req.url));
    return c.json({ok: true});
  })

  .post('/admin/:id/resend', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const [over, where] = await Promise.all([overLimit(c, db, {kind: 'staffBook', account: c.var.viewer.id!}), staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id)]);
    if (over) return tooMany(c);
    const row = await db.booking.findFirst({where, select: {id: true, status: true, endsAt: true, payAskedAt: true, holdExpiresAt: true}});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const until = toBePaid(row) ? row.holdExpiresAt : row.status === 'CONFIRMED' ? row.endsAt : null;
    if (!until || until.getTime() <= Date.now()) return c.json(problem('not_allowed', 'Only a confirmed booking still to come, or one you approved that waits for payment, has a link to send.'), 409);
    const outcome = await resendLink(db, id);
    if (outcome === 'no_email') return c.json(problem('no_email', 'There is no email address on this booking. Add one first.'), 409);
    if (outcome === 'not_sent') return c.json(problem('email_not_sent', 'The email could not be sent right now. Try again in a few minutes.'), 503);
    if (outcome === 'queued') background(c, kickEffects(c.req.url));
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_link_resent', target: ['booking', id]});
    return c.json({ok: true});
  })

  // A host writes to the client of a booking without ever seeing the address (`site:booking:emails` is separate).
  .post('/admin/:id/message', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), messageBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {message} = c.req.valid('json');
    const [over, where] = await Promise.all([overLimit(c, db, {kind: 'message', account: c.var.viewer.id!}), staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id)]);
    if (over) return tooMany(c);
    const row = await db.booking.findFirst({where, select: {id: true, status: true, payAskedAt: true}});
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    // A hold nobody paid for was never confirmed to anyone (one its host approved was).
    if (row.status === 'PENDING_PAYMENT' && !toBePaid(row)) return c.json(problem('not_allowed', 'This booking is waiting for payment. You can write to the client once it is paid.'), 409);
    const outcome = await sendClientMessage(db, id, c.var.viewer.name, message);
    if (outcome === 'no_email') return c.json(problem('no_email', 'There is no email address on this booking.'), 409);
    if (outcome === 'not_sent') return c.json(problem('email_not_sent', 'The email could not be sent right now. Try again in a few minutes.'), 503);
    // That it was sent, never what it said.
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_message_sent', target: ['booking', id]});
    return c.json({ok: true});
  })

  // Another address, number or link for this one booking (its kind stays). The client and the hosts are told.
  .put('/admin/:id/place', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), placeBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const [over, where] = await Promise.all([overLimit(c, db, {kind: 'staffBook', account: c.var.viewer.id!}), staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id)]);
    if (over) return tooMany(c);
    const row = await db.booking.findFirst({
      where,
      select: {id: true, version: true, status: true, endsAt: true, locationKind: true, locationValue: true, appointment: {select: appointmentLocationSelect}},
    });
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (row.status !== 'CONFIRMED' || row.endsAt.getTime() <= Date.now()) return c.json(problem('not_allowed', 'Only a confirmed booking that isn’t over can get a new place.'), 409);
    const {kind, value} = bookingLocationOf(row, row.appointment);
    if (!isHostsPlace(kind)) return c.json(problem('not_allowed', 'This booking has no address, number or link of yours to change.'), 409);
    const next = newPlace(kind, c.req.valid('json').value);
    if ('error' in next) return c.json(invalid({value: next.error}), 422);
    if (next.value === value) return c.json({ok: true, value});
    if (!(await setPlace(db, {id, version: row.version}, kind, next.value))) return changed(c);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_place_changed', target: ['booking', id], meta: {kind}});
    background(c, kickEffects(c.req.url));
    return c.json({ok: true, value: next.value});
  })

  // The money went back (at the provider: nothing is refunded from here). ONE statement, once.
  .post('/admin/:id/refunded', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const [row] = await db.$queryRaw<{refunded: boolean; changed: boolean}[]>`
      WITH r AS (
        UPDATE "bookings" b SET "needs_refund" = false, "refunded_at" = now(), "updated_at" = now()
        WHERE b."id" = ${id} AND b."needs_refund" AND ${scope}
        RETURNING b."id"
      )
      SELECT b."refunded_at" IS NOT NULL AS refunded, EXISTS (SELECT 1 FROM r) AS changed FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && !row.refunded) return c.json(problem('not_allowed', 'No refund is owed on this booking.'), 409);
    if (row.changed) await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_refunded', target: ['booking', id]});
    return c.json({ok: true});
  })

  .get('/admin/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const [where, fullEmails, manages] = await Promise.all([
      staffWhere(c, PERMISSIONS.BOOKING_READ, id),
      can(c, PERMISSIONS.BOOKING_EMAILS),
      reachOf(c, PERMISSIONS.BOOKING_MANAGE),
    ]);
    const row = await db.booking.findFirst({
      where,
      select: {
        ...adminSelect,
        appointment: {select: {...adminSelect.appointment.select, allowGuests: true, poll: {select: {bookingId: true, votes: {select: {name: true, email: true}, take: POLL_LIMITS.voters}}}}},
        guests: {select: {position: true, email: true, noShowAt: true}, orderBy: {position: 'asc'}, take: L.guests},
        answers: true,
        checkoutId: true,
        duePaidById: true,
        cancelledAt: true,
        cancelTellClient: true,
        noShowAt: true,
        hostNoShowAt: true,
        rating: {select: {stars: true, comment: true, updatedAt: true}},
        hostNote: true,
        utm: true,
        offers: {select: {startsAt: true}, orderBy: {position: 'asc'}, take: L.offerTimes.max},
      },
    });
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    const me = c.var.viewer.id!;
    // An unpaid one has a checkout too.
    const checkout = chargeState(row) || row.partRefundMinor ? row.checkoutId : null;
    const [users, charges] = await Promise.all([userEmails(db, [row.userId, row.createdById, row.duePaidById, ...row.hosts.map(h => h.hostId)], true), chargesOf(db, checkout ? [checkout] : [])]);
    const names = new Map([...users].map(([id, u]) => [id, u.name]));
    // An address or a number in the answers is as private as the invitee's own: masked unless the viewer may see emails.
    // A host who has to call this client keeps the number.
    const given = storedAnswers(row.answers);
    const calls = row.locationKind === 'PHONE_INVITEE' && row.hosts.some(h => h.hostId === me);
    const masked = fullEmails ? given : maskedAnswers(given);
    // Who answered the poll it came from, by name: masked addresses can look the same.
    const voters = new Map(row.appointment.poll?.votes.map(v => [v.email, v.name]));
    const answers = calls ? masked.map((a, i) => (a.kind === 'phone' ? given[i]! : a)) : masked;
    const booking: BookingAdminDetail = {
      ...toAdminRow(row, users, fullEmails, names),
      // As private as the invitee's own address.
      guests: row.guests.map(g => (fullEmails ? g.email : maskEmail(g.email))),
      guestList: row.guests.map(g => ({position: g.position, name: voters.get(g.email) ?? null, email: fullEmails ? g.email : maskEmail(g.email), noShow: g.noShowAt !== null})),
      canEditGuests: row.status === 'CONFIRMED' && row.endsAt.getTime() > Date.now() && row.appointment.allowGuests && row.appointment.capacity === 1 && row.erasedAt === null,
      paidBy: row.duePaidById ? (names.get(row.duePaidById) ?? 'Staff') : null,
      hostNoShowAt: row.hostNoShowAt?.toISOString() ?? null,
      rating: row.rating && {stars: row.rating.stars, comment: row.rating.comment, at: row.rating.updatedAt.toISOString()},
      canMarkHost: manages.all,
      answers,
      checkoutId: row.checkoutId,
      paidOnline: (checkout && charges.get(checkout)) || null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      keptQuiet: cancelledQuietly(row),
      noShowAt: row.noShowAt?.toISOString() ?? null,
      hostNote: row.hostNote,
      // The same rule as the note's save: staff who manage every booking, or their team's, or a host of this one.
      reach: reachesBooking(manages, row.appointment, row.hosts.map(h => h.hostId)),
      canEditNote: reachesBooking(manages, row.appointment, row.hosts.map(h => h.hostId)),
      canHandOver: handsOver(manages),
      bookedBy: row.createdById ? (names.get(row.createdById) ?? 'Staff') : null,
      utm: cleanUtm(row.utm),
      offers: row.status !== 'PENDING_APPROVAL' ? [] : row.offers.length ? row.offers.map(o => o.startsAt.toISOString()) : [row.startsAt.toISOString()],
      answerBy: row.status === 'PENDING_APPROVAL' ? (row.holdExpiresAt?.toISOString() ?? null) : null,
      asksToPay: paysAfterYes(row),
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
    const [readScope, write] = await Promise.all([staffScopeSql(c, PERMISSIONS.BOOKING_READ), reachOf(c, PERMISSIONS.BOOKING_MANAGE).then(bookingSql)]);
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
    const [row] = await markNoShow(db, [id], scope);
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && row.status !== 'NO_SHOW') return c.json(problem('not_allowed', noShowRefusal), 409);
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_no_show', target: ['booking', id]});
      background(c, kickEffects(c.req.url));
    }
    return c.json({ok: true, status: 'NO_SHOW' as const});
  })

  // Marked by mistake: it is confirmed again. A new version, so calendars and webhooks hear of it (`booking.created`
  // again, the same id), and the day it was counted as a no-show in the statistics gives that back.
  .post('/admin/:id/attended', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const [row] = await db.$queryRaw<{status: string; changed: boolean}[]>`
      WITH was AS (
        SELECT b."id", b."appointment_id", b."host_id", (b."no_show_at" AT TIME ZONE ${STATS_TIMEZONE})::date AS "day"
        FROM "bookings" b WHERE b."id" = ${id} AND b."status" = 'NO_SHOW' AND ${scope}
        FOR UPDATE
      ),
      n AS (
        -- Released: it has been, and they may have booked again since ("one upcoming booking per person").
        UPDATE "bookings" b SET "status" = 'CONFIRMED', "no_show_at" = NULL, "released_at" = COALESCE(b."released_at", now()),
          "version" = b."version" + 1, "updated_at" = now()
        FROM was WHERE b."id" = was."id" AND b."status" = 'NO_SHOW'
        RETURNING b."id", b."version", b."confirmation_sent_at"
      ),
      st AS (
        UPDATE "booking_daily_stats" s SET "no_show" = s."no_show" - 1
        FROM was
        WHERE s."day" = was."day" AND s."appointment_id" = was."appointment_id" AND s."no_show" > 0 AND EXISTS (SELECT 1 FROM n)
          AND (s."host_id" = 0 OR s."host_id" = was."host_id"
            OR s."host_id" IN (SELECT h."host_id" FROM "booking_hosts" h WHERE h."booking_id" = was."id" AND h."host_id" > 0))
        RETURNING 1
      ),
      -- One never confirmed by email has nothing to put right (and it is over: no confirmation now).
      fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM n WHERE "confirmation_sent_at" IS NOT NULL)`)})
      SELECT b."status", EXISTS (SELECT 1 FROM n) AS changed FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && row.status !== 'CONFIRMED') return c.json(problem('not_allowed', 'This booking isn’t marked as a no-show.'), 409);
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_attended', target: ['booking', id]});
      background(c, kickEffects(c.req.url));
    }
    return c.json({ok: true, status: 'CONFIRMED' as const});
  })

  // Everyone in a group session at once, with one reason. ONE statement; each is told as if cancelled alone.
  .post('/admin/:id/cancel-session', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), staffCancelBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {reason, emailClient} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const [row] = await db.$queryRaw<{found: boolean; cancelled: number}[]>`
      WITH one AS (
        SELECT b."appointment_id", b."starts_at", b."ends_at" FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
        WHERE b."id" = ${id} AND a."capacity" > 1 AND ${scope}
      ),
      -- Whoever is still at the checkout too: paying must not confirm them on a session that is off (it is a refund owed).
      t AS (
        SELECT b."id", b."status" FROM "bookings" b, one
        WHERE b."appointment_id" = one."appointment_id" AND b."starts_at" = one."starts_at" AND b."ends_at" = one."ends_at" AND b."ends_at" > now()
          AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL') AND ${scope}
        FOR UPDATE OF b
      ),
      c AS (
        UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = CASE WHEN t."status" = 'PENDING_APPROVAL' OR ${TO_BE_PAID} THEN 'declined' ELSE 'host' END,
          "cancel_note" = ${reason}, "cancel_tell_client" = ${emailClient}::boolean, "cancelled_at" = now(), "hold_expires_at" = NULL, "move_asked_at" = NULL,
          "needs_refund" = b."needs_refund" OR (t."status" = 'CONFIRMED' AND ${refundOwed}), "version" = b."version" + 1, "updated_at" = now()
        FROM t WHERE b."id" = t."id"
        RETURNING b."id", b."version"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      held AS (SELECT "id" FROM t WHERE "status" <> 'CONFIRMED'),
      ${linkUsesBack(Prisma.sql`held`)},
      ${visitsBack(Prisma.sql`c`, true)},
      fx AS (${enqueueFrom(Prisma.sql`c`)})
      SELECT EXISTS (SELECT 1 FROM one) AS found, (SELECT count(*) FROM c)::int AS cancelled`;
    if (!row?.found) return c.json(problem('not_found', 'No such group session.'), 404);
    if (!row.cancelled) return c.json(problem('not_allowed', 'Nobody is booked on this session any more, or it is over.'), 409);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_session_cancelled', target: ['booking', id], meta: {bookings: row.cancelled, ...(emailClient === null ? {} : {emailClient})}});
    background(c, kickEffects(c.req.url));
    return c.json({ok: true, cancelled: row.cancelled});
  })

  .post('/admin/:id/cancel', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), staffCancelBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const {reason, emailClient} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const [row] = await cancelBookings(db, [id], reason, scope, emailClient);
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!row.changed && row.status !== 'CANCELLED') return c.json(problem('not_allowed', cancelRefusal(row.status)), 409);
    if (row.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_cancelled', target: ['booking', id], ...(emailClient === null ? {} : {meta: {emailClient}})});
      background(c, kickEffects(c.req.url));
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
