import type {Context} from 'hono';

import {Prisma} from '../generated/prisma/client';
import {getDb, type PrismaClient} from '../platform/db';
import {permissionScope} from '../platform/guards';
import type {Viewer} from '../platform/types';
import {sha256Hex} from '../platform/auth/encoding';
import {readScope} from './read-access';

/**
 * What a staff member with an `_own` permission reaches (docs/agent/roles-and-permissions.md): what they host, and, when
 * they are an admin of a team (`host_group_members.is_admin`), what that team hosts:
 *
 * - services that belong to the team, and services of its people that belong to NO team;
 * - the bookings of those services, and the bookings with its people of services that belong to no team;
 * - its people's own hours, time off and calendars.
 *
 * What a member does for ANOTHER team stays out of reach. Being a team admin never adds a permission: it only widens the
 * `_own` ones the person's role already gives. Without a team, every query here is what it was for `_own`.
 */
export interface Reach {
  /** The whole site: the other fields then mean nothing. */
  all: boolean;
  me: number;
  /** The teams they are an admin of. */
  groups: readonly number[];
  /** Everybody else in those teams. */
  hosts: readonly number[];
}

/** A user id alone reaches what that person hosts, nothing more: the safe reading for code that knows no teams. */
export type Who = number | Reach;

export const asReach = (who: Who): Reach => (typeof who === 'number' ? {all: false, me: who, groups: [], hosts: []} : who);

/** Everybody whose own things (hours, calendars, time off) `who` looks after, themselves first. */
export const peopleOf = (who: Who): number[] => {
  const r = asReach(who);
  return [r.me, ...r.hosts];
};

/** Is this host theirs to look after? */
export const reachesHost = (who: Who, hostId: number | null): boolean => {
  const r = asReach(who);
  return r.all || (hostId !== null && (hostId === r.me || r.hosts.includes(hostId)));
};

/** Is this service theirs? `groupId` is read fresh, never from a cache. */
export const reachesService = (who: Who, a: {hostId: number | null; groupId: number | null}): boolean => {
  const r = asReach(who);
  return r.all || a.hostId === r.me || (a.groupId === null ? a.hostId !== null && r.hosts.includes(a.hostId) : r.groups.includes(a.groupId));
};

/** Is this booking theirs? `hostIds`: who it is booked with. The rule of `bookingsOfWho`, in memory. */
export const reachesBooking = (who: Who, a: {hostId: number | null; groupId: number | null}, hostIds: readonly number[]): boolean => {
  const r = asReach(who);
  return reachesService(r, a) || hostIds.includes(r.me) || (a.groupId === null && hostIds.some(id => r.hosts.includes(id)));
};

/** May they give a booking to another host (one they reach)? Somebody with only their own bookings may not. */
export const handsOver = (r: Reach): boolean => r.all || r.groups.length > 0;

/** The teams `me` is an admin of and the people in them; read once a request. */
const reads = new WeakMap<Request, Promise<Reach>>();
export function groupReach(c: Context): Promise<Reach> {
  const me = (c.var as {viewer: Viewer}).viewer.id!;
  const known = reads.get(c.req.raw);
  if (known) return known;
  // The routes' own client: one a request.
  const read = readReach(getDb()!, me);
  reads.set(c.req.raw, read);
  return read;
}

/** For a job, which has no request. */
export async function readReach(db: PrismaClient, me: number): Promise<Reach> {
  const rows = await db.$queryRaw<{group_id: number; user_id: number}[]>`
    SELECT m."group_id", m."user_id" FROM "host_group_members" g JOIN "host_group_members" m ON m."group_id" = g."group_id"
    WHERE g."user_id" = ${me} AND g."is_admin" LIMIT 5000`;
  return {
    all: false,
    me,
    groups: [...new Set(rows.map(r => r.group_id))].sort((a, b) => a - b),
    hosts: [...new Set(rows.map(r => r.user_id))].filter(id => id !== me).sort((a, b) => a - b),
  };
}

/** What `codename` reaches: everything, or (`_own`) their own and their teams'. `none` reaches their own only: the guard refused it already. */
export async function reachOf(c: Context, codename: string): Promise<Reach> {
  const me = (c.var as {viewer: Viewer}).viewer.id!;
  const scope = await permissionScope(c, codename);
  if (scope === 'own') return groupReach(c);
  return {all: scope === 'all', me, groups: [], hosts: []};
}

