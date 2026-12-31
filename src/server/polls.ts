import {Prisma} from '../generated/prisma/client';
import {BOOKING_LIMITS as L} from '../lib/booking';
import {POLL_LIMITS as P, type PollDetail, type PollMine, type PollPage, pollState, type PollSummary, type PollTimeView} from '../lib/polls';
import {DontRetry} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {guestLinks} from './booking-guests';
import {formatWhen, PLATFORM_MEETING, sendNotice, whenTag} from './booking-notices';
import {maskEmail} from './booking-queries';
import {bookingLanguage} from './client-language';
import {bookableHosts} from './host-people';
import {appointmentLocationSelect, bookingLocationOf, locationsOf, locationsSelect, legacySelect} from './locations';
import {hostNameFor} from './owner-address';
import {limitSelect, limitsOf, type LiveAppointment, tripOf, tripSelect} from './routes/appointments';
import {loadBookingSettings} from './routes/booking-settings';
import {signedRef} from './signed-ref';
import {NO_LIMITS} from './slots';

/**
 * Meeting polls (routes/polls.ts): people tick the times that suit them, staff choose one.
 *
 * A poll has a one-off service of its own (`appointments.one_off`, no link made, so it books nothing by itself): the time
 * chosen is a booking of it, with everything a booking has (the hosts' calendars, the meeting, reminders to the hosts).
 * One person who can come is that booking's client. Several: the booking names them together and holds each as a guest, so
 * nobody reads somebody else's address, and nobody can cancel for the rest.
 *
 * Two links, both signed with the site's secret and stored nowhere: the poll's (`/poll/<id>.<token>/`, for everybody) and
 * each person's own (after its `#`, which a browser never sends to a server or another site), which shows and changes
 * their answer and, once it is booked, gives them the calendar file and the joining link. A booking holds 10 guests: whoever comes
 * beyond them (`poll_votes.extra`) joins the online meeting from their own page instead (`roomFor`).
 */
export const pollMessage = (id: number) => `poll:${id}`;
export const voteMessage = (id: number) => `poll-vote:${id}`;

export async function pollPath(id: number): Promise<string | null> {
  const ref = await signedRef(id, pollMessage(id));
  return ref && `/poll/${ref}/`;
}

/* ------------------------------- reading ------------------------------- */

export const pollSelect = {
  id: true,
  appointmentId: true,
  durationMin: true,
  closesAt: true,
  closedAt: true,
  showNames: true,
  keepFree: true,
  oneEach: true,
  maxAnswers: true,
  autoBook: true,
  autoToldAt: true,
  endedToldAt: true,
  bookingId: true,
  createdById: true,
  createdAt: true,
  appointment: {select: {slug: true, title: true, hostId: true, timezone: true, ...legacySelect, locations: locationsSelect}},
  times: {select: {id: true, startsAt: true}, orderBy: {startsAt: 'asc'}, take: P.times},
  votes: {select: {id: true, name: true, email: true, locale: true, extra: true, times: {select: {timeId: true}, take: P.times}}, orderBy: {id: 'asc'}, take: P.voters},
} as const satisfies Prisma.MeetingPollSelect;

export type PollRow = Prisma.MeetingPollGetPayload<{select: typeof pollSelect}>;
type Booked = {id: number; status: string; startsAt: Date};

/** The meetings these polls became, by booking id. */
export async function bookedOf(db: Pick<PrismaClient, 'booking'>, polls: readonly {bookingId: number | null}[]): Promise<Map<number, Booked>> {
  const ids = polls.flatMap(p => (p.bookingId === null ? [] : [p.bookingId]));
  if (!ids.length) return new Map();
  const rows = await db.booking.findMany({where: {id: {in: ids}}, select: {id: true, status: true, startsAt: true}, take: ids.length});
  return new Map(rows.map(b => [b.id, b]));
}

/** `booking`: null while none was made; a booking that is gone counts as called off. */
const bookingOf = (p: {bookingId: number | null}, booked: Map<number, Booked>) => (p.bookingId === null ? null : (booked.get(p.bookingId) ?? {id: p.bookingId, status: 'CANCELLED', startsAt: null}));

export const stateOf = (p: Pick<PollRow, 'closesAt' | 'closedAt' | 'bookingId' | 'times'>, booked: Map<number, Booked>, now = new Date()) =>
  pollState({closesAt: p.closesAt, closedAt: p.closedAt, booking: bookingOf(p, booked), lastStart: p.times.at(-1)?.startsAt ?? null}, now);

