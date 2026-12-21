import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {BOOKING_LIMITS as L, LINK_TOKEN_RE, type OneOffLink, SLUG_RE} from '../../lib/booking';
import {audit} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {can as canFor, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {newManageToken} from '../booking-notices';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';

/**
 * Single-use links (docs/CALENDLY-PARITY-DESIGN.md step 2.3; docs/API.md has every request and answer).
 * A link books ONE appointment, an UNLISTED one too, up to `maxUses` times (1 by default) before it
 * expires. Its token is the manage link's kind (32 random bytes, base64url; only its SHA-256 is kept),
 * shown ONCE, in the answer that makes it. The booking page carries it in the address's fragment
 * (`/book/<slug>/?link#<token>`), which browsers never send to a server, so it never reaches a log,
 * analytics or a `Referer`; the page posts it in the booking's JSON body. The booking spends a use in
 * its own statement (`routes/bookings.ts`); a cancel never gives it back.
 *
 * Holders of `site:appointment:manage` (every appointment) or `site:appointment:manage_own` (those they
 * host); a MAGIC_SLOT also needs `site:appointment:magic_slot`. The GET also lets in `site:setup:read` (every
 * appointment's links, read-only). Anything else is a 404, never a 403:
 *   GET    /site-api/one-off-links?appointmentId=   the appointment's ACTIVE links, newest first
 *   POST   /site-api/one-off-links                  {appointmentId, maxUses?, expiresInDays?} → 201 {link, path}
 *   DELETE /site-api/one-off-links/:id              revoke (the row goes; the link stops at once)
 * Public (the booking page):
 *   POST   /site-api/one-off-links/status           {appointment: slug, token} → {link: {usesLeft, expiresAt}}
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

/** `can` for a route context (its variables are wider than the guard expects). */
const can = (c: Context, codename: string) => canFor(c as unknown as Context<{Variables: {viewer: Viewer}}>, codename);

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

const DAY_MS = 86_400_000;
/** The advisory lock class of an appointment's links (bookings use 1 and 2): creates for one appointment queue on it. */
const LINK_LOCK = 3;

/** The booking page address of a link (the token after `#`: never sent to a server). */
export const linkPath = (slug: string, token: string) => `/book/${slug}/?link#${token}`;

/** Why a link can't book, in words for the invitee. Each is final: the host makes a new link. */
export const LINK_PROBLEMS = {
  link_not_found: {status: 404, message: 'This single-use link does not work. Ask the host for a new one.'},
  link_used: {status: 410, message: 'This single-use link has already been used. Ask the host for a new one.'},
  link_expired: {status: 410, message: 'This single-use link has expired. Ask the host for a new one.'},
} as const;
export type LinkProblem = keyof typeof LINK_PROBLEMS;

export const linkProblem = (c: Context, code: LinkProblem) => c.json(problem(code, LINK_PROBLEMS[code].message), LINK_PROBLEMS[code].status);

/**
 * SQL: the appointment `a` is one the viewer may make links for (fixed fragments). On the GET (`reading`),
 * `site:setup:read` sees every appointment's, Magic Slots included.
 */
async function appointmentScope(c: Context, reading = false): Promise<Prisma.Sql> {
  const viewer = (c.var as {viewer: Viewer}).viewer;
  const reader = reading && (await permissionScope(c, PERMISSIONS.SETUP_READ)) === 'all';
  const [scope, magic] = reader
    ? (['all', true] as const)
    : await Promise.all([permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE), can(c, PERMISSIONS.MAGIC_SLOT_MANAGE)]);
  const mine = scope === 'all' ? Prisma.sql`true` : Prisma.sql`a."host_id" = ${viewer.id!}::int`;
  const type = magic ? Prisma.sql`true` : Prisma.sql`a."type" <> 'MAGIC_SLOT'`;
  return Prisma.sql`(${mine} AND ${type})`;
}

type LinkRow = {id: number; appointment_id: number; max_uses: number; uses: number; expires_at: Date; created_at: Date};

const toLink = (r: LinkRow): OneOffLink => ({
  id: r.id,
  appointmentId: r.appointment_id,
  maxUses: Number(r.max_uses),
  uses: Number(r.uses),
  expiresAt: new Date(r.expires_at).toISOString(),
  createdAt: new Date(r.created_at).toISOString(),
});

/** A link that can still book: uses left, not expired. */
const ACTIVE = Prisma.sql`l."uses" < l."max_uses" AND l."expires_at" > now()`;

const listQuery = validator('query', (value, c) => {
  const appointmentId = idOf(value.appointmentId);
  return appointmentId ? {appointmentId} : c.json(problem('not_found', 'No such appointment.'), 404);
});

/** A create, checked field by field. Pure. */
export function parseLink(raw: unknown): {input: {appointmentId: number; maxUses: number; expiresInDays: number}; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const appointmentId = typeof v.appointmentId === 'number' ? idOf(v.appointmentId) : undefined;
  if (!appointmentId) fields.appointmentId = 'Choose an appointment.';
  const maxUses = v.maxUses === undefined || v.maxUses === null ? L.linkUses.default : v.maxUses;
  if (typeof maxUses !== 'number' || !Number.isInteger(maxUses) || maxUses < L.linkUses.min || maxUses > L.linkUses.max) {
    fields.maxUses = `Allow ${L.linkUses.min} to ${L.linkUses.max} bookings.`;
  }
  const days = v.expiresInDays === undefined || v.expiresInDays === null ? L.linkDays.default : v.expiresInDays;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < L.linkDays.min || days > L.linkDays.max) {
    fields.expiresInDays = `Choose ${L.linkDays.min} to ${L.linkDays.max} days.`;
  }
  return {input: {appointmentId: appointmentId ?? 0, maxUses: maxUses as number, expiresInDays: days as number}, fields};
}

