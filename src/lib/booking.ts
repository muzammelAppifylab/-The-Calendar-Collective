/**
 * The booking platform's shared shapes and limits: what the Site API answers with
 * (`src/server/routes/appointments.ts`, `bookings.ts`, `booking-settings.ts`) and the
 * rules the forms mirror. Browser-safe: no server code. Every route is documented in
 * `docs/API.md`.
 */
import type {Corrections} from './i18n/corrections';
import type {BrowserSay, Say} from './i18n/translate';
import type {OwnTexts} from './own-texts';
import type {ApprovalRule} from './approval';
import type {LengthPrice, PaidHow, PayWhere} from './prices';
import type {BookingRating, PublicRating} from './ratings';
import type {ComboService} from './combos';
import type {ChooseHosts} from './choose-hosts';
import type {MemberRules, PublicMemberRules} from './members';
import type {BookedSet} from './series';
import type {ManagedCopy} from './managed';
import type {Pin} from './map-pin';
import type {KeptState} from './recordings';

export const APPOINTMENT_STATUSES = ['DRAFT', 'LIVE'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** PUBLIC: listed on the host page and in /sitemap.xml. UNLISTED: only people with its link (never listed, `noindex`). */
export const APPOINTMENT_VISIBILITIES = ['PUBLIC', 'UNLISTED'] as const;
export type AppointmentVisibility = (typeof APPOINTMENT_VISIBILITIES)[number];

/**
 * Who hosts a booking: `SINGLE` (the appointment's host), `ROUND_ROBIN` (one host of its pool, picked
 * per booking), `COLLECTIVE` (every active host of its pool at once) or `FIXED_ROTATING` (the pool's fixed hosts, always
 * there, and one of the others, picked per booking).
 */
export const ASSIGNMENTS = ['SINGLE', 'ROUND_ROBIN', 'COLLECTIVE', 'FIXED_ROTATING'] as const;
export type Assignment = (typeof ASSIGNMENTS)[number];
/** One host of the pool is picked for each booking (alone, or beside the fixed ones). */
export const isRotating = (assignment: string | undefined): boolean => assignment === 'ROUND_ROBIN' || assignment === 'FIXED_ROTATING';

/**
 * Round robin: `AVAILABILITY` shows every time any host is free and gives the booking to the highest
 * priority, then the host booked least recently; `EQUAL` also hides hosts 3 or more meetings ahead. `SHARE` gives it to
 * the free host furthest below their share of the meetings, then as `AVAILABILITY`.
 */
export const RR_MODES = ['AVAILABILITY', 'EQUAL', 'SHARE'] as const;
export type RrMode = (typeof RR_MODES)[number];

/**
 * Where, or how, an appointment meets (step 2.4): the host lists 1 to `BOOKING_LIMITS.locations` of them
 * and the invitee picks one. `IN_PERSON` (an address), `PHONE_INVITEE` (the invitee gives a number and the
 * host calls), `PHONE_HOST` (the invitee calls the host's number), `LINK` (the host's own https link) and
 * `PLATFORM_MEETING` (this site's own meeting room, docs/agent/meetings.md).
 */
export const LOCATION_KINDS = ['IN_PERSON', 'PHONE_INVITEE', 'PHONE_HOST', 'LINK', 'PLATFORM_MEETING'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
/** Kinds whose value the host gives (`IN_PERSON`'s address may be left empty: "the host tells you where"). */
export const LOCATION_NEEDS_VALUE: ReadonlySet<LocationKind> = new Set(['PHONE_HOST', 'LINK']);
export const LOCATION_HAS_VALUE: ReadonlySet<LocationKind> = new Set(['IN_PERSON', 'PHONE_HOST', 'LINK']);
export const isLocationKind = (value: unknown): value is LocationKind => (LOCATION_KINDS as readonly unknown[]).includes(value);
/** The kinds a rotating host may have their own of. */
export const OWN_PLACE_KINDS = ['LINK', 'PHONE_HOST', 'IN_PERSON'] as const satisfies readonly LocationKind[];
export type OwnPlaceKind = (typeof OWN_PLACE_KINDS)[number];

/** What each kind is called on the booking page and in the dashboard. */
export const LOCATION_LABELS: Record<LocationKind, string> = {
  IN_PERSON: 'In person',
  PHONE_INVITEE: 'Phone call: the host calls you',
  PHONE_HOST: 'Phone call: you call the host',
  LINK: 'Online meeting (the host’s link)',
  PLATFORM_MEETING: 'Online meeting',
};

/**
 * The single location of an appointment saved before step 2.4 (`locationKind`, `locationText`, `meetingUrl`,
 * still accepted on a create or an edit): in person at the address; online with the host's link; online on
 * the platform.
 */
export const LEGACY_LOCATION_KINDS = ['IN_PERSON', 'ONLINE'] as const;
export type LegacyLocationKind = (typeof LEGACY_LOCATION_KINDS)[number];

/** A location as the host sets it (`value`: the address, the host's number or link; null for the others). */
export interface AppointmentLocationInput {
  kind: LocationKind;
  value: string | null;
  /** IN_PERSON only: its pin on the map; none = the address only. */
  pin?: Pin;
}

/**
 * A location as the public booking page sees it: its place in the list (what a booking sends as
 * `location`), its kind and only the address of an in-person one (never a link or a number).
 */
export interface PublicLocation {
  position: number;
  kind: LocationKind;
  /** IN_PERSON only: the address (null = the host tells you where). */
  value: string | null;
  /** Its pin on the map: only where the address itself is given. */
  pin?: Pin;
  /** The address is given once the booking is confirmed (`hideAddress`). */
  later?: true;
}

/**
 * The location a booking meets at, as its reader may see it. The invitee: the address, the host's number,
 * the host's link once confirmed, their own number masked (`•••• 0000`); the host and staff: everything.
 */
export interface BookingLocation {
  kind: LocationKind;
  value: string | null;
  /** The address's pin on the map: only where the address itself is given. */
  pin?: Pin;
  /** The address is given once the booking is confirmed (`hideAddress`). */
  later?: true;
}

/** An E.164 phone number: `+`, the country code, then 6 to 14 more digits (`+442079460000`). */
export const E164_RE = /^\+[1-9]\d{6,14}$/;

/** A phone number as typed (`+44 20 7946 0000`, `(+1) 415-555-0100`) in E.164 (`+442079460000`), or null. */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 32) return null;
  const compact = raw.trim().replace(/[\s().-]/g, '').replace(/^00/, '+');
  return E164_RE.test(compact) ? compact : null;
}

/** `+442079460000` → `•••• 0000`: enough for the person to recognise their own number. */
export const maskPhone = (phone: string): string => `•••• ${phone.slice(-4)}`;

/** The icon a kind is shown with (the same names in the site's and the dashboard's icon sets). */
export const locationIcon = (kind: LocationKind): 'map-pin' | 'phone' | 'video' =>
  kind === 'IN_PERSON' ? 'map-pin' : kind === 'PHONE_HOST' || kind === 'PHONE_INVITEE' ? 'phone' : 'video';

/** A short word for a kind: `In person`, `Phone`, `Online`. */
const shortLocation = (kind: LocationKind) => (kind === 'IN_PERSON' ? 'In person' : kind === 'PHONE_HOST' || kind === 'PHONE_INVITEE' ? 'Phone' : 'Online');

/** `["IN_PERSON", "LINK", "PLATFORM_MEETING"]` → `In person or online` (each word once). */
export function locationsText(kinds: readonly LocationKind[], t?: Say): string {
  if (t) return orList([...new Set(kinds.map(kind => t(kind === 'IN_PERSON' ? 'where.inPerson' : kind === 'PHONE_HOST' || kind === 'PHONE_INVITEE' ? 'where.phoneWord' : 'where.online')))].map((word, i) => (i ? word.toLocaleLowerCase(t.tag) : word)), t) || t('where.online');
  const words = [...new Set(kinds.map(shortLocation))];
  if (words.length <= 1) return words[0] ?? 'Online';
  return `${words.slice(0, -1).join(', ')} or ${words.at(-1)!.toLowerCase()}`.replace(/, (\w)/g, (_, c: string) => `, ${c.toLowerCase()}`);
}

/** `45` → `45 min`, `60` → `1 h`, `90` → `1 h 30 min`. `t`: in a client's language (the dashboard has none). */
export const durationText = (min: number, t?: BrowserSay): string =>
  t ? inLanguage(min, t) : min >= 60 && min % 60 === 0 ? `${min / 60} h` : min > 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;

const inLanguage = (min: number, t: BrowserSay): string =>
  min >= 60 && min % 60 === 0 ? t('length.h', {count: min / 60}) : min > 60 ? t('length.hm', {h: Math.floor(min / 60), m: min % 60}) : t('length.min', {count: min});

/** "a, b or c", as the language says it. */
export const orList = (items: readonly string[], t: Say): string => new Intl.ListFormat(t.tag, {type: 'disjunction'}).format(items);

