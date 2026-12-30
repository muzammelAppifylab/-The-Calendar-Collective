import type {ApiKeyItem, ApiReach} from '../lib/api-keys';
import type {ServiceAction, ServicesDone} from '../lib/bulk-services';
import type {ComboChoice} from '../lib/combos';
import type {LengthFilter, PlaceFilter} from '../lib/service-filters';
import type {GroupPerson} from '../lib/groups';
import type {RecordingAnswer, VideoRoom} from '../lib/recordings';
import type {StaffVisits} from '../lib/series';
import type {
  AppointmentAdmin,
  AppointmentLocationInput,
  AppointmentsPage,
  DuplicatedAppointment,
  Assignment,
  BookingAdminDetail,
  BlockedClient,
  BookingAttention,
  BookingLayout,
  BookingNeed,
  BookingSettings,
  BookingsPage,
  BulkAction,
  BulkAnswer,
  BookingStatus,
  CalendarBookings,
  DateOverrideInput,
  EmailRule,
  ExtraHoursInput,
  LimitFields,
  StartTimes,
  TripInput,
  HandoverHosts,
  RecordingFor,
  HostLeaving,
  HostLimits,
  HostProfileAdmin,
  HostProfileBody,
  MyBooking,
  OneOffLink,
  OwnerSettings,
  PlaceChange,
  PoolHostInput,
  QuestionKind,
  RrMode,
  ScheduleDetail,
  ScheduleSummary,
  ShowIf,
  GuestLink,
  OneOffMeeting,
  ServiceHost,
  SlotsAnswer,
  StaffService,
  CalendarConnection,
  HostCalendar,
  TimeOff,
  TimeOffBookings,
  TimeOffPage,
  WeeklyHoursInput,
} from '../lib/booking';
import type {AnalyticsReport} from '../lib/analytics';
import type {CampaignReport} from '../lib/campaign-report';
import type {PopularTimes} from '../lib/popular-times';
import type {TextsToWrite} from '../lib/untranslated';
import type {RatingReport} from '../lib/ratings';
import type {ApprovalRule} from '../lib/approval';
import type {ContactDetail, ContactFilter, ContactsPage} from '../lib/contacts';
import type {Extra} from '../lib/extras';
import type {BookingsExportFilter, ContactsExportFilter, DirectExport, ExportKind, ExportStatus} from '../lib/exports';
import type {NoticeChoices, NoticeChoicesAnswer} from '../lib/notice-choices';
import type {AutomationRule, Condition, NoticeAddressItem, Recipient, Trigger} from '../lib/automations';
import type {ContactAction} from '../lib/contact-actions';
import type {BuiltInSwitch, BuiltInSwitches} from '../lib/built-in-emails';
import type {Translations} from '../lib/i18n/corrections';
import type {Lang} from '../lib/i18n/languages';
import type {Entry} from '../lib/i18n/translate';
import {LINK_HEADER} from '../lib/one-off-link';
import type {OwnTexts} from '../lib/own-texts';
import type {LengthPrice, PaidHow, PayWhere} from '../lib/prices';
import type {ConnectMine, ListState, WaitingRow, WaitingService} from '../lib/instant';
import type {QuickRoom} from '../lib/rooms';
import type {PollDetail, PollSummary} from '../lib/polls';
import type {TextReminders} from '../lib/text-reminders';
import type {MemberPlanChoices, MemberRulesInput, MembershipCard} from '../lib/members';
import type {CouponInput, CouponItem, CouponService} from '../lib/coupons';
import type {BoughtDetail, BoughtPackage, MyPackage, PackageAdmin, PackageInput, PayLinkRow, SaleItem} from '../lib/sales';
import type {SlackNotices, WebhookDeliveryItem, WebhookEvent, WebhookSubscription} from '../lib/webhooks';
import type {NewProviderPrice, PaymentChoice, PaymentsSettings, ProviderPriceItem} from '../lib/provider-payments';
import {siteFetch} from '../platform/browser';
import type {UploadGrant} from '../platform/files-browser';
import {read} from './api';

/**
 * The booking platform's Site API, for the dashboard. Every path in ONE place
 * (docs/API.md lists them; `src/server/routes/appointments.ts`, `bookings.ts`,
 * `booking-settings.ts` serve them). Calls go through `siteFetch` (cookies, the
 * CSRF header on writes, one refresh on an expired session), like the typed
 * `api` client; shapes come from `src/lib/booking.ts`.
 */

export const BASE = '/site-api';

export const qs = (params: Record<string, string | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: body === undefined ? undefined : {'content-type': 'application/json'},
  body: body === undefined ? undefined : JSON.stringify(body),
});

/** The Analytics screen's range and filters (`GET /site-api/analytics`). */
export interface AnalyticsFilter {
  from: string;
  to: string;
  appointmentId: number | null;
  hostId: number | null;
}

/** What the dashboard sends to create or edit an automation (`parseRule` on the server). */
export interface AutomationPayload {
  offsetMin: number;
  recipient: Recipient;
  subject: string;
  body: string;
  active: boolean;
  askAttending: boolean;
  /** Recipient `address` only. */
  addressId: number | null;
  conditions: Condition[];
  answerFallback: string;
  /** The subject, the email and `answerFallback` in other languages; left out = as they are. */
  texts?: OwnTexts;
}

/** What "Preview" and "Send me a test" send: the email as it is in the form. `language`: one clients read; else their first. */
export type AutomationDraft = Pick<AutomationPayload, 'subject' | 'body' | 'recipient' | 'answerFallback' | 'askAttending' | 'conditions' | 'texts'> & {askRating: boolean; language?: Lang};

/** One that changes the client's contact: no recipient, no words. */
export type ContactAutomationPayload = Pick<AutomationPayload, 'offsetMin' | 'active' | 'conditions'> & {action: ContactAction};

