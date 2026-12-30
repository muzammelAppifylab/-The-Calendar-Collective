import {Prisma} from '../generated/prisma/client';
import {type Assignment, BOOKING_LIMITS as L, isRotating, type StaffService} from '../lib/booking';
import type {PrismaClient} from '../platform/db';
import {locationsOf, locationsSelect, legacySelect} from './locations';
import {withOwnHosts} from './choose-hosts';
import {isPaused} from './paused';
import {asReach, reachesHost, reachesService, servicesOfWho, type Who} from './reach';
import {durationsOf, fixedKeysOf, groupsOf, isPooled, limitSelect, limitsOf, type LiveAppointment, rotatingOf} from './routes/appointments';
import {dateIn, timeIn, weekdayOf} from './slots';

/**
 * What staff need to book for a client, and to move a booking or hand it to another host (the routes are in
 * `routes/bookings.ts`). The client's own rules on WHEN to book (minimum notice, how far ahead, its dates) don't bind
 * staff; the hours, other bookings, time off and meeting limits still do.
 */

/** Services listed in the "New booking" form at once. */
export const STAFF_SERVICES_MAX = 100;
/** People offered when a booking is handed over. */
export const HOST_CHOICES_MAX = 100;

/** The appointment by staff's rules: bookable from now, as far ahead as any appointment may allow. Pure. */
export const forStaff = (a: LiveAppointment): LiveAppointment => ({...a, minNoticeMin: 0, bookingWindowDays: L.bookingWindowDays.max, windowWeekdays: false, bookingFrom: null, bookingUntil: null});

/**
 * `a` with this one time added to its hours, for staff who book outside them. Everything else about it stays: other
 * bookings, busy calendars, seats, limits and the notice staff have (none). Pure.
 */
export function outsideHours(a: LiveAppointment, start: Date): LiveAppointment {
  const [h, m] = timeIn(start, a.timezone).split(':').map(Number);
  const startMin = h! * 60 + m!;
  // To the end of the longest meeting, past midnight too: only `start` itself is ever asked for.
  // A trip's zone, extra hours and start times that fit around meetings say nothing about a time staff chose themselves.
  const weekly = [{weekday: weekdayOf(dateIn(start, a.timezone)), startMin, endMin: startMin + 2 * L.durationMin.max}];
  return {...a, weekly, overrides: [], trips: [], extra: [], startTimes: 'STEP'};
}

/** Round robin narrowed to one of its hosts (and its fixed ones); null when they don't take turns in it now. Pure. */
export function onlyHost(a: LiveAppointment, hostId: number): LiveAppointment | null {
  if (!isPooled(a) || !rotatingOf(a).some(p => p.userId === hostId)) return null;
  const fixed = fixedKeysOf(a);
  return {...a, pool: a.pool.filter(p => p.userId === hostId || fixed.includes(p.userId))};
}

/**
 * The services `who` may book for a client: every LIVE one, or (`_own`) those they host or are in the pool of, and their
 * teams' (`reach.ts`): a team's own, and the ones of no team that one of its people hosts or is in the pool of.
 */
const servicesOf = (all: boolean, who: Who): Prisma.AppointmentWhereInput => {
  if (all) return {};
  const r = asReach(who);
  const inPool = (ids: number[]) => ({assignment: {not: 'SINGLE'}, pool: {some: {userId: {in: ids}, active: true}}});
  return {OR: [servicesOfWho(r), inPool([r.me]), ...(r.groups.length ? [{groupId: null, ...inPool([...r.hosts])}] : [])]};
};

/**
 * May this person book the service for a client? `any`: with whichever host; a list: hosts take turns and they only look
 * after these hosts of the pool (themselves, or their team), so only with one of them; `no`. `groupId`: the team the
 * service belongs to, read fresh. Pure.
 */
export function staffReach(a: LiveAppointment, all: boolean, who: Who, groupId: number | null = null): 'any' | number[] | 'no' {
  if (all || reachesService(who, {hostId: a.hostId, groupId})) return 'any';
  if (!isPooled(a)) return 'no';
  const me = asReach(who).me;
  const theirs = (a.pool ?? []).filter(p => p.userId === me || (groupId === null && reachesHost(who, p.userId))).map(p => p.userId);
  if (!theirs.length) return 'no';
  // Somebody of theirs who is in every booking of it: then it is theirs, whoever else joins.
  const turns = rotatingOf(a);
  return isRotating(a.assignment) && theirs.every(id => turns.some(p => p.userId === id)) ? theirs : 'any';
}

