import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L, type TimeOff, type TimeOffBookings, type TimeOffPage} from '../../lib/booking';
import {Prisma} from '../../generated/prisma/client';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {ownerFor, ownerQuery, ownScope} from './schedules';

/**
 * Host time off: time a host can't be booked, on every appointment they host (`busy_blocks`, kind 1).
 * The slot read and the booking check read these live on their GiST index (no cache to clear): a
 * slot inside one is not offered, and booking or moving a booking into one is a 409 `slot_unavailable`.
 * Bookings already made in that time stay; the host cancels them if they want to.
 *
 * Holders of `site:schedule:manage` (every host's) or `site:schedule:manage_own` (their own); the GET also
 * `site:setup:read` (every host's, read-only):
 *   GET    /site-api/time-off?hostId=&cursor=   a host's time off still to come (default: mine), by start
 *   GET    /site-api/time-off/bookings?hostId=&startsAt=&endsAt=   the bookings already in that time
 *   POST   /site-api/time-off                   {hostId?, startsAt, endsAt, note?}
 *   PATCH  /site-api/time-off/:id               any of startsAt, endsAt, note
 *   DELETE /site-api/time-off/:id
 * Another host's time off (without `manage`) is a 404, never a 403.
 */

const PAGE_SIZE = 50;
const DAY_MS = 86_400_000;
const TIME_OFF = 1;

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/** An ISO 8601 instant with its zone (`2026-12-24T09:00:00Z`, `…+06:00`), or null. */
function instantOf(value: unknown): Date | null {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

interface TimeOffInput {
  hostId?: number;
  startsAt?: Date;
  endsAt?: Date;
  note?: string | null;
}

/** Checks a create (`partial = false`) or an edit (`partial = true`) field by field. Pure. */
export function parseTimeOff(raw: unknown, partial: boolean): {input: TimeOffInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const input: TimeOffInput = {};
  const fields: Fields = {};
  const need = (key: string) => v[key] !== undefined || !partial;
  if (!partial && v.hostId !== undefined && v.hostId !== null) {
    if (typeof v.hostId !== 'number' || !Number.isSafeInteger(v.hostId) || v.hostId < 1) fields.hostId = 'Choose a host.';
    else input.hostId = v.hostId;
  }
  for (const key of ['startsAt', 'endsAt'] as const) {
    if (!need(key)) continue;
    const at = instantOf(v[key]);
    if (!at) fields[key] = key === 'startsAt' ? 'Give a start date and time.' : 'Give an end date and time.';
    else input[key] = at;
  }
  if (v.note !== undefined) {
    if (v.note === null || v.note === '') input.note = null;
    else if (typeof v.note !== 'string' || v.note.trim().length > L.timeOffNote) fields.note = `A note needs at most ${L.timeOffNote} characters.`;
    else input.note = v.note.trim() || null;
  }
  return {input, fields};
}

/** The whole block's rules, once the start and end are known (an edit merges the stored ones in). */
function rangeProblem(startsAt: Date, endsAt: Date, now: Date): Fields | null {
  if (endsAt.getTime() <= startsAt.getTime()) return {endsAt: 'The end must be after the start.'};
  if (endsAt.getTime() - startsAt.getTime() > L.timeOffMaxDays * DAY_MS) return {endsAt: `Time off lasts at most ${L.timeOffMaxDays} days at a time.`};
  if (endsAt.getTime() <= now.getTime()) return {endsAt: 'The end has passed. Choose time still to come.'};
  return null;
}

const timeOffBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const {input, fields} = parseTimeOff(value, partial);
    if (!partial && !Object.keys(fields).length) Object.assign(fields, rangeProblem(input.startsAt!, input.endsAt!, new Date()) ?? {});
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    return input;
  });

type Row = {id: bigint; host_id: number; starts_at: Date; ends_at: Date; note: string | null};

const toTimeOff = (r: Row): TimeOff => ({
  id: Number(r.id),
  hostId: r.host_id,
  startsAt: new Date(r.starts_at).toISOString(),
  endsAt: new Date(r.ends_at).toISOString(),
  note: r.note,
});

const select = {id: true, hostId: true, startsAt: true, endsAt: true, note: true} as const;
const fromPrisma = (r: {id: bigint; hostId: number; startsAt: Date; endsAt: Date; note: string | null}): TimeOff =>
  toTimeOff({id: r.id, host_id: r.hostId, starts_at: r.startsAt, ends_at: r.endsAt, note: r.note});

/** `?cursor=<start ms>.<id>` (the last row of the previous page), or null. */
function cursorOf(raw: string): {start: Date; id: bigint} | null {
  const m = /^(\d{1,15})\.(\d{1,18})$/.exec(raw);
  return m ? {start: new Date(Number(m[1])), id: BigInt(m[2]!)} : null;
}

const notFound = (c: Context) => c.json(problem('not_found', 'No such time off.'), 404);

/** `?hostId=&startsAt=&endsAt=`: the time somebody is about to take off, checked as a create is. */
const spanQuery = validator('query', (value, c) => {
  const owner = value.hostId ? idOf(value.hostId) : undefined;
  if (value.hostId && !owner) return c.json(problem('not_found', 'No such host.'), 404);
  const {input, fields} = parseTimeOff({startsAt: value.startsAt, endsAt: value.endsAt}, false);
  if (!Object.keys(fields).length) Object.assign(fields, rangeProblem(input.startsAt!, input.endsAt!, new Date()) ?? {});
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : {owner, startsAt: input.startsAt!, endsAt: input.endsAt!};
});