/** What the dashboard sends to create or edit an appointment (`parseAppointment` on the server). */
export interface AppointmentPayload extends LimitFields {
  status: 'DRAFT' | 'LIVE';
  /** PUBLIC: on the host page and in search. UNLISTED: only people with the link. */
  visibility: 'PUBLIC' | 'UNLISTED';
  /** Its place on the host page, lowest first (0–9999). */
  position: number;
  title: string;
  /** Colour tag 1–6 (`.tag-N`); null = the default. */
  tag?: number | null;
  slug?: string;
  /** The default duration (first on the booking page). */
  durationMin: number;
  /** Every duration offered, the default first (2 to 4; one-to-one only); [] = only `durationMin`. */
  durationOptions: number[];
  /** Minutes between start times; null = the duration. */
  slotStepMin?: number | null;
  /** Where it can meet, in order (1 to 5): guests choose one. */
  locations: AppointmentLocationInput[];
  hostId?: number;
  /** The team it belongs to; null = none. */
  groupId?: number | null;
  /** A new template hosts get a copy of. */
  isTemplate?: true;
  /** SINGLE (default) or one with a pool of hosts. Only for people who manage others' appointments. */
  assignment?: Assignment;
  rrMode?: RrMode;
  /** The whole pool (replaces it); [] for SINGLE. */
  hosts?: PoolHostInput[];
  /** Collective: clients choose who joins; both null = every host does. */
  chooseMin?: number | null;
  chooseMax?: number | null;
  /** Clients may repeat it: the most visits at once; 0 = no. */
  seriesMax?: number;
  /** Services clients may add to it, by id, in order. */
  combos?: number[];
  description: string;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  timezone: string;
  bookingWindowDays: number;
  /** `bookingWindowDays` counts Mondays to Fridays. */
  windowWeekdays?: boolean;
  minNoticeMin: number;
  capacity: number;
  confirmationRedirectUrl: string | null;
  /** That page's address gets the booking's details. */
  redirectDetails?: boolean;
  /** Both dates (`YYYY-MM-DD`), or both null for `bookingWindowDays`. */
  bookingFrom?: string | null;
  bookingUntil?: string | null;
  lockTimezone?: boolean;
  policyText?: string;
  /** Clients can't book it for now; `pausedText`: what they read, '' = only our words. */
  paused?: boolean;
  pausedText?: string;
  /** `YYYY-MM-DD`: the day clients can book again; null = when it is resumed. */
  pausedUntil?: string | null;
  /** Sent together: which email addresses may book. */
  emailRule?: EmailRule;
  emailDomains?: string[];
  hideAddress?: boolean;
  recordMeeting?: boolean;
  recordingFor?: RecordingFor;
  roomPeople?: number | null;
  /** Clients sign in to book. */
  requireAccount?: boolean;
  /** Members only, or included in a membership; null = neither. */
  members?: MemberRulesInput | null;
  approval?: ApprovalRule;
  approvalNoticeMin?: number;
  /** Paid online: approved first, then paid within so many hours. */
  approveThenPay?: boolean;
  payWithinHours?: number;
  /** 0 = one time only. */
  offerTimes?: number;
  /** Minutes; 0 = not kept. */
  holdMin?: number;
  connectNow?: boolean;
  waitMin?: number;
  bookingLayout?: BookingLayout;
  calendarTitle?: string;
  calendarText?: string;
  replyTo?: string | null;
  /** An uploaded picture (`startBanner`, `completeBanner`); null = none. */
  bannerFileId?: string | null;
  notifyCancelled: boolean;
  notifyNoShow: boolean;
  /** The person booking may add guests (one-to-one only). */
  allowGuests?: boolean;
  /** One person may have several upcoming bookings of it. */
  allowRepeat?: boolean;
  /** With `allowRepeat`: at most this many upcoming ones; null = no limit. */
  maxUpcoming?: number | null;
  /** The client may cancel, or move, their booking themselves. */
  allowCancel?: boolean;
  allowMove?: boolean;
  /** Days after it ended they may still move a visit; 0 = not at all. */
  movePastDays?: number;
  /** Minutes before the start the invitee's own cancel and reschedule close; null = 240. */
  cancelCutoffMin?: number | null;
  /** Create only: the reminder it starts with (its first automations); an edit refuses them (422). */
  reminderMin?: number | null;
  hostReminders?: boolean;
  startTimes: StartTimes;
  /** A team service's own windows. */
  extraHours?: ExtraHoursInput[];
  /** A schedule of the host (its hours and zone apply); null = the hours below. */
  scheduleId?: number | null;
  /** Its own hours: left out while a schedule is linked (the stored ones are kept). */
  weeklyHours?: WeeklyHoursInput[];
  dateOverrides?: DateOverrideInput[];
  questions: {id?: number; label: string; kind: QuestionKind; required: boolean; options: string[]; showIf?: ShowIf | null; texts?: OwnTexts}[];
  /** Its texts in other languages; left out = as they are. */
  texts?: OwnTexts;
  priceKeys: string[];
  /** Lengths with a price of their own; the others keep `priceKeys`. */
  lengthPrices?: LengthPrice[];
  /** Where clients pay. */
  payWhere?: PayWhere;
}

/** What the dashboard sends to create or edit a schedule (`parseSchedule` on the server). */
export interface SchedulePayload {
  /** Another host's (only with `site:schedule:manage`); left out = mine. Create only. */
  ownerId?: number;
  name: string;
  timezone: string;
  isDefault?: boolean;
  weeklyHours: WeeklyHoursInput[];
  dateOverrides: DateOverrideInput[];
  trips?: TripInput[];
}

/** What the dashboard sends to add or edit time off: instants with their zone (ISO 8601). */
export interface TimeOffPayload {
  hostId?: number;
  startsAt: string;
  endsAt: string;
  note: string | null;
  coverId?: number | null;
}

/** What staff send to book for a client (`staffBookBody` on the server). */
export interface StaffBookingPayload {
  appointmentId: number;
  start: string;
  /** The client's zone: their emails use it. */
  timezone: string;
  firstName: string;
  lastName: string;
  /** null: a client without one (nothing is emailed to them). */
  email: string | null;
  phone: string | null;
  /** Its place in the service's list of locations. */
  location: number;
  duration: number;
  /** Round robin: the host; null = whoever is next. */
  hostId: number | null;
  /** Where whoever books chooses who joins: they. */
  hostIds?: number[];
  priceKey: string | null;
  note: string | null;
  /** Booked from a contact whose address or number is hidden from this person: the server takes them from it. */
  contact?: {id: string; email: boolean; phone: boolean};
  /** A time outside the service's hours. */
  outside?: true;
  /** Somebody on the service's waiting list: booked as the list has them, and off it. */
  waiting?: number;
  /** They were asked (`time_kept`): the time is kept for somebody on a waiting list. */
  takeKept?: true;
}

/** What the dashboard sends to make a one-off meeting. */
export interface OneOffMeetingPayload {
  title: string;
  durationMin: number;
  location: AppointmentLocationInput;
  hostId?: number;
  timezone: string;
  /** `YYYY-MM-DD`: the last day it can be booked. */
  lastDay: string;
}

export interface PollPayload {
  title: string;
  durationMin: number;
  location: AppointmentLocationInput;
  hostId?: number;
  timezone: string;
  times: string[];
  /** The end of the last day to answer, as an instant. */
  closesOn: string | null;
  showNames: boolean;
  keepFree: boolean;
  oneEach: boolean;
  maxAnswers: number | null;
  autoBook: boolean;
}

