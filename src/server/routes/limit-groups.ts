import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L, type LimitGroup, type LimitGroups} from '../../lib/booking';
import {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';
import {type Reach, reachOf, readReachOf, servicesOfHostSeen} from '../reach';
import {requireReadOr} from '../read-access';
import {clearAppointmentCaches, hostQuery, limitsHost} from './appointments';

/**
 * One limit of a host over several of their services together ("at most 3 a day of Intro call and Demo"), on Appointments ›
 * Meeting limits. Counted with the other limits (`src/server/slots.ts`, `seatChecks` in bookings.ts). Holders of
 * `site:appointment:manage` (every host's) or `site:appointment:manage_own` (their own); the GET also `site:setup:read`:
 *   GET    /site-api/limit-groups?hostId=     that host's (default: mine), and the services to choose from
 *   POST   /site-api/limit-groups             {hostId?, services, maxPerDay, maxPerWeek, maxPerMonth}
 *   PUT    /site-api/limit-groups/:id         {services, maxPerDay, maxPerWeek, maxPerMonth}
 *   DELETE /site-api/limit-groups/:id
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});
const notFound = (c: Context) => c.json(problem('not_found', 'No such limit.'), 404);
const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

const groupBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const services = Array.isArray(v.services) ? [...new Set(v.services as unknown[])] : [];
  if (services.length < 2 || services.length > L.limitGroupServices || !services.every(s => typeof s === 'number' && idOf(s))) {
    fields.services = `Choose 2 to ${L.limitGroupServices} services.`;
  }
  const limits = {maxPerDay: null, maxPerWeek: null, maxPerMonth: null} as Pick<LimitGroup, 'maxPerDay' | 'maxPerWeek' | 'maxPerMonth'>;
  for (const [key, period] of [['maxPerDay', 'a day'], ['maxPerWeek', 'a week'], ['maxPerMonth', 'a month']] as const) {
    const n = v[key];
    if (n === undefined || n === null || n === '') continue;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < L.meetingLimit.min || n > L.meetingLimit.max) {
      fields[key] = `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings ${period}, or leave it empty.`;
    } else limits[key] = n;
  }
  if (!Object.keys(fields).length && !limits.maxPerDay && !limits.maxPerWeek && !limits.maxPerMonth) fields.maxPerDay = 'Give at least one limit.';
  let hostId: number | undefined;
  if (v.hostId !== undefined && v.hostId !== null) {
    if (typeof v.hostId !== 'number' || !idOf(v.hostId)) fields.hostId = 'Choose a host.';
    else hostId = v.hostId;
  }
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : {hostId, services: services as number[], limits};
});

/** The services a host has: their own, and the team ones they are in. */
export const servicesWhere = (hostId: number): Prisma.AppointmentWhereInput => ({OR: [{hostId, assignment: 'SINGLE'}, {assignment: {not: 'SINGLE'}, pool: {some: {userId: hostId}}}]});

const hostHasAll = async (db: PrismaClient, reach: Reach, hostId: number, services: number[]) =>
  (await db.appointment.count({where: {id: {in: services}, ...servicesWhere(hostId), ...servicesOfHostSeen(reach, hostId)}})) === services.length;
const NOT_THEIRS = {services: 'Choose services this host takes bookings for.'};

const groupSelect = {
  id: true,
  hostId: true,
  maxPerDay: true,
  maxPerWeek: true,
  maxPerMonth: true,
  services: {select: {appointment: {select: {id: true, title: true}}}, orderBy: {appointmentId: 'asc'}, take: L.limitGroupServices},
} satisfies Prisma.LimitGroupSelect;
const toGroup = (g: Prisma.LimitGroupGetPayload<{select: typeof groupSelect}>): LimitGroup => ({
  id: g.id,
  services: g.services.map(s => s.appointment),
  maxPerDay: g.maxPerDay,
  maxPerWeek: g.maxPerWeek,
  maxPerMonth: g.maxPerMonth,
});

/** Of somebody in their team, only the limits whose services they may all know about (`reach.ts`). */
const seenLimits = (reach: Reach, hostId: number): Prisma.LimitGroupWhereInput =>
  reach.all || reach.me === hostId ? {} : {services: {none: {appointment: {NOT: servicesOfHostSeen(reach, hostId)}}}};

/** The limit `id` when this person may change it: theirs, their team's, or anyone's with `site:appointment:manage`. */
async function mine(c: Context, db: PrismaClient): Promise<{id: number; hostId: number; services: {appointmentId: number}[]} | null> {
  const id = idOf(c.req.param('id'));
  const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
  return id
    ? db.limitGroup.findFirst({
        where: {id, ...(reach.all ? {} : {OR: [{hostId: reach.me}, {hostId: {in: [...reach.hosts]}, ...seenLimits(reach, 0)}]})},
        select: {id: true, hostId: true, services: {select: {appointmentId: true}, take: L.limitGroupServices}},
      })
    : null;
}

const clear = (db: PrismaClient, services: number[]) => clearAppointmentCaches(db, {id: {in: services}});

export const limitGroupRoutes = new Hono()
  .get('/', hostQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const hostId = await limitsHost(c, db, c.req.valid('query').hostId, true);
    if (!hostId) return c.json(problem('not_found', 'No such host.'), 404);
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    const [rows, services] = await Promise.all([
      db.limitGroup.findMany({where: {hostId, ...seenLimits(reach, hostId)}, select: groupSelect, orderBy: {id: 'asc'}, take: L.limitGroups}),
      db.appointment.findMany({where: {...servicesWhere(hostId), ...servicesOfHostSeen(reach, hostId)}, select: {id: true, title: true}, orderBy: [{title: 'asc'}, {id: 'asc'}], take: 200}),
    ]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({hostId, items: rows.map(toGroup), services} satisfies LimitGroups);
  })

  .post('/', groupBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {hostId: asked, services, limits} = c.req.valid('json');
    const db = c.var.db;
    const hostId = await limitsHost(c, db, asked);
    if (!hostId) return c.json(problem('not_found', 'No such host.'), 404);
    if (!(await hostHasAll(db, await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), hostId, services))) return c.json(invalid(NOT_THEIRS), 422);
    const row = await db.$transaction(async tx => {
      // Two presses at once can't pass the most a host keeps.
      await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${hostId} FOR NO KEY UPDATE`;
      if ((await tx.limitGroup.count({where: {hostId}})) >= L.limitGroups) return null;
      return tx.limitGroup.create({data: {hostId, ...limits, services: {create: services.map(appointmentId => ({appointmentId}))}}, select: groupSelect});
    });
    if (!row) return c.json(problem('too_many_limits', `A host keeps at most ${L.limitGroups} of these. Change or delete one first.`), 409);
    await Promise.all([
      clear(db, services),
      audit(db, {actorUserId: c.var.viewer.id, action: 'limit_group_created', target: ['limit_group', row.id], meta: {hostId, services: services.length, ...limits}}),
    ]);
    return c.json({group: toGroup(row)}, 201);
  })

  .put('/:id', groupBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {services, limits} = c.req.valid('json');
    const db = c.var.db;
    const found = await mine(c, db);
    if (!found) return notFound(c);
    if (!(await hostHasAll(db, await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), found.hostId, services))) return c.json(invalid(NOT_THEIRS), 422);
    const row = await db.$transaction(async tx => {
      const locked = await tx.$queryRaw<unknown[]>`SELECT 1 FROM "limit_groups" WHERE "id" = ${found.id} FOR UPDATE`;
      if (!locked.length) return null;
      return tx.limitGroup.update({
        where: {id: found.id},
        data: {...limits, services: {deleteMany: {}, create: services.map(appointmentId => ({appointmentId}))}},
        select: groupSelect,
      });
    });
    if (!row) return notFound(c);
    await Promise.all([
      clear(db, [...new Set([...services, ...found.services.map(s => s.appointmentId)])]),
      audit(db, {actorUserId: c.var.viewer.id, action: 'limit_group_changed', target: ['limit_group', row.id], meta: {hostId: found.hostId, services: services.length, ...limits}}),
    ]);
    return c.json({group: toGroup(row)});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const found = await mine(c, db);
    if (!found) return notFound(c);
    await db.limitGroup.deleteMany({where: {id: found.id}});
    await Promise.all([
      clear(db, found.services.map(s => s.appointmentId)),
      audit(db, {actorUserId: c.var.viewer.id, action: 'limit_group_deleted', target: ['limit_group', found.id], meta: {hostId: found.hostId}}),
    ]);
    return c.json({ok: true});
  });
