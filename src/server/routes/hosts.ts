import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {
  BOOKING_LIMITS as L,
  type HostPageAppointment,
  type HostProfileAdmin,
  type HostProfileBody,
  isHostSlug,
  isLocationKind,
  PAGE_BORDERS,
  PAGE_CORNERS,
  PAGE_LAYOUTS,
  type PublicHost,
  RESERVED_HOST_SLUGS,
  SLUG_RE,
} from '../../lib/booking';
import {audit, CORE} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {bookableHosts, CAN_HOST, hostPeople} from '../host-people';
import {PERMISSIONS} from '../permissions';
import {readScope, requireReadOr} from '../read-access';
import {ABOUT, ABOUT_LENGTH} from '../listed-services';
import {pausedSql} from '../paused';
import {isTimeZone} from '../slots';
import {background} from '../../platform/auth/kit';
import {BANNER_ID_RE} from '../../lib/banner';
import {BANNER_GONE, bannerFor, dropBanners} from './banners';
import {httpsUrl} from './booking-settings';
import {clearSitemap, durationsOf} from './appointments';
import {legacyLocation} from '../locations';
import {Prisma} from '../../generated/prisma/client';
import {listTexts} from '../../lib/own-texts';
import {plainText} from '../../lib/rich-text';

/**
 * Host pages: a host's public page (`/u/<slug>/`) listing their LIVE, PUBLIC standard appointments in
 * their order (`appointments.position`), and the profile behind it (`host_profiles`: address, headline, bio, photo,
 * website, time zone, which services it leaves off, and its look). Off (`page_on`), it is a 404 and nothing links to it. An UNLISTED appointment is never listed here or in the sitemap; its own link still books.
 * docs/API.md has every request and answer.
 *
 * Public:
 *   GET  /site-api/hosts/:slug            the page: profile + listed appointments (ONE query)
 * Holders of `site:host_profile:manage` (every host's) or `site:host_profile:manage_own` (their own):
 *   GET  /site-api/hosts/manage?hostId=   a host's profile (default: mine)
 *   PUT  /site-api/hosts/manage           {hostId?, slug, …} (`HostProfileBody`: what is left out stays); an address already taken: 409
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
 * `Maria López` → `maria-lopez` (it dropped the letter); too short, reserved or ending in `-<digits>` → `<base>-<user id>`.
 * Only a suggestion: saving it may still answer 409.
 */
export function suggestSlug(name: string, userId: number): string {
  const base =
    name
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/^-+|-+$/g, '') || 'host';
  return base.length >= L.hostSlug.min && !RESERVED_HOST_SLUGS.has(base) && !/-\d+$/.test(base) ? base : `${base}-${userId}`;
}

type ProfileInput = HostProfileBody & {bio: string};

const BOOLEANS = ['pageOn', 'inSearch', 'showDetails', 'showPrice'] as const;
/** Services one page can leave off. */
const HIDDEN_MAX = 200;

