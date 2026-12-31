import {Prisma} from '../generated/prisma/client';
import {type AwayNotice, BOOKING_LIMITS as L, type Colleagues} from '../lib/booking';
import type {PrismaClient} from '../platform/db';
import {bookableHosts, CAN_HOST} from './host-people';
import {hostNameFor} from './owner-address';
import {notPaused} from './paused';
import {isPooled, type LiveAppointment, type LoadedIntervals, loadIntervals, loadLiveAppointment, slotsOf} from './routes/appointments';
import {dateIn} from './slots';

/**
 * Time off that sends clients to a colleague ("Ana is away until 5 January. Book with Ben"). The host picks them on the
 * time off itself (`busy_blocks.cover_host_id`); the booking page says it only while that colleague can really be booked,
 * and only ever links to what is public anyway. Nothing is handed over by itself.
 */

/** Colleagues offered at most, and services of one that are looked at for a free time. */
const COLLEAGUES_MAX = 200;
const SERVICES_LOOKED_AT = 5;
/** Services of the host that is away, whose names are looked for. */
const SERVICES_NAMED = 100;

/** Two services with one name: how a colleague's service is found. */
const sameName = (title: string) => title.trim().toLowerCase();
/** How far into the time off a free time of the colleague is looked for. */
const LOOK_AHEAD_MS = 42 * 86_400_000;

/** SQL: `u` is somebody who can host, with a LIVE, public, one-host service of their own. */
const BOOKABLE = Prisma.sql`u."status" = 'active' AND ${CAN_HOST} AND EXISTS (
    SELECT 1 FROM "appointments" a
    WHERE a."host_id" = u."id" AND a."status" = 'LIVE' AND a."visibility" = 'PUBLIC' AND a."assignment" = 'SINGLE')`;

/** Who may cover for `hostId`, by name, and what of theirs `awayNotice` could link to. */
export async function colleaguesOf(db: PrismaClient, hostId: number): Promise<Colleagues> {
  const own = await db.appointment.findMany({
    where: {hostId, status: 'LIVE', assignment: 'SINGLE'},
    select: {title: true},
    orderBy: [{position: 'asc'}, {id: 'asc'}],
    take: SERVICES_NAMED,
  });
  const services = [...new Set(own.map(s => s.title))];
  const names = services.map(sameName);
  const rows = await db.$queryRaw<{id: number; name: string; page: boolean; titles: string[]}[]>`
    SELECT u."id", u."name",
      EXISTS (SELECT 1 FROM "host_profiles" p WHERE p."user_id" = u."id" AND p."slug" IS NOT NULL AND p."page_on") AS "page",
      ARRAY(
        SELECT DISTINCT lower(btrim(a."title")) FROM "appointments" a
        WHERE a."host_id" = u."id" AND a."status" = 'LIVE' AND a."visibility" = 'PUBLIC' AND a."assignment" = 'SINGLE'
          AND lower(btrim(a."title")) = ANY(${names}::text[])) AS "titles"
    FROM "users" u WHERE u."id" <> ${hostId} AND ${BOOKABLE} ORDER BY u."name", u."id" LIMIT ${COLLEAGUES_MAX}`;
  return {services, items: rows.map(({titles, ...u}) => ({...u, same: services.filter(title => titles.includes(sameName(title)))}))};
}

export async function mayCover(db: PrismaClient, hostId: number, coverId: number): Promise<boolean> {
  if (hostId === coverId) return false;
  const rows = await db.$queryRaw<{id: number}[]>`SELECT u."id" FROM "users" u WHERE u."id" = ${coverId} AND ${BOOKABLE}`;
  return rows.length === 1;
}

/**
 * What the booking page of `a` says about its host's time off in `range`, or null: the block that is on now or comes first,
 * whose colleague can be booked then. Costs nothing unless a colleague was named (`loaded.covered`).
 */
export async function awayNotice(db: PrismaClient, a: LiveAppointment, loaded: LoadedIntervals, range: {start: Date; end: Date}, now: Date): Promise<AwayNotice | null> {
  if (isPooled(a)) return null;
  const block = loaded.covered
    .filter(b => b.hostId === a.hostId && b.to > now.getTime() && b.from < range.end.getTime() && b.to > range.start.getTime())
    .sort((x, y) => x.from - y.from)[0];
  if (!block) return null;
  const [user, services, profile] = await Promise.all([
    bookableHosts(db, [block.by]).then(found => found[0]),
    db.appointment.findMany({
      where: {hostId: block.by, status: 'LIVE', ...notPaused(), visibility: 'PUBLIC', assignment: 'SINGLE'},
      select: {id: true, slug: true, title: true},
      orderBy: [{position: 'asc'}, {id: 'asc'}],
      take: L.hostPageAppointments,
    }),
    db.hostProfile.findFirst({where: {userId: block.by, pageOn: true}, select: {slug: true, hiddenServices: true}}),
  ]);
  const colleague = hostNameFor(user?.name);
  if (!colleague) return null;
  const start = Math.max(now.getTime(), block.from);
  const span = {start: new Date(start), end: new Date(Math.min(block.to, start + LOOK_AHEAD_MS))};
  const free = async (slug: string) => {
    const other = await loadLiveAppointment(db, slug);
    return other && !other.hostGone ? slotsOf(other, await loadIntervals(db, other, span, 0, true), span, now).length > 0 : false;
  };
  const same = services.find(s => sameName(s.title) === sameName(a.title));
  const notice = {
    host: hostNameFor(a.hostName),
    from: dateIn(block.from, a.timezone),
    until: dateIn(block.to - 1, a.timezone),
    started: block.from <= now.getTime(),
    colleague,
  };
  if (same && (await free(same.slug))) return {...notice, service: same.slug, page: null};
  if (!profile?.slug) return null;
  // Only what their page lists.
  const hidden = new Set(Array.isArray(profile.hiddenServices) ? profile.hiddenServices : []);
  for (const s of services.filter(x => x !== same && !hidden.has(x.id)).slice(0, SERVICES_LOOKED_AT)) if (await free(s.slug)) return {...notice, service: null, page: profile.slug};
  return null;
}
