import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {type AppointmentStatus, isRotating, type WhyHost, type WhyNot, type WhyReason, type WhyServices, type WhyThing} from '../../lib/booking';
import {Prisma} from '../../generated/prisma/client';
import type {PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {freshenBusy} from '../calendar-sync';
import {chooseOf} from '../choose-hosts';
import {PERMISSIONS} from '../permissions';
import {bookingSql, type Reach, reachesHost, reachOf, readReachOf, serviceSql} from '../reach';
import {requireReadOr} from '../read-access';
import {type Blocker, explainStart, rulesFor} from '../slots';
import {blocksService, calendarKeysOf, durationsOf, hostKeyOf, isPooled, type LiveAppointment, loadIntervals, memberOf, poolMembers, readAppointment, slotRulesOf, slotsOf} from './appointments';

/**
 * "Why can't people book this time?", on Availability. It reads what the booking page reads (`loadIntervals`, holds
 * included) and asks the slot code itself (`explainStart`), so it can't say anything the page doesn't do.
 * Holders of `site:schedule:manage` or `site:setup:read` (every service) or `site:schedule:manage_own` (services they host or
 * are in the pool of):
 *   GET /site-api/why-not/services                                     the services to ask about, drafts too
 *   GET /site-api/why-not?service=&start=&duration=&hostId=            the answer for one start
 * Of another host of a team, somebody with `_own` learns only that they can't, never what they have on. A client's name is
 * there only for whoever may read that booking (`site:booking:read`).
 */

const MINUTE = 60_000;
const SERVICES_MAX = 200;
const AHEAD_MS = 800 * 86_400_000;

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};
const guard = requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true});

/** The services this person may ask about: those they, or somebody in their team (`reach.ts`), take bookings for. */
const reach = (r: Reach): Prisma.AppointmentWhereInput => {
  if (r.all) return {};
  const of = (ids: number[]) => [{hostId: {in: ids}, assignment: 'SINGLE'}, {assignment: {not: 'SINGLE'}, pool: {some: {userId: {in: ids}}}}];
  return {OR: [...of([r.me]), ...(r.groups.length ? [{groupId: {in: [...r.groups]}}, {groupId: null, OR: of([...r.hosts])}] : [])]};
};

/** Whose calendar they may look into, on this service. */
const looksInto = (r: Reach, groupId: number | null, host: number) => r.all || host === r.me || (r.hosts.includes(host) && (groupId === null || r.groups.includes(groupId)));

const scopeOf = (c: Context) => readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE);

const whyQuery = validator('query', (value, c) => {
  const service = idOf(value.service);
  const raw = typeof value.start === 'string' && value.start.length <= 40 ? value.start : '';
  const start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(raw) ? new Date(raw) : null;
  if (!service) return c.json(problem('not_found', 'No such service.'), 404);
  if (!start || Number.isNaN(start.getTime())) return c.json(problem('invalid_input', 'Choose a day and a time.'), 422);
  if (Math.abs(start.getTime() - Date.now()) > AHEAD_MS) return c.json(problem('invalid_input', start.getTime() < Date.now() ? 'This time has passed.' : 'That day is too far ahead. Choose an earlier one.'), 422);
  // The page's times are whole minutes.
  start.setUTCSeconds(0, 0);
  return {service, start, duration: idOf(value.duration), host: value.hostId ? (idOf(value.hostId) ?? -1) : null};
});