const createBody = validator('json', (value, c) => {
  const {input, fields} = parseLink(value);
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return input;
});

const statusBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const appointment = typeof v.appointment === 'string' ? v.appointment : '';
  const token = typeof v.token === 'string' ? v.token : '';
  if (!SLUG_RE.test(appointment) || appointment.length > L.slug || !LINK_TOKEN_RE.test(token)) return linkProblem(c, 'link_not_found');
  return {appointment, token};
});

export const oneOffLinkRoutes = new Hono()
  .get('/', listQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {appointmentId} = c.req.valid('query');
    const scope = await appointmentScope(c, true);
    // ONE query: the appointment's access and its active links (bounded by the cap; index (appointment_id, id)).
    const rows = await c.var.db.$queryRaw<Array<LinkRow | {id: null}>>`
      SELECT l."id", l."appointment_id", l."max_uses", l."uses", l."expires_at", l."created_at"
      FROM "appointments" a
      LEFT JOIN LATERAL (
        SELECT * FROM "one_off_links" l WHERE l."appointment_id" = a."id" AND ${ACTIVE}
        ORDER BY l."id" DESC LIMIT ${L.linksPerAppointment}
      ) l ON true
      WHERE a."id" = ${appointmentId} AND ${scope}`;
    if (!rows.length) return c.json(problem('not_found', 'No such appointment.'), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.filter((r): r is LinkRow => r.id !== null).map(toLink)});
  })

  .post('/', createBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const scope = await appointmentScope(c);
    const {token, hash} = await newManageToken();
    const expiresAt = new Date(Date.now() + input.expiresInDays * DAY_MS);
    // One transaction: this appointment's link lock (two creates can't both pass the cap), then ONE
    // statement that checks access and the cap, and inserts.
    const [, rows] = await db.$transaction([
      db.$executeRaw`SELECT pg_advisory_xact_lock(${LINK_LOCK}::int, ${input.appointmentId}::int)`,
      db.$queryRaw<Array<{slug: string; active: number; link: LinkRow | null}>>`
        WITH a AS (SELECT a."id", a."slug" FROM "appointments" a WHERE a."id" = ${input.appointmentId} AND ${scope}),
        n AS (SELECT count(*)::int AS active FROM "one_off_links" l WHERE l."appointment_id" = ${input.appointmentId} AND ${ACTIVE}),
        ins AS (
          INSERT INTO "one_off_links" ("appointment_id", "token_hash", "max_uses", "expires_at", "created_by")
          SELECT a."id", ${hash}, ${input.maxUses}, ${expiresAt}, ${c.var.viewer.id!}::int
          FROM a, n WHERE n.active < ${L.linksPerAppointment}
          RETURNING "id", "appointment_id", "max_uses", "uses", "expires_at", "created_at"
        )
        SELECT a."slug", n.active, (SELECT row_to_json(ins) FROM ins) AS link FROM a, n`,
    ]);
    const row = rows[0];
    if (!row) return c.json(problem('not_found', 'No such appointment.'), 404);
    if (!row.link) {
      return c.json(problem('too_many_links', `An appointment keeps at most ${L.linksPerAppointment} active single-use links. Revoke one first.`), 409);
    }
    const link = toLink(row.link);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'one_off_link_created', target: ['one_off_link', link.id], meta: {appointmentId: link.appointmentId}});
    c.header('Cache-Control', 'private, no-store');
    // The token leaves the server here only: the dashboard shows it once.
    return c.json({link, path: linkPath(row.slug, token)}, 201);
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such link.'), 404);
    const scope = await appointmentScope(c);
    const gone = await c.var.db.$queryRaw<{id: number; appointment_id: number}[]>`
      DELETE FROM "one_off_links" l USING "appointments" a
      WHERE l."id" = ${id} AND a."id" = l."appointment_id" AND ${scope}
      RETURNING l."id", l."appointment_id"`;
    if (!gone.length) return c.json(problem('not_found', 'No such link.'), 404);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'one_off_link_revoked', target: ['one_off_link', id], meta: {appointmentId: gone[0]!.appointment_id}});
    return c.json({ok: true});
  })

  // ---- public: can this link still book? (the booking page, before a time is picked) ----
  .post('/status', statusBody, withDb, async c => {
    const {appointment, token} = c.req.valid('json');
    const hash = await sha256Hex(token);
    // ONE read on the unique token hash; the link belongs to THIS appointment (a LIVE one).
    const [row] = await c.var.db.$queryRaw<{max_uses: number; uses: number; expires_at: Date}[]>`
      SELECT l."max_uses", l."uses", l."expires_at"
      FROM "one_off_links" l JOIN "appointments" a ON a."id" = l."appointment_id"
      WHERE l."token_hash" = ${hash} AND a."slug" = ${appointment} AND a."status" = 'LIVE'`;
    c.header('Cache-Control', 'private, no-store');
    if (!row) return linkProblem(c, 'link_not_found');
    if (Number(row.uses) >= Number(row.max_uses)) return linkProblem(c, 'link_used');
    if (new Date(row.expires_at).getTime() <= Date.now()) return linkProblem(c, 'link_expired');
    return c.json({link: {usesLeft: Number(row.max_uses) - Number(row.uses), expiresAt: new Date(row.expires_at).toISOString()}});
  });
