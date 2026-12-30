import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {API_KEY_LIMITS as L, type ApiKeyItem, type ApiReach, isApiReach} from '../../lib/api-keys';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {newApiKey} from '../public-api/keys';

/**
 * Keys for the public API and AI assistants (docs/PUBLIC-API.md). Holders of `site:api_key:manage` only: no role has it
 * by default, the owner always (`*`). A key acts as the person who made it; every holder sees and removes them all.
 *
 *   GET    /site-api/api-keys        every key (at most 20; never the key itself, only its last 4)
 *   POST   /site-api/api-keys        {name, reach, days?} -> 201 {key: ApiKeyItem, secret}: the secret ONCE
 *   DELETE /site-api/api-keys/:id    it stops at once
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

/** The advisory lock class of the cap (1 to 7 are taken: bookings, links, webhooks, contacts). */
const KEYS_LOCK = 8;

const keyBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const name = typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '';
  if (!name) fields.name = 'Name it after what uses it, like "Zapier".';
  else if (name.length > L.name) fields.name = `Use at most ${L.name} characters.`;
  if (!isApiReach(v.reach)) fields.reach = 'Choose what it may do.';
  const days = v.days === undefined || v.days === null ? null : v.days;
  if (days !== null && !(L.days as readonly unknown[]).includes(days)) fields.days = 'Choose how long it works.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {name, reach: v.reach as ApiReach, days: days as number | null};
});

interface Row {
  id: number;
  name: string;
  reach: string;
  hint: string;
  user_id: number;
  owner: string | null;
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
}

const iso = (at: Date | null) => (at ? new Date(at).toISOString() : null);
const toItem = (r: Row, me: number): ApiKeyItem => ({
  id: r.id,
  name: r.name,
  reach: r.reach as ApiReach,
  hint: r.hint,
  owner: r.owner ?? 'Someone who left',
  mine: r.user_id === me,
  createdAt: iso(r.created_at)!,
  expiresAt: iso(r.expires_at),
  lastUsedAt: iso(r.last_used_at),
});

export const apiKeyRoutes = new Hono()
  .get('/', withViewer, requireAuth, requirePermission(PERMISSIONS.API_KEY_MANAGE), withDb, async c => {
    const rows = await c.var.db.$queryRaw<Row[]>`
      SELECT k."id", k."name", k."reach", k."hint", k."user_id", u."name" AS "owner", k."created_at", k."expires_at", k."last_used_at"
      FROM "api_keys" k LEFT JOIN "users" u ON u."id" = k."user_id"
      ORDER BY k."id" LIMIT ${L.keys}`;
    return c.json({items: rows.map(r => toItem(r, c.var.viewer.id!)), max: L.keys});
  })

  .post('/', keyBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.API_KEY_MANAGE), withDb, async c => {
    const {name, reach, days} = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const made = await newApiKey();
    // One transaction: the cap's lock (two creates can't both pass it), then ONE statement that counts and inserts.
    const [, rows] = await db.$transaction([
      db.$executeRaw`SELECT pg_advisory_xact_lock(${KEYS_LOCK}::int, 0)`,
      db.$queryRaw<Row[]>`
        INSERT INTO "api_keys" ("user_id", "name", "token_hash", "hint", "reach", "expires_at")
        SELECT ${me}::int, ${name}, ${made.hash}, ${made.hint}, ${reach}, now() + ${days}::int * interval '1 day'
        WHERE (SELECT count(*) FROM "api_keys") < ${L.keys}
        RETURNING "id", "name", "reach", "hint", "user_id", ${c.var.viewer.name ?? ''}::text AS "owner", "created_at", "expires_at", "last_used_at"`,
    ]);
    if (!rows[0]) return c.json(problem('too_many_keys', `You can have at most ${L.keys} keys. Remove one first.`), 409);
    await audit(db, {actorUserId: me, action: 'api_key_created', target: ['api_key', rows[0].id], meta: {key: name, reach, ...(days ? {days} : {})}});
    // The key leaves the server here only: the dashboard shows it once.
    return c.json({key: toItem(rows[0], me), secret: made.key}, 201);
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.API_KEY_MANAGE), withDb, async c => {
    const raw = c.req.param('id');
    const id = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
    const [gone] = id ? await c.var.db.$queryRaw<{name: string}[]>`DELETE FROM "api_keys" WHERE "id" = ${id}::int RETURNING "name"` : [];
    if (!gone) return c.json(problem('not_found', 'No such key.'), 404);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'api_key_deleted', target: ['api_key', id], meta: {key: gone.name}});
    return c.json({ok: true});
  });