const chosenOf = (p: PollRow, booked: Map<number, Booked>) => {
  const b = bookingOf(p, booked);
  return b && b.status !== 'CANCELLED' ? (b.startsAt?.toISOString() ?? null) : null;
};

const timesOf = (p: PollRow, names: boolean): PollTimeView[] =>
  p.times.map(t => {
    const who = p.votes.filter(v => v.times.some(x => x.timeId === t.id)).map(v => v.name);
    return {id: t.id, startsAt: t.startsAt.toISOString(), endsAt: new Date(t.startsAt.getTime() + p.durationMin * 60_000).toISOString(), count: who.length, names: names ? who : null};
  });

/** A person's own answer, and their links once it is booked. */
async function mineOf(db: PrismaClient, p: PollRow, booked: Map<number, Booked>, voteId: number): Promise<PollMine | null> {
  const vote = p.votes.find(v => v.id === voteId);
  if (!vote) return null;
  const on = p.bookingId !== null && chosenOf(p, booked) !== null;
  const links = on && !vote.extra ? (await guestLinks(db, p.bookingId!)).find(l => l.email === vote.email) : undefined;
  return {
    name: vote.name,
    email: vote.email,
    timeIds: vote.times.map(t => t.timeId),
    calendarUrl: links?.calendarUrl ?? null,
    joinUrl: links?.joinUrl ?? null,
    joinHere: on && vote.extra && (await roomFor(db, p.id, voteId)) !== null,
  };
}

/**
 * The room of the meeting a poll became, for somebody who comes to it beyond the guests its booking holds. Null: they don't, it
 * was called off, or it has no online room (yet).
 */
export async function roomFor(db: PrismaClient, pollId: number, voteId: number): Promise<string | null> {
  const vote = await db.pollVote.findFirst({where: {id: voteId, pollId, extra: true}, select: {poll: {select: {bookingId: true}}}});
  if (!vote?.poll.bookingId) return null;
  const booking = await db.booking.findFirst({
    where: {id: vote.poll.bookingId, status: 'CONFIRMED'},
    select: {syncs: {where: {target: PLATFORM_MEETING, status: 'active'}, select: {externalId: true}, take: 1}},
  });
  return booking?.syncs[0]?.externalId ?? null;
}

/** The poll's page. `voteId`: whose own link was shown. Null: no such poll. */
export async function pollPage(db: PrismaClient, id: number, voteId: number | null = null): Promise<PollPage | null> {
  const p = await db.meetingPoll.findUnique({where: {id}, select: pollSelect});
  if (!p) return null;
  const [booked, host] = await Promise.all([
    bookedOf(db, [p]),
    p.appointment.hostId ? db.user.findUnique({where: {id: p.appointment.hostId}, select: {name: true}}) : null,
  ]);
  return {
    title: p.appointment.title,
    host: hostNameFor(host?.name),
    place: locationsOf(p.appointment)[0]!.kind,
    durationMin: p.durationMin,
    timezone: p.appointment.timezone,
    state: stateOf(p, booked),
    closesAt: p.closesAt?.toISOString() ?? null,
    answers: p.votes.length,
    times: timesOf(p, p.showNames),
    chosen: chosenOf(p, booked),
    showNames: p.showNames,
    oneEach: p.oneEach,
    full: p.maxAnswers !== null && p.votes.length >= p.maxAnswers,
    mine: voteId === null ? null : await mineOf(db, p, booked, voteId),
  };
}

const summaryOf = (p: PollRow, booked: Map<number, Booked>, hosts: Map<number, string>): PollSummary => ({
  id: p.id,
  title: p.appointment.title,
  host: (p.appointment.hostId && hosts.get(p.appointment.hostId)) || null,
  state: stateOf(p, booked),
  answers: p.votes.length,
  times: p.times.length,
  closesAt: p.closesAt?.toISOString() ?? null,
  chosen: chosenOf(p, booked),
  bookingId: p.bookingId,
  createdAt: p.createdAt.toISOString(),
});

async function hostsOf(db: PrismaClient, polls: readonly PollRow[]): Promise<Map<number, string>> {
  const ids = [...new Set(polls.flatMap(p => (p.appointment.hostId ? [p.appointment.hostId] : [])))];
  if (!ids.length) return new Map();
  return new Map((await db.user.findMany({where: {id: {in: ids}}, select: {id: true, name: true}, take: ids.length})).map(u => [u.id, u.name]));
}

