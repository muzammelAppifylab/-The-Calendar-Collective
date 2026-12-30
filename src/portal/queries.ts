import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import {CONNECT_LIMITS} from '../lib/instant';
import {connectRealtime} from '../platform/realtime-client';
import type {ActivityKind, ActivityPeriod, ActivityRow} from '../lib/activity';
import type {BookingNeed} from '../lib/booking';
import type {ContactFilter} from '../lib/contacts';
import type {ExportKind} from '../lib/exports';
import type {Lang} from '../lib/i18n/languages';
import {STATS_TIMEZONE} from '../lib/analytics';
import type {AdminUser, PermissionRow, RoleRow} from '../lib/types';
import {refreshSession, siteFetch} from '../platform/browser';
import {api, read} from './api';
import {type AnalyticsFilter, type AppointmentFilter, bookingApi, type BookingFilter} from './booking-api';
import type {Me} from './shared';

/**
 * Every portal read, ONCE: the screen (`useQuery(x)`) and its route's loader
 * (`queryClient.ensureQueryData(x)`, src/portal/routes.tsx) use the same
 * options, so a hover on a link fetches what the screen will show and the
 * screen renders from the cache. Kept apart from the screens so the routes can
 * import them without pulling the (lazy) screen code into the first bundle.
 *
 * A save invalidates by key prefix (`['users']`, `['bookings']`, `['roles']`).
 */

/** Who is signed in, and what the portal may SHOW them. Shared by every screen. */
export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async () => {
    const me = await read<Me>(api.me.$get());
    // The access token ran out but the refresh token is still there: refresh ONCE.
    if (me.viewer.state === 'returning' && (await refreshSession())) return read<Me>(api.me.$get());
    return me;
  },
  staleTime: 60_000,
});

/** The brand, for the sidebar. Public and cached on the server. */
export const siteQuery = queryOptions({
  queryKey: ['site'],
  queryFn: () => read<{site: {name: string; logo: string | null} | null}>(api.site.$get()),
  staleTime: 5 * 60_000,
});

export const healthQuery = queryOptions({
  queryKey: ['health'],
  queryFn: () => read<{database: boolean; auth: boolean; siteKey: boolean}>(api.health.$get()),
});

export type UsersPage = {users: AdminUser[]; nextBefore: number | null};
export type AuditPage = {events: ActivityRow[]; nextBefore: string | null};

/** The overview's tiles: the FIRST page of each list, under the lists' own key prefixes. */
export const firstUsersQuery = queryOptions({
  queryKey: ['users', 'first'],
  queryFn: () => read<UsersPage>(api.admin.users.$get({query: {before: '', email: '', status: ''}})),
});
export const firstAuditQuery = queryOptions({
  queryKey: ['audit', 'first'],
  queryFn: () => read<AuditPage>(api.activity.$get({query: {before: '', ...NO_ACTIVITY_FILTER}})),
});

/** `/dashboard/users`: every account, newest first, filtered by exact email and status. */
export const usersQuery = (filter: {email: string; status: string}) =>
  infiniteQueryOptions({
    queryKey: ['users', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) =>
      read<UsersPage>(api.admin.users.$get({query: {before: pageParam ?? '', email: filter.email, status: filter.status}})),
    getNextPageParam: last => (last.nextBefore ? String(last.nextBefore) : undefined),
  });

/** The Activity screen's filters (src/lib/activity.ts); '' = not filtered. */
export type ActivityFilter = {kind: '' | ActivityKind; period: '' | ActivityPeriod; who: string};
export const NO_ACTIVITY_FILTER: ActivityFilter = {kind: '', period: '', who: ''};

