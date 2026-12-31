import type {Context} from 'hono';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {SLUG_RE} from '../../lib/booking';
import {GROUP_LIMITS as L, type GroupDetail, type GroupInput, type GroupSummary, type MyGroups, type PublicTeam} from '../../lib/groups';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {CAN_HOST, hostPeople} from '../host-people';
import {listedServices} from '../listed-services';
import {syncGroupTemplates} from '../managed';
import {hostNameFor} from '../owner-address';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {clearAddresses, clearSitemap, slugify} from './appointments';

/**
 * Teams of hosts (docs/API.md). An admin OF a team reaches what `src/server/reach.ts` says; they never change a team or
 * who is in it: that is `site:group:manage`.
 *
 *   GET    /site-api/groups            every team
 *   GET    /site-api/groups/mine       the teams the viewer is an admin of, with their people (for host pickers)
 *   GET    /site-api/groups/people     who can be put in one
 *   GET    /site-api/groups/:id
 *   POST   /site-api/groups            {name, slug?, text?, pageOn?, members: [{userId, isAdmin}]}
 *   PUT    /site-api/groups/:id        the same, whole: members in the order the page shows them
 *   DELETE /site-api/groups/:id        its services stay, in no team
 *   GET    /site-api/groups/page/:slug public: a team's page, while it is on
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});
const notFound = (c: Context) => c.json(problem('not_found', 'No such team.'), 404);
const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? n : undefined;
};
const isUnique = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';

/** Checks a team field by field. Pure. */
export function parseGroup(raw: unknown): {input: GroupInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const input: GroupInput = {name: '', slug: '', text: '', pageOn: false, members: []};
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!name || name.length > L.name) fields.name = `A name needs 1 to ${L.name} characters.`;
  else input.name = name;
  if (v.slug !== undefined && v.slug !== null && v.slug !== '') {
    const slug = typeof v.slug === 'string' ? v.slug.trim().toLowerCase() : '';
    if (!SLUG_RE.test(slug) || slug.length < L.slug.min || slug.length > L.slug.max) fields.slug = `Use ${L.slug.min} to ${L.slug.max} lower-case letters, digits and dashes, like sales-team.`;
    else input.slug = slug;
  }
  const text = v.text ?? '';
  if (typeof text !== 'string' || text.trim().length > L.text) fields.text = `Use at most ${L.text} characters.`;
  else input.text = text.trim();
  if (v.pageOn !== undefined && typeof v.pageOn !== 'boolean') fields.pageOn = 'Choose on or off.';
  else input.pageOn = v.pageOn === true;
  const members = v.members ?? [];
  if (!Array.isArray(members) || members.length > L.members) fields.members = `A team has at most ${L.members} people.`;
  else {
    for (const m of members as ({userId?: unknown; isAdmin?: unknown} | null)[]) {
      const userId = typeof m?.userId === 'number' ? idOf(m.userId) : undefined;
      if (!userId || (m!.isAdmin !== undefined && typeof m!.isAdmin !== 'boolean')) fields.members = 'Choose the people from the list.';
      else if (input.members.some(x => x.userId === userId)) fields.members = 'Somebody is in the team twice.';
      else input.members.push({userId, isAdmin: m!.isAdmin === true});
    }
  }
  return {input, fields};
}

const groupBody = validator('json', (value, c) => {
  const {input, fields} = parseGroup(value);
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : input;
});

/** What a team's admin may come to reach: only somebody who reaches all of it already may make one. */
const GIVES = [PERMISSIONS.APPOINTMENT_MANAGE, PERMISSIONS.SCHEDULE_MANAGE, PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_MANAGE, PERMISSIONS.BOOKING_EXPORT];
const holdsAll = createMiddleware(async (c, next) => {
  const held = await Promise.all(GIVES.map(p => can(c, p)));
  if (!held.every(Boolean)) return c.json(problem('forbidden', 'Only somebody who manages every service, booking and schedule can change teams.'), 403);
  await next();
});

const size = bodyLimit({maxSize: 32 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)});
const read = [withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.GROUP_MANAGE), withDb] as const;
const write = [withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.GROUP_MANAGE), holdsAll, withDb] as const;

type MemberRow = {user_id: number; name: string | null; is_admin: boolean; can_host: boolean; active: boolean};