/** Staff's list, newest first, a page at a time. */
export async function pollList(db: PrismaClient, where: Prisma.MeetingPollWhereInput, before: number | null): Promise<{items: PollSummary[]; nextBefore: number | null}> {
  const rows = await db.meetingPoll.findMany({where: {AND: [where, before ? {id: {lt: before}} : {}]}, select: pollSelect, orderBy: {id: 'desc'}, take: P.page + 1});
  const page = rows.slice(0, P.page);
  const [booked, hosts] = await Promise.all([bookedOf(db, page), hostsOf(db, page)]);
  return {items: page.map(p => summaryOf(p, booked, hosts)), nextBefore: rows.length > P.page ? page.at(-1)!.id : null};
}

/** One poll as staff see it; the addresses in full only for who may see addresses. */
export async function pollDetail(db: PrismaClient, p: PollRow, fullEmails: boolean): Promise<PollDetail> {
  const [booked, hosts, path] = await Promise.all([bookedOf(db, [p]), hostsOf(db, [p]), pollPath(p.id)]);
  return {
    ...summaryOf(p, booked, hosts),
    path,
    durationMin: p.durationMin,
    place: locationsOf(p.appointment)[0]!.kind,
    showNames: p.showNames,
    keepFree: p.keepFree,
    oneEach: p.oneEach,
    maxAnswers: p.maxAnswers,
    autoBook: p.autoBook,
    autoFailed: p.autoToldAt !== null && p.bookingId === null,
    timeList: timesOf(p, true),
    votes: p.votes.map(v => ({id: v.id, name: v.name, email: fullEmails ? v.email : maskEmail(v.email), timeIds: v.times.map(t => t.timeId)})),
  };
}

/* ------------------------------- the host's free times ------------------------------- */

/**
 * The host's own usual hours as a service that doesn't exist yet (id 0), to offer free times of: their default schedule, or
 * Monday to Friday, 9 to 5, in `timezone`. Null: nobody who can host (host-people.ts). Three small reads.
 */
export async function hostHours(db: Pick<PrismaClient, '$queryRaw' | 'availabilitySchedule' | 'hostProfile'>, hostId: number, durationMin: number, timezone: string): Promise<LiveAppointment | null> {
  const since = new Date(Date.now() - 2 * 86_400_000);
  const [[user], schedule, profile] = await Promise.all([
    bookableHosts(db, [hostId]),
    db.availabilitySchedule.findFirst({
      where: {ownerId: hostId, isDefault: true},
      select: {
        id: true,
        timezone: true,
        weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, take: L.weeklyHours},
        dateOverrides: {where: {date: {gte: since}}, select: {date: true, startMin: true, endMin: true}, orderBy: {date: 'asc'}, take: L.dateOverrides},
        trips: {where: {untilDate: {gte: since}}, select: tripSelect, orderBy: {fromDate: 'asc'}, take: L.trips},
      },
    }),
    db.hostProfile.findUnique({where: {userId: hostId}, select: limitSelect}),
  ]);
  if (!user) return null;
  return {
    id: 0,
    tag: null,
    slug: '',
    title: '',
    description: '',
    durationMin,
    durationOptions: [durationMin],
    slotStepMin: durationMin > 30 ? 30 : null,
    locations: [],
    hostId,
    hostName: user.name,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    timezone: schedule?.timezone ?? timezone,
    bookingWindowDays: L.bookingWindowDays.max,
    windowWeekdays: false,
    minNoticeMin: 0,
    capacity: 1,
    confirmationRedirectUrl: null,
    allowGuests: false,
    cancelCutoffMin: null,
    bookingFrom: null,
    bookingUntil: null,
    lockTimezone: false,
    policyText: '',
    paused: false,
    pausedText: '',
    pausedUntil: null,
    emailRule: 'ANY',
    emailDomains: [],
    hideAddress: false,
    recordMeeting: false,
    recordingFor: 'STAFF',
    roomPeople: null,
    calendarTitle: '',
    calendarText: '',
    replyTo: null,
    redirectDetails: false,
    requireAccount: false,
    members: null,
    approval: 'OFF',
    approvalNoticeMin: 0,
    approveThenPay: false,
    payWithinHours: 24,
    offerTimes: 0,
    holdMin: 0,
    connectNow: false,
    chooseMin: null,
    chooseMax: null,
    seriesMax: 0,
    combos: [],
    waitMin: 0,
    bookingLayout: 'MONTH',
    payWhere: 'ONLINE',
    oneOff: true,
    maxUpcoming: null,
    allowCancel: true,
    allowMove: true,
    movePastDays: 0,
    bannerUrl: null,
    weekly: schedule?.weeklyHours ?? [1, 2, 3, 4, 5].map(weekday => ({weekday, startMin: 540, endMin: 1020})),
    overrides: (schedule?.dateOverrides ?? []).map(o => ({date: o.date.toISOString().slice(0, 10), startMin: o.startMin, endMin: o.endMin})),
    questions: [],
    priceKeys: [],
    lengthPrices: [],
    limits: NO_LIMITS,
    hostLimits: profile && limitsOf(profile),
    assignment: 'SINGLE',
    pool: [],
    packages: false,
    trips: (schedule?.trips ?? []).map(tripOf),
    extra: [],
    startTimes: 'STEP',
    groups: [],
  };
}