/** What is in the way of `a` on this calendar between `lo` and `hi`: bookings, times being held, time off and calendars. */
async function inTheWay(db: PrismaClient, a: LiveAppointment, host: number, start: Date, lo: Date, hi: Date, named: boolean, who: Reach | null, whole: boolean): Promise<WhyThing[]> {
  // Of a service or a booking `who` doesn't reach: that it is there, not whose. Null: everything of this host's.
  const [theirs, service] = who ? [bookingSql(who), serviceSql(who, 's')] : [Prisma.sql`true`, Prisma.sql`true`];
  const seat = Prisma.sql`((${a.id}::bigint << 32) | ${Math.floor(start.getTime() / MINUTE)}::bigint)`;
  const rows = await db.$queryRaw<{kind: WhyThing['kind']; starts_at: Date; ends_at: Date; title: string | null; name: string | null; seen: boolean}[]>`
    (SELECT 'booking' AS kind, b."starts_at", b."ends_at", s."title", trim(b."first_name" || ' ' || b."last_name") AS name, ${theirs} AS seen
      FROM "booking_hosts" h JOIN "bookings" b ON b."id" = h."booking_id" JOIN "appointments" s ON s."id" = h."appointment_id"
      WHERE h."host_id" = ${host} AND h."active" AND (h."hold_until" IS NULL OR h."hold_until" > now()) AND h."seat_key" <> ${seat}
        AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz)
      ORDER BY b."starts_at" LIMIT 5)
    UNION ALL
    (SELECT 'held', sh."blocked_from", sh."blocked_to", CASE WHEN ${service} THEN s."title" END, NULL, true
      FROM "slot_holds" sh JOIN "appointments" s ON s."id" = sh."appointment_id"
      WHERE sh."host_id" = ${host} AND sh."expires_at" > now() AND sh."seat_key" <> ${seat} AND sh."blocked_from" < ${hi}::timestamptz AND sh."blocked_to" > ${lo}::timestamptz
      LIMIT 3)
    UNION ALL
    (SELECT CASE bb."kind" WHEN 1 THEN 'time_off' WHEN 3 THEN 'event' ELSE 'calendar' END, bb."starts_at", bb."ends_at",
        CASE bb."kind" WHEN 1 THEN bb."note" WHEN 3 THEN (SELECT ev."title" FROM "events" ev WHERE ev."id" = bb."event_id") ELSE COALESCE(NULLIF(cc."label", ''), CASE WHEN ${whole} THEN cc."calendar_id" END) END, NULL, true
      FROM "busy_blocks" bb LEFT JOIN "connected_calendars" cc ON cc."id" = bb."calendar_ref"
      WHERE bb."host_id" = ${host} AND tstzrange(bb."starts_at", bb."ends_at") && tstzrange(${lo}::timestamptz, ${hi}::timestamptz) AND ${blocksService(a.id, Prisma.sql`bb`)}
      ORDER BY bb."starts_at" LIMIT 5)`;
  return rows.map(r => ({
    kind: r.kind,
    startsAt: new Date(r.starts_at).toISOString(),
    endsAt: new Date(r.ends_at).toISOString(),
    title: r.seen ? r.title || null : null,
    name: r.kind === 'booking' && named && r.seen ? r.name || 'A client' : null,
  }));
}

