import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {type DirectExport, EXPORT_KINDS, type ExportKind, type ExportStatus} from '../../lib/exports';
import {audit} from '../../platform/auth';
import {sendJob} from '../../platform/background';
import type {PrismaClient} from '../../platform/db';
import {fileUrl} from '../../platform/files';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {
  EXPORT_STALE_MINUTES as STALE_MINUTES,
  EXPORT_STOPPED as STOPPED,
  type ExportRow,
  EXPORTS_LIST,
  exportFileName,
  exportNow,
  hostedAppointments,
  loadExport,
  newestExport,
  statusOf,
} from '../exports';
import {PERMISSIONS} from '../permissions';
import {groupReach, reachKey} from '../reach';
import {isTimeZone} from '../slots';
import {overLimit, tooMany} from './bookings';
import {parseAdminFilter} from '../booking-queries';
import {parseContactFilter} from '../contact-queries';

/**
 * CSV exports of the Bookings and Contacts lists, and of who comes to an event (docs/CALENDLY-PARITY-DESIGN.md step 2.9; docs/API.md; the job:
 * src/server/exports.ts).
 *
 *   POST /site-api/exports/now            {kind, filter}  → {file | null}: a small list at once, nothing stored; null = use the job
 *   POST /site-api/exports                {kind, filter}  → 202 {export}: the file is made by a job
 *   GET  /site-api/exports/latest?kind=    {export | null}: the requester's newest one of that kind
 *   GET  /site-api/exports/:id             {export}
 *   GET  /site-api/exports/:id/download    {url, expiresAt}: a 5-minute link to the file (open it at once)
 *
 * Who: `site:booking:export` (every booking) or `_own` (the bookings they host), AND the matching read
 * permission: an export holds only what its list shows that person, with the same filter, scope and masking
 * (addresses and numbers whole only with `site:booking:emails`). An export is its requester's alone: anyone
 * else, the owner included, gets a 404. The download checks access again: someone whose permissions shrank
 * since, whose team changed (`reach.ts`), or who no longer hosts an appointment an `own` export holds bookings of, gets a 403 and exports again. At most one running export per person (a unique index decides) and
 * ten an hour; a file is kept a day.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the filter.'), fields});

const PER_HOUR = 10;

/** What the viewer may export: `all` (every booking), `own`, or nothing. Both the export and the read permission count. */
async function exportScope(c: Context): Promise<'all' | 'own' | 'none'> {
  const [exp, read] = await Promise.all([permissionScope(c, PERMISSIONS.BOOKING_EXPORT), permissionScope(c, PERMISSIONS.BOOKING_READ)]);
  if (exp === 'none' || read === 'none') return 'none';
  return exp === 'all' && read === 'all' ? 'all' : 'own';
}

const asStrings = (value: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v.slice(0, 120);
    else if (typeof v === 'number' && Number.isSafeInteger(v)) out[k] = String(v);
  }
  return out;
};

const startBody = validator('json', (value, c) => {
  const v = (value ?? {}) as {kind?: unknown; filter?: unknown};
  const kind = typeof v.kind === 'string' && (EXPORT_KINDS as readonly string[]).includes(v.kind) ? (v.kind as ExportKind) : null;
  if (!kind) return c.json(invalid({kind: 'Choose bookings, contacts or an event.'}), 422);
  const raw = asStrings(v.filter);
  // The zone the file's times are written in (a booking list's filter has its own).
  const zone: Record<string, string> = isTimeZone(raw.tz) ? {tz: raw.tz} : {};
  if (kind === 'event') {
    const filter: Record<string, string> = {eventId: String(idOf(raw.eventId ?? '')), ...zone};
    return {kind, filter};
  }
  if (kind === 'contacts') {
    const f = parseContactFilter(raw);
    if ('fields' in f) return c.json(invalid(f.fields), 422);
    const filter: Record<string, string> = {...(f.search ? {search: f.search} : {}), ...(f.listId ? {list: String(f.listId)} : {}), ...(f.company ? {company: f.company} : {}), ...(f.favourites ? {favourites: '1'} : {}), ...zone};
    return {kind, filter};
  }
  const parsed = parseAdminFilter(raw);
  if ('fields' in parsed) return c.json(invalid(parsed.fields), 422);
  // Kept as the list takes it (strings), so the job reads it with the same parser.
  const filter: Record<string, string> = {when: parsed.when, tz: parsed.tz};
  if (parsed.when === 'range') Object.assign(filter, {from: parsed.from, to: parsed.to});
  if (parsed.status) filter.status = parsed.status;
  if (parsed.appointmentId) filter.appointmentId = String(parsed.appointmentId);
  if (parsed.hostId) filter.hostId = String(parsed.hostId);
  if (parsed.needs) filter.needs = parsed.needs;
  if (parsed.time) filter.time = parsed.time;
  if (parsed.search) filter.search = parsed.search;
  return {kind, filter};
});