/** Hosts who take turns, narrowed to these (and the fixed ones). Pure. */
export const amongHosts = (a: LiveAppointment, ids: readonly number[]): LiveAppointment => {
  const fixed = fixedKeysOf(a);
  return {...a, pool: (a.pool ?? []).filter(p => ids.includes(p.userId) || fixed.includes(p.userId))};
};

const activeUsers = async (db: PrismaClient, ids: number[]) => {
  if (!ids.length) return new Map<number, string>();
  const users = await db.user.findMany({where: {id: {in: ids}, status: 'active'}, select: {id: true, name: true}, take: ids.length});
  return new Map(users.map(u => [u.id, u.name]));
};

/** The "New booking" form's services (`id`: that one only), by title: two reads (the services, then their round-robin hosts' names). */
export async function staffServices(db: PrismaClient, all: boolean, who: Who, id?: number): Promise<{items: StaffService[]; truncated: boolean}> {
  const rows = await db.appointment.findMany({
    // A one-off meeting books only through its link, by the person it was made for.
    where: {status: 'LIVE', oneOff: false, ...servicesOf(all, who), ...(id ? {id} : {})},
    select: {
      id: true,
      slug: true,
      title: true,
      durationMin: true,
      durationOptions: true,
      hostId: true,
      groupId: true,
      assignment: true,
      chooseMin: true,
      chooseMax: true,
      paused: true,
      pausedUntil: true,
      membersOnly: true,
      waitMin: true,
      ...legacySelect,
      locations: locationsSelect,
      pool: {where: {active: true}, select: {userId: true, fixed: true}, orderBy: {userId: 'asc'}, take: L.poolHosts},
      prices: {select: {priceKey: true}, orderBy: {position: 'asc'}, take: L.priceKeys},
      lengthPrices: {select: {durationMin: true, priceKey: true}, take: L.durationOptions},
    },
    orderBy: [{title: 'asc'}, {id: 'asc'}],
    take: STAFF_SERVICES_MAX + 1,
  });
  const page = rows.slice(0, STAFF_SERVICES_MAX);
  const whole = (r: (typeof page)[number]) => all || reachesService(who, r);
  const me = asReach(who).me;
  // As `staffReach`, for the list.
  const theirs = (r: (typeof page)[number], id: number) => id === me || (r.groupId === null && reachesHost(who, id));
  // With anyone whose turn it can be: whoever looks after the service, or after a host who is always there.
  const anyone = (r: (typeof page)[number]) => !isRotating(r.assignment) || whole(r) || r.pool.some(p => p.fixed && theirs(r, p.userId));
  /** Collective, and whoever books says who joins (`chooseOf`). */
  const choose = (r: (typeof page)[number]) => {
    if (r.assignment !== 'COLLECTIVE' || !r.chooseMin || !r.chooseMax || r.pool.length < 2) return null;
    const max = Math.min(r.chooseMax, r.pool.length);
    return {min: Math.min(r.chooseMin, max), max};
  };
  const choices = (r: (typeof page)[number]) =>
    choose(r) ? r.pool.map(p => p.userId) : !isRotating(r.assignment) ? [] : r.pool.filter(p => !p.fixed && (anyone(r) || theirs(r, p.userId))).map(p => p.userId);
  const hosts = page.flatMap(r => (r.assignment === 'SINGLE' && r.hostId ? [r.hostId] : []));
  const names = await activeUsers(db, [...new Set([...page.flatMap(choices), ...hosts])]);
  return {
    // A one-host service whose host has left takes no bookings.
    items: page.filter(r => r.assignment !== 'SINGLE' || !r.hostId || names.has(r.hostId)).map(r => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      durations: durationsOf(r),
      paused: isPaused(r),
      membersOnly: r.membersOnly,
      waitingList: r.waitMin > 0,
      locations: locationsOf(r).map((l, position) => ({position, kind: l.kind, value: l.value})),
      assignment: r.assignment as Assignment,
      choose: choose(r),
      hosts: choices(r).flatMap(id => (names.has(id) ? [{id, name: names.get(id)!}] : [])),
      anyHost: anyone(r),
      priceKeys: r.prices.map(p => p.priceKey),
      lengthPrices: r.lengthPrices.map(p => ({minutes: p.durationMin, priceKey: p.priceKey})),
    })),
    truncated: rows.length > STAFF_SERVICES_MAX,
  };
}

