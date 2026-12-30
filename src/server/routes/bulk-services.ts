import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import {type Assignment, BOOKING_LIMITS as L} from '../../lib/booking';
import {SERVICE_ACTIONS, type ServiceAction, type ServicesDone} from '../../lib/bulk-services';
import {audit} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import {requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {managedProblems, managedSelect} from '../managed';
import {pausedSql} from '../paused';
import {PERMISSIONS} from '../permissions';
import {reachOf, servicesOfWho} from '../reach';
import {clearAddresses, HAS_BOOKINGS, poolProblems, undeletable} from './appointments';
import {dropBanners} from './banners';
import {idOf, invalid} from './bookings';

/**
 *   POST /site-api/appointments/manage/bulk   {ids, action}: one action on many services (docs/API.md)
 *
 * The rules are those of `PATCH` and `DELETE /appointments/manage/:id`, asked of each; the ones that can't are named with why.
 */
const bulkBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const ids = Array.isArray(v.ids) ? [...new Set(v.ids)] : [];
  if (!ids.length || ids.length > L.bulk || !ids.every((id): id is number => typeof id === 'number' && idOf(id) !== undefined)) {
    return c.json(invalid({ids: `Choose 1 to ${L.bulk} appointments.`}), 422);
  }
  if (!SERVICE_ACTIONS.some(a => a === v.action)) return c.json(invalid({action: 'Choose what to do.'}), 422);
  return {ids: ids.sort((a, b) => a - b), action: v.action as ServiceAction};
});

const CHANGE = {publish: {status: 'LIVE'}, draft: {status: 'DRAFT'}, pause: {paused: true}, resume: {paused: false, pausedUntil: null}} as const;

const rowSelect = {
  id: true,
  slug: true,
  hostId: true,
  groupId: true,
  assignment: true,
  capacity: true,
  bannerFileId: true,
  pool: {select: {active: true, fixed: true}, take: L.poolHosts},
  bookings: {select: {id: true}, take: 1},
  ...managedSelect,
} satisfies Prisma.AppointmentSelect;
type Row = Prisma.AppointmentGetPayload<{select: typeof rowSelect}>;

/** Why this one is left alone; null = it can be done. */
function refusal(row: Row, action: ServiceAction): string | null {
  if (action === 'delete') return (undeletable(row) ?? (row.bookings.length ? HAS_BOOKINGS : null))?.message ?? null;
  const fields = {...managedProblems(row, {...CHANGE[action]}, row), ...poolProblems(row.assignment as Assignment, row.capacity, row.pool, false)};
  return Object.values(fields)[0] ?? null;
}

export const bulkServiceRoutes = new Hono().post('/', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), bulkBody, withDb, async c => {
  const db = c.var.db;
  const {ids, action} = c.req.valid('json');
  const mine: Prisma.AppointmentWhereInput = {AND: [{id: {in: ids}}, servicesOfWho(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE))]};
  const {rows, done, skipped} = await db.$transaction(async tx => {
    // Only theirs are locked, in order: a booking being made, or an edit, is finished before its service is looked at.
    const found = await tx.appointment.findMany({where: mine, select: {id: true}, take: L.bulk});
    if (found.length) {
      const locked = found.map(r => r.id);
      if (action === 'delete') await tx.$queryRaw`SELECT "id" FROM "appointments" WHERE "id" = ANY(${locked}::int[]) ORDER BY "id" FOR UPDATE`;
      else await tx.$queryRaw`SELECT "id" FROM "appointments" WHERE "id" = ANY(${locked}::int[]) ORDER BY "id" FOR NO KEY UPDATE`;
    }
    const rows = found.length ? await tx.appointment.findMany({where: mine, select: rowSelect, take: L.bulk}) : [];
    const byId = new Map(rows.map(r => [r.id, r]));
    const done: number[] = [];
    const skipped: ServicesDone['skipped'] = [];
    for (const id of ids) {
      const row = byId.get(id);
      const reason = row ? refusal(row, action) : 'No such appointment.';
      if (reason) skipped.push({id, reason});
      else done.push(id);
    }
    if (done.length) {
      if (action === 'delete') await tx.appointment.deleteMany({where: {id: {in: done}}});
      // Nobody sees the words saved from an earlier pause here, so clients don't read them again. One that is paused already keeps its own.
      else if (action === 'pause') {
        await tx.$executeRaw`
          UPDATE "appointments" SET "paused" = true, "paused_until" = NULL, "paused_text" = '', "texts" = "texts" - 'pausedText', "updated_at" = now()
          WHERE "id" = ANY(${done}::int[]) AND NOT ${pausedSql()}`;
      } else await tx.appointment.updateMany({where: {id: {in: done}}, data: CHANGE[action]});
    }
    return {rows: rows.filter(r => done.includes(r.id)), done, skipped};
  });
  if (done.length) {
    await Promise.all([
      clearAddresses(rows.map(r => r.slug)),
      audit(db, {actorUserId: c.var.viewer.id, action: `appointments_${action}`, target: ['appointment', done[0]!], meta: {services: done.length, ids: done.map(String)}}),
    ]);
    const banners = action === 'delete' ? rows.flatMap(r => r.bannerFileId ?? []) : [];
    if (banners.length) background(c, dropBanners(db, c.req.url, banners));
  }
  return c.json({done, skipped} satisfies ServicesDone);
});
