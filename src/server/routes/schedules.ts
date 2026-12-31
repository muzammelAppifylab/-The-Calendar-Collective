import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L, type ScheduleDetail, type ScheduleSummary} from '../../lib/booking';
import type {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {PERMISSIONS} from '../permissions';
import {peopleOf, readReachOf, reachesHost, reachOf} from '../reach';
import {requireReadOr} from '../read-access';
import {daysBetween, isCalendarDate, isTimeZone, type Trip} from '../slots';
import {clearAppointmentCaches, hoursOut, overrideData, parseDateOverrides, parseWeeklyHours, tripOf, tripSelect, type OverrideRow, type WeeklyRow} from './appointments';

/**
 * Availability schedules: a host's named weekly hours + date overrides in one time zone. Appointments
 * LINK to one (`appointments.schedule_id`), so editing it changes every appointment that uses it: a
 * save clears the cached view of each of them (`clearAppointmentCaches`). docs/API.md has every
 * request and answer.
 *
 * Holders of `site:schedule:manage` (every host's) or `site:schedule:manage_own` (their own); the GETs also
 * `site:setup:read` (every host's, read-only):
 *   GET    /site-api/schedules?ownerId=     a host's schedules (default: mine), the default first
 *   GET    /site-api/schedules/:id
 *   POST   /site-api/schedules              {ownerId?, name, timezone, isDefault?, weeklyHours, dateOverrides, trips?}
 *   PATCH  /site-api/schedules/:id          any of those but ownerId; hours given = replaced; `seen` (its `updatedAt`): 409 `changed` when it was saved since
 *   DELETE /site-api/schedules/:id          409 `schedule_in_use` while an appointment links it
 * Another host's schedule (without `manage`) is a 404, never a 403: no oracle.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/** Whose availability the viewer reaches (`reach.ts`): a GET (`reading`) counts `site:setup:read` too. */
const scheduleReach = (c: Context, reading: boolean) =>
  reading ? readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE) : reachOf(c, PERMISSIONS.SCHEDULE_MANAGE);

/**
 * Whose schedules or time off a request is about: mine by default; another user only for holders of
 * `site:schedule:manage` (all; on a GET, `reading`, `site:setup:read` too) and for an admin of that person's team, and
 * only an active user. Anything else is null: the route answers 404.
 */
export async function ownerFor(c: Context, db: PrismaClient, asked: number | undefined, reading = false): Promise<number | null> {
  const me = (c.var as {viewer: Viewer}).viewer.id!;
  if (asked === undefined || asked === me) return me;
  if (!reachesHost(await scheduleReach(c, reading), asked)) return null;
  const user = await db.user.findFirst({where: {id: asked, status: 'active'}, select: {id: true}});
  return user?.id ?? null;
}

/**
 * Which rows the viewer may manage: every host's (`all`, `site:schedule:manage`) or only those of `people` (themselves,
 * and the teams they are an admin of). A GET (`reading`) sees every host's with `site:setup:read` too; a write never does.
 */
export async function ownScope(c: Context, reading = false): Promise<{all: boolean; people: number[]}> {
  const reach = await scheduleReach(c, reading);
  return {all: reach.all, people: peopleOf(reach)};
}

/** `?ownerId=` / `?hostId=`: absent = mine; anything but an id is a 404. */
export const ownerQuery = (key: 'ownerId' | 'hostId') =>
  validator('query', (value, c) => {
    const raw = value[key];
    const cursor = typeof value.cursor === 'string' ? value.cursor : '';
    if (raw === undefined || raw === '') return {owner: undefined, cursor};
    const owner = idOf(raw);
    return owner ? {owner, cursor} : c.json(problem('not_found', 'No such host.'), 404);
  });

interface ScheduleInput {
  ownerId?: number;
  name?: string;
  timezone?: string;
  isDefault?: boolean;
  weeklyHours?: WeeklyRow[];
  dateOverrides?: OverrideRow[];
  trips?: Trip[];
  /** The `updatedAt` it was read with: refused when somebody saved it since. Left out = not checked. */
  seen?: string;
}