/** What a poll keeps free (`slot_holds.token_hash`) is found again from the poll and the time. */
export const holdName = (pollId: number, startsAt: Date) => `poll-hold:${pollId}:${startsAt.getTime()}`;

/** Lets go of the times a poll keeps. Its service has no other holds: it books through staff only. */
export const letGo = (db: Pick<PrismaClient, 'slotHold'>, appointmentId: number) => db.slotHold.deleteMany({where: {appointmentId}});

/* ------------------------------- telling people ------------------------------- */

/** Emails one run sends, and how many at once. */
const PER_RUN = 60;
const AT_ONCE = 5;

/** SQL: what a person is told about now: this booking at this time, or that it was called off. */
const NEWS = Prisma.sql`(b."id" || ':' || CASE WHEN b."status" = 'CANCELLED' THEN 'x' ELSE (extract(epoch FROM b."starts_at") * 1000)::bigint::text END)`;

interface News {
  id: number;
  name: string;
  email: string;
  timezone: string;
  locale: string | null;
  told: string | null;
  news: string;
  poll_id: number;
  title: string;
  starts_at: Date;
  status: string;
  on_it: boolean;
  /** They come too, but the booking had no place left for one more guest: they join from their page, and have no calendar file. */
  extra: boolean;
  booking_id: number;
}

/**
 * Emails everybody who answered the poll of a booking: the time that was chosen, then (the people it suits) each move and a
 * cancellation. They answered with their own address and asked for exactly this, so it isn't marketing. Claimed before it is
 * sent (`told`), so the booking's own run and the cleanup never both tell. Whoever is the booking's client gets the ordinary
 * booking emails instead. `bookingId`: just now; without it, the ones that didn't go out before.
 */