async function readGroup(db: Pick<PrismaClient, 'hostGroup' | '$queryRaw'>, id: number): Promise<GroupDetail | null> {
  const [group, members] = await Promise.all([
    db.hostGroup.findUnique({where: {id}, select: {id: true, name: true, slug: true, text: true, pageOn: true}}),
    db.$queryRaw<MemberRow[]>`
      SELECT m."user_id", u."name", m."is_admin", ${CAN_HOST} AS "can_host", COALESCE(u."status" = 'active', false) AS "active"
      FROM "host_group_members" m LEFT JOIN "users" u ON u."id" = m."user_id"
      WHERE m."group_id" = ${id} ORDER BY m."position", m."user_id" LIMIT ${L.members}`,
  ]);
  return group && {...group, members: members.map(m => ({userId: m.user_id, name: m.name ?? 'Somebody who has left', isAdmin: m.is_admin, canHost: m.can_host, active: m.active}))};
}

/** New people of a team must be active accounts; whoever is in it already may stay. */
async function peopleOk(tx: Prisma.TransactionClient, members: GroupInput['members'], kept: readonly number[]): Promise<boolean> {
  const fresh = members.map(m => m.userId).filter(id => !kept.includes(id));
  return !fresh.length || (await tx.user.count({where: {id: {in: fresh}, status: 'active'}})) === fresh.length;
}

const memberRows = (members: GroupInput['members']) => members.map((m, position) => ({userId: m.userId, isAdmin: m.isAdmin, position}));
const NOT_PEOPLE = {members: 'Choose active people from the list.'};
const TAKEN = {slug: 'That address is taken. Choose another.'};