export const whyNotRoutes = new Hono()
  .get('/services', withViewer, requireAuth, guard, withDb, async c => {
    const r0 = await scopeOf(c);
    const db = c.var.db;
    const rows = await db.appointment.findMany({
      where: {...reach(r0), isTemplate: false},
      select: {
        id: true,
        title: true,
        status: true,
        durationMin: true,
        durationOptions: true,
        hostId: true,
        groupId: true,
        assignment: true,
        pool: {where: {active: true}, select: {userId: true}, orderBy: {userId: 'asc'}, take: 20},
      },
      orderBy: [{title: 'asc'}, {id: 'asc'}],
      take: SERVICES_MAX,
    });
    const people = (r: (typeof rows)[number]) => (r.assignment === 'SINGLE' ? (r.hostId ? [r.hostId] : []) : r.assignment === 'COLLECTIVE' ? r.pool.map(p => p.userId) : r.pool.map(p => p.userId).filter(id => looksInto(r0, r.groupId, id)));
    const ids = [...new Set(rows.flatMap(people))];
    const names = new Map(ids.length ? (await db.user.findMany({where: {id: {in: ids}}, select: {id: true, name: true}, take: ids.length})).map(u => [u.id, u.name]) : []);
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      items: rows.map(r => ({id: r.id, title: r.title, status: r.status as AppointmentStatus, durations: durationsOf(r), hosts: people(r).map(id => ({id, name: names.get(id) || `User ${id}`}))})),
    } satisfies WhyServices);
  })

  .get('/', whyQuery, withViewer, requireAuth, guard, withDb, async c => {
    const q = c.req.valid('query');
    const db = c.var.db;
    const r0 = await scopeOf(c);
    const [found, reads, manages, bookings] = await Promise.all([
      db.appointment.findFirst({where: {id: q.service, ...reach(r0)}, select: {slug: true, status: true, groupId: true, schedule: {select: {id: true, name: true, ownerId: true}}}}),
      permissionScope(c, PERMISSIONS.BOOKING_READ),
      permissionScope(c, PERMISSIONS.SCHEDULE_MANAGE),
      reachOf(c, PERMISSIONS.BOOKING_READ),
    ]);
    // Fresh, not the page's cached copy: what was just changed counts here at once.
    const a = found && (await readAppointment(db, found.slug, ['LIVE', 'DRAFT']));
    if (!found || !a) return c.json(problem('not_found', 'No such service.'), 404);
    const minutes = q.duration ?? a.durationMin;
    if (!a.durationOptions.includes(minutes)) return c.json(problem('invalid_input', 'Choose one of the lengths this service has.'), 422);
    const pooled = isPooled(a);
    const keys = calendarKeysOf(a);
    if (q.host !== null && !keys.includes(q.host)) return c.json(problem('not_found', 'No such host of this service.'), 404);

    const start = q.start;
    const end = new Date(start.getTime() + minutes * MINUTE);
    const [lo, hi] = [new Date(start.getTime() - a.bufferBeforeMin * MINUTE), new Date(end.getTime() + a.bufferAfterMin * MINUTE)];
    // As the booking does: calendars that weren't read lately are read now. Not for somebody who only looks around.
    if (manages !== 'none' && start.getTime() > Date.now()) await freshenBusy(db, keys, lo, hi);
    const now = new Date();
    const loaded = await loadIntervals(db, a, {start, end}, 0, true);
    const rules = slotRulesOf(a, minutes);
    const together = a.assignment === 'COLLECTIVE' && !chooseOf(a) ? [...loaded.intervals.values()].flat() : undefined;
    const taking = new Set(poolMembers(a, loaded).map(m => m.key));

    const every: WhyReason[] = [];
    if (found.status !== 'LIVE') every.push({kind: 'draft'});
    else if (a.paused) every.push({kind: 'paused'});
    if (a.hostGone) every.push({kind: 'host_gone'});
    if (pooled && !keys.length) every.push({kind: 'no_hosts'});

    /** Reasons that are the service's and the same whoever hosts it; the rest is one host's. */
    const general = (b: Blocker) => b.kind === 'too_soon' || b.kind === 'too_late' || b.kind === 'day_off' || b.kind === 'hours' || (b.kind === 'start_times' && !b.fit);
    const reasonOf = (b: Blocker): WhyReason => {
      if (b.kind === 'too_soon') return start.getTime() <= now.getTime() ? {kind: 'past'} : {kind: 'too_soon', opens: new Date(b.opens).toISOString()};
      if (b.kind === 'too_late') return {kind: 'too_late', closes: new Date(b.closes - 1).toISOString()};
      if (b.kind === 'clash') return {kind: 'clash', things: []};
      return b;
    };
    const hosts: WhyHost[] = [];
    const shown = keys.filter(k => (q.host === null || k === q.host) && (looksInto(r0, found.groupId, k) || !isRotating(a.assignment)));
    const names = new Map((shown.length ? await db.user.findMany({where: {id: {in: shown}}, select: {id: true, name: true}, take: shown.length}) : []).map(u => [u.id, u.name]));
    for (const key of shown) {
      const member = pooled ? a.pool.find(p => p.userId === key)! : null;
      const own = member ? rulesFor(rules, memberOf(member, loaded.years)) : {...rules, years: loaded.years.get(hostKeyOf(a))};
      const blockers = explainStart(own, loaded.intervals.get(key) ?? [], start, now, together);
      if (hosts.length === 0) every.push(...blockers.filter(general).map(reasonOf));
      const see = looksInto(r0, found.groupId, key);
      const reasons = blockers.filter(b => !general(b)).map(reasonOf);
      if (pooled && !taking.has(key)) reasons.unshift({kind: 'ahead'});
      const clash = reasons.find(r => r.kind === 'clash');
      if (clash?.kind === 'clash' && see) {
        // Somebody in their team may be busy for another team: that they are, not with what.
        const plain = reads === 'all' || r0.all || key === r0.me;
        clash.things = await inTheWay(db, a, key, start, lo, hi, reads === 'all' || (reads === 'own' && (key === r0.me || !r0.all)), plain ? null : bookings, r0.all || key === r0.me);
      }
      // Of somebody else in the team: that they can't, not what they have on or how much they take.
      hosts.push({id: key, name: names.get(key) || (key > 0 ? `User ${key}` : ''), reasons: see ? reasons : reasons.length ? [{kind: 'busy'}] : []});
    }
    // The last word is the page's own: this start is on it, or it is not. Where clients choose who joins, enough of them
    // must be free for somebody to be able to choose it.
    const choose = chooseOf(a);
    const offered = choose
      ? !every.length && keys.filter(k => slotsOf({...a, pool: a.pool!.filter(p => p.userId === k), chosen: true}, loaded, {start, end: new Date(start.getTime() + 1)}, now, minutes).some(s => s.start.getTime() === start.getTime())).length >= choose.min
      : !every.length && slotsOf(a, loaded, {start, end: new Date(start.getTime() + 1)}, now, minutes).some(s => s.start.getTime() === start.getTime());
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      start: start.toISOString(),
      end: end.toISOString(),
      offered,
      service: {id: a.id, slug: a.slug, title: a.title, assignment: a.assignment ?? 'SINGLE', timezone: a.timezone},
      // Only a schedule they may open: a link to somebody else's would be a dead end.
      schedule: found.schedule && {id: found.schedule.id, name: found.schedule.name, open: reachesHost(r0, found.schedule.ownerId)},
      reasons: every,
      hosts,
    } satisfies WhyNot);
  });