/** The same for a GET (`read-access.ts`): the area's read codename shows everything. */
export async function readReachOf(c: Context, read: string, manage: string): Promise<Reach> {
  const scope = await readScope(c, read, manage);
  if (scope === 'own') return groupReach(c);
  return {all: scope === 'all', me: (c.var as {viewer: Viewer}).viewer.id!, groups: [], hosts: []};
}

/** A short mark of a team as it is now ('' = no team): a saved export is refused once it changed. */
export const reachKey = async (who: Who): Promise<string> => {
  const r = asReach(who);
  return r.all || !r.groups.length ? '' : sha256Hex(`${r.groups.join(',')}|${r.hosts.join(',')}`);
};

/* ---- services ---- */

/** Prisma: the services `who` looks after. */
export function servicesOfWho(who: Who): Prisma.AppointmentWhereInput {
  const r = asReach(who);
  if (r.all) return {};
  if (!r.groups.length) return {hostId: r.me};
  return {OR: [{hostId: r.me}, {groupId: {in: [...r.groups]}}, {groupId: null, hostId: {in: [...r.hosts]}}]};
}

/** The two columns a service's reach is read from, under each alias the queries use. */
const SERVICE_COLUMNS = {
  a: {host: Prisma.sql`a."host_id"`, group: Prisma.sql`a."group_id"`},
  s: {host: Prisma.sql`s."host_id"`, group: Prisma.sql`s."group_id"`},
  x: {host: Prisma.sql`x."host_id"`, group: Prisma.sql`x."group_id"`},
};

/** The same in SQL, on the service aliased `alias` (a fixed name of ours). */
export function serviceSql(who: Who, alias: keyof typeof SERVICE_COLUMNS = 'a'): Prisma.Sql {
  const r = asReach(who);
  if (r.all) return Prisma.sql`true`;
  const {host, group} = SERVICE_COLUMNS[alias];
  if (!r.groups.length) return Prisma.sql`${host} = ${r.me}`;
  return Prisma.sql`(${host} = ${r.me} OR ${group} = ANY(${[...r.groups]}::int[]) OR (${group} IS NULL AND ${host} = ANY(${[...r.hosts]}::int[])))`;
}

/**
 * Of the services `hostId` takes bookings for, the ones `who` may know about: their own, all of them; one of their
 * team's, only those of the team or of no team.
 */
export function servicesOfHostSeen(who: Who, hostId: number): Prisma.AppointmentWhereInput {
  const r = asReach(who);
  return r.all || hostId === r.me ? {} : {AND: [{OR: [{groupId: null}, {groupId: {in: [...r.groups]}}]}]};
}

/* ---- bookings ---- */

/** Prisma: the bookings of services `who` hosts, booked with them, or their teams' (above). */
export function bookingsOfWho(who: Who): Prisma.BookingWhereInput {
  const r = asReach(who);
  if (r.all) return {};
  const own: Prisma.BookingWhereInput[] = [{appointment: {hostId: r.me}}, {hosts: {some: {hostId: r.me}}}];
  if (!r.groups.length) return {OR: own};
  const hosts = [...r.hosts];
  return {OR: [...own, {appointment: {groupId: {in: [...r.groups]}}}, {appointment: {groupId: null}, OR: [{appointment: {hostId: {in: hosts}}}, {hosts: {some: {hostId: {in: hosts}}}}]}]};
}

/** The same in SQL, on the booking aliased `b`. Fixed fragments; each EXISTS on a primary key. */
export function bookingSql(who: Who): Prisma.Sql {
  const r = asReach(who);
  if (r.all) return Prisma.sql`true`;
  const own = Prisma.sql`EXISTS (SELECT 1 FROM "appointments" x WHERE x."id" = b."appointment_id" AND x."host_id" = ${r.me})
    OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ${r.me})`;
  if (!r.groups.length) return Prisma.sql`(${own})`;
  const hosts = Prisma.sql`${[...r.hosts]}::int[]`;
  return Prisma.sql`(${own}
    OR EXISTS (SELECT 1 FROM "appointments" x WHERE x."id" = b."appointment_id" AND (x."group_id" = ANY(${[...r.groups]}::int[])
      OR (x."group_id" IS NULL AND (x."host_id" = ANY(${hosts}) OR EXISTS (SELECT 1 FROM "booking_hosts" bh WHERE bh."booking_id" = b."id" AND bh."host_id" = ANY(${hosts})))))))`;
}