const idOf = (value: string) => (/^\d{1,9}$/.test(value) ? Number(value) : 0);

/**
 * A running export past its time READS as failed; a read never writes (the next POST or the cleanup marks it
 * failed in its own statement, and the job's own finish is conditional).
 */
function asSeen(row: ExportRow): ExportRow {
  if (row.status === 'running' && Date.now() - row.created_at.getTime() > STALE_MINUTES * 60_000) {
    return {...row, status: 'failed', error: STOPPED, finished_at: new Date(row.created_at.getTime() + STALE_MINUTES * 60_000)};
  }
  return row;
}

/** The viewer's own export by id, else null. */
async function mine(db: PrismaClient, id: number, me: number) {
  if (!id) return null;
  const row = await loadExport(db, id);
  return row && row.user_id === me ? asSeen(row) : null;
}

/** Tests swap `send` to build the file themselves (the platform's `sendJob` otherwise). */
export const exportJobDeps = {send: sendJob};

const guards = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_EXPORT, {orOwn: true}), withDb] as const;

/** What the viewer may export of this list now, or the answer that refuses it. */
async function mayExport(c: Context, db: PrismaClient, me: number, kind: ExportKind, filter: Record<string, string>) {
  const [scope, full] = await Promise.all([exportScope(c), can(c, PERMISSIONS.BOOKING_EMAILS)]);
  if (scope === 'none') return c.json(problem('forbidden', 'You do not have access to this.'), 403);
  const event = kind === 'event' ? await db.event.findFirst({where: {id: Number(filter.eventId), ...(scope === 'all' ? {} : {createdById: me})}, select: {slug: true}}) : null;
  if (kind === 'event' && !event) return c.json(problem('not_found', 'No such event.'), 404);
  return {scope, full, fileName: exportFileName(kind, new Date(), event?.slug)};
}

