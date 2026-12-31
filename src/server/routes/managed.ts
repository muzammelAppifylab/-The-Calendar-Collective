import type {Context} from 'hono';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import type {AppointmentStatus} from '../../lib/booking';
import {isPart, locksOf, MANAGED_LIMITS as L, PART_IDS, type TemplateDetail, type TemplateInput, type TemplateSummary} from '../../lib/managed';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {hostPeople} from '../host-people';
import {dropTemplate, groupHosts, setCopies} from '../managed';
import {PERMISSIONS} from '../permissions';
import {type Reach, reachOf, readReachOf, serviceSql, servicesOfWho} from '../reach';
import {requireReadOr} from '../read-access';
import {clearAddresses} from './appointments';

/**
 * Managed services (docs/API.md): the templates, who has a copy of one, and what is the same on every copy. What a template
 * SAYS is edited like any service (`/site-api/appointments/manage`, `isTemplate`), which writes the locked parts to the copies.
 *
 *   GET    /site-api/templates
 *   GET    /site-api/templates/:id    with its copies and who may have one
 *   PUT    /site-api/templates/:id    {locks, groupId, forGroup, hostIds, startLive}, whole
 *   DELETE /site-api/templates/:id    its copies become drafts of their hosts; bookings stay
 *
 * `site:appointment:manage` manages every template; an admin of a team (`reach.ts`) their team's, for the team's people.
 */
type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});
const notFound = (c: Context) => c.json(problem('not_found', 'No such template.'), 404);
const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? n : undefined;
};

/** Checks who has a template and what it locks, field by field. Pure. */
export function parseTemplate(raw: unknown): {input: TemplateInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const input: TemplateInput = {locks: [], groupId: null, forGroup: false, hostIds: [], startLive: false};
  if (!Array.isArray(v.locks) || !v.locks.every(isPart)) fields.locks = 'Choose what is the same for everybody.';
  else input.locks = PART_IDS.filter(p => (v.locks as unknown[]).includes(p));
  if (v.groupId !== undefined && v.groupId !== null) {
    const id = typeof v.groupId === 'number' ? idOf(v.groupId) : undefined;
    if (!id) fields.groupId = 'Choose a team.';
    else input.groupId = id;
  }
  for (const key of ['forGroup', 'startLive'] as const) {
    if (v[key] !== undefined && typeof v[key] !== 'boolean') fields[key] = 'Choose on or off.';
    else input[key] = v[key] === true;
  }
  if (input.forGroup && !input.groupId && !fields.groupId) fields.groupId = 'Choose the team.';
  const hosts = v.hostIds ?? [];
  if (!Array.isArray(hosts) || hosts.length > L.hosts || !hosts.every(h => typeof h === 'number' && idOf(h))) fields.hostIds = `Choose at most ${L.hosts} hosts from the list.`;
  else input.hostIds = [...new Set(hosts as number[])];
  return {input, fields};
}

const templateBody = validator('json', (value, c) => {
  const {input, fields} = parseTemplate(value);
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : input;
});

const read = [withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb] as const;
const write = [withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb] as const;

/** Who may have a copy: the team's people, or every host here. */
const peopleFor = (db: Pick<PrismaClient, '$queryRaw'>, groupId: number | null) => (groupId ? groupHosts(db, groupId) : hostPeople(db));

async function readTemplate(db: PrismaClient, id: number, reach: Reach): Promise<TemplateDetail | null> {
  const row = await db.appointment.findFirst({
    where: {id, isTemplate: true, ...servicesOfWho(reach)},
    select: {
      id: true, title: true, tag: true, durationMin: true, groupId: true,
      group: {select: {id: true, name: true}},
      managed: {select: {locks: true, forGroup: true, startLive: true}},
      copies: {select: {id: true, slug: true, status: true, hostId: true}, orderBy: {id: 'asc'}, take: L.hosts},
    },
  });
  if (!row?.managed) return null;
  const [people, names] = await Promise.all([
    peopleFor(db, row.groupId),
    row.copies.length ? db.user.findMany({where: {id: {in: row.copies.map(x => x.hostId!)}}, select: {id: true, name: true}, take: L.hosts}) : [],
  ]);
  const name = new Map(names.map(u => [u.id, u.name]));
  return {
    id: row.id,
    title: row.title,
    tag: row.tag,
    durationMin: row.durationMin,
    group: row.group,
    forGroup: row.managed.forGroup,
    startLive: row.managed.startLive,
    locks: locksOf(row.managed.locks),
    copies: row.copies.map(x => ({id: x.id, slug: x.slug, status: x.status as AppointmentStatus, host: {id: x.hostId!, name: name.get(x.hostId!) ?? 'Somebody who has left'}})),
    people: people.map(p => ({id: p.id, name: p.name})),
  };
}