/** What can still change of a poll; only what is given changes. */
export type PollChange = Partial<Pick<PollPayload, 'title' | 'closesOn' | 'maxAnswers' | 'oneEach' | 'autoBook'>>;

type SlotDays = {from: string; to: string; tz: string};

export interface AppointmentFilter {
  /** `PAUSED`: every service that is paused, live or draft. */
  status: '' | 'DRAFT' | 'LIVE' | 'PAUSED';
  type: '' | 'ONE_OFF';
  /** A host's id: the services they own, or are one of the hosts of. */
  hostId: string;
  length: '' | LengthFilter;
  place: '' | PlaceFilter;
  search: string;
}

export interface BookingFilter {
  when: 'upcoming' | 'today' | 'week' | 'month' | 'range' | 'past' | 'all';
  /** `YYYY-MM-DD`, only with `when: 'range'`. */
  from: string;
  to: string;
  search: string;
  status: '' | BookingStatus;
  /** The admin's browser zone: Today / This week / This month are theirs (docs/PLAN.md). */
  tz: string;
  /** One host's only; '' = everyone's. */
  hostId: string;
  /** Only bookings that wait for staff. */
  needs: '' | BookingNeed;
  /** Beside a day, a week, a month or a range: only what isn't over yet, or only what is. */
  time: '' | 'upcoming' | 'past';
}

/** A one-time price of the site's payments catalogue, offered as an appointment's payment plan. */
export interface PriceOption {
  key: string;
  name: string;
  amountCents: number;
  currency: string;
  interval: 'one_time' | 'month' | 'year';
}