export const exportRoutes = new Hono()
  .post('/now', ...guards, startBody, async c => {
    const {kind, filter} = c.req.valid('json');
    const me = c.var.viewer.id!;
    const may = await mayExport(c, c.var.db, me, kind, filter);
    if (may instanceof Response) return may;
    if (await overLimit(c, c.var.db, {kind: 'export', account: me})) return tooMany(c);
    const file = await exportNow(c.var.db, {userId: me, kind, filter, scope: may.scope, fullEmails: may.full, fileName: may.fileName});
    c.header('Cache-Control', 'private, no-store');
    return c.json({file} satisfies DirectExport);
  })

  // The guards first: a signed-out caller gets 401 and someone without the permission 403, whatever the body.
  .post('/', ...guards, startBody, async c => {
    const {kind, filter} = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const may = await mayExport(c, db, me, kind, filter);
    if (may instanceof Response) return may;
    const {scope, full} = may;
    // ONE statement: a running export past its time is marked failed, then the new one is saved unless one is
    // still running (the partial unique index decides, even for two requests in the same instant) or ten were
    // made in the last hour.
    const [row] = await db.$queryRaw<ExportRow[]>`
      WITH stale AS (
        UPDATE "booking_exports" SET "status" = 'failed', "error" = ${STOPPED}, "finished_at" = now()
        WHERE "user_id" = ${me} AND "status" = 'running' AND "created_at" < now() - make_interval(mins => ${STALE_MINUTES})
        RETURNING "id"
      )
      INSERT INTO "booking_exports" ("user_id", "kind", "filter", "scope", "full_emails", "file_name")
      SELECT ${me}, ${kind}, ${JSON.stringify(filter)}::jsonb, ${scope}, ${full}, ${may.fileName}
      WHERE (SELECT count(*) FROM stale) >= 0
        AND (SELECT count(*) FROM "booking_exports" e WHERE e."user_id" = ${me} AND e."created_at" > now() - interval '1 hour') < ${PER_HOUR}
      ON CONFLICT ("user_id") WHERE "status" = 'running' DO NOTHING
      RETURNING "id", "user_id", "kind", "filter", "scope", "full_emails", "status", "rows", "truncated", "file_name", "file_id", "error",
        COALESCE("appointment_ids", '{}') AS "appointment_ids", "reach_key", "created_at", "finished_at"`;
    if (!row) {
      // ONE read: the running one, whole (at most one per person: the unique index).
      const running = await newestExport(db, {userId: me, status: 'running'});
      if (running) {
        return c.json({...problem('export_running', 'Your last export is still being made. Wait for it to finish.'), export: statusOf(running)}, 409);
      }
      return c.json(problem('rate_limited', `You made ${PER_HOUR} exports in the last hour. Try again later.`), 429);
    }
    let local: boolean;
    try {
      ({local} = await exportJobDeps.send(c.req.url, EXPORTS_LIST, {id: row.id}, {key: `export-${row.id}`, label: `CSV export #${row.id} (${kind})`}));
    } catch {
      await db.bookingExport.updateMany({where: {id: row.id, status: 'running'}, data: {status: 'failed', error: 'Exports are busy right now. Try again in a minute.', finishedAt: new Date()}});
      return c.json(problem('busy', 'Exports are busy right now. Try again in a minute.'), 503);
    }
    // Locally the job has already run (sendJob runs it in this process): answer what it did. Live, the row as saved.
    const now = local ? await loadExport(db, row.id) : row;
    c.header('Cache-Control', 'private, no-store');
    return c.json({export: now ? statusOf(now) : null}, 202);
  })

  .get('/latest', ...guards, async c => {
    const kind = c.req.query('kind');
    if (!kind || !(EXPORT_KINDS as readonly string[]).includes(kind)) return c.json(invalid({kind: 'Choose bookings, contacts or an event.'}), 422);
    // ONE read, on the `[userId, id]` index.
    const latest = await newestExport(c.var.db, {userId: c.var.viewer.id!, kind});
    const row = latest ? asSeen(latest) : null;
    c.header('Cache-Control', 'private, no-store');
    return c.json({export: row ? statusOf(row) : null} satisfies {export: ExportStatus | null});
  })

  .get('/:id', ...guards, async c => {
    const row = await mine(c.var.db, idOf(c.req.param('id')), c.var.viewer.id!);
    if (!row) return c.json(problem('not_found', 'No such export.'), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json({export: statusOf(row)});
  })

  .get('/:id/download', ...guards, async c => {
    const db = c.var.db;
    const row = await mine(db, idOf(c.req.param('id')), c.var.viewer.id!);
    if (!row) return c.json(problem('not_found', 'No such export.'), 404);
    const status = statusOf(row);
    if (status.status === 'expired') return c.json(problem('expired', 'This export was deleted after a day. Export again.'), 410);
    if (status.status !== 'ready' || !row.file_id) return c.json(problem('not_ready', 'This export isn’t ready.'), 409);
    // Access as it is NOW: a file made with more than the viewer still holds stays closed to them.
    const held = row.scope === 'own' ? row.appointment_ids : [];
    const reach = await groupReach(c);
    const [scope, full, hosted, team] = await Promise.all([
      exportScope(c),
      can(c, PERMISSIONS.BOOKING_EMAILS),
      held.length ? hostedAppointments(db, reach, held) : held,
      reachKey(reach),
    ]);
    // Any read scope lost (`all` → `own`, or none left at all), the full addresses lost, or (`own`) an
    // appointment the file holds bookings of no longer theirs (host or in its pool), or made for a team they no longer
    // look after as it is now: closed.
    if (scope === 'none' || (row.scope === 'all' && scope !== 'all') || (row.full_emails && !full) || hosted.length < held.length || (row.scope === 'own' && row.reach_key !== '' && row.reach_key !== team)) {
      return c.json(problem('access_changed', 'Your access changed since this export was made. Export again.'), 403);
    }
    const link = await fileUrl(c.req.url, row.file_id, {expiresIn: 300, download: true});
    if (!link.ok) return c.json(problem('storage_unavailable', 'The file storage isn’t answering. Try again in a minute.'), 503);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_export_downloaded', target: ['booking_export', row.id], meta: {kind: row.kind, rows: row.rows}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({url: link.data.url, expiresAt: link.data.expiresAt});
  });