export const managedRoutes = new Hono()
  .get('/', ...read, async c => {
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    // At most `L.templates` rows, so one page.
    const rows = await c.var.db.$queryRaw<{id: number; title: string; tag: number | null; duration_min: number; group_id: number | null; group_name: string | null; for_group: boolean; locks: Prisma.JsonValue; copies: number}[]>`
      SELECT a."id", a."title", a."tag", a."duration_min", a."group_id", g."name" AS "group_name", m."for_group", m."locks",
        (SELECT count(*) FROM "appointments" x WHERE x."template_id" = a."id")::int AS "copies"
      FROM "appointments" a JOIN "managed_templates" m ON m."appointment_id" = a."id" LEFT JOIN "host_groups" g ON g."id" = a."group_id"
      WHERE a."is_template" AND ${serviceSql(reach)} ORDER BY lower(a."title"), a."id" LIMIT ${L.templates}`;
    const items = rows.map(
      (r): TemplateSummary => ({id: r.id, title: r.title, tag: r.tag, durationMin: r.duration_min, group: r.group_id ? {id: r.group_id, name: r.group_name ?? ''} : null, forGroup: r.for_group, copies: r.copies, locks: locksOf(r.locks)})
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  .get('/:id', ...read, async c => {
    const id = idOf(c.req.param('id'));
    const template = id ? await readTemplate(c.var.db, id, await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE)) : null;
    if (!template) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json({template});
  })

  .put('/:id', bodyLimit({maxSize: 16 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)}), templateBody, ...write, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const where = {id: id ?? 0, isTemplate: true, ...servicesOfWho(reach)};
    if (!id || !(await db.appointment.findFirst({where, select: {id: true}}))) return notFound(c);
    // An admin of a team keeps its templates in the teams they look after.
    if (!reach.all && !(input.groupId && reach.groups.includes(input.groupId))) return forbidden(c);
    const done = await db.$transaction(async tx => {
      // The team, the template, then its copies: the order of a change to the team itself.
      const group = input.groupId ? await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "host_groups" WHERE "id" = ${input.groupId} FOR SHARE` : null;
      if (group && !group.length) return {fields: {groupId: 'That team is gone. Choose another.'} as Fields};
      const locked = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "appointments" WHERE "id" = ${id} AND "is_template" FOR UPDATE`;
      if (!locked.length) return 'gone' as const;
      const [old, copies] = await Promise.all([
        tx.managedTemplate.findUniqueOrThrow({where: {appointmentId: id}, select: {locks: true}}),
        tx.appointment.findMany({where: {templateId: id}, select: {hostId: true}, take: L.hosts}),
      ]);
      const allowed = (await peopleFor(tx, input.groupId)).map(p => p.id);
      const has = copies.map(x => x.hostId!);
      const hosts = input.forGroup ? allowed : input.hostIds;
      // Whoever has one already may keep it, except when it becomes another team's.
      if (!hosts.every(h => allowed.includes(h) || (!input.groupId && has.includes(h)))) return {fields: {hostIds: input.groupId ? 'Choose people from the team.' : 'Choose hosts from the list.'} as Fields};
      await tx.managedTemplate.update({where: {appointmentId: id}, data: {locks: input.locks, forGroup: input.forGroup, startLive: input.startLive, updatedAt: new Date()}});
      await tx.appointment.update({where: {id}, data: {groupId: input.groupId}, select: {id: true}});
      const before = locksOf(old.locks);
      const answer = await setCopies(tx, id, hosts, {live: input.startLive, by: me, locks: input.locks, push: input.locks.some(p => !before.includes(p))});
      // Its copies are the same team's to look after.
      await tx.appointment.updateMany({where: {templateId: id}, data: {groupId: input.groupId}});
      return answer;
    });
    if (done === 'gone') return notFound(c);
    if ('fields' in done) return c.json(invalid(done.fields), 422);
    await Promise.all([
      clearAddresses(done.slugs),
      audit(db, {actorUserId: me, action: 'template_shared', target: ['appointment', id], meta: {given: done.made, taken: done.removed, locks: input.locks, forGroup: input.forGroup}}),
    ]);
    const template = await readTemplate(db, id, reach);
    return template ? c.json({template}) : notFound(c);
  })

  .delete('/:id', ...write, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const reach = await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);
    const gone = id
      ? await db.$transaction(async tx => {
          const mine = await tx.appointment.findFirst({where: {id, isTemplate: true, ...servicesOfWho(reach)}, select: {title: true}});
          if (!mine) return null;
          const locked = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "appointments" WHERE "id" = ${id} AND "is_template" FOR UPDATE`;
          return locked.length ? {name: mine.title, slugs: await dropTemplate(tx, id)} : null;
        })
      : null;
    if (!gone) return notFound(c);
    const {name, slugs} = gone;
    await Promise.all([clearAddresses(slugs), audit(db, {actorUserId: c.var.viewer.id, action: 'template_deleted', target: ['appointment', id!], meta: {name, copies: slugs.length}})]);
    return c.json({ok: true});
  });