export const groupRoutes = new Hono()
  .get('/', ...read, async c => {
    // At most `L.groups` rows, so one page.
    const rows = await c.var.db.$queryRaw<{id: number; name: string; slug: string; page_on: boolean; members: number; services: number; admins: string[] | null}[]>`
      SELECT g."id", g."name", g."slug", g."page_on",
        (SELECT count(*) FROM "host_group_members" m WHERE m."group_id" = g."id")::int AS "members",
        (SELECT count(*) FROM "appointments" a WHERE a."group_id" = g."id" AND NOT a."is_template")::int AS "services",
        (SELECT array_agg(u."name" ORDER BY m."position", m."user_id") FROM "host_group_members" m JOIN "users" u ON u."id" = m."user_id"
          WHERE m."group_id" = g."id" AND m."is_admin") AS "admins"
      FROM "host_groups" g ORDER BY lower(g."name"), g."id" LIMIT ${L.groups}`;
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.map(({page_on, admins, ...r}) => ({...r, pageOn: page_on, admins: admins ?? []}))} satisfies {items: GroupSummary[]});
  })

  // Whoever is no admin of a team gets an empty list.
  .get('/mine', withViewer, requireAuth, withDb, async c => {
    const rows = await c.var.db.$queryRaw<{id: number; name: string; user_id: number; user_name: string}[]>`
      SELECT g."id", g."name", u."id" AS "user_id", u."name" AS "user_name"
      FROM "host_group_members" a JOIN "host_groups" g ON g."id" = a."group_id"
      JOIN "host_group_members" m ON m."group_id" = g."id" JOIN "users" u ON u."id" = m."user_id" AND u."status" = 'active'
      WHERE a."user_id" = ${c.var.viewer.id!} AND a."is_admin"
      ORDER BY lower(g."name"), g."id", u."name", u."id" LIMIT 5000`;
    const items: MyGroups['items'] = [];
    for (const r of rows) {
      let group = items.at(-1);
      if (group?.id !== r.id) items.push((group = {id: r.id, name: r.name, members: []}));
      group!.members.push({id: r.user_id, name: r.user_name});
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({items} satisfies MyGroups);
  })

  .get('/people', ...read, async c => {
    const items = await hostPeople(c.var.db);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  // ---- public ----
  .get('/page/:slug', withDb, async c => {
    const slug = c.req.param('slug');
    if (!SLUG_RE.test(slug) || slug.length > L.slug.max) return notFound(c);
    const db = c.var.db;
    const group = await db.hostGroup.findFirst({where: {slug, pageOn: true}, select: {id: true, slug: true, name: true, text: true}});
    if (!group) return notFound(c);
    const [members, appointments] = await Promise.all([
      db.$queryRaw<PublicTeam['members']>`
        SELECT u."name", hp."slug" FROM "host_group_members" m JOIN "users" u ON u."id" = m."user_id" AND u."status" = 'active' AND ${CAN_HOST}
        LEFT JOIN "host_profiles" hp ON hp."user_id" = u."id" AND hp."page_on"
        WHERE m."group_id" = ${group.id} ORDER BY m."position", m."user_id" LIMIT ${L.members}`,
      listedServices(db, Prisma.sql`a."group_id" = ${group.id}`, L.pageServices),
    ]);
    const team: PublicTeam = {slug: group.slug, name: group.name, text: group.text, members: members.filter(m => hostNameFor(m.name)), appointments};
    return c.json({team});
  })

  .get('/:id', ...read, async c => {
    const id = idOf(c.req.param('id'));
    const group = id ? await readGroup(c.var.db, id) : null;
    if (!group) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json({group});
  })

  .post('/', size, groupBody, ...write, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const base = input.slug || slugify(input.name).slice(0, 50).replace(/-+$/, '');
    let slug = base.length < L.slug.min ? `team-${base}`.replace(/-+$/, '') : base;
    let made: {id: number} | 'full' | 'people' | undefined;
    for (let attempt = 0; made === undefined; attempt++) {
      try {
        made = await db.$transaction(async tx => {
          // Two at once can't pass the most a site keeps.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('host_groups'), 0)`;
          if ((await tx.hostGroup.count()) >= L.groups) return 'full' as const;
          if (!(await peopleOk(tx, input.members, []))) return 'people' as const;
          return tx.hostGroup.create({data: {name: input.name, slug, text: input.text, pageOn: input.pageOn, members: {create: memberRows(input.members)}}, select: {id: true}});
        });
      } catch (error) {
        if (!isUnique(error)) throw error;
        // A chosen address is the person's to change; a made one gets a suffix, once.
        if (input.slug || attempt) return c.json(invalid(TAKEN), 409);
        slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;
      }
    }
    if (made === 'full') return c.json(problem('too_many_groups', `A site has at most ${L.groups} teams. Delete one first.`), 409);
    if (made === 'people') return c.json(invalid(NOT_PEOPLE), 422);
    await Promise.all([
      clearSitemap(),
      audit(db, {actorUserId: c.var.viewer.id, action: 'group_created', target: ['group', made.id], meta: {members: input.members.length, admins: input.members.filter(m => m.isAdmin).map(m => String(m.userId))}}),
    ]);
    return c.json({group: (await readGroup(db, made.id))!}, 201);
  })

  .put('/:id', size, groupBody, ...write, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    let done: 'gone' | 'people' | {admins: boolean; slugs: string[]};
    try {
      done = await db.$transaction(async tx => {
        const locked = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "host_groups" WHERE "id" = ${id} FOR UPDATE`;
        if (!locked.length) return 'gone' as const;
        const before = await tx.hostGroupMember.findMany({where: {groupId: id}, select: {userId: true, isAdmin: true}, take: L.members});
        if (!(await peopleOk(tx, input.members, before.map(m => m.userId)))) return 'people' as const;
        await tx.hostGroup.update({
          where: {id},
          data: {name: input.name, ...(input.slug ? {slug: input.slug} : {}), text: input.text, pageOn: input.pageOn, members: {deleteMany: {}, create: memberRows(input.members)}},
          select: {id: true},
        });
        // Templates everybody in the team has: somebody new gets their copy, somebody gone lets go of theirs.
        const slugs = await syncGroupTemplates(tx, id, c.var.viewer.id!);
        const admins = (list: readonly {userId: number; isAdmin: boolean}[]) => list.filter(m => m.isAdmin).map(m => m.userId).sort((a, b) => a - b).join(',');
        return {admins: admins(before) !== admins(input.members), slugs};
      });
    } catch (error) {
      if (isUnique(error)) return c.json(invalid(TAKEN), 409);
      throw error;
    }
    if (done === 'gone') return notFound(c);
    if (done === 'people') return c.json(invalid(NOT_PEOPLE), 422);
    await Promise.all([
      clearAddresses(done.slugs),
      audit(db, {
        actorUserId: c.var.viewer.id,
        action: 'group_changed',
        target: ['group', id],
        meta: {members: input.members.length, pageOn: input.pageOn, ...(done.admins ? {admins: input.members.filter(m => m.isAdmin).map(m => String(m.userId))} : {})},
      }),
    ]);
    const group = await readGroup(db, id);
    return group ? c.json({group}) : notFound(c);
  })

  .delete('/:id', ...write, async c => {
    const id = idOf(c.req.param('id'));
    // Its templates stay, with the copies there are now: nobody joins or leaves them by a team any more.
    const [was, , {count}] = id
      ? await c.var.db.$transaction([
          c.var.db.hostGroup.findUnique({where: {id}, select: {name: true}}),
          c.var.db.managedTemplate.updateMany({where: {forGroup: true, appointment: {groupId: id}}, data: {forGroup: false}}),
          c.var.db.hostGroup.deleteMany({where: {id}}),
        ])
      : [null, null, {count: 0}];
    if (!count) return notFound(c);
    await Promise.all([clearSitemap(), audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'group_deleted', target: ['group', id!], meta: {name: was?.name ?? null}})]);
    return c.json({ok: true});
  });