export const timeOffRoutes = new Hono()
  // Read before saving: what the host still has to move or cancel. Names only for whoever may read those bookings.
  .get('/bookings', spanQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const {owner: asked, startsAt, endsAt} = c.req.valid('query');
    const [host, reads] = await Promise.all([ownerFor(c, c.var.db, asked), permissionScope(c, PERMISSIONS.BOOKING_READ)]);
    if (!host) return c.json(problem('not_found', 'No such host.'), 404);
    const named = reads === 'all' || (reads === 'own' && host === c.var.viewer.id);
    // On the hosts' intervals index (`booking_hosts_no_overlap`), then the meeting's own time without its buffers.
    const rows = await c.var.db.$queryRaw<{id: number; starts_at: Date; ends_at: Date; title: string; name: string}[]>`
      SELECT b."id", b."starts_at", b."ends_at", a."title", trim(b."first_name" || ' ' || b."last_name") AS name
      FROM "booking_hosts" h JOIN "bookings" b ON b."id" = h."booking_id" JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE h."host_id" = ${host} AND h."active" AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${startsAt}, ${endsAt})
        AND b."status" = 'CONFIRMED' AND b."starts_at" < ${endsAt} AND b."ends_at" > GREATEST(${startsAt}::timestamptz, now())
      ORDER BY b."starts_at", b."id" LIMIT 100`;
    const answer: TimeOffBookings = {
      total: rows.length,
      items: rows.slice(0, 10).map(r => ({
        id: r.id,
        startsAt: new Date(r.starts_at).toISOString(),
        endsAt: new Date(r.ends_at).toISOString(),
        title: r.title,
        name: named ? r.name || 'A client' : null,
      })),
    };
    c.header('Cache-Control', 'private, no-store');
    return c.json(answer);
  })

  .get('/', ownerQuery('hostId'), withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const {owner: asked, cursor: rawCursor} = c.req.valid('query');
    const host = await ownerFor(c, c.var.db, asked, true);
    if (!host) return c.json(problem('not_found', 'No such host.'), 404);
    const cursor = cursorOf(rawCursor);
    // Keyset by (start, id) over the host's blocks still to come, on `busy_blocks_host_range_idx`.
    const rows = await c.var.db.$queryRaw<Row[]>`
      SELECT "id", "host_id", "starts_at", "ends_at", "note" FROM "busy_blocks"
      WHERE "host_id" = ${host} AND "kind" = ${TIME_OFF} AND tstzrange("starts_at", "ends_at") && tstzrange(now(), NULL)
        ${cursor ? Prisma.sql`AND ("starts_at", "id") > (${cursor.start}::timestamptz, ${cursor.id}::bigint)` : Prisma.empty}
      ORDER BY "starts_at", "id"
      LIMIT ${PAGE_SIZE + 1}`;
    const items = rows.slice(0, PAGE_SIZE).map(toTimeOff);
    const last = items.at(-1);
    const answer: TimeOffPage = {items, nextCursor: rows.length > PAGE_SIZE && last ? `${Date.parse(last.startsAt)}.${last.id}` : null};
    c.header('Cache-Control', 'private, no-store');
    return c.json(answer);
  })

  .post('/', timeOffBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const host = await ownerFor(c, c.var.db, input.hostId);
    if (!host) return c.json(problem('not_found', 'No such host.'), 404);
    // ONE statement: the per-host cap on blocks still to come is checked in the insert (bounded count).
    const [row] = await c.var.db.$queryRaw<Row[]>`
      INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "note", "updated_at")
      SELECT ${host}, ${TIME_OFF}, ${input.startsAt}, ${input.endsAt}, ${input.note ?? null}, now()
      WHERE (
        SELECT count(*) FROM (
          SELECT 1 FROM "busy_blocks"
          WHERE "host_id" = ${host} AND "kind" = ${TIME_OFF} AND tstzrange("starts_at", "ends_at") && tstzrange(now(), NULL)
          LIMIT ${L.timeOffPerHost}
        ) x
      ) < ${L.timeOffPerHost}
      RETURNING "id", "host_id", "starts_at", "ends_at", "note"`;
    if (!row) return c.json(problem('too_much_time_off', `A host keeps at most ${L.timeOffPerHost} upcoming blocks of time off. Delete some first.`), 409);
    return c.json({timeOff: toTimeOff(row)}, 201);
  })

  .patch('/:id', timeOffBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const id = idOf(c.req.param('id'));
    const {all, me} = await ownScope(c);
    const where = {id: BigInt(id ?? 0), kind: TIME_OFF, ...(all ? {} : {hostId: me})};
    const found = id ? await c.var.db.busyBlock.findFirst({where, select}) : null;
    if (!found) return notFound(c);
    const problemFields = rangeProblem(input.startsAt ?? found.startsAt, input.endsAt ?? found.endsAt, new Date());
    if (problemFields) return c.json(invalid(problemFields), 422);
    const row = await c.var.db.busyBlock.update({
      where: {id: found.id},
      data: {
        ...(input.startsAt ? {startsAt: input.startsAt} : {}),
        ...(input.endsAt ? {endsAt: input.endsAt} : {}),
        ...(input.note !== undefined ? {note: input.note} : {}),
      },
      select,
    });
    return c.json({timeOff: fromPrisma(row)});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const {all, me} = await ownScope(c);
    const {count} = id ? await c.var.db.busyBlock.deleteMany({where: {id: BigInt(id), kind: TIME_OFF, ...(all ? {} : {hostId: me})}}) : {count: 0};
    if (!count) return notFound(c);
    return c.json({ok: true});
  });