export async function tellVoters(db: PrismaClient, bookingId?: number): Promise<number> {
  const which = bookingId ? Prisma.sql`b."id" = ${bookingId}` : Prisma.sql`b."updated_at" > now() - interval '3 days' AND b."updated_at" < now() - interval '5 minutes'`;
  const rows = await db.$queryRaw<News[]>`
    SELECT v."id", v."name", v."email", v."timezone", v."locale", v."told", ${NEWS} AS news, p."id" AS poll_id, a."title", b."starts_at", b."status", g."email" IS NOT NULL AS on_it, b."id" AS booking_id, v."extra"
    FROM "meeting_polls" p
    JOIN "bookings" b ON b."id" = p."booking_id"
    JOIN "appointments" a ON a."id" = p."appointment_id"
    JOIN "poll_votes" v ON v."poll_id" = p."id"
    LEFT JOIN "booking_guests" g ON g."booking_id" = b."id" AND g."email" = v."email"
    WHERE ${which} AND b."starts_at" > now() AND b."erased_at" IS NULL AND b."status" IN ('CONFIRMED', 'CANCELLED') AND v."email" IS DISTINCT FROM b."email"
      -- Cancelled with "Email the client" unticked: nobody who was coming is told.
      AND NOT (b."status" = 'CANCELLED' AND b."cancel_tell_client" IS FALSE)
      AND v."told" IS DISTINCT FROM ${NEWS}
      -- A time was chosen: everybody hears it once. A move or a cancellation: only who was coming.
      AND ((b."status" = 'CONFIRMED' AND (v."told" IS NULL OR v."told" NOT LIKE b."id" || ':%')) OR ((g."email" IS NOT NULL OR v."extra") AND v."told" LIKE b."id" || ':%'))
    ORDER BY v."id" LIMIT ${PER_RUN}`;
  if (!rows.length) return 0;
  const [contact, places] = await Promise.all([
    loadBookingSettings(db),
    db.booking.findMany({where: {id: {in: [...new Set(rows.map(r => r.booking_id))]}}, select: {id: true, locationKind: true, locationValue: true, appointment: {select: appointmentLocationSelect}}, take: PER_RUN}),
  ]);
  const place = new Map(places.map(b => [b.id, bookingLocationOf(b, b.appointment)]));
  const poll = new Map<number, string | null>();
  for (const id of new Set(rows.map(r => r.poll_id))) poll.set(id, await pollPath(id));

  const tell = async (r: News): Promise<boolean> => {
    const claimed = await db.pollVote.updateMany({where: {id: r.id, told: r.told}, data: {told: r.news}});
    if (!claimed.count) return false;
    const off = r.status === 'CANCELLED';
    const moved = !off && r.told?.startsWith(`${r.booking_id}:`);
    const at = place.get(r.booking_id);
    const language = bookingLanguage(r.locale, contact);
    const {t} = language;
    const where = at?.kind === 'PLATFORM_MEETING' ? t('mail.poll.online') : at?.kind === 'LINK' ? t('mail.poll.link', {link: at.value ?? ''}) : (at?.value ?? '');
    const comes = r.on_it || r.extra;
    const own = await signedRef(r.id, voteMessage(r.id));
    const path = poll.get(r.poll_id);
    const tags = {title: '{{title}}', when: '{{when}}'};
    const lines = off
      ? [t('mail.dear', {name: '{{name}}'}), t('mail.poll.cancelled', tags)]
      : [
          t('mail.dear', {name: '{{name}}'}),
          moved ? t('mail.poll.moved', tags) : t('mail.poll.set', tags),
          comes ? '{{where}}' : t('mail.poll.without'),
          ...(r.on_it && path ? [t('mail.poll.calendar')] : []),
        ];
    try {
      await sendNotice({
        to: r.email,
        contact,
        language,
        subject: t(off ? 'mail.cancelled.subject' : moved ? 'mail.poll.moved.subject' : 'mail.poll.set.subject', {title: '{{title}}'}),
        text: lines.join('\n\n'),
        key: `poll-vote-${r.id}-${r.news.replace(':', '-')}`,
        ...(path && own && !off ? {path: `${path}#${own}`, button: t('mail.open.meeting')} : {}),
        template: {ref: `poll-${off ? 'cancelled' : moved ? 'moved' : r.on_it ? 'chosen' : comes ? 'chosen-extra' : 'chosen-other'}`, variables: {name: r.name, title: r.title, when: formatWhen(r.starts_at, r.timezone, whenTag(language)), where}},
      });
      return true;
    } catch (error) {
      // Can't go, and trying again won't help: it counts as told. Anything else is tried again by the next cleanup.
      if (!(error instanceof DontRetry)) await db.pollVote.updateMany({where: {id: r.id, told: r.news}, data: {told: r.told}});
      console.warn(`[polls] poll ${r.poll_id}, answer ${r.id}: ${(error as Error).message}`);
      return false;
    }
  };
  let sent = 0;
  for (let i = 0; i < rows.length; i += AT_ONCE) sent += (await Promise.all(rows.slice(i, i + AT_ONCE).map(tell))).filter(Boolean).length;
  return sent;
}

/** What was missed, then the answers of polls whose times are all long past (names and addresses are not kept for nothing) and old rooms. */
export async function pollCleanup(db: PrismaClient): Promise<void> {
  await tellVoters(db);
  await db.$executeRaw`
    DELETE FROM "poll_votes" WHERE "id" IN (
      SELECT v."id" FROM "poll_votes" v WHERE v."created_at" < now() - make_interval(days => ${P.keepDays}::int)
        AND NOT EXISTS (SELECT 1 FROM "poll_times" t WHERE t."poll_id" = v."poll_id" AND t."starts_at" > now() - make_interval(days => ${P.keepDays}::int))
        AND NOT EXISTS (SELECT 1 FROM "meeting_polls" p JOIN "bookings" b ON b."id" = p."booking_id" WHERE p."id" = v."poll_id" AND b."starts_at" > now() - make_interval(days => ${P.keepDays}::int))
      LIMIT 1000)`;
  await db.quickRoom.deleteMany({where: {endsAt: {lt: new Date(Date.now() - P.keepDays * 86_400_000)}}});
}
