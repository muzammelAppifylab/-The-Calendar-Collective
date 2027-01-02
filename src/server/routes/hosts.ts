import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {
  BOOKING_LIMITS as L,
  type HostPageAppointment,
  type HostProfileAdmin,
  isHostSlug,
  isLocationKind,
  type PublicHost,
  RESERVED_HOST_SLUGS,
  SLUG_RE,
} from '../../lib/booking';
import {audit, CORE} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {hostPeople} from '../host-people';
import {PERMISSIONS} from '../permissions';
import {readScope, requireReadOr} from '../read-access';
import {isTimeZone} from '../slots';
import {clearSitemap, durationsOf} from './appointments';
import {type PriceRow, pricesIn} from '../listed-services';
import {legacyLocation} from '../locations';
import type {Prisma} from '../../generated/prisma/client';
import {listTexts} from '../../lib/own-texts';

/**
 * Host pages: a host's public page (`/u/<slug>/`) listing their LIVE, PUBLIC standard appointments in
 * their order (`appointments.position`), and the profile behind it (`host_profiles`: address, bio,
 * time zone). An UNLISTED appointment is never listed here or in the sitemap; its own link still books.
 * docs/API.md has every request and answer.
 *
 * Public:
 *   GET  /site-api/hosts/:slug            the page: profile + listed appointments (ONE query)
 * Holders of `site:host_profile:manage` (every host's) or `site:host_profile:manage_own` (their own):
 *   GET  /site-api/hosts/manage?hostId=   a host's profile (default: mine)
 *   PUT  /site-api/hosts/manage           {hostId?, slug, bio, timezone}; an address already taken: 409
 *   GET  /site-api/hosts/manage/people    who hosts or could, for the host pickers (`site:user:read`)
 * The GET also lets in `site:setup:read` (every host's, read-only); the PUT never does.
 * Another host's profile (without `manage`) is a 404, never a 403: no oracle.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/**
 * A host page address made from a name, as the migration `host_profiles_and_visibility` makes them:
 * `Maria López` → `maria-l-pez`; too short, reserved or ending in `-<digits>` → `<base>-<user id>`.
 * Only a suggestion: saving it may still answer 409.
 */
export function suggestSlug(name: string, userId: number): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/^-+|-+$/g, '') || 'host';
  return base.length >= L.hostSlug.min && !RESERVED_HOST_SLUGS.has(base) && !/-\d+$/.test(base) ? base : `${base}-${userId}`;
}

interface ProfileInput {
  hostId?: number;
  slug: string;
  bio: string;
  timezone: string;
}

/** Checks a profile save field by field. Pure. */
export function parseProfile(raw: unknown): {input: ProfileInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const input: ProfileInput = {slug: '', bio: '', timezone: 'UTC'};
  if (v.hostId !== undefined && v.hostId !== null) {
    if (typeof v.hostId !== 'number' || !Number.isSafeInteger(v.hostId) || v.hostId < 1) fields.hostId = 'Choose a host.';
    else input.hostId = v.hostId;
  }
  const slug = typeof v.slug === 'string' ? v.slug.trim().toLowerCase() : '';
  if (RESERVED_HOST_SLUGS.has(slug)) fields.slug = 'That address is reserved. Choose another.';
  else if (!isHostSlug(slug)) fields.slug = `Use ${L.hostSlug.min} to ${L.hostSlug.max} lower-case letters, digits and dashes, like maria-lopez.`;
  else input.slug = slug;
  const bio = v.bio === undefined || v.bio === null ? '' : v.bio;
  if (typeof bio !== 'string' || bio.trim().length > L.bio) fields.bio = `A bio needs at most ${L.bio} characters.`;
  else input.bio = bio.trim();
  const tz = v.timezone ?? 'UTC';
  if (!isTimeZone(tz)) fields.timezone = 'Choose a time zone, like Europe/London.';
  else input.timezone = tz;
  return {input, fields};
}

const profileBody = validator('json', (value, c) => {
  const {input, fields} = parseProfile(value);
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return input;
});