/** Checks a profile save field by field. Pure. */
export function parseProfile(raw: unknown): {input: ProfileInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const input: ProfileInput = {slug: '', bio: ''};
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
  // The rest: one left out stays as it is.
  const tz = v.timezone;
  if (tz !== undefined && tz !== null) {
    if (isTimeZone(tz)) input.timezone = tz;
    else fields.timezone = 'Choose a time zone, like Europe/London.';
  }
  for (const name of BOOLEANS) {
    if (v[name] === undefined) continue;
    if (typeof v[name] === 'boolean') input[name] = v[name];
    else fields[name] = 'Choose on or off.';
  }
  if (v.headline !== undefined) {
    const headline = typeof v.headline === 'string' ? v.headline.trim().replace(/\s+/g, ' ') : null;
    if (headline === null || headline.length > L.headline) fields.headline = `A headline needs at most ${L.headline} characters.`;
    else input.headline = headline;
  }
  if (v.website !== undefined) {
    const empty = v.website === null || (typeof v.website === 'string' && !v.website.trim());
    const url = empty ? null : httpsUrl(v.website);
    if (empty || (url && url.length <= L.website)) input.website = url;
    else fields.website = 'Enter a link that starts with https://, or leave it empty.';
  }
  if (v.accent !== undefined) {
    if (v.accent === null || (typeof v.accent === 'number' && Number.isInteger(v.accent) && v.accent >= 1 && v.accent <= 6)) input.accent = v.accent;
    else fields.accent = 'Choose a colour from the list.';
  }
  const pick = <V extends string>(name: string, from: readonly V[]): V | undefined => {
    if (v[name] === undefined) return undefined;
    if ((from as readonly unknown[]).includes(v[name])) return v[name] as V;
    fields[name] = 'Choose one from the list.';
    return undefined;
  };
  const look = {layout: pick('layout', PAGE_LAYOUTS), border: pick('border', PAGE_BORDERS), corners: pick('corners', PAGE_CORNERS)};
  if (look.layout) input.layout = look.layout;
  if (look.border) input.border = look.border;
  if (look.corners) input.corners = look.corners;
  if (v.photoFileId !== undefined) {
    if (v.photoFileId === null || (typeof v.photoFileId === 'string' && BANNER_ID_RE.test(v.photoFileId))) input.photoFileId = v.photoFileId;
    else fields.photoFileId = 'Upload the photo again.';
  }
  if (v.hiddenServices !== undefined) {
    if (Array.isArray(v.hiddenServices) && v.hiddenServices.length <= HIDDEN_MAX && v.hiddenServices.every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
      input.hiddenServices = [...new Set(v.hiddenServices as number[])];
    } else fields.hiddenServices = 'Choose services from the list.';
  }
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

const profileSelect = {
  slug: true, bio: true, timezone: true, pageOn: true, inSearch: true, headline: true, website: true, accent: true, layout: true, border: true, corners: true,
  showDetails: true, showPrice: true, hiddenServices: true, photo: {select: {fileId: true, url: true}},
} satisfies Prisma.HostProfileSelect;
type ProfileRow = Prisma.HostProfileGetPayload<{select: typeof profileSelect}>;

/**
 * SQL: the services on the page of the host `who` (a `users.id`): LIVE and PUBLIC, theirs and the round-robin and collective
 * ones they are an active host of, in their order; `only` narrows them. JSON rows (`ListedRow`).
 */
const listed = (who: Prisma.Sql, only: Prisma.Sql = Prisma.empty) => Prisma.sql`COALESCE((
          SELECT json_agg(x ORDER BY x."position", x."id")
          FROM (
            SELECT a."id", a."position", a."slug", a."title", a."texts", a."tag", ${ABOUT} AS "description",
              a."duration_min" AS "durationMin", a."duration_options" AS "durationOptions", a."capacity", ${pausedSql(Prisma.sql`a`)} AS "paused", a."members_only" AS "membersOnly",
              (SELECT array_agg(l."kind" ORDER BY l."position") FROM "appointment_locations" l WHERE l."appointment_id" = a."id") AS "locationKinds",
              a."location_kind" AS "legacyKind", a."meeting_url" AS "legacyUrl",
              (EXISTS (SELECT 1 FROM "appointment_prices" p WHERE p."appointment_id" = a."id")
                OR EXISTS (SELECT 1 FROM "appointment_length_prices" p WHERE p."appointment_id" = a."id")) AS "paid"
            FROM "appointments" a
            WHERE a."id" IN (
                SELECT x."id" FROM "appointments" x WHERE x."host_id" = ${who}
                UNION
                SELECT ah."appointment_id" FROM "appointment_hosts" ah WHERE ah."user_id" = ${who} AND ah."active"
              )
              AND a."status" = 'LIVE' AND a."visibility" = 'PUBLIC' ${only}
            ORDER BY a."position", a."id"
            LIMIT ${L.hostPageAppointments}
          ) x
        ), '[]'::json)`;

const rowsOf = (json: unknown) => (typeof json === 'string' ? JSON.parse(json) : json) as ListedRow[];
const serviceOf = (a: ListedRow): HostPageAppointment => ({
  slug: a.slug,
  title: a.title,
  ...listTexts(a.texts),
  tag: a.tag ?? null,
  description: plainText(a.description, ABOUT_LENGTH),
  durationMin: a.durationMin,
  durationOptions: durationsOf({durationMin: a.durationMin, durationOptions: a.durationOptions as Prisma.JsonValue}),
  locationKinds: a.locationKinds?.length ? a.locationKinds.filter(isLocationKind) : [legacyLocation({locationKind: a.legacyKind, locationText: null, meetingUrl: a.legacyUrl}).kind],
  capacity: a.capacity,
  free: !a.paid,
  paused: a.paused,
  membersOnly: a.membersOnly,
});

/** Everything a host's page could list, hidden or not. */
const servicesOf = async (db: PrismaClient, hostId: number) => rowsOf((await db.$queryRaw<{items: unknown}[]>`SELECT ${listed(Prisma.sql`${hostId}`)} AS "items"`)[0]?.items ?? []);

/** The look as saved; a value this version doesn't know (a rollback) reads as the default. */
const oneOf = <V extends string>(value: string | undefined, from: readonly V[]): V => ((from as readonly string[]).includes(value ?? '') ? (value as V) : from[0]!);
const lookOf = (row: Partial<Pick<ProfileRow, 'accent' | 'layout' | 'border' | 'corners' | 'showDetails' | 'showPrice'>> | null) => ({
  accent: row?.accent ?? null,
  layout: oneOf(row?.layout, PAGE_LAYOUTS),
  border: oneOf(row?.border, PAGE_BORDERS),
  corners: oneOf(row?.corners, PAGE_CORNERS),
  showDetails: row?.showDetails ?? true,
  showPrice: row?.showPrice ?? true,
});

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

const profileOf = (host: {id: number; name: string}, row: ProfileRow | null, services: ListedRow[], canHost: boolean): HostProfileAdmin => {
  const hidden = new Set(Array.isArray(row?.hiddenServices) ? row.hiddenServices : []);
  return {
    hostId: host.id,
    canHost,
    name: host.name,
    slug: row?.slug ?? null,
    suggestedSlug: suggestSlug(host.name, host.id),
    pageOn: row?.pageOn ?? true,
    inSearch: row?.inSearch ?? true,
    headline: row?.headline ?? '',
    bio: row?.bio ?? '',
    website: row?.website ?? null,
    photo: row?.photo?.url ? {fileId: row.photo.fileId, url: row.photo.url} : null,
    timezone: row?.timezone ?? 'UTC',
    ...lookOf(row),
    services: services.map(a => ({id: a.id, hidden: hidden.has(a.id), ...serviceOf(a)})),
  };
};

type HostRow = Pick<ProfileRow, 'accent' | 'layout' | 'border' | 'corners' | 'showDetails' | 'showPrice' | 'headline' | 'website' | 'inSearch' | 'bio' | 'timezone'> & {
  slug: string;
  name: string;
  photoUrl: string | null;
  appointments: unknown;
};
type ListedRow = Omit<HostPageAppointment, 'free' | 'tag' | 'durationOptions' | 'locationKinds' | 'texts'> & {
  id: number;
  texts: Prisma.JsonValue;
  tag: number | null;
  paid: boolean;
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
    const [row, services, can] = await Promise.all([
      c.var.db.hostProfile.findUnique({where: {userId: host.id}, select: profileSelect}),
      servicesOf(c.var.db, host.id),
      bookableHosts(c.var.db, [host.id]),
    ]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({profile: profileOf(host, row, services, can.length > 0)});
  })

  // Two parts, so it is never somebody's address (`/:slug`).
  .get('/manage/people', withViewer, requireAuth, requirePermission(CORE.USER_READ), withDb, async c => {
    const items = await hostPeople(c.var.db);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  .put('/manage', profileBody, withViewer, requireAuth, requirePermission(PERMISSIONS.HOST_PROFILE_MANAGE, {orOwn: true}), withDb, async c => {
    const {hostId: asked, photoFileId, ...rest} = c.req.valid('json');
    const db = c.var.db;
    const host = await profileHost(c, db, asked);
    if (!host) return c.json(problem('not_found', 'No such host.'), 404);
    const [before, services, can] = await Promise.all([
      db.hostProfile.findUnique({where: {userId: host.id}, select: {avatarFileId: true, hiddenServices: true}}),
      servicesOf(db, host.id),
      bookableHosts(db, [host.id]),
    ]);
    // A new photo: only one the person saving uploaded, that nothing else has.
    const photo = await bannerFor(db, photoFileId, c.var.viewer.id!, before?.avatarFileId ?? null);
    if (!photo) return c.json(invalid({photoFileId: BANNER_GONE}), 422);
    // One left off the page that isn't live or public now: the form can't show it, and it stays off when it is back.
    const shown = new Set(services.map(s => s.id));
    const kept = (Array.isArray(before?.hiddenServices) ? (before.hiddenServices as number[]) : []).filter(id => !shown.has(id));
    const hidden = rest.hiddenServices && {hiddenServices: [...new Set([...rest.hiddenServices, ...kept])].slice(0, HIDDEN_MAX)};
    const data = {...rest, ...hidden, ...(photo.bannerFileId === undefined ? {} : {avatarFileId: photo.bannerFileId})};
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
    if (before?.avatarFileId && before.avatarFileId !== row.photo?.fileId) background(c, dropBanners(db, c.req.url, [before.avatarFileId]));
    return c.json({profile: profileOf(host, row, services, can.length > 0)});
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
      SELECT hp."slug", u."name", hp."headline", hp."bio", hp."website", hp."timezone", hp."in_search" AS "inSearch", photo."url" AS "photoUrl",
        hp."accent", hp."layout", hp."border", hp."corners", hp."show_details" AS "showDetails", hp."show_price" AS "showPrice",
        ${listed(Prisma.sql`hp."user_id"`, Prisma.sql`AND NOT hp."hidden_services" @> to_jsonb(a."id")`)} AS "appointments"
      FROM "host_profiles" hp
      JOIN "users" u ON u."id" = hp."user_id" AND u."status" = 'active' AND ${CAN_HOST}
      LEFT JOIN "banner_files" photo ON photo."file_id" = hp."avatar_file_id"
      WHERE hp."slug" = ${slug} AND hp."page_on"`;
    const row = rows[0];
    if (!row) return c.json(problem('not_found', 'No such host.'), 404);
    const look = lookOf(row);
    const host: PublicHost = {
      slug: row.slug,
      name: row.name,
      headline: row.headline,
      bio: row.bio,
      website: row.website,
      photoUrl: row.photoUrl,
      timezone: row.timezone,
      inSearch: row.inSearch,
      ...look,
      // What the host hides isn't sent either.
      appointments: rowsOf(row.appointments).map(a => {
        const service = serviceOf(a);
        if (look.showDetails) return service;
        const {description: _d, ...texts} = service.texts ?? {};
        return {...service, description: '', texts};
      }),
    };
    if (!host.inSearch) c.header('X-Robots-Tag', 'noindex');
    return c.json({host});
  });