/** `[30, 60]` → `30 min or 1 h`; one duration → its text. */
export function durationsText(list: readonly number[], t?: Say): string {
  if (t) return orList(list.map(min => durationText(min, t)), t);
  const texts = list.map(min => durationText(min));
  return texts.length <= 1 ? (texts[0] ?? '') : `${texts.slice(0, -1).join(', ')} or ${texts.at(-1)}`;
}

export const QUESTION_KINDS = ['text', 'long_text', 'email', 'phone', 'number', 'date', 'url', 'select', 'radio', 'checkboxes', 'checkbox'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** Kinds answered from the host's list of choices (2 to `questionOptions` of them). */
export const CHOICE_KINDS = ['select', 'radio', 'checkboxes'] as const;
export const isChoiceKind = (kind: string): kind is (typeof CHOICE_KINDS)[number] => (CHOICE_KINDS as readonly string[]).includes(kind);

/** Answer formats, the same on the server and in the booking form. */
export const ANSWER_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const ANSWER_NUMBER_RE = /^-?\d{1,15}(?:[.,]\d{1,6})?$/;
export const ANSWER_URL_RE = /^https?:\/\/[^\s/$.?#][^\s]*$/i;
/** Most characters a one-line answer may have (a paragraph: `answer`). */
export const ANSWER_LINE_MAX = 300;

export const BOOKING_STATUSES = ['CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL', 'CANCELLED', 'NO_SHOW'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** Admin list filters (`GET /site-api/bookings/admin?when=`). */
export const BOOKING_FILTERS = ['upcoming', 'today', 'week', 'month', 'range', 'past', 'all'] as const;
export type BookingFilter = (typeof BOOKING_FILTERS)[number];

/** What staff still have to do about a booking (`?needs=`): send a payment back, give it to a host who is still here, answer a request, or take a payment at the location. */
export const BOOKING_NEEDS = ['refund', 'host', 'answer', 'recording', 'payment'] as const;
export type BookingNeed = (typeof BOOKING_NEEDS)[number];

/** Which email addresses may book: any, only those at the domains listed, or any but those. */
export const EMAIL_RULES = ['ANY', 'ALLOW', 'BLOCK'] as const;
export type EmailRule = (typeof EMAIL_RULES)[number];

/** How the booking pages look: light, dark, or as the visitor's own device is set. */
export const BOOKING_THEMES = ['LIGHT', 'DARK', 'AUTO'] as const;
export type BookingTheme = (typeof BOOKING_THEMES)[number];

/** Duration presets the create form offers; any whole number of minutes in range is allowed. */
export const DURATION_PRESETS = [15, 30, 45, 60] as const;

/** Limits, the same on the server (validators, CHECK constraints) and in the forms. */
export const BOOKING_LIMITS = {
  title: 120,
  slug: 100,
  description: 5000,
  locationText: 300,
  url: 500,
  durationMin: {min: 5, max: 720},
  slotStepMin: {min: 5, max: 720},
  bufferMin: {min: 0, max: 240},
  bookingWindowDays: {min: 1, max: 365, default: 60},
  /** The most when it counts weekdays: 364 days at most, whatever day it is. */
  windowWeekdays: 260,
  minNoticeMin: {min: 0, max: 43200, default: 240},
  capacity: {min: 1, max: 1000, default: 1},
  tag: {min: 1, max: 6},
  reminderMin: {min: 5, max: 10080},
  weeklyHours: 50,
  dateOverrides: 200,
  questions: 20,
  questionLabel: 200,
  questionOptions: 20,
  optionLength: 100,
  answer: 2000,
  priceKeys: 5,
  firstName: 80,
  lastName: 80,
  email: 254,
  /** Days a slots request may cover at once. */
  slotRangeDays: 42,
  /** Days the staff calendar asks for at once (a month grid is 42), and most bookings it gets back. */
  calendarRangeDays: 42,
  calendarMax: 500,
  /** Most of a client's own bookings in one range of theirs (`/bookings/mine?from=&to=`). */
  myCalendarMax: 200,
  /** The invitee's cancel / reschedule closes this many minutes before the start, unless the appointment says otherwise. */
  changeCutoffMin: 240,
  /** An appointment's own cutoff (`cancelCutoffMin`): 0 to 30 days; empty = `changeCutoffMin`. */
  cancelCutoffMin: {min: 0, max: 43200},
  /** Guests an invitee may add to one booking, and the reason typed when cancelling. */
  guests: 10,
  cancelNote: 500,
  /** What a host writes to the client of a booking. */
  clientMessage: 2000,
  /** A PENDING_PAYMENT booking holds its seat this long. */
  paymentHoldMin: 30,
  /** Meeting limits (a day, a week, a month): an empty field = no limit. */
  meetingLimit: {min: 1, max: 9999},
  /** …and most minutes of meetings a day, a week and a month. */
  minutesPerDay: {min: 5, max: 1440},
  minutesPerWeek: {min: 5, max: 10080},
  minutesPerMonth: {min: 5, max: 44640},
  /** Limits over several of a host's services together, a host; and the services in one. */
  limitGroups: 10,
  /** Calendars a host may connect, links too. */
  calendars: 5,
  calendarLabel: 60,
  limitGroupServices: 100,
  /** Availability schedules: a name's length, and most schedules one host keeps. */
  scheduleName: 60,
  schedulesPerHost: 20,
  /** Trips a schedule holds, and the windows a team service adds of its own. */
  trips: 10,
  extraHours: 50,
  /** Time off: a note's length, the longest single block (days), most upcoming blocks per host. */
  timeOffNote: 80,
  timeOffMaxDays: 366,
  timeOffPerHost: 200,
  /** An appointment's place on its host's page (lowest first). */
  position: {min: 0, max: 9999},
  /** The host page (`/u/<slug>/`): its address, bio, and most appointments it lists. */
  hostSlug: {min: 3, max: 60},
  bio: 500,
  headline: 80,
  website: 500,
  hostPageAppointments: 100,
  /** A pooled appointment's hosts (round robin, collective), and their priority (1 lowest … 5 highest). */
  poolHosts: 20,
  priority: {min: 1, max: 5, default: 3},
  /** `SHARE`: a host's part of the meetings, against the others' (any total). */
  share: {min: 1, max: 100, default: 50},
  /** Locations an appointment offers (the invitee picks one), and durations (the default first). */
  locations: 5,
  durationOptions: 4,
  /** Single-use links: bookings one link allows, the days until it expires, and most active links per appointment. */
  linkUses: {min: 1, max: 100, default: 1},
  linkDays: {min: 1, max: 90, default: 30},
  linksPerAppointment: 50,
  /** The first to the last day clients may book: at most this many days. */
  bookingRangeDays: 366,
  policyText: 1000,
  pausedText: 300,
  emailDomains: 50,
  calendarTitle: 120,
  calendarText: 1000,
  /** One campaign tag of a link (`utm_source` …). */
  utmValue: 100,
  /** The owner's own word for "host", "guest" or "appointment". */
  word: 30,
  /** A booking that starts in less than this waits for its host (`approval: SHORT_NOTICE`), in minutes: 1 hour to 30 days. */
  approvalNoticeMin: {min: 60, max: 43200, default: 1440},
  /** "Approve first, then the client pays": hours they have to pay. */
  payWithinHours: [2, 12, 24, 48, 72],
  /** Times a client may offer for the host to pick from (0 = off). */
  offerTimes: {min: 2, max: 10},
  /** Minutes a time is kept for somebody filling in the form (0 = off). */
  holdMin: {min: 0, max: 15},
  /** People in a service's room at once (the platform's most is 300). */
  roomPeople: {min: 2, max: 300},
  /** Minutes a time that opens is kept for the first on the waiting list; 0 = no list. */
  waitMin: [0, 15, 30, 60, 120],
  /** People who may not book online: how many the site keeps, and the note on one. */
  blockedClients: 1000,
  /** Upcoming bookings one client may have, for a service they may book several times (`maxUpcoming`; null = no limit). */
  maxUpcoming: {min: 2, max: 50},
  /** Bookings acted on at once (`POST /site-api/bookings/admin/bulk`). */
  bulk: 50,
  /** Free times copied into one email. */
  emailTimes: 10,
  blockedNote: 200,
} as const;

/** Who may watch a recorded meeting: the staff who see the booking, or its client too. */
export const RECORDING_FOR = ['STAFF', 'CLIENT'] as const;
export type RecordingFor = (typeof RECORDING_FOR)[number];
/** A client's recording: `later` (over, not saved yet), `ready` to watch, or `gone`; null = theirs is not to watch, or nothing was recorded. */
export type WatchState = 'later' | 'ready' | 'gone';

/** For how many days after a visit ended a client may still move it (`movePastDays`); 0 = not at all. */
export const MOVE_PAST_DAYS = [0, 1, 3, 7, 14, 30] as const;

/** What clients may do to their own booking, in words ("cancel or reschedule"); null = nothing by themselves. Pure. */
export const changesAllowed = (a: {allowCancel: boolean; allowMove: boolean}): 'cancel or reschedule' | 'cancel' | 'reschedule' | null =>
  a.allowCancel ? (a.allowMove ? 'cancel or reschedule' : 'cancel') : a.allowMove ? 'reschedule' : null;

/**
 * Which of the texts about changing a booking it takes (`…both`, `…cancel`, `…move`); null = nothing by themselves. With the
 * start, also null once its cutoff has passed: a booking made late may never have been theirs to change. Pure.
 */
export const changeKind = (a: {allowCancel: boolean; allowMove: boolean; cancelCutoffMin?: number | null}, startsAt?: Date, now = Date.now()): 'both' | 'cancel' | 'move' | null =>
  startsAt && startsAt.getTime() - (a.cancelCutoffMin ?? BOOKING_LIMITS.changeCutoffMin) * 60_000 <= now ? null : a.allowCancel ? (a.allowMove ? 'both' : 'cancel') : a.allowMove ? 'move' : null;

/** Kinds of place a client joins from their confirmation email. */
export const joinsOnline = (kind: LocationKind | undefined): boolean => kind === 'LINK' || kind === 'PLATFORM_MEETING';

/** The host opens a platform meeting around its start: "Join" shows from this many minutes before. */
export const JOIN_MINUTES = 15;
/** Whether "Join" shows now; a host's own link always does. Pure. */
export const joinOpen = (b: {startsAt: string; platformMeeting: boolean}, now = Date.now()): boolean => !b.platformMeeting || Date.parse(b.startsAt) - now <= JOIN_MINUTES * 60_000;

/** The same as the note of a calendar entry the client adds; `online`: there is something to join; `startsAt`: as in `changeKind`. Pure. */
export const entryNote = (a: {allowCancel: boolean; allowMove: boolean; cancelCutoffMin?: number | null}, t?: Say, online = true, startsAt?: Date): string =>
  t ? t(online ? `entry.${changeKind(a, startsAt) ?? 'join'}` : `entry.see.${changeKind(a, startsAt) ?? 'none'}`) : `${a.allowCancel ? (a.allowMove ? 'Join, change or cancel' : 'Join or cancel') : a.allowMove ? 'Join or change' : 'Join'} this booking from your confirmation email.`;

/**
 * A cutoff in words: `0` → "the start", `90` → "90 minutes", `240` → "4 hours", `1440` → "1 day",
 * `2160` → "36 hours". Whole days and hours when they divide it, else minutes. Pure.
 */
export function cutoffText(min: number): string {
  if (min <= 0) return 'the start';
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (min % 1440 === 0) return plural(min / 1440, 'day');
  if (min % 60 === 0) return plural(min / 60, 'hour');
  return plural(min, 'minute');
}

/** The same in a client's language. Pure. */
export const cutoffIn = (min: number, t: Say): string =>
  min <= 0 ? t('span.start') : min % 1440 === 0 ? t('span.days', {count: min / 1440}) : min % 60 === 0 ? t('span.hours', {count: min / 60}) : t('span.minutes', {count: min});

/** "up to 4 hours before the start", or "until the start" (a cutoff of 0). Pure. */
export const changeWindowText = (min: number, t?: Say): string => (t ? (min > 0 ? t('window.before', {length: cutoffIn(min, t)}) : t('window.start')) : min > 0 ? `up to ${cutoffText(min)} before the start` : 'until the start');

/** A single-use link's token in a booking page's address (`/book/<slug>/?link#<token>`): 43 base64url characters. */
export const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;


/** `09:00` .. `24:00` (24:00 only as an end). */
export const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
export const DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Host page addresses that are refused (`/site-api/hosts/<word>` routes and words people could mistake
 * for the site's own pages). The migration `host_profiles_and_visibility` skips the same words.
 */
export const RESERVED_HOST_SLUGS: ReadonlySet<string> = new Set([
  'admin', 'api', 'site-api', 'sitemap', 'manage', 'account', 'dashboard', 'portal', 'book', 'embed', 'checkout',
  'thanks', 'blog', 'new', 'edit', 'settings', 'login', 'register', 'logout', 'help', 'support', 'about', 'privacy',
  'terms', 'host', 'hosts', 'owner', 'staff', 'www', 'null', 'undefined',
]);

/** A host page address: 3 to 60 lower-case letters, digits and single dashes, not reserved. Pure. */
export const isHostSlug = (slug: string) =>
  SLUG_RE.test(slug) && slug.length >= BOOKING_LIMITS.hostSlug.min && slug.length <= BOOKING_LIMITS.hostSlug.max && !RESERVED_HOST_SLUGS.has(slug);
export const PRICE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface WeeklyHoursInput {
  /** 0 = Sunday … 6 = Saturday. */
  weekday: number;
  /** `HH:MM` in the appointment's timezone. */
  start: string;
  end: string;
}

export interface DateOverrideInput {
  /** `YYYY-MM-DD` in the appointment's timezone. */
  date: string;
  /** True = no slots that day (start/end ignored). */
  closed: boolean;
  start?: string | null;
  end?: string | null;
}

/** Shown only when the question at `position` in the same list (an earlier one) has `answer`. */
export interface ShowIf {
  position: number;
  /** One of that question's choices; `Yes` or `No` for a tick box. */
  answer: string;
}

export interface InviteeQuestion {
  id: number;
  label: string;
  kind: QuestionKind;
  required: boolean;
  options: string[];
  /** A follow-on question; null = always shown. */
  showIf: ShowIf | null;
  /** Its label and choices in other languages (src/lib/own-texts.ts); left out while nothing is written. */
  texts?: OwnTexts;
}

/**
 * One answer as saved on the booking (a snapshot: the question may change later).
 * `value` is the answer as text; `values` the ticked choices of a `checkboxes` question;
 * `kind` is missing on answers saved before it was recorded.
 */
export interface BookingAnswer {
  questionId: number;
  label: string;
  kind?: QuestionKind;
  value: string;
  values?: string[];
}

/** How a service's times are laid out: a month and one day's times, a week hour by hour, or a week with one list a day. */
export const BOOKING_LAYOUTS = ['MONTH', 'WEEK', 'COLUMN'] as const;
export type BookingLayout = (typeof BOOKING_LAYOUTS)[number];

/** The public view of a LIVE appointment (`GET /site-api/appointments/:slug`). Never the meeting link. */
export interface PublicAppointment {
  slug: string;
  /** Colour tag 1–6 (design system); null = default. */
  tag: number | null;
  title: string;
  description: string;
  /** Its texts in other languages (`serviceIn`, src/lib/own-texts.ts); left out while nothing is written. */
  texts?: OwnTexts;
  /** The default duration (the first of `durationOptions`). */
  durationMin: number;
  /** Every duration the invitee may choose (minutes), the default first; one entry when there is no choice. */
  durationOptions: number[];
  /** Where it can meet, in the host's order: the invitee picks one (`location` = its `position`). */
  locations: PublicLocation[];
  timezone: string;
  capacity: number;
  bookingWindowDays: number;
  /** `bookingWindowDays` counts Mondays to Fridays, in `timezone`. */
  windowWeekdays: boolean;
  minNoticeMin: number;
  /** Round robin: null (the host is picked when the time is booked); collective: the first of its hosts. */
  host: {name: string} | null;
  assignment: Assignment;
  /** Collective, and the client says which of its hosts join; null = all of them. */
  choose: ChooseHosts | null;
  /** Clients may repeat it: the most visits at once; 0 = no. */
  repeatMax: number;
  /** Services the client may add, done right after this one; [] = none. */
  combos: ComboService[];
  /** Collective: the name of every host who will be there; otherwise empty. */
  hosts: {name: string}[];
  /** UNLISTED: the page is `noindex` and never cached by a browser or shared cache; it still books. */
  visibility: AppointmentVisibility;
  questions: InviteeQuestion[];
  /** Price keys of the payments catalogue; empty = free, but for the lengths below. */
  priceKeys: string[];
  /** Lengths with a price of their own, instead of `priceKeys` (src/lib/prices.ts). */
  lengthPrices: LengthPrice[];
  /** Where it is paid: here, at the visit, or as the client picks. */
  payWhere: PayWhere;
  /** Nothing about it costs money, whatever the length. */
  /** A package that covers it is on sale (`/packages/`). */
  packages: boolean;
  /** It has a coupon: the form asks whether they have a code. */
  coupons: boolean;
  /** Clients may tick "Text me a reminder". */
  textReminder: boolean;
  free: boolean;
  /** True when a guest (not signed in) may book: free AND guest booking on. */
  guestBookingAllowed: boolean;
  /** Members only, or included in a membership (`plans`: their names); null = neither. */
  members: PublicMemberRules | null;
  /** The invitee may add up to `BOOKING_LIMITS.guests` guests (one-to-one appointments that allow it). */
  allowGuests: boolean;
  /** Minutes before the start the invitee's own cancel and reschedule close. */
  cancelCutoffMin: number;
  /** Whether the invitee may cancel, or move, the booking themselves. */
  allowCancel: boolean;
  allowMove: boolean;
  /** The first and last day it can be booked, in `timezone` (`YYYY-MM-DD`); null = `bookingWindowDays` from now. */
  bookingFrom: string | null;
  bookingUntil: string | null;
  /** Its times are shown in `timezone`, whatever the visitor's own zone. */
  lockTimezone: boolean;
  /** Its online meetings are recorded: said before the client books. */
  recorded: boolean;
  /** The owner's own cancellation policy; '' = none. */
  policyText: string;
  /** Not taking bookings for now: no times, and nothing books it; `pausedText`: the owner's own words, '' = none. */
  paused: boolean;
  pausedText: string;
  /** The day it takes bookings again (`YYYY-MM-DD`, in `timezone`); null = not said. */
  pausedUntil: string | null;
  /** The picture above the page; null = none. */
  bannerUrl: string | null;
  /** When a booking waits for its host's yes; `OFF` for a paid service, `ALWAYS` when it is approved first and paid then. */
  approval: ApprovalRule;
  /** `SHORT_NOTICE`: how soon before its start a booking waits (minutes). */
  approvalNoticeMin: number;
  /** Times a client may offer at once (0 = one time only). */
  offerTimes: number;
  /** Minutes a chosen time is kept while the form is filled in (0 = not kept). */
  holdMin: number;
  /** "Talk to somebody now" may be asked (whether anybody is there is asked each time). */
  connectNow: boolean;
  /** A waiting list, and the minutes a time that opens is kept (0 = none). */
  waitMin: number;
  /** How its times are laid out. */
  bookingLayout: BookingLayout;
  /** What its clients gave it, on its own page only: null while the owner doesn't show it, or too few rated. */
  rating?: PublicRating | null;
  /** The question asked before the times: its answer picks who the client can meet (`invitee_questions.id`). */
  match?: {questionId: number};
}

export interface Slot {
  /** ISO instant (UTC). */
  start: string;
  end: string;
  /** `HH:MM` in the requested timezone. */
  time: string;
  /** Seats left (1 for a one-to-one slot). */
  remaining: number;
}

export interface SlotDay {
  /** `YYYY-MM-DD` in the requested timezone. */
  date: string;
  slots: Slot[];
}

export interface SlotsAnswer {
  /** The appointment's colour tag 1–6, or null. */
  tag: number | null;
  timezone: string;
  from: string;
  to: string;
  days: SlotDay[];
  /** Nobody has what the client asked for (their answer, or a form's rule): the owner's words, and no times. */
  nobody?: string;
  /** Staff only: the times kept by email for somebody on a waiting list (`name` null: of a service that isn't theirs). */
  kept?: {start: string; name: string | null; until: string}[];
  /** Staff only, moving a booking: how many booked back to back move with it (itself too). */
  together?: number;
  /** Its bookings are paused: no times. */
  paused?: true;
  /** Its host is away in these days and named a colleague who can be booked then. */
  away?: AwayNotice | null;
}

export interface AwayNotice {
  /** The host's name; null when they show none. */
  host: string | null;
  /** The first and last day away, in the service's zone. */
  from: string;
  until: string;
  /** Already away now. */
  started: boolean;
  colleague: string;
  /** The colleague's service of the same name; null = their page instead. */
  service: string | null;
  page: string | null;
}

/** What the booker sees of their own booking. */
export interface BookingView {
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  timezone: string;
  firstName: string;
  appointment: {
    slug: string;
    title: string;
    /** Its page takes another booking (a one-off meeting's doesn't). */
    bookAgain: boolean;
    /** This booking's own duration (the one chosen; a reschedule keeps it). */
    durationMin: number;
  };
  /**
   * Where it meets (the one the invitee chose; a reschedule keeps it): an address, the host's number, the
   * host's link (only once CONFIRMED), the invitee's own number masked; a platform meeting has no value.
   */
  location: BookingLocation;
  /** Cancel / reschedule still allowed (before `changesCloseAt`). */
  canChange: boolean;
  /** When the invitee's own cancel and reschedule close (the start minus the appointment's cutoff). */
  changesCloseAt: string;
  /** They may cancel it themselves now, take a request back included. */
  canCancel: boolean;
  /** They may move it themselves now: before the cutoff, when the host asked them to, or a visit that has passed. */
  canMove: boolean;
  /** They may change its guests now. */
  canEditGuests: boolean;
  /** The host asked them to choose a new time. */
  moveAsked: boolean;
  /** What the service lets them do by themselves at all (words like "you can cancel until …" follow it). */
  allowCancel: boolean;
  allowMove: boolean;
  /** The guests the invitee added (their addresses: the invitee typed them). */
  guests: string[];
  /** The booking has a platform meeting: joined through `/b/<token>/join` (a fresh link per click). */
  platformMeeting: boolean;
  /** That meeting is recorded; `canWatch`: it is over and saved, and its client may watch it (`/b/<token>/watch`). `watch`: how that stands. */
  recorded?: boolean;
  canWatch?: boolean;
  watch?: WatchState | null;
  /** Who it is with ("Ana and Ben"); null when nobody is named. */
  host: string | null;
  /** What they still pay at the location ("£45.00"); null = nothing. */
  toPay: string | null;
  /** The host approved it: until when it can be paid (`POST …/pay`), and what it costs, when that could be read. */
  payUntil?: string;
  payAmount?: string;
  /** A request: when the host says yes, it is to be paid before it is booked. */
  paysAfter?: boolean;
  /** On its manage page: it is paid, so cancelling it owes the money back. */
  paid?: boolean;
  /** On its manage page, once cancelled: how a request ended (`not_paid`: approved, and never paid), and whether the money is owed back or was sent. */
  ended?: 'declined' | 'withdrawn' | 'not_answered' | 'not_paid';
  refund?: 'owed' | 'sent';
  /** Booked with a slot of a package of theirs. */
  fromPackage: boolean;
  /** On its manage page: that package has new slots each month, and one of a month that is over can't be used again. */
  packageMonthly?: boolean;
  /** Their membership includes it: nothing is paid. */
  fromMembership: boolean;
  /** On its manage page: until which day a cancel gives them the visit back to use; null = that billing period is over. */
  visitBackUntil?: string | null;
  /** On its manage page: no time from then on can be moved to, as their membership or subscription ends. */
  moveEndsAt?: string;
  /** The owner's own cancellation policy, as it is now; '' = none. */
  policyText: string;
  /** The policy in other languages; the service's title and the calendar entry have theirs. Read them all with `bookingIn`. */
  texts?: OwnTexts;
  /** Booked with others in one go: just now (`POST /bookings`), each of them. */
  set?: BookedSet;
  /** The same, on its manage page: `GET /site-api/visits/:token` has them all. */
  inSet?: boolean;
  /** Its calendar entry's title and text, as the owner wrote them; `text` null = nothing of their own. */
  calendar: CalendarWords;
  /** A request that offers several times: every start, `startsAt` first. Read with its link only. */
  offers?: string[];
  /** The language it was booked in (`bookings.locale`), when it kept one. */
  language?: string;
}

export interface CalendarWords {
  title: string;
  text: string | null;
  /** Both in other languages, where something of them is written in one. */
  texts?: OwnTexts;
}

export interface AppointmentSummary {
  id: number;
  /** Colour tag 1–6; null = default. */
  tag: number | null;
  slug: string;
  title: string;
  status: AppointmentStatus;
  visibility: AppointmentVisibility;
  /** Clients can't book it for now; `pausedUntil`: the day that ends by itself (in its zone), null = when it is resumed. */
  paused: boolean;
  pausedUntil: string | null;
  /** Its place on the host page, lowest first. */
  position: number;
  durationMin: number;
  /** Every duration offered, the default first (one entry: no choice). */
  durationOptions: number[];
  /** The kinds of its locations, in order. */
  locationKinds: LocationKind[];
  capacity: number;
  /** The appointment's own host; a pooled one's owner (it manages it), not necessarily in its pool. */
  host: {id: number; name: string} | null;
  assignment: Assignment;
  updatedAt: string;
  /** It has a waiting list (minutes a time is kept; 0 = none). */
  waitMin: number;
  /** Only members of some of the site's memberships can book it. */
  membersOnly: boolean;
  /** When a booking waits for its host's yes (a paid one: only where they pay after it). The editor's own record has the setting as it was saved. */
  approval: ApprovalRule;
  /** Made for one meeting, with its single-use link: never listed, and booked only through the link. */
  oneOff: boolean;
  /** Payment plans (catalogue price keys); [] = free, but for the lengths below. */
  priceKeys: string[];
  /** Lengths with a price of their own. */
  lengthPrices: LengthPrice[];
}

export interface PoolHostPlace {
  link: string | null;
  phone: string | null;
  address: string | null;
}

/** One host of a pooled appointment (`AppointmentAdmin.hosts`). */
export interface PoolHost {
  userId: number;
  name: string;
  /** 1 (lowest) to 5 (highest): round robin offers a booking to the highest first. */
  priority: number;
  /** `SHARE`: their part of the meetings, against the others' parts. */
  share: number;
  /** Their own link, number and address, used instead of the service's when they get the booking; null = none. */
  place: PoolHostPlace;
  /** `FIXED_ROTATING`: in every booking, never picked. */
  fixed: boolean;
  /** False: kept in the pool but not booked (and not needed for a collective time). */
  active: boolean;
  /** Round robin: meetings given to this host since the pool last changed (a cancellation takes one back). */
  rrCount: number;
  lastAssignedAt: string | null;
}

/** A pool as sent (`POST` / `PATCH /site-api/appointments/manage`, `hosts`). */
export interface PoolHostInput {
  userId: number;
  priority?: number;
  share?: number;
  place?: PoolHostPlace;
  fixed?: boolean;
  active?: boolean;
}

/** How a service's start times are chosen: every so many minutes, or, on a day with meetings, right next to them. */
export const START_TIMES = ['STEP', 'FIT'] as const;
export type StartTimes = (typeof START_TIMES)[number];

/** A team service's own window on one date, on top of its schedule. */
export interface ExtraHoursInput {
  /** `YYYY-MM-DD`, in the service's zone. */
  date: string;
  start: string;
  end: string;
}

/** Days (both included) a schedule's hours are read in another zone. */
export interface TripInput {
  from: string;
  until: string;
  timezone: string;
}

export interface AppointmentAdmin extends AppointmentSummary, LimitFields {
  slotStepMin: number | null;
  /** The team it belongs to: its admins look after it too. */
  group: {id: number; name: string} | null;
  /** A template (C50): hosts have copies of it. `managed`: this is a copy, and what its admin locked. */
  isTemplate: boolean;
  managed: ManagedCopy | null;
  startTimes: StartTimes;
  /** Round robin and collective only; else []. */
  extraHours: ExtraHoursInput[];
  /** Its locations in order (1 to `locations`): addresses, the host's numbers and links in full. */
  locations: AppointmentLocationInput[];
  description: string;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  timezone: string;
  bookingWindowDays: number;
  /** `bookingWindowDays` counts Mondays to Fridays, in `timezone`. */
  windowWeekdays: boolean;
  minNoticeMin: number;
  confirmationRedirectUrl: string | null;
  /** The thank-you page's address gets the booking's details. */
  redirectDetails: boolean;
  bookingFrom: string | null;
  bookingUntil: string | null;
  lockTimezone: boolean;
  policyText: string;
  /** What clients read while it is paused; '' = only our words. */
  pausedText: string;
  emailRule: EmailRule;
  emailDomains: string[];
  hideAddress: boolean;
  /** Rooms made from now on: recorded or not, who may watch, and the most people at once (null = worked out). */
  recordMeeting: boolean;
  recordingFor: RecordingFor;
  roomPeople: number | null;
  /** Clients sign in to book. */
  requireAccount: boolean;
  /** Whose memberships may book it, or include it; null = neither. */
  members: MemberRules | null;
  approval: ApprovalRule;
  approvalNoticeMin: number;
  /** Paid online: approved first, then paid within so many hours. */
  approveThenPay: boolean;
  payWithinHours: number;
  offerTimes: number;
  holdMin: number;
  connectNow: boolean;
  bookingLayout: BookingLayout;
  payWhere: PayWhere;
  calendarTitle: string;
  calendarText: string;
  /** Where a client’s reply to its emails goes; null: the site’s contact address. */
  replyTo: string | null;
  banner: {fileId: string; url: string} | null;
  notifyCancelled: boolean;
  notifyNoShow: boolean;
  /** The invitee may add guests (one-to-one appointments only). */
  allowGuests: boolean;
  /** One person may have several upcoming bookings of it (a weekly client, a family on one address). */
  allowRepeat: boolean;
  /** With `allowRepeat`: at most this many upcoming bookings per person; null = no limit. */
  maxUpcoming: number | null;
  /** The invitee may cancel, or move, their booking themselves. */
  allowCancel: boolean;
  allowMove: boolean;
  /** Days after it ended the invitee may still move a visit (`MOVE_PAST_DAYS`). */
  movePastDays: number;
  /** Minutes before the start the invitee's own cancel and reschedule close; null = `BOOKING_LIMITS.changeCutoffMin`. */
  cancelCutoffMin: number | null;
  /**
   * The availability schedule its hours come from; null = its own `weeklyHours` / `dateOverrides` in
   * `timezone`. Linked, the schedule's hours and time zone apply (and its own are kept, unused).
   */
  scheduleId: number | null;
  /** Round robin only (kept, unused, otherwise). */
  rrMode: RrMode;
  /** The pool (round robin, collective), by priority then id; [] for `SINGLE`. */
  hosts: PoolHost[];
  /** Collective: clients choose who joins, from so many to so many; both null = every host does. */
  chooseMin: number | null;
  chooseMax: number | null;
  /** Clients may repeat it, at most so many visits; 0 = no. */
  seriesMax: number;
  /** Services of the same host clients may add to it, by id, in order (at most 5). */
  combos: number[];
  weeklyHours: WeeklyHoursInput[];
  dateOverrides: DateOverrideInput[];
  questions: InviteeQuestion[];
  /** Its texts in other languages (`SERVICE_TEXTS`); left out while nothing is written. */
  texts?: OwnTexts;
  /** What clients read when no host fits their answer; left out when it doesn't match them or has no message. */
  matchText?: string;
  priceKeys: string[];
  createdAt: string;
}

/** One appointment on a host's public page: LIVE, PUBLIC, standard. Never the meeting link. */
export interface HostPageAppointment {
  slug: string;
  title: string;
  /** Written in the other languages the owner offers (own-texts.ts); only then. */
  texts?: OwnTexts;
  tag: number | null;
  /** The first 200 characters. */
  description: string;
  durationMin: number;
  durationOptions: number[];
  locationKinds: LocationKind[];
  capacity: number;
  free: boolean;
  /** Listed, but takes no bookings now. */
  paused: boolean;
  /** Only members can book it. */
  membersOnly: boolean;
}

/** How a host's page looks; each first one is the default. */
export const PAGE_LAYOUTS = ['LIST', 'GRID'] as const;
export const PAGE_BORDERS = ['EDGE', 'THIN', 'BOLD', 'NONE'] as const;
export const PAGE_CORNERS = ['SOFT', 'SQUARE', 'ROUND'] as const;
export interface HostPageLook {
  /** 1 to 6; null = the booking pages' own main colour. */
  accent: number | null;
  layout: (typeof PAGE_LAYOUTS)[number];
  border: (typeof PAGE_BORDERS)[number];
  corners: (typeof PAGE_CORNERS)[number];
  /** Each service's description, and "Free" or "Paid". */
  showDetails: boolean;
  showPrice: boolean;
}

/** How a host's website is written on their page: `example.com/about`. */
export const websiteName = (url: string) => url.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '');

/** A host's public page (`GET /site-api/hosts/:slug`, `/u/<slug>/`). */
export interface PublicHost extends HostPageLook {
  slug: string;
  name: string;
  headline: string;
  bio: string;
  website: string | null;
  photoUrl: string | null;
  timezone: string;
  /** False: search engines are asked to leave it out. */
  inSearch: boolean;
  /** In the host's order (`position`, then oldest first); at most `hostPageAppointments`. */
  appointments: HostPageAppointment[];
}

/** A host's own profile as they edit it (`GET/PUT /site-api/hosts/manage`). */
export interface HostProfileAdmin extends HostPageLook {
  hostId: number;
  /** No role lets them host: nobody can book them, and their page is a 404. */
  canHost: boolean;
  name: string;
  /** The page's address; null = no page yet (`suggestedSlug` is made from the name). */
  slug: string | null;
  suggestedSlug: string;
  /** Off: the page is a 404 and nothing links to it. */
  pageOn: boolean;
  inSearch: boolean;
  headline: string;
  bio: string;
  website: string | null;
  photo: {fileId: string; url: string} | null;
  timezone: string;
  /** What their page can list (live, public), in its order; `hidden`: left off. */
  services: (HostPageAppointment & {id: number; hidden: boolean})[];
}

/** What `PUT /site-api/hosts/manage` takes: what is left out stays as it is. */
export type HostProfileBody = {hostId?: number; slug: string; bio?: string; timezone?: string; photoFileId?: string | null; hiddenServices?: number[]} & Partial<
  Pick<HostProfileAdmin, 'pageOn' | 'inSearch' | 'headline' | 'website' | keyof HostPageLook>
>;

export interface AppointmentsPage {
  /** `noHost`: live, but nobody it is with can host (suspended, or no role that lets them), so nobody can book it. */
  items: (AppointmentSummary & {noHost: boolean})[];
  nextBefore: number | null;
}

/** Somebody with a service in the staff's list (`GET /site-api/appointments/manage/hosts`); `active` false = suspended. */
export interface ServiceHost {
  id: number;
  name: string;
  active: boolean;
}

/** What the original has and its copy doesn't. */
export const NOT_COPIED = ['picture', 'coupons', 'packages', 'emails', 'calendars', 'limits'] as const;
export type NotCopied = (typeof NOT_COPIED)[number];

/** The draft copy of a service. `emailsLeftOut`: automations the viewer may not set up (to a fixed address, or that change contacts). */
export interface DuplicatedAppointment {
  id: number;
  slug: string;
  title: string;
  emailsLeftOut: number;
  notCopied: NotCopied[];
}

export interface BookingAdminRow {
  id: number;
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  timezone: string;
  appointment: {
    id: number;
    slug: string;
    title: string;
    /** Several clients share one session. */
    group: boolean;
    /** Its own setting: the client is emailed when a booking is cancelled. */
    notifyCancelled: boolean;
  };
  /** Where it meets (the invitee's choice), in full: staff see the invitee's number and the host's link. */
  location: BookingLocation;
  /** The first answer, at most 80 characters (`…` when cut); null when none. */
  answersExcerpt: string | null;
  invitee: {
    kind: 'user' | 'guest';
    userId: number | null;
    name: string;
    /** Full address only for holders of `site:booking:emails` (owners); masked (`m•••@example.com`) otherwise. */
    email: string | null;
  };
  priceKey: string | null;
  /** Paid at the location, not online: what it costs, and when and how staff took it (`paidAt` null = still to pay). */
  /** Booked with a slot of a package of the client's. */
  fromPackage: boolean;
  /** Included in the client's membership: nothing is paid. */
  fromMembership: boolean;
  due: {amountMinor: number; currency: string; paidAt: string | null; how: PaidHow | null} | null;
  /** Who cancelled: `invitee`, `host`, `payment_failed`, `payment_timeout`, or `paid_slot_taken` (paid after the hold ran out and its time was gone: refund owed); of a request: `declined`, `withdrawn` (by the client) or `not_answered`. */
  cancelReason: string | null;
  /** The reason typed when cancelling (plain text: shown as text, never as markup). */
  cancelNote: string | null;
  /** How many guests the invitee added. */
  guestCount: number;
  /** A meeting poll's, for several people: there is no client's address, and everybody who can come is emailed when it is moved or cancelled. */
  everybodyEmailed: boolean;
  /** A paid booking that was cancelled: refund it in the payment provider, then mark it refunded. */
  needsRefund: boolean;
  /** Its payment went back (the provider said so, or staff marked it); null = no. */
  refundedAt: string | null;
  /** Only a part of it went back so far (the payment company said so); null = nothing, or all of it. */
  partRefund: {amountMinor: number; currency: string} | null;
  createdAt: string;
  /** A confirmed booking with a platform meeting: its host starts it from the dashboard. */
  platformMeeting: boolean;
  /** Its room is recorded; null = no. Who may watch: `STAFF`, or its client too. */
  recordingFor: RecordingFor | null;
  /** Where its recording stands, as last seen; null = not known yet, or not recorded. `recordingDeletesAt`: unless somebody saves it. */
  recordingState: KeptState | null;
  recordingDeletesAt: string | null;
  /** Who it is booked with: the host, the round-robin host it was given to, or every collective host. */
  hosts: {id: number; name: string}[];
  /** Staff booked it for the client: nothing was paid online (`priceKey` is what they owe). */
  staffMade: boolean;
  /** The client's details were erased when they asked. */
  erased: boolean;
  /** The client pressed "Yes, I'm coming" for this time. */
  attending: boolean;
  /** Made with others in one go (a repeat, several services): which of them it is. */
  set?: {id: number; position: number} | null;
  /** The client was asked to choose a new time, and hasn't yet. */
  moveAsked: boolean;
  /** Approved, and the client has until then to pay; null = it isn't waiting for that. */
  payUntil: string | null;
  /** Approved, and the client has yet to pay: staff may still cancel it. */
  toPay: boolean;
  /** It is one the viewer looks after (theirs, or their team's), so they may act on it if they manage bookings at all. */
  reach?: boolean;
}

/** A service staff may book for a client (`GET /site-api/bookings/admin/services`). */
export interface StaffService {
  id: number;
  slug: string;
  title: string;
  /** Clients can't book it now; staff can. */
  paused: boolean;
  /** Only members can book it by themselves; staff can book anybody. */
  membersOnly: boolean;
  /** Clients can join a waiting list when it is full. */
  waitingList: boolean;
  /** The default first. */
  durations: number[];
  /** Every value whole: staff see the host's link and number. */
  locations: {position: number; kind: LocationKind; value: string | null}[];
  assignment: Assignment;
  /** Collective where clients choose who joins: how many of `hosts`; null = it isn't one. */
  choose: {min: number; max: number} | null;
  /** Round robin, or `choose`: the hosts to choose from. */
  hosts: {id: number; name: string}[];
  /** Round robin: leave the host to the usual order (false: only with yourself). */
  anyHost: boolean;
  priceKeys: string[];
  lengthPrices: LengthPrice[];
}

/** Who a booking may be handed to (`GET /site-api/bookings/admin/:id/hosts`). */
export interface HandoverHosts {
  hosts: {id: number; name: string}[];
  /** Why it can't be handed over: every host attends, or a group session keeps its one host. */
  fixed: 'collective' | 'group' | null;
}

export interface BookingAdminDetail extends BookingAdminRow {
  /** The guests' addresses: in full only for holders of `site:booking:emails`, masked otherwise. */
  guests: string[];
  /** The same guests with their place (what a change names them by) and whether they came. `name`: they answered the meeting poll it came from (and are emailed); null = a guest somebody added. */
  guestList: {position: number; name: string | null; email: string; noShow: boolean}[];
  /** Guests may be added or removed now (the service allows them, and it isn't over). */
  canEditGuests: boolean;
  /** Who marked the payment at the location as made. */
  paidBy: string | null;
  /** Staff marked that the host didn't come. */
  hostNoShowAt: string | null;
  /** What the client said after the visit; null = nothing. */
  rating: BookingRating | null;
  /** The viewer may say so: staff who manage every booking. */
  canMarkHost: boolean;
  /** `value`: the answer as text; `values`: the ticked choices of a `checkboxes` question. */
  answers: BookingAnswer[];
  checkoutId: string | null;
  /** What was paid online, read from the payment itself; null = nothing was, or it isn't known. */
  paidOnline: {amountMinor: number; currency: string} | null;
  cancelledAt: string | null;
  /** Staff cancelled or declined it and chose not to tell the client. */
  keptQuiet: boolean;
  noShowAt: string | null;
  /** The hosts' and staff's own note (step 2.8; ≤ 2,000, plain text): never shown to the invitee or their guests. */
  hostNote: string | null;
  /** The viewer may write the note: a host of the booking, an admin of their team, or `site:booking:manage`. */
  canEditNote: boolean;
  /** The viewer may give the booking to another host: `site:booking:manage`, or an admin of a team (among the team). */
  canHandOver: boolean;
  /** The staff member who booked it for the client; null = the client did. */
  bookedBy: string | null;
  /** The campaign tags of the link it was booked through; null = none. */
  utm: Utm | null;
  /** A request: the times the client offered (one or more; the first is `startsAt`). Else empty. */
  offers: string[];
  /** A request: it is refused by itself when nobody answers by then; null = not a request. */
  answerBy: string | null;
  /** A request: approving it asks the client to pay first (unless approved without payment). */
  asksToPay: boolean;
}

/** Campaign tags (`utm_source` …) as saved on a booking: only the ones the link had. */
export type Utm = Partial<Record<'source' | 'medium' | 'campaign' | 'term' | 'content', string>>;

export interface BookingsPage {
  items: BookingAdminRow[];
  /** Pass back as `?cursor=`; null on the last page. */
  nextCursor: string | null;
}

/** One booking on the staff calendar (`GET /site-api/bookings/admin/calendar`): no emails, no answers. */
export interface CalendarBooking {
  id: number;
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  appointment: {id: number; title: string; tag: number | null};
  invitee: {name: string};
  /** The viewer may move it: confirmed, not over, and theirs to manage. */
  canMove: boolean;
  /** Its client, or everybody who can come to a meeting poll's, gets emails about it (never their address). */
  emailed: boolean;
}

export interface CalendarBookings {
  items: CalendarBooking[];
  /** True when the range held more than `calendarMax` bookings (the first ones by time are sent). */
  truncated: boolean;
}

export interface MyBooking {
  id: number;
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  timezone: string;
  /** `bookAgain`: its page takes another booking. */
  appointment: {slug: string; title: string; durationMin: number; bookAgain: boolean};
  location: BookingLocation;
  /** Moving and cancelling it online are still open. */
  canChange: boolean;
  canCancel: boolean;
  canMove: boolean;
  canEditGuests: boolean;
  moveAsked: boolean;
  allowCancel: boolean;
  allowMove: boolean;
  guests: string[];
  /** Joined through `GET /site-api/bookings/mine/:id/join` (a fresh link per click). */
  platformMeeting: boolean;
  recorded?: boolean;
  canWatch?: boolean;
  watch?: WatchState | null;
  host: string | null;
  /** A request that offers several times: every start, `startsAt` first. */
  offers?: string[];
  /** A visit of their membership: nothing is paid, and cancelling gives the visit back. */
  fromMembership: boolean;
  /** Booked with a slot of a package of theirs: cancelling gives it back. */
  fromPackage: boolean;
  /** Paid: cancelling it owes the money back. */
  paid?: true;
  /** What they paid (null: the amount isn't known here), and where that money is now; `back`: a part of it was sent back. */
  charged?: {amount: {amountMinor: number; currency: string} | null; state: 'paid' | 'owed' | 'refunded'; back?: {amountMinor: number; currency: string}};
  /** Not paid yet, and its time is kept for them `until` then. `path`: its checkout; null = it has no page of its own. `again`: `POST …/mine/:id/pay` opens it again. */
  finish?: {until: string; path: string | null; again?: true};
  /** Cancelled without anybody cancelling a booking: why. */
  why?: 'declined' | 'withdrawn' | 'not_answered' | 'not_paid' | 'payment_failed' | 'taken';
  /** Still to pay at the location, as money ("€20.00"). */
  toPay?: string;
  /** Approved: until when it can be paid; absent = nothing to pay. */
  payUntil?: string;
  /** Where to pay it: its own page; null = not ready yet. */
  payPath?: string | null;
  /** Confirmed and not over: what their own calendar calls it. */
  calendar?: CalendarWords;
  /** Over, and ratings are on: its rating page, and the stars given so far. */
  rate?: {path: string; stars: number | null};
}

/** A one-time price of the payments catalogue an appointment can be paid with (`GET /site-api/appointments/prices`). */
export interface PriceOption {
  key: string;
  name: string;
  amountCents: number;
  currency: string;
  interval: 'one_time' | 'month' | 'year';
}

/** A host's meeting limits across every appointment they host (`GET/PUT /site-api/appointments/host-limits`); null = none. */
export interface HostLimits extends LimitFields {
  hostId: number;
}

/** What a service, or a host over all their services, takes at most; null = no limit. */
export interface LimitFields {
  maxPerDay: number | null;
  maxPerWeek: number | null;
  maxPerMonth: number | null;
  maxPerYear: number | null;
  /** Minutes of meetings (a group session's once, buffers not counted). */
  maxMinutesPerDay: number | null;
  maxMinutesPerWeek: number | null;
  maxMinutesPerMonth: number | null;
}

/** Each limit's own bounds and words, the same in the forms and on the server. `more`: under "More limits". */
export const LIMIT_FIELDS = [
  {key: 'maxPerDay', label: 'A day', ...BOOKING_LIMITS.meetingLimit, unit: 'meetings', period: 'a day', more: false},
  {key: 'maxPerWeek', label: 'A week', ...BOOKING_LIMITS.meetingLimit, unit: 'meetings', period: 'a week', more: false},
  {key: 'maxPerMonth', label: 'A month', ...BOOKING_LIMITS.meetingLimit, unit: 'meetings', period: 'a month', more: false},
  {key: 'maxPerYear', label: 'Meetings a year', ...BOOKING_LIMITS.meetingLimit, unit: 'meetings', period: 'a year', more: true},
  {key: 'maxMinutesPerDay', label: 'Minutes a day', ...BOOKING_LIMITS.minutesPerDay, unit: 'minutes of meetings', period: 'a day', more: true},
  {key: 'maxMinutesPerWeek', label: 'Minutes a week', ...BOOKING_LIMITS.minutesPerWeek, unit: 'minutes of meetings', period: 'a week', more: true},
  {key: 'maxMinutesPerMonth', label: 'Minutes a month', ...BOOKING_LIMITS.minutesPerMonth, unit: 'minutes of meetings', period: 'a month', more: true},
] as const satisfies readonly {key: keyof LimitFields; label: string; min: number; max: number; unit: string; period: string; more: boolean}[];

export const limitMessage = (f: (typeof LIMIT_FIELDS)[number]) => `Allow ${f.min} to ${f.max} ${f.unit} ${f.period}, or leave it empty.`;

/** `GET /site-api/why-not/services`: what can be asked about, drafts too. */
export interface WhyServices {
  items: {id: number; title: string; status: AppointmentStatus; durations: number[]; hosts: {id: number; name: string}[]}[];
}

/** Something in the way of a time. `title`: the service, the time off's note, the calendar, or the event they host. */
export interface WhyThing {
  kind: 'booking' | 'held' | 'time_off' | 'calendar' | 'event';
  startsAt: string;
  endsAt: string;
  title: string | null;
  /** The client, for whoever may read that booking; else null. */
  name: string | null;
}

/** Why a time can't be booked (`GET /site-api/why-not`). */
export type WhyReason =
  | {kind: 'draft' | 'paused' | 'host_gone' | 'no_hosts' | 'past' | 'hours' | 'full'}
  | {kind: 'day_off'; closed: boolean}
  | {kind: 'too_soon'; opens: string}
  | {kind: 'too_late'; closes: string}
  | {kind: 'start_times'; fit: boolean}
  | {kind: 'clash'; things: WhyThing[]}
  | {kind: 'limit'; hits: {who: 'service' | 'host' | 'group'; period: 'day' | 'week' | 'month' | 'year'; unit: 'meetings' | 'minutes'; max: number}[]}
  /** Round robin with equal shares: this host waits until the others catch up. */
  | {kind: 'ahead'}
  /** Another host of the team can't, and this viewer may not see why. */
  | {kind: 'busy'};

export interface WhyHost {
  id: number;
  name: string;
  /** [] = this host is free then. */
  reasons: WhyReason[];
}

export interface WhyNot {
  start: string;
  end: string;
  /** The booking page shows this time right now. */
  offered: boolean;
  service: {id: number; slug: string; title: string; assignment: Assignment; timezone: string};
  /** The schedule its hours come from; null = its own hours. `open`: this viewer can open it. */
  schedule: {id: number; name: string; open: boolean} | null;
  /** The service's own reasons, first things first. */
  reasons: WhyReason[];
  hosts: WhyHost[];
}

/** One limit of a host over some of their services together (`/site-api/limit-groups`). */
export interface LimitGroup {
  id: number;
  services: {id: number; title: string}[];
  maxPerDay: number | null;
  maxPerWeek: number | null;
  maxPerMonth: number | null;
}

/** `GET /site-api/limit-groups`: those limits, and the services the host has to choose from. */
export interface LimitGroups {
  hostId: number;
  items: LimitGroup[];
  services: {id: number; title: string}[];
}

/** A host's reusable availability (`/site-api/schedules`): appointments link to it. */
export interface ScheduleSummary {
  id: number;
  ownerId: number;
  name: string;
  /** IANA zone its hours are written in. */
  timezone: string;
  /** The host's default: new appointments start on it. */
  isDefault: boolean;
  /** How many appointments use it (editing it changes every one of them). */
  appointmentCount: number;
  updatedAt: string;
}

export interface ScheduleDetail extends ScheduleSummary {
  weeklyHours: WeeklyHoursInput[];
  dateOverrides: DateOverrideInput[];
  /** "I'm in another time zone from … to …", by start. */
  trips: TripInput[];
}

/** `GET /site-api/schedules/holidays`: the countries (ISO codes) and the years there are dates for. */
export interface HolidayCountries {
  countries: string[];
  from: number;
  to: number;
}

/** …`?country=&years=`: those holidays, by date. */
export interface HolidayList {
  country: string;
  items: {
    date: string;
    name: string;
    /** The regions that keep it; [] = the whole country. */
    regions: string[];
  }[];
}

/** `POST /site-api/schedules/:id/holidays`: dates now closed, and those the schedule already had. */
export interface HolidaysAdded {
  added: number;
  skipped: number;
}

/** Time a host can't be booked (`/site-api/time-off`): every appointment of that host skips it. */
export interface TimeOff {
  id: number;
  hostId: number;
  startsAt: string;
  endsAt: string;
  /** Private to the host and staff. */
  note: string | null;
  /** Who clients are sent to meanwhile; null = nobody. */
  cover: {id: number; name: string} | null;
}

/**
 * `GET /site-api/time-off/colleagues`: active hosts with something public to book. `same`: the names of this host's own live
 * services they have one of too; `page`: they have a public page, for the others.
 */
export interface Colleagues {
  items: {id: number; name: string; same: string[]; page: boolean}[];
  /** The names of this host's own live services (a team's never send anybody to a colleague). */
  services: string[];
}

export interface TimeOffPage {
  items: TimeOff[];
  /** Pass back as `?cursor=`; null on the last page. */
  nextCursor: string | null;
}

/** One calendar of a host: a Google one shared with the site, or a link that is only read. */
export interface HostCalendar {
  id: number;
  kind: 'GOOGLE' | 'LINK';
  /** Its address in Google (masked for who only looks); a link's is never sent. */
  calendarId: string | null;
  /** The name the host gave it, or `''`. */
  label: string;
  /** Where a link is from. */
  provider: 'google' | 'icloud' | 'outlook' | 'fastmail' | 'proton' | null;
  /** What is in it blocks bookings. */
  blocks: boolean;
  /** Services it doesn't block (`appointments.id`). */
  skips: number[];
  /** Bookings are added to it (one calendar a host). */
  addsBookings: boolean;
  /** Deleting a booking's entry in it cancels the booking. */
  cancelOnDelete: boolean;
  /** So many entries disappeared at once that nothing was cancelled and `cancelOnDelete` was turned off. */
  vanished: number | null;
  /** Bookings can be written into it (it is shared to make changes, not only to look). */
  canWrite: boolean;
  /** Why it can't be read now; the times read last still block bookings. */
  problem: 'key' | 'api_off' | 'not_shared' | 'link_gone' | 'link_bad' | 'link_big' | null;
  /** Events in a link that couldn't be understood, so they don't block. */
  unread: number;
  syncedAt: string | null;
}

/** A host's calendars (`GET /site-api/calendars`). */
export interface CalendarConnection {
  /** `ready`: the site's key is there, so Google calendars can be connected; `missing` or `invalid`: the owner adds it first. Links work without. */
  state: 'ready' | 'missing' | 'invalid';
  /** The address a host shares their calendar with. */
  shareWith: string | null;
  /** The site secret the owner adds. */
  secretName: string;
  /** At most `BOOKING_LIMITS.calendars`, oldest first. */
  calendars: HostCalendar[];
  /** The services a calendar may skip: the host's own, and team services they are in. */
  services: {id: number; title: string}[];
}

export interface BookingSettings {
  guestBookingEnabled: boolean;
  /** People without an account may book and pay for a paid service too (only while `guestBookingEnabled`). */
  guestPayEnabled: boolean;
  /** How clients reach the business (they see it; replies to booking emails go to the address); null = not given. */
  contactEmail: string | null;
  contactPhone: string | null;
  /** The business's own privacy policy (an https page); null = none. */
  privacyUrl: string | null;
  /** How the booking pages look. */
  bookingTheme: BookingTheme;
  /** Their main colour, one of the six tags' (1 to 6); null = the site's own. */
  bookingAccent: number | null;
  /** The owner's own words for "host", "guest" and "appointment", one of each ("Coach"); null = ours. */
  wordHost: string | null;
  wordGuest: string | null;
  wordEvent: string | null;
  /** The first day of the week in calendars and in "This week": 0 = Sunday … 6 = Saturday. */
  weekStartsOn: number;
  /** Clients are asked how a visit was, by email after it. */
  ratingsEnabled: boolean;
  /** A service with enough ratings shows its average on its booking page (only while `ratingsEnabled`). */
  ratingsPublic: boolean;
  /** A tick box on the booking form asks for a yes to news emails, in the owner's words (empty = ours). */
  newsEnabled: boolean;
  newsText: string;
  /** The form offers one email to somebody who doesn't finish booking, this many hours later. */
  unfinishedEnabled: boolean;
  unfinishedHours: number;
  /** Text reminders are on (`/site-api/text-reminders`); left out while they are off. */
  smsEnabled?: true;
  /** Languages for clients (src/lib/i18n/languages.ts): what they read when nothing says otherwise, and the others offered. Both left out while it is English alone. */
  clientLanguage?: string;
  clientLanguages?: string[];
  /** The three words and `newsText` in the other languages; our translations, corrected. Left out while there are none. */
  texts?: OwnTexts;
  corrections?: Corrections;
}

/** Who may change them reads this too: where the site owner's own booking emails go (never public). */
export interface OwnerSettings {
  ownerEmail: string | null;
  /** Email the site when visitors find no free time for a service. */
  tellNoTimes: boolean;
}

/** A guest's own link (calendar file and joining), for the client to forward: guests are never emailed. */
export interface GuestLink {
  position: number;
  email: string;
  /** The calendar file, or null when there is nothing to give yet. */
  calendarUrl: string | null;
  /** The page they join an online meeting from; null when it isn't one of ours. */
  joinUrl: string | null;
}

/** What `POST /site-api/bookings/admin/bulk` may do. */
export const BULK_ACTIONS = ['cancel', 'no_show', 'approve', 'decline'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export interface BulkAnswer {
  done: number;
  /** The bookings left as they were, and why (a sentence). */
  skipped: {id: number; reason: string}[];
}

/** An address, number or link a service no longer has, and the one it has instead. */
export interface PlaceChange {
  kind: 'IN_PERSON' | 'PHONE_HOST' | 'LINK';
  from: string[];
  to: string;
}

/** What waits for staff (`GET /site-api/bookings/admin/attention`), each counted to 100 at most. */
/** One entry of the block list (`GET /site-api/blocked-clients`). */
export interface BlockedClient {
  id: number;
  /** An address (masked without `site:booking:emails`) or a domain. */
  value: string;
  note: string;
  createdAt: string;
}

/** What the "Yes, I'm coming" page shows (`GET /site-api/bookings/coming/:ref`): nothing about the client. */
export interface ComingBooking {
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  timezone: string;
  title: string;
  /** The title in other languages. */
  texts?: OwnTexts;
  tag: number | null;
  /** They have said so already. */
  attending: boolean;
  /** What the service lets them do by themselves, and until how long before the start. */
  allowCancel: boolean;
  allowMove: boolean;
  cancelCutoffMin: number | null;
  /** The language it was booked in, when it kept one. */
  language?: string;
}

export interface BookingAttention {
  /** Cancelled bookings whose payment still has to go back. */
  refunds: number;
  /** Upcoming bookings whose host's account is no longer active. */
  hostless: number;
  /** Requests that wait for a host's yes or no. */
  requests: number;
  /** Recordings nobody saved yet (a group's counts once): the platform deletes them. */
  recordings: number;
  /** People on the waiting lists of their services. */
  waiting: number;
}

/** What a host still has here, before their account is suspended or they lose the role that lets them host (`GET /site-api/bookings/admin/leaving/:userId`). */
export interface HostLeaving {
  /** Their upcoming bookings, counted to 100 at most, and the first few. */
  upcoming: number;
  next: {id: number; startsAt: string; name: string; title: string}[];
  /** The live one-host services that stop taking bookings without them. `copy`: of a template, so its host stays its host. */
  services: {id: number; title: string; copy: boolean}[];
}

/** Bookings already in a time off (`GET /site-api/time-off/bookings`): they stay on unless somebody moves or cancels them. */
export interface TimeOffBookings {
  /** Counted to 100 at most. */
  total: number;
  /** The first 10. `name`: null when the viewer may not read bookings. */
  items: {id: number; startsAt: string; endsAt: string; title: string; name: string | null}[];
}

/** `570` → `09:30`. */
export const minutesToTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** `09:30` → `570`; null when not `HH:MM` (24:00 → 1440). */
export function timeToMinutes(value: string): number | null {
  if (!TIME_RE.test(value)) return null;
  const [h, m] = value.split(':').map(Number);
  return h! * 60 + m!;
}

/** A single-use link as the dashboard sees it (never its token: that is shown once, in `url`, when it is made). */
export interface OneOffLink {
  id: number;
  appointmentId: number;
  maxUses: number;
  uses: number;
  expiresAt: string;
  createdAt: string;
}

/** What making a one-off meeting answers (`POST /site-api/one-off-meetings`): `path` is its link, shown once. */
export interface OneOffMeeting {
  id: number;
  slug: string;
  title: string;
  path: string;
  expiresAt: string;
}

/** How a client reaches the business, one sentence; null when nobody filled it in (Booking settings). */
export function contactLine(c: Pick<BookingSettings, 'contactEmail' | 'contactPhone'>, t?: Say): string | null {
  if (t) {
    if (c.contactEmail && c.contactPhone) return t('contact.both', {email: c.contactEmail, phone: c.contactPhone});
    return c.contactEmail ? t('contact.email', {email: c.contactEmail}) : c.contactPhone ? t('contact.phone', {phone: c.contactPhone}) : null;
  }
  const ways = [c.contactEmail && `email ${c.contactEmail}`, c.contactPhone && `call ${c.contactPhone}`].filter(Boolean);
  return ways.length ? `Questions? You can ${ways.join(' or ')}.` : null;
}