/** `?hostId=`: absent = mine; anything but an id is a 404. */
const hostQuery = validator('query', (value, c) => {
  if (value.hostId === undefined || value.hostId === '') return {hostId: undefined};
  const hostId = idOf(value.hostId);
  return hostId ? {hostId} : c.json(problem('not_found', 'No such host.'), 404);
});

const profileSelect = {slug: true, bio: true, timezone: true} as const;

/**
 * The host a profile request is about, with their name: mine by default (the name from the viewer, no
 * read); another user only for holders of `site:host_profile:manage` (all; on the GET, `reading`,
 * `site:setup:read` too), and only an active user. Anything else is null: the route answers 404.
 */
async function profileHost(c: Context, db: PrismaClient, asked: number | undefined, reading = false): Promise<{id: number; name: string} | null> {
  const viewer = (c.var as {viewer: Viewer}).viewer;
  const me = viewer.id!;
  if (asked === undefined || asked === me) return {id: me, name: viewer.name ?? ''};
  const scope = reading ? await readScope(c, PERMISSIONS.SETUP_READ, PERMISSIONS.HOST_PROFILE_MANAGE) : await permissionScope(c, PERMISSIONS.HOST_PROFILE_MANAGE);
  if (scope !== 'all') return null;
  const user = await db.user.findFirst({where: {id: asked, status: 'active'}, select: {id: true, name: true}});
  return user;
}

const profileOf = (host: {id: number; name: string}, row: {slug: string | null; bio: string; timezone: string} | null): HostProfileAdmin => ({
  hostId: host.id,
  name: host.name,
  slug: row?.slug ?? null,
  suggestedSlug: suggestSlug(host.name, host.id),
  bio: row?.bio ?? '',
  timezone: row?.timezone ?? 'UTC',
});

type HostRow = {slug: string; name: string; bio: string; timezone: string; appointments: unknown};
type ListedRow = Omit<HostPageAppointment, 'free' | 'tag' | 'durationOptions' | 'locationKinds' | 'priceKeys' | 'lengthPrices'> & PriceRow & {
  tag: number | null;
  durationOptions: unknown;
  /** Its locations' kinds in order; null when it has none (saved between Migrate and Deploy): `legacy`. */
  locationKinds: string[] | null;
  legacyKind: string;
  legacyUrl: string | null;
};

const isUnique = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';

