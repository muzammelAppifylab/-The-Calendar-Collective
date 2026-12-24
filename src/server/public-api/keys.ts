import type {Context} from 'hono';

import {API_KEY_LIMITS as L, type ApiReach} from '../../lib/api-keys';
import type {PrismaClient} from '../../generated/prisma/client';
import {getAccess} from '../../platform/auth';
import {bearerOf} from '../../platform/auth/bearer';
import {scopeOf, SYSTEM_ROLES} from '../../platform/auth/codenames';
import {randomBytes, sha256Hex, toBase64Url} from '../../platform/auth/encoding';
import {getDb} from '../../platform/db';
import {problem} from '../../platform/guards';
import {inRequestScope, scoped, scopedValue} from '../../platform/request-scope';
import type {Access, Viewer} from '../../platform/types';
import {PERMISSIONS} from '../permissions';

/**
 * API keys (docs/PUBLIC-API.md). A key ACTS AS the person who made it: every call reads that person and what their
 * roles grant at that moment, keeps only the three booking codenames below, and runs the dashboard's own routes as
 * them. So a key never does more than its maker could do in the dashboard, and stops working when they are suspended,
 * deleted, or lose `site:api_key:manage`.
 */

const KEY = /^bk_[A-Za-z0-9_-]{43}$/;

/** A new key: 256 random bits. Shown once; only its hash and last 4 characters are kept. */
export async function newApiKey(): Promise<{key: string; hash: string; hint: string}> {
  const key = `bk_${toBase64Url(randomBytes(32))}`;
  return {key, hash: await sha256Hex(key), hint: key.slice(-4)};
}

/** Everything a key can ever use, whatever its maker holds: never `*`, never a role, a setting or an account. */
const USABLE = [PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_MANAGE, PERMISSIONS.BOOKING_EMAILS] as const;

/** Who is calling: the key, and the person it acts as. */
export interface Caller {
  key: {id: number; name: string; reach: ApiReach};
  viewer: Viewer;
  access: Access;
  db: PrismaClient;
}

interface KeyRow {
  id: number;
  name: string;
  reach: string;
  count: number;
  reset: number;
  user_id: number;
  user_name: string;
  email: string;
  verified: boolean;
  platform_owner: boolean;
}

const unauthorized = (c: Context) => {
  c.header('WWW-Authenticate', 'Bearer');
  return c.json(problem('invalid_key', 'This key is missing, wrong, expired or removed. Send it as "Authorization: Bearer <key>".'), 401);
};

/** The caller of this request, or the answer that refuses it. Counts the call, and says so in the `RateLimit-*` headers. */
export async function callerOf(c: Context): Promise<Caller | Response> {
  c.header('Cache-Control', 'private, no-store');
  // `X-API-Key` too: some tools only offer that. Another website's page can send neither without a CORS preflight.
  const token = bearerOf(c.req.raw) || c.req.header('x-api-key')?.trim();
  if (!token || !KEY.test(token)) return unauthorized(c);
  const db = getDb();
  if (!db) return c.json(problem('unavailable', 'This site has no database yet.'), 503);
  // ONE statement: the key (its unique hash), that it is live and its maker active, and one more call in this minute.
  const [row] = await db.$queryRaw<KeyRow[]>`
    UPDATE "api_keys" k SET
      "window_count" = CASE WHEN k."window_start" = date_trunc('minute', now()) THEN LEAST(k."window_count" + 1, 1000000) ELSE 1 END,
      "window_start" = date_trunc('minute', now()),
      "last_used_at" = now()
    FROM "users" u
    WHERE k."token_hash" = ${await sha256Hex(token)} AND (k."expires_at" IS NULL OR k."expires_at" > now())
      AND u."id" = k."user_id" AND u."status" = 'active'
    RETURNING k."id", k."name", k."reach", k."window_count" AS "count", CEIL(60 - EXTRACT(SECOND FROM now()))::int AS "reset",
      u."id" AS "user_id", u."name" AS "user_name", u."email", u."email_verified_at" IS NOT NULL AS "verified",
      u."platform_owner_id" IS NOT NULL AS "platform_owner"`;
  if (!row) return unauthorized(c);
  const reset = Math.max(1, Number(row.reset));
  c.header('RateLimit-Limit', String(L.perMinute));
  c.header('RateLimit-Remaining', String(Math.max(0, L.perMinute - Number(row.count))));
  c.header('RateLimit-Reset', String(reset));
  if (Number(row.count) > L.perMinute) {
    c.header('Retry-After', String(reset));
    return c.json(problem('rate_limited', `At most ${L.perMinute} calls a minute with one key. Try again in ${reset} seconds.`), 429);
  }
  const viewer: Viewer = {
    state: 'user',
    id: row.user_id,
    name: row.user_name,
    // The site owner's account holds only a placeholder address.
    email: row.platform_owner ? '' : row.email,
    emailVerified: row.verified,
    platformOwner: row.platform_owner,
  };
  // What their roles grant NOW (the platform's own read, as for a signed-in person), then only what a key can use.
  const held = await as({viewer, db}, () => getAccess(c.req.raw));
  const granted = new Set(held.permissions);
  if (scopeOf(granted, PERMISSIONS.API_KEY_MANAGE) !== 'all') {
    return c.json(problem('forbidden', 'The person who made this key may no longer use API keys on this site.'), 403);
  }
  const permissions = USABLE.flatMap(codename => {
    const scope = scopeOf(granted, codename);
    return scope === 'all' ? [codename] : scope === 'own' ? [`${codename}_own`] : [];
  });
  return {
    key: {id: row.id, name: row.name, reach: row.reach as ApiReach},
    viewer: {...viewer, token: true},
    access: {roles: held.roles.filter(role => role !== SYSTEM_ROLES.OWNER), permissions},
    db,
  };
}

/**
 * Runs `work` as somebody: a request scope of its own whose viewer (and access, when given) is already answered, so the
 * guards every route starts with (`withViewer`, `requirePermission`, `can`) see that person and never a cookie.
 */
export function as<T>(who: {viewer: Viewer; access?: Access; db: PrismaClient}, work: () => Promise<T>): Promise<T> {
  return inRequestScope(async () => {
    scopedValue('db', () => who.db);
    await scoped('viewer', () => Promise.resolve(who.viewer));
    if (who.access) await scoped('access', () => Promise.resolve(who.access));
    return work();
  });
}