/** `/dashboard/activity`: the audit log, newest first, narrowed by kind, date window and who. */
export const activityQuery = (filter: ActivityFilter) =>
  infiniteQueryOptions({
    queryKey: ['audit', 'filtered', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => read<AuditPage>(api.activity.$get({query: {before: pageParam ?? '', ...filter}})),
    getNextPageParam: last => last.nextBefore ?? undefined,
  });

export const rolesQuery = queryOptions({
  queryKey: ['roles'],
  queryFn: () => read<{roles: RoleRow[]}>(api.admin.roles.$get()),
});

/** The permission catalogue: changes only with a migration. */
export const permissionsQuery = queryOptions({
  queryKey: ['permissions'],
  queryFn: () => read<{permissions: PermissionRow[]}>(api.admin.permissions.$get()),
  staleTime: 5 * 60_000,
});

/** Two-step sign-in, for the account screen. */
export type TwoFactorStatus = {enabled: boolean; recoveryCodesLeft: number; hasPassword: boolean};
export const twoFactorQuery = queryOptions({
  queryKey: ['account', 'two-factor'],
  queryFn: () => read<TwoFactorStatus>(api.auth['two-factor'].$get()),
});

/** The devices signed in to this account (this one marked `current`). */
export type DeviceSession = {id: string; device: string; lastActiveAt: string; current: boolean};
export const sessionsQuery = queryOptions({
  queryKey: ['account', 'sessions'],
  queryFn: () => read<{sessions: DeviceSession[]}>(api.auth.sessions.$get()),
});

// ---- The booking platform (src/portal/booking-api.ts) ----
// Keys: ['appointments', …], ['bookings', …], ['booking-settings'], ['prices'].

/** `/dashboard/appointments`: newest first, filtered by status, type, host, length, place and title. */
export const appointmentsQuery = (filter: AppointmentFilter) =>
  infiniteQueryOptions({
    queryKey: ['appointments', 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.appointments(filter, pageParam),
    getNextPageParam: last => (last.nextBefore ? String(last.nextBefore) : undefined),
  });

/** Who has a service in that list, for its Host filter. Read again after any change to a service. */
export const serviceHostsQuery = queryOptions({queryKey: ['appointments', 'hosts'], queryFn: () => bookingApi.serviceHosts(), staleTime: 60_000});

export const NO_APPOINTMENT_FILTER: AppointmentFilter = {status: '', type: '', hostId: '', length: '', place: '', search: ''};

/** One appointment with everything the edit drawer needs. */
export const appointmentQuery = (id: number) =>
  queryOptions({
    queryKey: ['appointments', 'one', id],
    queryFn: () => bookingApi.appointment(id),
  });

/** `/dashboard/my-bookings`: the signed-in person's own bookings, newest first, keyset paged. */
export const myBookingsQuery = (when: 'upcoming' | 'past') =>
  infiniteQueryOptions({
    queryKey: ['my-bookings', when],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.myBookings(when, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
  });

/** The same screen's calendar: my own bookings on the days it shows. */
export const myCalendarQuery = (range: {from: string; to: string; tz: string}) =>
  queryOptions({
    queryKey: ['my-bookings', 'calendar', range],
    queryFn: () => bookingApi.myCalendar(range),
  });

/** The bookings made in one go with this one. Under `bookings`: a change to any booking reads it again. */
export const bookingVisitsQuery = (id: number) => queryOptions({queryKey: ['bookings', 'visits', id], queryFn: () => bookingApi.bookingVisits(id)});

/** `/dashboard/bookings`: the agenda, keyset paged, filters in the key. */
export const bookingsQuery = (filter: BookingFilter) =>
  infiniteQueryOptions({
    queryKey: ['bookings', 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.bookings(filter, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
  });

/** The bookings calendar: one visible range (a month grid, a week or a day), in the admin's zone. */
export const bookingCalendarQuery = (range: {from: string; to: string; tz: string}) =>
  queryOptions({
    queryKey: ['bookings', 'calendar', range],
    queryFn: () => bookingApi.calendar(range),
  });

export const browserTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export const defaultBookingFilter = (): BookingFilter => ({
  when: 'upcoming',
  from: '',
  to: '',
  search: '',
  status: '',
  tz: browserTimeZone(),
  hostId: '',
  needs: '',
  time: '',
});

/**
 * The Bookings screen's view: a status tab, a date window and search. It maps onto the
 * API's filter (`when`, `status`, …) in ONE place, so the route's loader warms the same key.
 * "Any time" means the tab's own window: upcoming for Upcoming and Pending payment, before now
 * for Past, everything for Cancelled.
 */
export type BookingTab = 'upcoming' | 'pending' | 'past' | 'cancelled';
export type BookingDate = 'any' | 'today' | 'week' | 'month' | 'range';
export interface BookingView {
  tab: BookingTab;
  date: BookingDate;
  from: string;
  to: string;
  search: string;
  /** One host's bookings only (their id), '' = everyone's. */
  hostId: string;
  /** Only what waits for staff: the tab doesn't apply then. */
  needs: '' | BookingNeed;
}
export const BOOKING_TABS: {value: BookingTab; label: string}[] = [
  {value: 'upcoming', label: 'Upcoming'},
  {value: 'pending', label: 'Pending payment'},
  {value: 'past', label: 'Past'},
  {value: 'cancelled', label: 'Cancelled'},
];
const TAB_FILTER: Record<BookingTab, Pick<BookingFilter, 'when' | 'status' | 'time'>> = {
  upcoming: {when: 'upcoming', status: 'CONFIRMED', time: 'upcoming'},
  pending: {when: 'upcoming', status: 'PENDING_PAYMENT', time: 'upcoming'},
  past: {when: 'past', status: '', time: 'past'},
  cancelled: {when: 'all', status: 'CANCELLED', time: ''},
};
export const defaultBookingView = (tab: BookingTab = 'upcoming', needs: BookingView['needs'] = ''): BookingView => ({tab, date: 'any', from: '', to: '', search: '', hostId: '', needs});
export const bookingFilterOf = (view: BookingView): BookingFilter => {
  // A refund may be owed on a booking long past; a missing host only matters for one still to come.
  const base = view.needs ? ({when: 'all', status: '', time: ''} as const) : TAB_FILTER[view.tab];
  return {
    ...defaultBookingFilter(),
    status: base.status,
    when: view.date === 'any' ? base.when : view.date,
    // "This week" on the Past tab: what is over of it, not what is still to come.
    time: view.date === 'any' ? '' : base.time,
    from: view.date === 'range' ? view.from : '',
    to: view.date === 'range' ? view.to : '',
    search: view.search,
    hostId: view.hostId,
    needs: view.needs,
  };
};

/** The overview's tiles: the first page of today's and upcoming bookings (never a count). */
export const firstTodayBookingsQuery = () =>
  queryOptions({
    queryKey: ['bookings', 'first', 'today', browserTimeZone()],
    queryFn: () => bookingApi.bookings({...defaultBookingFilter(), when: 'today'}),
  });
export const firstUpcomingBookingsQuery = () =>
  queryOptions({
    queryKey: ['bookings', 'first', 'upcoming', browserTimeZone()],
    queryFn: () => bookingApi.bookings(defaultBookingFilter()),
  });

/** One booking's details (answers, the guest's email for holders of `site:user:read`). */
export const bookingQuery = (id: number) =>
  queryOptions({
    queryKey: ['bookings', 'one', id],
    queryFn: () => bookingApi.booking(id),
  });

/** The services staff may book for a client. */
export const staffServicesQuery = queryOptions({
  queryKey: ['bookings', 'services'],
  queryFn: () => bookingApi.staffServices(),
});
/** One of them (they may have more than the form lists). */
export const staffServiceQuery = (id: number) => queryOptions({queryKey: ['bookings', 'services', id], queryFn: () => bookingApi.staffServices(id)});

/** Free times: by staff's rules, for a new booking or for moving one; or (`mine`) the ones my own booking can move to. Always read again: others book meanwhile. */
export const staffSlotsQuery = (
  source: {kind: 'service'; id: number; hostId: number | null; hostIds?: number[]; duration: number; /** The entry of a waiting list it is for. */ waiting?: number} | {kind: 'booking'; id: number; hostId: number | null} | {kind: 'mine'; id: number},
  days: {from: string; to: string; tz: string}
) =>
  queryOptions({
    queryKey: ['bookings', 'slots', source, days],
    queryFn: () =>
      source.kind === 'service'
        ? bookingApi.serviceSlots(source.id, days, source.duration, source.hostId, source.hostIds, source.waiting)
        : source.kind === 'booking'
          ? bookingApi.bookingSlots(source.id, days, source.hostId)
          : bookingApi.mySlots(source.id, days),
    staleTime: 0,
  });

/** The free times clients see (`token`: through a single-use link). */
export const publicSlotsQuery = (slug: string, days: {from: string; to: string; tz: string}, duration: number, token: string | null) =>
  queryOptions({
    queryKey: ['bookings', 'slots', 'public', slug, duration, days],
    queryFn: () => bookingApi.publicSlots(slug, days, duration, token),
    staleTime: 0,
  });

/** Who may not book online (staff who manage every booking). */
export const blockedClientsQuery = queryOptions({
  queryKey: ['blocked-clients'],
  queryFn: () => bookingApi.blockedClients(),
});

/** Who a booking may be handed to. */
export const handoverHostsQuery = (id: number) =>
  queryOptions({
    queryKey: ['bookings', 'hosts', id],
    queryFn: () => bookingApi.handoverHosts(id),
  });

export const bookingSettingsQuery = queryOptions({
  queryKey: ['booking-settings'],
  queryFn: () => bookingApi.settings(),
});

/** The owner's own texts nobody wrote in this language yet. */
export const textsToWriteQuery = (language: Lang) => queryOptions({queryKey: ['own-texts', language], queryFn: () => bookingApi.textsToWrite(language), staleTime: 0});

/** What "Correct a text" looks through: read when somebody looks for one. */
export const translationsQuery = (language: Lang) =>
  queryOptions({
    queryKey: ['booking-settings', 'translations', language],
    queryFn: () => bookingApi.translations(language),
  });

/** Where the site owner's own booking emails go: only for who may change the settings. */
/** The bigger tools that are on (Booking settings › More tools). */
export const extrasQuery = queryOptions({queryKey: ['booking-settings', 'extras'], queryFn: () => bookingApi.extras(), staleTime: 60_000});

export const ownerSettingsQuery = queryOptions({
  queryKey: ['booking-settings', 'owner'],
  queryFn: () => bookingApi.ownerSettings(),
});

/** Whether platform meetings work here (`null`: the platform didn't say). Asked only when a service needs them. */
export const meetingsReadyQuery = queryOptions({
  queryKey: ['booking-settings', 'meetings'],
  queryFn: () => bookingApi.meetingsReady(),
  staleTime: 60_000,
});

/** Whether a recording could be saved now (`null`: nobody can tell). Asked only when a service records its meetings. */
export const videoRoomQuery = queryOptions({
  queryKey: ['booking-settings', 'video'],
  queryFn: () => bookingApi.videoRoom(),
  staleTime: 60_000,
});

/** How many of the viewer's services are paused now, for the overview. */
export const pausedServicesQuery = queryOptions({
  queryKey: ['appointments', 'paused'],
  queryFn: () => bookingApi.pausedServices(),
});

/** What waits for staff: refunds owed, bookings whose host has left, requests, recordings, people on waiting lists. */
export const attentionQuery = queryOptions({
  queryKey: ['bookings', 'attention'],
  queryFn: () => bookingApi.attention(),
});

/** What somebody still has here, asked before their account is suspended. */
export const leavingQuery = (userId: number) =>
  queryOptions({
    queryKey: ['bookings', 'leaving', userId],
    queryFn: () => bookingApi.leaving(userId),
    staleTime: 0,
  });

/** The bookings already in a time somebody is about to take off. */
export const timeOffBookingsQuery = (span: {hostId: number | null; startsAt: string; endsAt: string}) =>
  queryOptions({
    queryKey: ['bookings', 'time-off', span],
    queryFn: () => bookingApi.timeOffBookings(span),
    staleTime: 0,
  });

/** Why booking emails can't go out (null: they can), for the overview's notice. Admins only. */
export const emailProblemQuery = queryOptions({
  queryKey: ['booking-settings', 'email'],
  queryFn: () => bookingApi.emailProblem(),
  staleTime: 60_000,
});

/** One-time prices an appointment can charge. Changes rarely. */
export const pricesQuery = queryOptions({
  queryKey: ['prices'],
  queryFn: () => bookingApi.prices(),
  staleTime: 5 * 60_000,
  retry: false,
});

/** The signed-in person's own memberships, with the visits left (`my-membership.tsx`). */
export const myMembershipsQuery = queryOptions({queryKey: ['my-memberships'], queryFn: () => bookingApi.myMemberships()});

/** The memberships a service can be for (`members-field.tsx`). */
export const memberPlansQuery = queryOptions({
  queryKey: ['member-plans'],
  queryFn: () => bookingApi.memberPlans(),
  staleTime: 60_000,
  retry: false,
});

/** A host's meeting limits (`null` = the viewer's own). Read when the drawer opens; never stale-cached. */
export const hostLimitsQuery = (hostId: number | null) =>
  queryOptions({
    queryKey: ['host-limits', hostId ?? 'me'],
    queryFn: () => bookingApi.hostLimits(hostId ?? undefined),
  });

/** A host's public page profile (`null` = the viewer's own). */
export const hostProfileQuery = (hostId: number | null) =>
  queryOptions({
    queryKey: ['host-profile', hostId ?? 'me'],
    queryFn: () => bookingApi.hostProfile(hostId ?? undefined),
  });

/** Who hosts here or could, for the host pickers: all of them, and no clients. */
export const hostsQuery = queryOptions({
  queryKey: ['users', 'hosts'],
  queryFn: async () => ({users: (await bookingApi.hostPeople()).items}),
  staleTime: 60_000,
});

/** A host's services that can be combined with one another (`null` = the viewer's own). */
export const combosQuery = (hostId: number | null) =>
  queryOptions({
    queryKey: ['appointments', 'combos', hostId ?? 'me'],
    queryFn: () => bookingApi.combos(hostId ?? undefined),
  });

/** A host's availability schedules (`null` = the viewer's own), the default first. Small: one page. */
export const schedulesQuery = (ownerId: number | null) =>
  queryOptions({
    queryKey: ['schedules', ownerId ?? 'me'],
    queryFn: () => bookingApi.schedules(ownerId ?? undefined),
  });

/** Which emails I get about my bookings. */
export const noticeChoicesQuery = queryOptions({queryKey: ['notice-choices'], queryFn: () => bookingApi.noticeChoices()});

/** The fixed addresses automations may go to (at most 10). */
export const noticeAddressesQuery = queryOptions({queryKey: ['notice-addresses'], queryFn: () => bookingApi.noticeAddresses()});

/** One scope's automations (an appointment's, or null: every appointment's), in order. */
export const automationsQuery = (appointmentId: number | null) =>
  queryOptions({
    queryKey: ['automations', appointmentId ?? 'all'],
    queryFn: () => bookingApi.automations(appointmentId),
  });

/** For how many services the built-in emails with a switch are on. */
export const builtInEmailsQuery = queryOptions({queryKey: ['automations', 'built-in'], queryFn: () => bookingApi.builtInEmails()});

/** An appointment's active single-use links (bounded by the cap: one page). Never cached past the drawer. */
export const oneOffLinksQuery = (appointmentId: number) =>
  queryOptions({
    queryKey: ['one-off-links', appointmentId],
    queryFn: () => bookingApi.oneOffLinks(appointmentId),
  });

/** Meeting polls, one of them, and the free times of whoever hosts a new one. */
export const pollsQuery = infiniteQueryOptions({
  queryKey: ['polls', 'list'],
  initialPageParam: undefined as string | undefined,
  queryFn: ({pageParam}) => bookingApi.polls(pageParam),
  getNextPageParam: last => (last.nextBefore ? String(last.nextBefore) : undefined),
});
export const pollQuery = (id: number) => queryOptions({queryKey: ['polls', 'one', id], queryFn: () => bookingApi.poll(id)});
export const pollFreeQuery = (days: {from: string; to: string; tz: string}, durationMin: number, hostId: number | null) =>
  queryOptions({queryKey: ['polls', 'free', days, durationMin, hostId], queryFn: () => bookingApi.pollFree(days, durationMin, hostId), staleTime: 0});

/** The rooms I have open now, without a booking. */
export const roomsQuery = queryOptions({queryKey: ['rooms'], queryFn: () => bookingApi.rooms(), staleTime: 0});

/** Whether this site has live updates (the owner's Realtime pack). Asked once, before connecting: without it nothing would answer. */
export const liveUpdatesQuery = queryOptions({
  queryKey: ['live-updates'],
  queryFn: () => siteFetch('/site-api/realtime/token', {method: 'POST'}).then(res => res.ok, () => false),
  staleTime: Infinity,
  retry: false,
});

/** Whether this person is available now, and who asks. Asked again and again only while they are (it also says they are there). */
export const connectQuery = queryOptions({
  queryKey: ['connect'],
  queryFn: () => bookingApi.connect(),
  staleTime: 60_000,
  // The slow question also says they are still there; an event (connect-now.tsx) brings the news at once.
  refetchInterval: q => (q.state.data?.until ? (connectRealtime().status() === 'open' ? CONNECT_LIMITS.liveSec : CONNECT_LIMITS.askSec) * 1000 : false),
  refetchIntervalInBackground: true,
});
/** The services somebody waits for, with how many: the counts on the Appointments screen, and the list on Bookings. */
export const waitingServicesQuery = queryOptions({queryKey: ['waiting', 'services'], queryFn: () => bookingApi.waitingServices()});
export const waitingQuery = (appointmentId: number) => queryOptions({queryKey: ['waiting', appointmentId], queryFn: () => bookingApi.waiting(appointmentId), staleTime: 0});

/** The Analytics screen's URL: `?from=&to=` (days in `STATS_TIMEZONE`), `?appointment=`, `?host=`. */
export type AnalyticsSearch = {from?: string; to?: string; appointment?: number; host?: number};

/** Today in the analytics zone (`YYYY-MM-DD`): the server's days, not the browser's. */
export const statsToday = () => new Intl.DateTimeFormat('en-CA', {timeZone: STATS_TIMEZONE}).format(new Date());

/** A real `YYYY-MM-DD` date. */
export function isStatsDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === value;
}

/** The range a search asks for: its own dates when both are real, else the last 30 days to today. */
export function rangeOf(search: AnalyticsSearch): {from: string; to: string} {
  if (isStatsDate(search.from) && isStatsDate(search.to)) return {from: search.from, to: search.to};
  const to = statsToday();
  return {from: new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10), to};
}

/** The filter the route's loader and the screen read (one query key). */
export const analyticsFilterOf = (search: AnalyticsSearch): AnalyticsFilter => ({
  ...rangeOf(search),
  appointmentId: search.appointment ?? null,
  hostId: search.host ?? null,
});

/** Analytics for a range (and an appointment or a host): ONE read, the totals, the days and both breakdowns. */
export const analyticsQuery = (f: AnalyticsFilter) =>
  queryOptions({
    queryKey: ['analytics', f.from, f.to, f.appointmentId ?? 0, f.hostId ?? 0],
    queryFn: () => bookingApi.analytics(f).then(r => r.report),
  });

/** When meetings take place, for the same range and filters. */
export const popularTimesQuery = (f: AnalyticsFilter) =>
  queryOptions({
    queryKey: ['analytics', 'popular-times', f.from, f.to, f.appointmentId ?? 0, f.hostId ?? 0],
    queryFn: () => bookingApi.popularTimes(f).then(r => r.popular),
  });

/** Bookings by the campaign tags of the link they came through, for the same range and filters. */
export const campaignsQuery = (f: AnalyticsFilter) =>
  queryOptions({
    queryKey: ['analytics', 'campaigns', f.from, f.to, f.appointmentId ?? 0, f.hostId ?? 0],
    queryFn: () => bookingApi.campaigns(f).then(r => r.campaigns),
  });

/** What clients gave the visits of the same range and filters. */
export const ratingsQuery = (f: AnalyticsFilter) =>
  queryOptions({
    queryKey: ['analytics', 'ratings', f.from, f.to, f.appointmentId ?? 0, f.hostId ?? 0],
    queryFn: () => bookingApi.ratings(f).then(r => r.ratings),
  });

/** `/dashboard/contacts`: the people who booked or were added, keyset paged, the filter in the key. */
export const contactsQuery = (filter: ContactFilter) =>
  infiniteQueryOptions({
    queryKey: ['contacts', 'list', filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.contacts(filter, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
  });

/** One contact and their bookings, newest first, a page at a time. */
export const contactQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: ['contacts', 'one', id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.contact(id, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
  });

/** The viewer's newest CSV export of a list; asked again every 2 s while it is being made. */
export const latestExportQuery = (kind: ExportKind) =>
  queryOptions({
    queryKey: ['exports', kind],
    queryFn: () => bookingApi.latestExport(kind).then(r => r.export),
    refetchInterval: q => (q.state.data?.status === 'running' ? 2000 : false),
  });

/** How paid bookings are paid: the pick, each provider's key status, the picked provider's prices. */
/** Payment links, newest first (the Payments screen). */
export const payLinksQuery = (show: string) =>
  infiniteQueryOptions({
    queryKey: ['pay-links', 'list', show],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.payLinks(show, pageParam),
    getNextPageParam: last => (last.nextBefore ? String(last.nextBefore) : undefined),
  });
export const salePricesQuery = queryOptions({queryKey: ['prices', 'sales'], queryFn: () => bookingApi.salePrices(), staleTime: 5 * 60_000, retry: false});
/** The switch of the text reminders, its keys and its last problem (the card under the booking emails). */
export const textRemindersQuery = queryOptions({queryKey: ['text-reminders'], queryFn: () => bookingApi.textReminders()});
/** Coupons that weren't stopped, and the services one can be for (the Payments screen). */
export const couponsQuery = queryOptions({queryKey: ['coupons'], queryFn: () => bookingApi.coupons()});
/** Packages of prepaid visits (the Payments screen), what one can cover, who bought it, and one that was bought. */
export const packagesQuery = queryOptions({queryKey: ['packages', 'list'], queryFn: () => bookingApi.packages()});
export const packageServicesQuery = queryOptions({queryKey: ['packages', 'services'], queryFn: () => bookingApi.packageServices()});
export const packageBuyersQuery = (id: number) =>
  infiniteQueryOptions({
    queryKey: ['packages', 'buyers', id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.packageBuyers(id, pageParam),
    getNextPageParam: last => (last.nextBefore ? String(last.nextBefore) : undefined),
  });
export const boughtPackageQuery = (id: number) => queryOptions({queryKey: ['packages', 'bought', id], queryFn: () => bookingApi.boughtPackage(id)});
export const myPackagesQuery = queryOptions({queryKey: ['my-packages'], queryFn: () => bookingApi.myPackages()});
export const payLinkQuery = (id: number) => queryOptions({queryKey: ['pay-links', 'one', id], queryFn: () => bookingApi.payLink(id)});

export const paymentsQuery = queryOptions({
  queryKey: ['payments'],
  queryFn: () => bookingApi.payments(),
});

/** Every API key (at most 20: one page). */
export const apiKeysQuery = queryOptions({
  queryKey: ['api-keys'],
  queryFn: () => bookingApi.apiKeys(),
});

/** Every outgoing webhook (at most 20: one page). */
export const webhooksQuery = queryOptions({
  queryKey: ['webhooks'],
  queryFn: () => bookingApi.webhooks(),
});

/** A webhook's recent deliveries, newest first, a page at a time. */
export const webhookDeliveriesQuery = (id: number) =>
  infiniteQueryOptions({
    queryKey: ['webhooks', id, 'deliveries'],
    queryFn: ({pageParam}) => bookingApi.webhookDeliveries(id, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.next,
  });

/** One schedule with its hours (the edit drawer). */
export const scheduleQuery = (id: number) =>
  queryOptions({
    queryKey: ['schedules', 'one', id],
    queryFn: () => bookingApi.schedule(id),
  });

/** A host's calendars (`null` = the viewer's own). */
export const hostCalendarsQuery = (hostId: number | null) =>
  queryOptions({queryKey: ['calendars', hostId ?? 'me'], queryFn: () => bookingApi.calendars(hostId ?? undefined)});

/** A host's time off still to come (`null` = the viewer's own), by start, keyset paged. */
export const timeOffQuery = (hostId: number | null) =>
  infiniteQueryOptions({
    queryKey: ['time-off', hostId ?? 'me'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => bookingApi.timeOff(hostId ?? undefined, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