export const hostRoutes = new Hono()
  // ---- the host's own profile (registered before `/:slug`; `manage` is a reserved address) ----
  .get('/manage', hostQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.HOST_PROFILE_MANAGE, {orOwn: true}), withDb, async c => {
    const host = await profileHost(c, c.var.db, c.req.valid('query').hostId, true);
    if (!host) return c.json(problem('not_found', 'No such host.'), 404);
    const row = await c.var.db.hostProfile.findUnique({where: {userId: host.id}, select: profileSelect});
    c.header('Cache-Control', 'private, no-store');
    return c.json({profile: profileOf(host, row)});
  })

  // Two parts, so it is never somebody's address (`/:slug`).
  .get('/manage/people', withViewer, requireAuth, requirePermission(CORE.USER_READ), withDb, async c => {
    const items = await hostPeople(c.var.db);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  .put('/manage', profileBody, withViewer, requireAuth, requirePermission(PERMISSIONS.HOST_PROFILE_MANAGE, {orOwn: true}), withDb, async c => {
    const {hostId: asked, ...data} = c.req.valid('json');
    const db = c.var.db;
    const host = await profileHost(c, db, asked);
    if (!host) return c.json(problem('not_found', 'No such host.'), 404);
    let row;
    try {
      // One statement: the row is made on the first save (a host with only meeting limits has one already).
      row = await db.hostProfile.upsert({where: {userId: host.id}, create: {userId: host.id, ...data}, update: data, select: profileSelect});
    } catch (error) {
      // `host_profiles_slug_key`: another host has that address.
      if (isUnique(error)) return c.json(invalid({slug: 'That address is taken. Choose another.'}), 409);
      throw error;
    }
    // The page's address may have changed: the sitemap lists it again (the page itself is not cached).
    await Promise.all([
      clearSitemap(),
      audit(db, {actorUserId: c.var.viewer.id, action: 'host_profile_changed', target: ['user', host.id], meta: {slug: row.slug}}),
    ]);
    return c.json({profile: profileOf(host, row)});
  })

  // ---- public ----
  // ONE query: the profile, its active user's name and the listed appointments (LIVE, PUBLIC, STANDARD;
  // never a draft or an UNLISTED one) in the host's order, as JSON: theirs and the pooled ones they are an
  // active host of. Indexes: host_profiles_slug_key, users_pkey, appointments(host_id, id),
  // appointment_hosts(user_id) (a host has a handful; at most `hostPageAppointments`).
  .get('/:slug', withDb, async c => {
    const slug = c.req.param('slug');
    if (!SLUG_RE.test(slug) || slug.length > L.hostSlug.max) return c.json(problem('not_found', 'No such host.'), 404);
    const rows = await c.var.db.$queryRaw<HostRow[]>`
      SELECT hp."slug", u."name", hp."bio", hp."timezone",
        COALESCE((
          SELECT json_agg(x ORDER BY x."position", x."id")
          FROM (
            SELECT a."id", a."position", a."slug", a."title", a."texts", a."tag", left(a."description", 200) AS "description",
              a."duration_min" AS "durationMin", a."duration_options" AS "durationOptions", a."capacity",
              (SELECT array_agg(l."kind" ORDER BY l."position") FROM "appointment_locations" l WHERE l."appointment_id" = a."id") AS "locationKinds",
              a."location_kind" AS "legacyKind", a."meeting_url" AS "legacyUrl",
              (SELECT array_agg(p."price_key"::text ORDER BY p."position") FROM "appointment_prices" p WHERE p."appointment_id" = a."id") AS "priceKeys",
              (SELECT json_agg(json_build_object('minutes', p."duration_min", 'priceKey', p."price_key")) FROM "appointment_length_prices" p WHERE p."appointment_id" = a."id") AS "lengthPrices"
            FROM "appointments" a
            -- Theirs, and the round-robin and collective ones they are an active host of.
            WHERE a."id" IN (
                SELECT x."id" FROM "appointments" x WHERE x."host_id" = hp."user_id"
                UNION
                SELECT ah."appointment_id" FROM "appointment_hosts" ah WHERE ah."user_id" = hp."user_id" AND ah."active"
              )
              AND a."status" = 'LIVE' AND a."visibility" = 'PUBLIC'
            ORDER BY a."position", a."id"
            LIMIT ${L.hostPageAppointments}
          ) x
        ), '[]'::json) AS "appointments"
      FROM "host_profiles" hp
      JOIN "users" u ON u."id" = hp."user_id" AND u."status" = 'active'
      WHERE hp."slug" = ${slug}`;
    const row = rows[0];
    if (!row) return c.json(problem('not_found', 'No such host.'), 404);
    const listed = (typeof row.appointments === 'string' ? JSON.parse(row.appointments) : row.appointments) as ListedRow[];
    const host: PublicHost = {
      slug: row.slug,
      name: row.name,
      bio: row.bio,
      timezone: row.timezone,
      appointments: listed.map(a => ({
        slug: a.slug,
        title: a.title,
        ...listTexts(a.texts),
        tag: a.tag ?? null,
        description: a.description,
        durationMin: a.durationMin,
        durationOptions: durationsOf({durationMin: a.durationMin, durationOptions: a.durationOptions as Prisma.JsonValue}),
        locationKinds: a.locationKinds?.length
          ? a.locationKinds.filter(isLocationKind)
          : [legacyLocation({locationKind: a.legacyKind, locationText: null, meetingUrl: a.legacyUrl}).kind],
        capacity: a.capacity,
        ...pricesIn(a, durationsOf({durationMin: a.durationMin, durationOptions: a.durationOptions as Prisma.JsonValue})),
      })),
    };
    return c.json({host});
  });