/** SQL: `u` is an active person who hosts here (a service, a pool, a schedule or a host page), never just a client. */
const HOSTS_HERE = Prisma.sql`u."status" = 'active' AND (
    EXISTS (SELECT 1 FROM "appointments" x WHERE x."host_id" = u."id")
    OR EXISTS (SELECT 1 FROM "appointment_hosts" x WHERE x."user_id" = u."id")
    OR EXISTS (SELECT 1 FROM "availability_schedules" x WHERE x."owner_id" = u."id")
    OR EXISTS (SELECT 1 FROM "host_profiles" x WHERE x."user_id" = u."id"))`;

/** Everyone a one-host booking may be handed to, by name (`among`: only these). ONE statement, from the hosts' tables, never a walk of every account. */
export async function hostChoices(db: PrismaClient, among: number[] | null = null): Promise<{id: number; name: string}[]> {
  return db.$queryRaw<{id: number; name: string}[]>`
    SELECT u."id", u."name" FROM "users" u
    WHERE u."status" = 'active' AND u."id" IN (
      SELECT "host_id" FROM "appointments" WHERE "host_id" IS NOT NULL
      UNION SELECT "user_id" FROM "appointment_hosts"
      UNION SELECT "owner_id" FROM "availability_schedules"
      UNION SELECT "user_id" FROM "host_profiles"
    ) ${among ? Prisma.sql`AND u."id" = ANY(${among}::int[])` : Prisma.empty}
    ORDER BY u."name", u."id" LIMIT ${HOST_CHOICES_MAX}`;
}

/**
 * A one-host appointment as another host takes one of its bookings: that host's calendar and meeting limits,
 * the appointment's own hours. Null when they aren't an active host here. Three small reads, together.
 */
export async function coveredBy(db: PrismaClient, a: LiveAppointment, hostId: number): Promise<LiveAppointment | null> {
  const [[user], profile, groups] = await Promise.all([
    db.$queryRaw<{name: string}[]>`SELECT u."name" FROM "users" u WHERE u."id" = ${hostId} AND ${HOSTS_HERE}`,
    db.hostProfile.findUnique({where: {userId: hostId}, select: limitSelect}),
    groupsOf(db, a.id, [hostId]),
  ]);
  return user ? {...a, hostId, hostName: user.name, hostGone: false, hostLimits: profile && limitsOf(profile), groups: groups.get(hostId) ?? []} : null;
}

/** Whose calendar a booking moves on: the appointment to check against, and whether that host only covers it. */
export type MoveTarget = {a: LiveAppointment; covering: boolean} | {refused: 'collective' | 'group' | 'not_host' | 'host_gone'};

/**
 * Where staff move a booking to. `hostId` null: it stays with its host (round robin: with whoever is free, when
 * its host has left the pool). A collective meeting is everyone's, and a group session has one host for all its
 * people, so neither is handed over one booking at a time.
 */
export async function moveTarget(db: PrismaClient, live: LiveAppointment, booking: {id: number; hostId: number | null}, hostId: number | null): Promise<MoveTarget> {
  const a = forStaff(live);
  const changes = hostId !== null && hostId !== booking.hostId;
  if (isPooled(a)) {
    if (a.assignment === 'COLLECTIVE') {
      if (changes) return {refused: 'collective'};
      const own = await withOwnHosts(db, a, booking.id);
      return own ? {a: own, covering: false} : {refused: 'host_gone'};
    }
    const wanted = hostId ?? booking.hostId;
    const one = wanted ? onlyHost(a, wanted) : null;
    if (one) return {a: one, covering: false};
    return hostId !== null ? {refused: 'not_host'} : {a, covering: false};
  }
  if (changes && a.capacity > 1) return {refused: 'group'};
  const target = hostId ?? booking.hostId;
  if (!target || target === a.hostId) return a.hostGone ? {refused: 'host_gone'} : {a, covering: false};
  const covered = await coveredBy(db, a, target);
  return covered ? {a: covered, covering: true} : {refused: 'not_host'};
}