/** Trips as sent (`[{from, until, timezone}]`): real dates in order, a real zone, and never two on one day. */
function parseTrips(raw: unknown, fields: Fields): Trip[] | undefined {
  if (!Array.isArray(raw) || raw.length > L.trips) {
    fields.trips = `Add at most ${L.trips} trips.`;
    return undefined;
  }
  const out: Trip[] = [];
  for (const t of raw as (Partial<Trip> | null)[]) {
    if (!isCalendarDate(t?.from) || !isCalendarDate(t.until) || t.until < t.from || daysBetween(t.from, t.until) > 366) fields.trips = 'Each trip needs a first day, and a last day that is not before it.';
    else if (!isTimeZone(t.timezone)) fields.trips = 'Choose the time zone of each trip.';
    else out.push({from: t.from, until: t.until, timezone: t.timezone});
    if (fields.trips) return undefined;
  }
  out.sort((a, b) => (a.from < b.from ? -1 : 1));
  if (out.some((t, i) => i > 0 && t.from <= out[i - 1]!.until)) {
    fields.trips = 'Two trips can’t be on the same day.';
    return undefined;
  }
  return out;
}
const tripData = (trips: Trip[]) => trips.map(t => ({fromDate: new Date(`${t.from}T00:00:00Z`), untilDate: new Date(`${t.until}T00:00:00Z`), timezone: t.timezone}));

/** Checks a create (`partial = false`) or an edit (`partial = true`) field by field. Pure. */
export function parseSchedule(raw: unknown, partial: boolean): {input: ScheduleInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const input: ScheduleInput = {};
  const fields: Fields = {};
  const has = (key: string) => v[key] !== undefined;
  const need = (key: string) => has(key) || !partial;

  if (!partial && v.ownerId !== undefined && v.ownerId !== null) {
    if (typeof v.ownerId !== 'number' || !Number.isSafeInteger(v.ownerId) || v.ownerId < 1) fields.ownerId = 'Choose a host.';
    else input.ownerId = v.ownerId;
  }
  if (need('name')) {
    const name = typeof v.name === 'string' ? v.name.trim() : '';
    if (!name || name.length > L.scheduleName) fields.name = `A name needs 1 to ${L.scheduleName} characters.`;
    else input.name = name;
  }
  if (need('timezone')) {
    const tz = v.timezone ?? 'UTC';
    if (!isTimeZone(tz)) fields.timezone = 'Choose a time zone, like Europe/London.';
    else input.timezone = tz;
  }
  if (has('isDefault')) {
    if (typeof v.isDefault !== 'boolean') fields.isDefault = 'Choose yes or no.';
    else input.isDefault = v.isDefault;
  }
  if (need('weeklyHours')) {
    const out = parseWeeklyHours(v.weeklyHours, fields);
    if (out) input.weeklyHours = out;
  }
  if (need('dateOverrides')) {
    const out = parseDateOverrides(v.dateOverrides, fields);
    if (out) input.dateOverrides = out;
  }
  if (has('trips')) {
    const out = parseTrips(v.trips, fields);
    if (out) input.trips = out;
  }
  if (partial && typeof v.seen === 'string') input.seen = v.seen;
  return {input, fields};
}

const scheduleBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const {input, fields} = parseSchedule(value, partial);
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    return input;
  });

const summarySelect = {
  id: true,
  ownerId: true,
  name: true,
  timezone: true,
  isDefault: true,
  updatedAt: true,
  // How many appointments link it, in the same query (a subquery on `appointments_schedule_id_idx`).
  _count: {select: {appointments: true}},
} satisfies Prisma.AvailabilityScheduleSelect;

const detailSelect = {
  ...summarySelect,
  weeklyHours: {select: {weekday: true, startMin: true, endMin: true}, orderBy: [{weekday: 'asc' as const}, {startMin: 'asc' as const}], take: L.weeklyHours},
  dateOverrides: {select: {date: true, startMin: true, endMin: true}, orderBy: [{date: 'asc' as const}, {startMin: 'asc' as const}], take: L.dateOverrides},
  trips: {select: tripSelect, orderBy: {fromDate: 'asc' as const}, take: L.trips},
} satisfies Prisma.AvailabilityScheduleSelect;