export const bookingApi = {
  // ---- my own bookings (any signed-in person) ----
  myBookings: (when: 'upcoming' | 'past', cursor?: string) => read<{items: MyBooking[]; nextCursor: string | null}>(siteFetch(`${BASE}/bookings/mine${qs({when, cursor})}`)),
  /** Mine that start on these days (at most 42), in my zone. */
  myCalendar: (range: {from: string; to: string; tz: string}) => read<{items: MyBooking[]; truncated: boolean}>(siteFetch(`${BASE}/bookings/mine${qs(range)}`)),
  /** A fresh link into the meeting, made when they press Join. */
  joinMyBooking: (id: number) => read<{url: string}>(siteFetch(`${BASE}/bookings/mine/${id}/join`)),
  cancelMyBooking: (id: number, reason = '') => read<{booking: unknown}>(siteFetch(`${BASE}/bookings/mine/${id}/cancel`, json('POST', reason ? {reason} : {}))),
  moveMyBooking: (id: number, body: {start: string; timezone: string}) => read<{booking: unknown}>(siteFetch(`${BASE}/bookings/mine/${id}/reschedule`, json('POST', body))),
  /** The times my own booking can move to (its own time isn't in its way). */
  mySlots: (id: number, days: SlotDays) => read<SlotsAnswer>(siteFetch(`${BASE}/bookings/mine/${id}/slots${qs(days)}`)),
  saveMyGuests: (id: number, guests: string[]) => read<{guests: GuestLink[]}>(siteFetch(`${BASE}/bookings/mine/${id}/guests`, json('PUT', {guests}))),
  /** The times the public booking page offers; `token`: opened with a single-use link. */
  publicSlots: (slug: string, days: SlotDays, duration: number, token: string | null) =>
    read<SlotsAnswer>(
      siteFetch(`${BASE}/appointments/${encodeURIComponent(slug)}/slots${qs({...days, duration: String(duration)})}`, token ? {headers: {[LINK_HEADER]: token}} : undefined)
    ),
  // ---- appointments (site:appointment:manage | manage_own) ----
  appointments: (filter: AppointmentFilter, before?: string) =>
    read<AppointmentsPage>(siteFetch(`${BASE}/appointments/manage${qs({before, ...filter})}`)),
  /** Whom the list can be filtered by. */
  serviceHosts: () => read<{items: ServiceHost[]}>(siteFetch(`${BASE}/appointments/manage/hosts`)),
  appointment: (id: number) => read<{appointment: AppointmentAdmin}>(siteFetch(`${BASE}/appointments/manage/${id}`)),
  pausedServices: () => read<{services: number}>(siteFetch(`${BASE}/appointments/manage/paused`)),
  createAppointment: (body: AppointmentPayload) =>
    read<{appointment: AppointmentAdmin}>(siteFetch(`${BASE}/appointments/manage`, json('POST', body))),
  /** A draft copy of a service. `key`: one per copy wanted, the same on a retry. */
  duplicateAppointment: (id: number, key: string) => {
    const init = json('POST', {});
    return read<DuplicatedAppointment>(siteFetch(`${BASE}/appointments/manage/${id}/duplicate`, {...init, headers: {...init.headers, 'idempotency-key': key}}));
  },
  /** A meeting for one person: its service and its link at once. `key`: one per attempt, the same on a retry. */
  makeOneOffMeeting: (body: OneOffMeetingPayload, key: string) => {
    const init = json('POST', body);
    return read<OneOffMeeting>(siteFetch(`${BASE}/one-off-meetings`, {...init, headers: {...init.headers, 'idempotency-key': key}}));
  },
  // ---- rooms without a booking ----
  /** `ready`: online meetings work here; null: the platform didn't say. */
  rooms: () => read<{rooms: QuickRoom[]; ready: boolean | null}>(siteFetch(`${BASE}/rooms`)),
  startRoom: (body: {title: string; durationMin: number}, key: string) => {
    const init = json('POST', body);
    return read<{room: QuickRoom}>(siteFetch(`${BASE}/rooms`, {...init, headers: {...init.headers, 'idempotency-key': key}}));
  },
  openRoom: (id: number) => read<{url: string}>(siteFetch(`${BASE}/rooms/${id}/open`, json('POST', {}))),
  endRoom: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/rooms/${id}/end`, json('POST', {}))),
  // ---- "I'm available now" ----
  connect: () => read<ConnectMine>(siteFetch(`${BASE}/connect/mine`)),
  setConnect: (on: boolean) => read<ConnectMine>(siteFetch(`${BASE}/connect/mine`, json('POST', {on}))),
  acceptConnect: (id: number) => read<{bookingId: number}>(siteFetch(`${BASE}/connect/requests/${id}/accept`, json('POST', {}))),
  // ---- waiting list ----
  waitingServices: () => read<{items: WaitingService[]}>(siteFetch(`${BASE}/waiting-list/services`)),
  waiting: (appointmentId: number) => read<{items: WaitingRow[]; state: ListState; timezone: string}>(siteFetch(`${BASE}/waiting-list${qs({appointmentId: String(appointmentId)})}`)),
  removeWaiting: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/waiting-list/${id}`, json('DELETE', {}))),
  // ---- meeting polls ----
  polls: (before?: string) => read<{items: PollSummary[]; nextBefore: number | null}>(siteFetch(`${BASE}/polls${qs({before})}`)),
  poll: (id: number) => read<{poll: PollDetail}>(siteFetch(`${BASE}/polls/${id}`)),
  pollFree: (days: SlotDays, durationMin: number, hostId: number | null) => read<SlotsAnswer>(siteFetch(`${BASE}/polls/free${qs({...days, durationMin: String(durationMin), hostId: hostId ? String(hostId) : undefined})}`)),
  makePoll: (body: PollPayload, key: string) => {
    const init = json('POST', body);
    return read<{poll: PollDetail}>(siteFetch(`${BASE}/polls`, {...init, headers: {...init.headers, 'idempotency-key': key}}));
  },
  choosePollTime: (id: number, timeId: number) => read<{poll: PollDetail}>(siteFetch(`${BASE}/polls/${id}/choose`, json('POST', {timeId}))),
  /** `taken`: opened again, these times can't be kept free any more. */
  /** Each guest's own links, as after a change of the list. */
  guestLinks: (id: number) => read<{guests: GuestLink[]}>(siteFetch(`${BASE}/bookings/admin/${id}/guests/links`)),
  changePoll: (id: number, body: PollChange) => read<{poll: PollDetail}>(siteFetch(`${BASE}/polls/${id}`, json('PATCH', body))),
  /** `closesOn`: a new last day to answer, asked for when the old one has passed. */
  closePoll: (id: number, closed: boolean, closesOn?: string | null) => read<{poll: PollDetail; taken?: string[]}>(siteFetch(`${BASE}/polls/${id}/close`, json('POST', {closed, closesOn}))),
  removePollAnswer: (id: number, voteId: number) => read<{poll: PollDetail}>(siteFetch(`${BASE}/polls/${id}/votes/${voteId}`, json('DELETE'))),
  deletePoll: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/polls/${id}`, json('DELETE'))),
  updateAppointment: (id: number, body: Partial<AppointmentPayload>) =>
    read<{appointment: AppointmentAdmin; places: (PlaceChange & {bookings: number})[]}>(siteFetch(`${BASE}/appointments/manage/${id}`, json('PATCH', body))),
  // ---- a service's picture: ask, send it to the storage (`putFile`), have it checked ----
  startBanner: (file: {name: string; contentType: string; size: number}) => read<{fileId: string; upload: UploadGrant['upload']}>(siteFetch(`${BASE}/banners`, json('POST', file))),
  completeBanner: (fileId: string) => read<{banner: {fileId: string; url: string}}>(siteFetch(`${BASE}/banners/${encodeURIComponent(fileId)}/complete`, json('POST'))),
  /** Bookings still to come: a new host takes them all over. */
  upcomingBookings: (id: number) => read<{bookings: number}>(siteFetch(`${BASE}/appointments/manage/${id}/upcoming`)),
  /** Brings the bookings still at an old address, number or link to the service's new one. */
  movePlaces: (id: number, change: Pick<PlaceChange, 'kind' | 'from'>) => read<{changed: number}>(siteFetch(`${BASE}/appointments/manage/${id}/places`, json('POST', change))),
  /** One action on many services: the ones that can't are named, with why. */
  bulkServices: (body: {ids: number[]; action: ServiceAction}) => read<ServicesDone>(siteFetch(`${BASE}/appointments/manage/bulk`, json('POST', body))),
  deleteAppointment: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/appointments/manage/${id}`, json('DELETE'))),

  // ---- bookings (site:booking:read | read_own, site:booking:manage | manage_own) ----
  bookings: (filter: BookingFilter, cursor?: string) =>
    read<BookingsPage>(
      siteFetch(
        `${BASE}/bookings/admin${qs({
          cursor,
          when: filter.when,
          from: filter.when === 'range' ? filter.from : undefined,
          to: filter.when === 'range' ? filter.to : undefined,
          search: filter.search,
          status: filter.status,
          hostId: filter.hostId,
          needs: filter.needs,
          time: filter.time,
          tz: filter.tz,
        })}`
      )
    ),
  /** The calendar: active bookings from `from` to `to` (YYYY-MM-DD, at most 42 days) in the zone `tz`. */
  calendar: (range: {from: string; to: string; tz: string}) =>
    read<CalendarBookings>(siteFetch(`${BASE}/bookings/admin/calendar${qs(range)}`)),
  booking: (id: number) => read<{booking: BookingAdminDetail}>(siteFetch(`${BASE}/bookings/admin/${id}`)),
  cancelBooking: (id: number, reason = '', emailClient?: boolean) => read<{ok: true; status: 'CANCELLED'}>(siteFetch(`${BASE}/bookings/admin/${id}/cancel`, json('POST', {...(reason ? {reason} : {}), emailClient}))),
  /** A request becomes a booking (`start`: which of the times offered). `payUntil`: the client pays first; `free`: nothing to pay. */
  approveRequest: (id: number, start: string | null, free = false, takeKept?: true) =>
    read<{ok: true; startsAt: string; endsAt: string; payUntil: string | null}>(siteFetch(`${BASE}/bookings/admin/${id}/approve`, json('POST', {...(start ? {start} : {}), ...(free ? {free} : {}), ...(takeKept ? {takeKept} : {})}))),
  /** Approved and not paid: booked without the payment (`changed: false`: it was booked already). */
  /** `paid`: how they paid outside the site; null = they don't pay. */
  confirmUnpaid: (id: number, paid: PaidHow | null) => read<{ok: true; changed: boolean}>(siteFetch(`${BASE}/bookings/admin/${id}/confirm-unpaid`, json('POST', {paid}))),
  /** So many hours from now to pay an approved booking, never past its start. */
  giveMoreTime: (id: number, hours: number) => read<{ok: true; payUntil: string}>(siteFetch(`${BASE}/bookings/admin/${id}/more-time`, json('POST', {hours}))),
  declineRequest: (id: number, reason: string, emailClient?: boolean) => read<{ok: true; status: 'CANCELLED'}>(siteFetch(`${BASE}/bookings/admin/${id}/decline`, json('POST', {...(reason ? {reason} : {}), emailClient}))),
  /** Who may not book online. */
  blockedClients: () => read<{items: BlockedClient[]}>(siteFetch(`${BASE}/blocked-clients`)),
  blockClient: (who: {value: string} | {bookingId: number}) => read<{ok: true; added: boolean}>(siteFetch(`${BASE}/blocked-clients`, json('POST', who))),
  unblockClient: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/blocked-clients/${id}`, {method: 'DELETE'})),
  /** Refunds owed, requests to answer and bookings whose host has left, each counted to 100 at most. */
  attention: () => read<BookingAttention>(siteFetch(`${BASE}/bookings/admin/attention`)),
  leaving: (userId: number) => read<HostLeaving>(siteFetch(`${BASE}/bookings/admin/leaving/${userId}`)),
  /** The client's right address: the confirmation goes there, with a new link. */
  correctEmail: (id: number, email: string) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/email`, json('PUT', {email}))),
  resendLink: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/resend`, json('POST', {}))),
  markRefunded: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/refunded`, json('POST', {}))),
  /** Paid at the location; null = it wasn't after all. */
  markPaid: (id: number, how: PaidHow | null) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/paid`, json('POST', {how}))),
  // ---- staff book for a client, move a booking, hand it over (site:booking:manage | manage_own) ----
  /** `id`: that one only. */
  staffServices: (id?: number) => read<{items: StaffService[]; truncated: boolean}>(siteFetch(`${BASE}/bookings/admin/services${qs({id: id ? String(id) : undefined})}`)),
  serviceSlots: (id: number, days: SlotDays, duration: number, hostId: number | null, hostIds: number[] = [], waiting?: number) =>
    read<SlotsAnswer>(siteFetch(`${BASE}/bookings/admin/services/${id}/slots${qs({...days, duration: String(duration), hostId: hostId ? String(hostId) : undefined, hostIds: hostIds.join(','), waiting: waiting ? String(waiting) : undefined})}`)),
  /** `key`: one per attempt, the same on a retry (a double click books once). */
  bookForClient: (body: StaffBookingPayload, key: string) => {
    const init = json('POST', body);
    return read<{id: number; startsAt: string; endsAt: string}>(siteFetch(`${BASE}/bookings/admin`, {...init, headers: {...init.headers, 'idempotency-key': key}}));
  },
  bookingSlots: (id: number, days: SlotDays, hostId: number | null) =>
    read<SlotsAnswer>(siteFetch(`${BASE}/bookings/admin/${id}/slots${qs({...days, hostId: hostId ? String(hostId) : undefined})}`)),
  handoverHosts: (id: number) => read<HandoverHosts>(siteFetch(`${BASE}/bookings/admin/${id}/hosts`)),
  moveBooking: (id: number, body: {start?: string; hostId?: number; place?: string; outside?: true; takeKept?: true}) =>
    read<{ok: true; startsAt: string; endsAt: string}>(siteFetch(`${BASE}/bookings/admin/${id}/move`, json('POST', body))),
  /** The client is asked to choose a new time, by email. */
  askMove: (id: number, message: string) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/ask-move`, json('POST', message ? {message} : {}))),
  /** Guests in, and out by their place; answers every guest's own links. */
  editGuests: (id: number, body: {add: string[]; remove: number[]}) => read<{guests: GuestLink[]}>(siteFetch(`${BASE}/bookings/admin/${id}/guests`, json('POST', body))),
  guestNoShow: (id: number, position: number, missed: boolean) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/guests/${position}/no-show`, json('POST', {missed}))),
  hostNoShow: (id: number, missed: boolean) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/host-no-show`, json('POST', {missed}))),
  /** One action on many bookings: the ones that can't are named, with why. */
  bulkBookings: ({ids, action, reason, emailClient}: {ids: number[]; action: BulkAction; reason: string; emailClient?: boolean}) =>
    read<BulkAnswer>(siteFetch(`${BASE}/bookings/admin/bulk`, json('POST', {ids, action, ...(reason ? {reason} : {}), emailClient}))),
  /** An email to the client of a booking: whoever writes it never sees the address. */
  messageClient: (id: number, message: string) => read<{ok: true}>(siteFetch(`${BASE}/bookings/admin/${id}/message`, json('POST', {message}))),
  /** Another address, number or link for one booking: the client and its hosts are told. */
  changePlace: (id: number, value: string) => read<{ok: true; value: string}>(siteFetch(`${BASE}/bookings/admin/${id}/place`, json('PUT', {value}))),
  /** A no-show marked by mistake. */
  undoNoShow: (id: number) => read<{ok: true; status: 'CONFIRMED'}>(siteFetch(`${BASE}/bookings/admin/${id}/attended`, json('POST', {}))),
  /** Everyone in this booking's group session. */
  /** Those booked in one go with this one, and cancelling all that are left. */
  bookingVisits: (id: number) => read<StaffVisits>(siteFetch(`${BASE}/visits/admin/${id}`)),
  cancelVisits: (id: number, reason: string, emailClient?: boolean) => read<{ok: true; cancelled: number}>(siteFetch(`${BASE}/visits/admin/${id}/cancel`, json('POST', {...(reason ? {reason} : {}), emailClient}))),
  cancelSession: (id: number, reason: string, emailClient?: boolean) => read<{ok: true; cancelled: number}>(siteFetch(`${BASE}/bookings/admin/${id}/cancel-session`, json('POST', {...(reason ? {reason} : {}), emailClient}))),
  markNoShow: (id: number) => read<{ok: true; status: 'NO_SHOW'}>(siteFetch(`${BASE}/bookings/admin/${id}/no-show`, json('POST', {}))),
  /** The recorded meeting, asked for when pressed: where it stands, and a fresh link once it can play. */
  watchRecording: (id: number) => read<RecordingAnswer>(siteFetch(`${BASE}/recordings/admin/${id}`, json('POST', {}))),
  shareRecording: (id: number, watch: boolean) => read<{recordingFor: RecordingFor}>(siteFetch(`${BASE}/recordings/admin/${id}/client`, json('POST', {watch}))),
  saveRecording: (id: number) => read<RecordingAnswer>(siteFetch(`${BASE}/recordings/admin/${id}/save`, json('POST', {}))),
  /** The host goes live in the booking's platform meeting: the answer is the host's own link (never stored). */
  startMeeting: (id: number) => read<{url: string; expiresAt: string}>(siteFetch(`${BASE}/bookings/admin/${id}/meeting/start`, json('POST', {}))),
  /** The hosts' own note (empty clears it): a host of the booking, or `site:booking:manage`. */
  saveHostNote: (id: number, note: string) =>
    read<{ok: true; hostNote: string | null}>(siteFetch(`${BASE}/bookings/admin/${id}/note`, json('PUT', {note}))),

  // ---- contacts (site:booking:read | read_own) ----
  contacts: (filter: ContactFilter, cursor?: string) => read<ContactsPage>(siteFetch(`${BASE}/contacts${qs({...filter, cursor})}`)),
  contact: (id: string, cursor?: string) => read<ContactDetail>(siteFetch(`${BASE}/contacts/${encodeURIComponent(id)}${qs({cursor})}`)),

  /** They asked to be forgotten: their details leave every booking. No undo. */
  eraseContact: (id: string) => read<{ok: true; bookings: number}>(siteFetch(`${BASE}/contacts/${encodeURIComponent(id)}/erase`, json('POST', {}))),

  // ---- CSV exports (site:booking:export | export_own) ----
  startExport: (kind: ExportKind, filter: BookingsExportFilter | ContactsExportFilter) =>
    read<{export: ExportStatus}>(siteFetch(`${BASE}/exports`, json('POST', {kind, filter}))),
  /** A small list at once; `file: null` = too long, start the job. */
  exportNow: (kind: ExportKind, filter: BookingsExportFilter | ContactsExportFilter) => read<DirectExport>(siteFetch(`${BASE}/exports/now`, json('POST', {kind, filter}))),
  latestExport: (kind: ExportKind) => read<{export: ExportStatus | null}>(siteFetch(`${BASE}/exports/latest${qs({kind})}`)),
  exportLink: (id: number) => read<{url: string; expiresAt: string}>(siteFetch(`${BASE}/exports/${id}/download`)),

  // ---- a host's meeting limits (site:appointment:manage for anyone's | manage_own for their own) ----
  hostLimits: (hostId?: number) => read<{limits: HostLimits}>(siteFetch(`${BASE}/appointments/host-limits${qs({hostId: hostId ? String(hostId) : undefined})}`)),
  saveHostLimits: (body: Omit<HostLimits, 'hostId'> & {hostId?: number}) =>
    read<{limits: HostLimits}>(siteFetch(`${BASE}/appointments/host-limits`, json('PUT', body))),

  // ---- a host's public page (site:host_profile:manage for anyone's | manage_own for their own) ----
  hostProfile: (hostId?: number) =>
    read<{profile: HostProfileAdmin}>(siteFetch(`${BASE}/hosts/manage${qs({hostId: hostId ? String(hostId) : undefined})}`)),
  saveHostProfile: (body: HostProfileBody) =>
    read<{profile: HostProfileAdmin}>(siteFetch(`${BASE}/hosts/manage`, json('PUT', body))),
  /** Everybody who hosts here or has a role that can; never the clients. */
  hostPeople: () => read<{items: GroupPerson[]}>(siteFetch(`${BASE}/hosts/manage/people`)),

  // ---- availability schedules and time off (site:schedule:manage for anyone's | manage_own for their own) ----
  combos: (hostId?: number) => read<{services: ComboChoice[]}>(siteFetch(`${BASE}/combos${qs({hostId: hostId ? String(hostId) : undefined})}`)),
  schedules: (ownerId?: number) => read<{items: ScheduleSummary[]}>(siteFetch(`${BASE}/schedules${qs({ownerId: ownerId ? String(ownerId) : undefined})}`)),
  schedule: (id: number) => read<{schedule: ScheduleDetail}>(siteFetch(`${BASE}/schedules/${id}`)),
  createSchedule: (body: SchedulePayload) => read<{schedule: ScheduleDetail}>(siteFetch(`${BASE}/schedules`, json('POST', body))),
  updateSchedule: (id: number, body: Partial<Omit<SchedulePayload, 'ownerId'>>) =>
    read<{schedule: ScheduleDetail}>(siteFetch(`${BASE}/schedules/${id}`, json('PATCH', body))),
  deleteSchedule: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/schedules/${id}`, json('DELETE'))),
  timeOff: (hostId?: number, cursor?: string) =>
    read<TimeOffPage>(siteFetch(`${BASE}/time-off${qs({hostId: hostId ? String(hostId) : undefined, cursor})}`)),
  timeOffBookings: (span: {hostId: number | null; startsAt: string; endsAt: string}) =>
    read<TimeOffBookings>(siteFetch(`${BASE}/time-off/bookings${qs({hostId: span.hostId ? String(span.hostId) : undefined, startsAt: span.startsAt, endsAt: span.endsAt})}`)),
  addTimeOff: (body: TimeOffPayload) => read<{timeOff: TimeOff}>(siteFetch(`${BASE}/time-off`, json('POST', body))),
  updateTimeOff: (id: number, body: Partial<Omit<TimeOffPayload, 'hostId'>>) =>
    read<{timeOff: TimeOff}>(siteFetch(`${BASE}/time-off/${id}`, json('PATCH', body))),
  deleteTimeOff: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/time-off/${id}`, json('DELETE'))),

  // ---- a host's calendars (the same people as time off) ----
  calendars: (hostId?: number) => read<CalendarConnection>(siteFetch(`${BASE}/calendars${qs({hostId: hostId ? String(hostId) : undefined})}`)),
  /** Connects a Google calendar, or reads one that is connected again. */
  connectCalendar: (body: {calendarId: string; hostId?: number}) => read<CalendarConnection>(siteFetch(`${BASE}/calendars`, json('PUT', body))),
  connectCalendarLink: (body: {link: string; label: string; hostId?: number}) => read<CalendarConnection>(siteFetch(`${BASE}/calendars/links`, json('POST', body))),
  readCalendar: (id: number) => read<CalendarConnection>(siteFetch(`${BASE}/calendars/${id}/read`, json('POST'))),
  updateCalendar: ({id, ...body}: {id: number} & Partial<Pick<HostCalendar, 'label' | 'blocks' | 'addsBookings' | 'cancelOnDelete' | 'skips'>>) =>
    read<CalendarConnection>(siteFetch(`${BASE}/calendars/${id}`, json('PATCH', body))),
  disconnectCalendar: (id: number) => read<CalendarConnection>(siteFetch(`${BASE}/calendars/${id}`, json('DELETE'))),

  // ---- automations (site:appointment:manage for all | manage_own for appointments they host) ----
  /** One scope's rules in order: an appointment's, or (no id) the ones for every appointment. */
  noticeChoices: () => read<NoticeChoicesAnswer>(siteFetch(`${BASE}/notice-choices`)),
  saveNoticeChoices: (body: Partial<NoticeChoices> & {news?: boolean}) => read<NoticeChoicesAnswer>(siteFetch(`${BASE}/notice-choices`, json('PUT', body))),
  noticeAddresses: () => read<{items: NoticeAddressItem[]; max: number}>(siteFetch(`${BASE}/notice-addresses`)),
  addNoticeAddress: (body: {label: string; email: string}) => read<{item: NoticeAddressItem; asked: 'sent' | 'not_sent'}>(siteFetch(`${BASE}/notice-addresses`, json('POST', body))),
  askNoticeAddress: (id: number) => read<{item: NoticeAddressItem; asked: 'sent' | 'not_sent'}>(siteFetch(`${BASE}/notice-addresses/${id}/ask`, json('POST', {}))),
  removeNoticeAddress: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/notice-addresses/${id}`, json('DELETE'))),
  automations: (appointmentId: number | null) =>
    read<{items: AutomationRule[]}>(siteFetch(`${BASE}/automations${qs({appointmentId: appointmentId ? String(appointmentId) : undefined})}`)),
  builtInEmails: () => read<BuiltInSwitches>(siteFetch(`${BASE}/automations/built-in`)),
  turnBuiltInEmails: (body: Partial<Record<BuiltInSwitch, boolean>>) => read<BuiltInSwitches>(siteFetch(`${BASE}/automations/built-in`, json('PUT', body))),
  createAutomation: (body: (AutomationPayload | ContactAutomationPayload) & {appointmentId: number | null; trigger: Trigger}) =>
    read<{rule: AutomationRule}>(siteFetch(`${BASE}/automations`, json('POST', body))),
  updateAutomation: (id: number, body: Partial<AutomationPayload> | ContactAutomationPayload) => read<{rule: AutomationRule}>(siteFetch(`${BASE}/automations/${id}`, json('PATCH', body))),
  deleteAutomation: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/automations/${id}`, json('DELETE'))),
  previewAutomation: (body: AutomationDraft) =>
    read<{preview: {subject: string; text: string | null}}>(siteFetch(`${BASE}/automations/preview`, json('POST', body))),
  /** To my own address; `test`: a copy of the site that emails nobody. */
  testAutomation: (body: AutomationDraft) =>
    read<{to: string; test: boolean}>(siteFetch(`${BASE}/automations/test`, json('POST', body))),

  // ---- single-use links (site:appointment:manage for all | manage_own for appointments they host) ----
  /** An appointment's active links, newest first. */
  oneOffLinks: (appointmentId: number) => read<{items: OneOffLink[]}>(siteFetch(`${BASE}/one-off-links${qs({appointmentId: String(appointmentId)})}`)),
  /** `path` carries the link's token: shown once, never again. */
  createOneOffLink: (body: {appointmentId: number; maxUses: number; expiresInDays: number}) =>
    read<{link: OneOffLink; path: string}>(siteFetch(`${BASE}/one-off-links`, json('POST', body))),
  revokeOneOffLink: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/one-off-links/${id}`, json('DELETE'))),

  // ---- analytics (site:booking:read / _own) ----
  analytics: (f: AnalyticsFilter) =>
    read<{report: AnalyticsReport}>(
      siteFetch(`${BASE}/analytics${qs({from: f.from, to: f.to, appointmentId: f.appointmentId ? String(f.appointmentId) : undefined, hostId: f.hostId ? String(f.hostId) : undefined})}`)
    ),
  /** When meetings take place, for the same days and filters. */
  ratings: (f: AnalyticsFilter) =>
    read<{ratings: RatingReport}>(
      siteFetch(`${BASE}/analytics/ratings${qs({from: f.from, to: f.to, appointmentId: f.appointmentId ? String(f.appointmentId) : undefined, hostId: f.hostId ? String(f.hostId) : undefined})}`)
    ),
  campaigns: (f: AnalyticsFilter) =>
    read<{campaigns: CampaignReport}>(
      siteFetch(`${BASE}/analytics/campaigns${qs({from: f.from, to: f.to, appointmentId: f.appointmentId ? String(f.appointmentId) : undefined, hostId: f.hostId ? String(f.hostId) : undefined})}`)
    ),
  popularTimes: (f: AnalyticsFilter) =>
    read<{popular: PopularTimes}>(
      siteFetch(`${BASE}/analytics/popular-times${qs({from: f.from, to: f.to, appointmentId: f.appointmentId ? String(f.appointmentId) : undefined, hostId: f.hostId ? String(f.hostId) : undefined})}`)
    ),

  // ---- API keys (site:api_key:manage) ----
  apiKeys: () => read<{items: ApiKeyItem[]; max: number}>(siteFetch(`${BASE}/api-keys`)),
  /** `secret` is shown once, never again. */
  createApiKey: (body: {name: string; reach: ApiReach; days: number | null}) => read<{key: ApiKeyItem; secret: string}>(siteFetch(`${BASE}/api-keys`, json('POST', body))),
  deleteApiKey: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/api-keys/${id}`, json('DELETE'))),

  // ---- outgoing webhooks (site:webhook:manage) ----
  webhooks: () => read<{items: WebhookSubscription[]; max: number; slack: SlackNotices}>(siteFetch(`${BASE}/webhooks`)),
  /** `secret` is shown once, never again. */
  createWebhook: (body: {url: string; events: WebhookEvent[]; notifyEmail: string | null; includeClient?: boolean}) =>
    read<{subscription: WebhookSubscription; secret: string}>(siteFetch(`${BASE}/webhooks`, json('POST', body))),
  updateWebhook: (id: number, body: Partial<{url: string; events: WebhookEvent[]; enabled: boolean; notifyEmail: string | null; includeClient: boolean}>) =>
    read<{subscription: WebhookSubscription}>(siteFetch(`${BASE}/webhooks/${id}`, json('PATCH', body))),
  /** The new secret is shown once; the old one stops working at once. */
  rotateWebhookSecret: (id: number) => read<{subscription: WebhookSubscription; secret: string}>(siteFetch(`${BASE}/webhooks/${id}/rotate`, json('POST'))),
  deleteWebhook: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/webhooks/${id}`, json('DELETE'))),
  testWebhook: (id: number) => read<{ok: boolean; status: number | null; error: string | null}>(siteFetch(`${BASE}/webhooks/${id}/test`, json('POST'))),
  slackOn: (on: boolean) => read<{slack: SlackNotices}>(siteFetch(`${BASE}/webhooks/slack`, json('PUT', {on}))),
  testSlack: () => read<{ok: boolean; status: number | null; error: string | null}>(siteFetch(`${BASE}/webhooks/slack/test`, json('POST'))),
  sendWebhookAgain: (id: number, delivery: string) => read<{ok: boolean; status: number | null; error: string | null}>(siteFetch(`${BASE}/webhooks/${id}/deliveries/${delivery}/again`, json('POST'))),
  webhookDeliveries: (id: number, before?: string) =>
    read<{items: WebhookDeliveryItem[]; next: string | null}>(siteFetch(`${BASE}/webhooks/${id}/deliveries${qs({before})}`)),

  // ---- settings (public read, site:booking:settings to change) ----
  settings: () => read<{settings: BookingSettings}>(siteFetch(`${BASE}/booking-settings`)),
  emailProblem: () => read<{problem: {code: string; message: string; since: string | null} | null}>(siteFetch(`${BASE}/booking-settings/email`)),
  videoRoom: () => read<{room: VideoRoom | null}>(siteFetch(`${BASE}/booking-settings/video`)),
  meetingsReady: () => read<{available: boolean | null}>(siteFetch(`${BASE}/booking-settings/meetings`)),
  extras: () => read<{on: Extra[]}>(siteFetch(`${BASE}/booking-settings/extras`)),
  setExtra: (name: Extra, on: boolean) => read<{on: Extra[]}>(siteFetch(`${BASE}/booking-settings/extras`, json('PUT', {name, on}))),
  ownerSettings: () => read<OwnerSettings>(siteFetch(`${BASE}/booking-settings/owner`)),
  saveSettings: (settings: Partial<BookingSettings & OwnerSettings>) =>
    read<{settings: BookingSettings}>(siteFetch(`${BASE}/booking-settings`, json('PUT', settings))),
  textsToWrite: (language: Lang) => read<TextsToWrite>(siteFetch(`${BASE}/own-texts/${language}`)),
  /** A question's, saved by itself; a service's own and an email's go with their `updateAppointment` and `updateAutomation`. */
  saveQuestionTexts: (id: number, texts: OwnTexts) => read<{ok: true}>(siteFetch(`${BASE}/own-texts/questions/${id}`, json('PUT', {texts}))),
  /** Our texts in a language, with the owner's corrections. `text` null: ours again. */
  translations: (language: Lang) => read<Translations>(siteFetch(`${BASE}/booking-settings/translations/${language}`)),
  correctText: (body: {language: Lang; key: string; text: Entry | null}) => read<{ok: true}>(siteFetch(`${BASE}/booking-settings/translations`, json('PUT', body))),

  // ---- the payments catalogue's one-time prices, for "Payment plans" ----
  // `GET /site-api/appointments/prices` → {prices, ready, mode} (staff only, one-time prices).
  /** `ready`: these prices can be paid now. */
  prices: () => read<{prices: PriceOption[]; ready: boolean; mode: 'test' | 'live' | null}>(siteFetch(`${BASE}/appointments/prices`)),
  /** The memberships a service can be for. Never fails because the catalogue can't be read: it says so. */
  myMemberships: () => read<{memberships: MembershipCard[]}>(siteFetch(`${BASE}/member-booking/memberships`)),
  cancelMembership: (id: string) => read<{ok: true; accessEndsAt: string | null}>(siteFetch(`${BASE}/memberships/${encodeURIComponent(id)}/cancel`, json('POST', {atPeriodEnd: true}))),
  memberPlans: () => read<MemberPlanChoices>(siteFetch(`${BASE}/member-booking/plans`)),

  // ---- how paid bookings are paid (site:payments:view to read, site:payments:manage to change) ----
  payments: () => read<PaymentsSettings>(siteFetch(`${BASE}/payments`)),
  pickProvider: (provider: PaymentChoice) => read<{provider: PaymentChoice}>(siteFetch(`${BASE}/payments`, json('PUT', {provider}))),
  createProviderPrice: (body: NewProviderPrice) => read<{price: ProviderPriceItem}>(siteFetch(`${BASE}/payments/prices`, json('POST', body))),
  payLinks: (show: string, before?: string) => read<{items: PayLinkRow[]; nextBefore: number | null}>(siteFetch(`${BASE}/pay-links?${new URLSearchParams({...(show ? {show} : {}), ...(before ? {before} : {})})}`)),
  salePrices: () => read<{prices: PriceOption[]}>(siteFetch(`${BASE}/pay-links/prices`)),
  payLink: (id: number) => read<{link: PayLinkRow; payments: SaleItem[]}>(siteFetch(`${BASE}/pay-links/${id}`)),
  createPayLink: (body: {title: string; priceKey: string; email: string | null; contactId: string | null; reusable: boolean; validUntil: string | null}, key: string) => {
    const init = json('POST', body);
    return read<{link: PayLinkRow}>(siteFetch(`${BASE}/pay-links`, {...init, headers: {...init.headers, 'idempotency-key': key}}));
  },
  stopPayLink: (id: number, stopped: boolean) => read<{link: PayLinkRow}>(siteFetch(`${BASE}/pay-links/${id}/stop`, json('POST', {stopped}))),
  sendPayLink: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/pay-links/${id}/send`, json('POST'))),
  /** One payment of a link or a package went back. */
  saleRefunded: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/pay-links/sales/${id}/refunded`, json('POST'))),
  packages: () => read<{items: PackageAdmin[]}>(siteFetch(`${BASE}/packages/admin`)),
  packageServices: () => read<{items: {id: number; title: string}[]}>(siteFetch(`${BASE}/packages/admin/services`)),
  savePackage: (id: number | null, body: PackageInput) => read<{package: PackageAdmin}>(siteFetch(`${BASE}/packages/admin${id ? `/${id}` : ''}`, json('POST', body))),
  packageBuyers: (id: number, before?: string) => read<{items: BoughtPackage[]; nextBefore: number | null}>(siteFetch(`${BASE}/packages/admin/${id}/bought${before ? `?before=${before}` : ''}`)),
  boughtPackage: (id: number) => read<BoughtDetail>(siteFetch(`${BASE}/packages/admin/bought/${id}`)),
  correctPackage: (id: number, body: {visits: number; reason: string; expiresAt: string | null}) => read<BoughtDetail>(siteFetch(`${BASE}/packages/admin/bought/${id}/correct`, json('POST', body))),
  textReminders: () => read<TextReminders>(siteFetch(`${BASE}/text-reminders`)),
  textRemindersOn: (on: boolean) => read<TextReminders>(siteFetch(`${BASE}/text-reminders`, json('PUT', {on}))),
  coupons: () => read<{items: CouponItem[]; services: CouponService[]}>(siteFetch(`${BASE}/coupons`)),
  createCoupon: (body: CouponInput) => read<{coupon: CouponItem}>(siteFetch(`${BASE}/coupons`, json('POST', body))),
  stopCoupon: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/coupons/${id}`, json('DELETE'))),
  /** The viewer's own. */
  myPackages: () => read<{items: MyPackage[]}>(siteFetch(`${BASE}/packages/mine`)),
  archiveProviderPrice: (id: number) => read<{price: ProviderPriceItem}>(siteFetch(`${BASE}/payments/prices/${id}/archive`, json('POST'))),
};