type SummaryRow = Prisma.AvailabilityScheduleGetPayload<{select: typeof summarySelect}>;
type DetailRow = Prisma.AvailabilityScheduleGetPayload<{select: typeof detailSelect}>;

const toSummary = (row: SummaryRow): ScheduleSummary => ({
  id: row.id,
  ownerId: row.ownerId,
  name: row.name,
  timezone: row.timezone,
  isDefault: row.isDefault,
  appointmentCount: row._count.appointments,
  updatedAt: row.updatedAt.toISOString(),
});

const toDetail = (row: DetailRow): ScheduleDetail => ({...toSummary(row), ...hoursOut(row), trips: row.trips.map(tripOf)});

const notFound = (c: Context) => c.json(problem('not_found', 'No such schedule.'), 404);

/** Two of one host with the same name can't be told apart where one is picked. */
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const nameTaken = (c: Context) => c.json(invalid({name: 'Another schedule has this name. Choose a different one.'}), 422);

const isUnique = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';

export const scheduleRoutes = new Hono()
  .get('/', ownerQuery('ownerId'), withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const owner = await ownerFor(c, c.var.db, c.req.valid('query').owner, true);
    if (!owner) return c.json(problem('not_found', 'No such host.'), 404);
    // Bounded by the per-host cap (`schedulesPerHost`), so one page. Index: (owner_id, id).
    const rows = await c.var.db.availabilitySchedule.findMany({
      where: {ownerId: owner},
      select: summarySelect,
      orderBy: [{isDefault: 'desc'}, {id: 'asc'}],
      take: L.schedulesPerHost,
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.map(toSummary)});
  })

  .get('/:id', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const {all, people} = await ownScope(c, true);
    const row = id ? await c.var.db.availabilitySchedule.findFirst({where: {id, ...(all ? {} : {ownerId: {in: people}})}, select: detailSelect}) : null;
    if (!row) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json({schedule: toDetail(row)});
  })

  .post('/', scheduleBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const owner = await ownerFor(c, db, input.ownerId);
    if (!owner) return c.json(problem('not_found', 'No such host.'), 404);
    const existing = await db.availabilitySchedule.findMany({where: {ownerId: owner}, select: {id: true, name: true, isDefault: true}, take: L.schedulesPerHost});
    if (existing.length >= L.schedulesPerHost) {
      return c.json(problem('too_many_schedules', `A host keeps at most ${L.schedulesPerHost} schedules. Delete one first.`), 409);
    }
    if (existing.some(s => sameName(s.name, input.name!))) return nameTaken(c);
    // A host's first schedule is their default; making another the default unsets the old one.
    const isDefault = input.isDefault === true || !existing.some(s => s.isDefault);
    const create = db.availabilitySchedule.create({
      data: {
        ownerId: owner,
        name: input.name!,
        timezone: input.timezone!,
        isDefault,
        weeklyHours: {create: input.weeklyHours ?? []},
        dateOverrides: {create: overrideData(input.dateOverrides ?? [])},
        trips: {create: tripData(input.trips ?? [])},
      },
      select: detailSelect,
    });
    let row;
    try {
      row = isDefault
        ? (await db.$transaction([db.availabilitySchedule.updateMany({where: {ownerId: owner, isDefault: true}, data: {isDefault: false}}), create]))[1]
        : await create;
    } catch (error) {
      // Two defaults at once (`availability_schedules_owner_default_key`): the other save won.
      if (isUnique(error)) return c.json(problem('conflict', 'Another change to these schedules just happened. Try again.'), 409);
      throw error;
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'schedule_created', target: ['schedule', row.id], meta: {ownerId: owner}});
    return c.json({schedule: toDetail(row)}, 201);
  })

  .patch('/:id', scheduleBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const {all, people} = await ownScope(c);
    const found = id ? await db.availabilitySchedule.findFirst({where: {id, ...(all ? {} : {ownerId: {in: people}})}, select: {id: true, ownerId: true, name: true, isDefault: true}}) : null;
    if (!found) return notFound(c);
    if (input.isDefault === false && found.isDefault) {
      return c.json(invalid({isDefault: 'Make another schedule the default instead.'}), 422);
    }
    // Only a new name is checked: two that already share one can still change their hours.
    if (input.name !== undefined && !sameName(input.name, found.name)) {
      const others = await db.availabilitySchedule.findMany({where: {ownerId: found.ownerId, id: {not: found.id}}, select: {name: true}, take: L.schedulesPerHost});
      if (others.some(s => sameName(s.name, input.name!))) return nameTaken(c);
    }
    // Hours given = replaced as a whole.
    const update = {
      where: {id: found.id},
      data: {
        // Said here: Prisma leaves it as it is when only the lists change.
        updatedAt: new Date(),
        ...(input.name !== undefined ? {name: input.name} : {}),
        ...(input.timezone !== undefined ? {timezone: input.timezone} : {}),
        ...(input.isDefault ? {isDefault: true} : {}),
        ...(input.weeklyHours ? {weeklyHours: {deleteMany: {}, create: input.weeklyHours}} : {}),
        ...(input.dateOverrides ? {dateOverrides: {deleteMany: {}, create: overrideData(input.dateOverrides)}} : {}),
        ...(input.trips ? {trips: {deleteMany: {}, create: tripData(input.trips)}} : {}),
      },
      select: detailSelect,
    } satisfies Prisma.AvailabilityScheduleUpdateArgs;
    let row;
    try {
      row = await db.$transaction(async tx => {
        // Their schedules' rows first, always in one order: a second save waits here, then sees what the first one wrote.
        const locked = await tx.$queryRaw<{id: number; updated_at: Date}[]>`SELECT "id", "updated_at" FROM "availability_schedules" WHERE "owner_id" = ${found.ownerId} ORDER BY "id" FOR UPDATE`;
        const now = locked.find(s => s.id === found.id);
        if (!now) return 'gone' as const;
        if (input.seen !== undefined && input.seen !== new Date(now.updated_at).toISOString()) return 'changed' as const;
        if (input.isDefault && !found.isDefault) await tx.availabilitySchedule.updateMany({where: {ownerId: found.ownerId, isDefault: true}, data: {isDefault: false}});
        return tx.availabilitySchedule.update(update);
      });
    } catch (error) {
      if (isUnique(error)) return c.json(problem('conflict', 'Another change to these schedules just happened. Try again.'), 409);
      throw error;
    }
    if (row === 'gone') return notFound(c);
    if (row === 'changed') return c.json(problem('changed', 'Somebody changed this schedule since you opened it. Load the newest, then make your change again.'), 409);
    // Every appointment using it now has other hours: clear each cached view (bounded, see the helper).
    await clearAppointmentCaches(db, {scheduleId: found.id});
    return c.json({schedule: toDetail(row)});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const {all, people} = await ownScope(c);
    const found = id ? await db.availabilitySchedule.findFirst({where: {id, ...(all ? {} : {ownerId: {in: people}})}, select: summarySelect}) : null;
    if (!found) return notFound(c);
    const inUse = () =>
      c.json(problem('schedule_in_use', 'Appointments use this schedule. Give them other hours first, then delete it.'), 409);
    if (found._count.appointments > 0) return inUse();
    try {
      const gone = await db.$transaction(async tx => {
        // The same rows in the same order as a save (PATCH), so the two never wait for each other.
        const locked = await tx.$queryRaw<{id: number; is_default: boolean}[]>`SELECT "id", "is_default" FROM "availability_schedules" WHERE "owner_id" = ${found.ownerId} ORDER BY "id" FOR UPDATE`;
        const now = locked.find(s => s.id === found.id);
        if (!now) return true;
        await tx.availabilitySchedule.delete({where: {id: found.id}, select: {id: true}});
        // Deleting the default hands it to the host's oldest other schedule.
        const next = now.is_default ? locked.find(s => s.id !== found.id) : undefined;
        if (next) await tx.availabilitySchedule.update({where: {id: next.id}, data: {isDefault: true}, select: {id: true}});
        return false;
      });
      if (gone) return notFound(c);
    } catch (error) {
      // P2003: an appointment linked it since the check (Restrict).
      if ((error as {code?: unknown} | null)?.code === 'P2003') return inUse();
      throw error;
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'schedule_deleted', target: ['schedule', found.id], meta: {ownerId: found.ownerId, name: found.name}});
    return c.json({ok: true});
  });
