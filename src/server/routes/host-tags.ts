import type {Context} from 'hono';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import {type HostTag, type MatchDetail, type MatchSettings, NOBODY, type Nobody, sameTag, TAG_LIMITS as L, type TagInput} from '../../lib/host-tags';
import {BOOKING_LIMITS as B} from '../../lib/booking';
import {lockedKeys} from '../../lib/managed';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {refuseDemo} from '../demo-guard';
import {hostPeople} from '../host-people';
import {copyOf, managedSelect} from '../managed';
import {canMatch, matchSelect} from '../match';
import {PERMISSIONS} from '../permissions';
import {reachOf, readReachOf, servicesOfWho} from '../reach';
import {requireReadOr} from '../read-access';
import {clearAddresses, questionOf, questionSelect} from './appointments';

/**
 * What hosts speak or know, and which service matches its clients by it (docs/API.md, src/server/match.ts).
 *
 *   GET    /site-api/host-tags             the list, with who has each
 *   GET    /site-api/host-tags/people      who can have one
 *   POST   /site-api/host-tags             {kind, name, people}
 *   PUT    /site-api/host-tags/:id         the same, whole
 *   DELETE /site-api/host-tags/:id         refused while a routing form asks for it
 *   GET    /site-api/host-tags/match/:id   how service :id matches, and what it could match by
 *   POST   /site-api/host-tags/match/:id/ask {kind}: makes the question from the list ("Which language…?"), and matches by it
 *   PUT    /site-api/host-tags/match/:id   {match: {questionId, kind, nobody, text} | null}
 *
 * The list is for whoever manages every host's page; a service's matching for whoever manages the service.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});
const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? n : undefined;
};
const objectOf = (raw: unknown) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
const noTag = (c: Context) => c.json(problem('not_found', 'That skill or language is gone.'), 404);
const noService = (c: Context) => c.json(problem('not_found', 'No such appointment.'), 404);
const isUnique = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';
const TAKEN = {name: 'That one is on the list already.'};
const NOT_PEOPLE = {people: 'Choose active people from the list.'};

/** Checks a tag field by field. Pure. */
export function parseTag(raw: unknown): {input: TagInput; fields: Fields} {
  const v = objectOf(raw);
  const fields: Fields = {};
  const word = (key: 'kind' | 'name', what: string) => {
    const text = typeof v[key] === 'string' ? (v[key] as string).trim().replace(/\s+/g, ' ') : '';
    if (!text || text.length > L[key]) fields[key] = `${what} needs 1 to ${L[key]} characters.`;
    return text;
  };
  const kind = word('kind', 'A kind');
  const name = word('name', 'A name');
  const list = v.people ?? [];
  let people: number[] = [];
  if (!Array.isArray(list) || list.length > L.people || list.some(id => typeof id !== 'number' || !idOf(id))) fields.people = NOT_PEOPLE.people;
  else people = [...new Set(list as number[])];
  return {input: {kind, name, people}, fields};
}

/** Checks how a service is to match; `match: null` turns it off. Pure. */
export function parseMatch(raw: unknown): {match: MatchSettings | null; fields: Fields} {
  const v = objectOf(raw);
  if (v.match === null) return {match: null, fields: {}};
  const m = objectOf(v.match);
  const fields: Fields = {};
  const questionId = typeof m.questionId === 'number' ? idOf(m.questionId) : undefined;
  if (!questionId) fields.questionId = 'Choose a question.';
  const kind = typeof m.kind === 'string' ? m.kind.trim() : '';
  if (!kind || kind.length > L.kind) fields.kind = 'Choose what to match.';
  const nobody = (NOBODY as readonly unknown[]).includes(m.nobody) ? (m.nobody as Nobody) : undefined;
  if (!nobody) fields.nobody = 'Choose what happens when nobody matches.';
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  if (text.length > L.nobodyText) fields.text = `Use at most ${L.nobodyText} characters.`;
  else if (nobody === 'MESSAGE' && !text) fields.text = 'Write what people read when nobody matches.';
  return {match: {questionId: questionId ?? 0, kind, nobody: nobody ?? 'ANYONE', text}, fields};
}

const tagBody = validator('json', (value, c) => {
  const {input, fields} = parseTag(value);
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : input;
});
const matchBody = validator('json', (value, c) => {
  const {match, fields} = parseMatch(value);
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : {match};
});

const askBody = validator('json', (value, c) => {
  const raw = objectOf(value).kind;
  const kind = typeof raw === 'string' ? raw.trim() : '';
  return kind && kind.length <= L.kind ? {kind} : c.json(invalid({kind: 'Choose what to ask.'}), 422);
});
/** For whoever has no wish: no tag has this name, so anybody fits. */
const NO_WISH = 'No preference';
const questionFor = (kind: string) => (sameTag(kind, 'language') ? 'Which language would you like?' : `Which ${kind.toLowerCase()} do you need?`);

const size = bodyLimit({maxSize: 32 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)});
const read = [withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.HOST_PROFILE_MANAGE), withDb] as const;
const write = [withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.HOST_PROFILE_MANAGE), withDb] as const;

const tagSelect = {id: true, kind: true, name: true, people: {select: {userId: true}, orderBy: {userId: 'asc' as const}, take: L.people}} satisfies Prisma.HostTagSelect;
const toTag = (row: Prisma.HostTagGetPayload<{select: typeof tagSelect}>): HostTag => ({id: row.id, kind: row.kind, name: row.name, people: row.people.map(p => p.userId)});

/** New people must be active accounts; whoever has the tag already may keep it. */
async function peopleOk(tx: Prisma.TransactionClient, people: readonly number[], kept: readonly number[]): Promise<boolean> {
  const fresh = people.filter(id => !kept.includes(id));
  return !fresh.length || (await tx.user.count({where: {id: {in: fresh}, status: 'active'}})) === fresh.length;
}

/** A kind is written one way: as the tags that are there write it. */
async function kindOf(tx: Prisma.TransactionClient, kind: string): Promise<string> {
  return (await tx.hostTag.findFirst({where: {kind: {equals: kind.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive'}}, select: {kind: true}}))?.kind ?? kind;
}

const serviceSelect = {
  id: true,
  slug: true,
  assignment: true,
  ...matchSelect,
  questions: {select: questionSelect, orderBy: {position: 'asc' as const}, take: 50},
} satisfies Prisma.AppointmentSelect;

async function matchDetail(db: PrismaClient, where: Prisma.AppointmentWhereInput): Promise<MatchDetail | null> {
  const row = await db.appointment.findFirst({where, select: serviceSelect});
  if (!row) return null;
  const tags = await db.$queryRaw<MatchDetail['tags']>`
    SELECT t."id", t."kind", t."name", (
      SELECT count(*) FROM "host_tag_people" p JOIN "appointment_hosts" ah ON ah."user_id" = p."user_id" AND ah."appointment_id" = ${row.id} AND ah."active" AND NOT (ah."fixed" AND ${row.assignment === 'FIXED_ROTATING'})
      JOIN "users" u ON u."id" = p."user_id" AND u."status" = 'active' WHERE p."tag_id" = t."id")::int AS "hosts"
    FROM "host_tags" t ORDER BY lower(t."kind"), lower(t."name") LIMIT ${L.tags}`;
  const questions = row.questions.map(questionOf).filter(canMatch);
  const set = row.matchQuestionId !== null && questions.some(q => q.id === row.matchQuestionId);
  return {
    match: set ? {questionId: row.matchQuestionId!, kind: row.matchKind, nobody: row.matchNobody as Nobody, text: row.matchText} : null,
    questions: questions.map(q => ({id: q.id, label: q.label, options: q.options})),
    tags,
  };
}

export const hostTagRoutes = new Hono()
  .get('/', ...read, async c => {
    // At most `L.tags` rows, so one page.
    const rows = await c.var.db.hostTag.findMany({select: tagSelect, orderBy: [{kind: 'asc'}, {name: 'asc'}], take: L.tags});
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.map(toTag)});
  })

  .get('/people', ...read, async c => {
    const items = await hostPeople(c.var.db);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  .get('/match/:id', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const detail = id ? await matchDetail(c.var.db, {id, assignment: {in: ['ROUND_ROBIN', 'FIXED_ROTATING']}, ...servicesOfWho(await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE))}) : null;
    c.header('Cache-Control', 'private, no-store');
    return detail ? c.json(detail) : noService(c);
  })

  .put('/match/:id', size, matchBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {match} = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id) return noService(c);
    const where = {id, assignment: {in: ['ROUND_ROBIN', 'FIXED_ROTATING']}, ...servicesOfWho(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE))};
    const done = await db.$transaction(async tx => {
      // An edit of the service at the same time waits: its questions and hosts are read after it.
      await tx.$queryRaw`SELECT "id" FROM "appointments" WHERE "id" = ${id} FOR NO KEY UPDATE`;
      const row = await tx.appointment.findFirst({where, select: serviceSelect});
      if (!row) return 'gone' as const;
      if (match) {
        const q = row.questions.map(questionOf).find(x => x.id === match.questionId);
        if (!q || !canMatch(q)) return {questionId: 'Choose a question with one answer out of a list, asked of everybody.'} as Fields;
        const known = await tx.hostTag.findFirst({where: {kind: await kindOf(tx, match.kind)}, select: {kind: true}});
        if (!known) return {kind: 'That kind is gone from the list. Choose another.'} as Fields;
        match.kind = known.kind;
      }
      await tx.appointment.update({
        where: {id: row.id},
        data: {matchQuestionId: match?.questionId ?? null, matchKind: match?.kind ?? '', matchNobody: match?.nobody ?? 'ANYONE', matchText: match?.nobody === 'MESSAGE' ? match.text : ''},
        select: {id: true},
      });
      return row.slug;
    });
    if (done === 'gone') return noService(c);
    if (typeof done === 'object') return c.json(invalid(done), 422);
    await Promise.all([
      clearAddresses([done]),
      audit(db, {actorUserId: c.var.viewer.id, action: 'appointment_match_changed', target: ['appointment', id], meta: match ? {on: true, kind: match.kind, nobody: match.nobody} : {on: false}}),
    ]);
    const detail = await matchDetail(db, where);
    return detail ? c.json(detail) : noService(c);
  })

  // The question made from the list, so nobody types a name twice. One that offers exactly these already is used.
  .post('/match/:id/ask', size, askBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {kind: asked} = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id) return noService(c);
    const where = {id, assignment: {in: ['ROUND_ROBIN', 'FIXED_ROTATING']}, ...servicesOfWho(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE))};
    const done = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "appointments" WHERE "id" = ${id} FOR NO KEY UPDATE`;
      const row = await tx.appointment.findFirst({where, select: {...serviceSelect, ...managedSelect, questions: {select: {...questionSelect, position: true}, orderBy: {position: 'asc'}, take: 50}}});
      if (!row) return 'gone' as const;
      const tags = await tx.hostTag.findMany({where: {kind: await kindOf(tx, asked)}, select: {kind: true, name: true}, orderBy: {name: 'asc'}, take: L.tags});
      if (!tags.length) return {kind: 'Nothing on your list is of that kind.'} as Fields;
      const {kind} = tags[0]!;
      const names = tags.map(t => t.name);
      let question = row.questions.map(questionOf).find(q => canMatch(q) && names.every(name => q.options.some(option => sameTag(option, name))))?.id;
      if (!question) {
        if (lockedKeys(copyOf(row)?.locks ?? []).has('questions')) return {kind: 'The questions of this service come from its template. Add the question there.'} as Fields;
        if (names.length + 1 > B.questionOptions) return {kind: `A question offers at most ${B.questionOptions} choices, and ${names.length} are on your list. Add the question to the service yourself.`} as Fields;
        if (row.questions.length >= B.questions) return {kind: `This service has ${B.questions} questions already, the most it can have.`} as Fields;
        const made = await tx.inviteeQuestion.create({
          data: {appointmentId: id, label: questionFor(kind), kind: 'select', required: true, choices: [...names, NO_WISH], position: (row.questions.at(-1)?.position ?? -1) + 1},
          select: {id: true},
        });
        question = made.id;
      }
      await tx.appointment.update({where: {id}, data: {matchQuestionId: question, matchKind: kind, matchNobody: 'ANYONE', matchText: ''}, select: {id: true}});
      return {slug: row.slug, kind};
    });
    if (done === 'gone') return noService(c);
    if (!('slug' in done)) return c.json(invalid(done as Fields), 422);
    const {slug, kind} = done as {slug: string; kind: string};
    await Promise.all([clearAddresses([slug]), audit(db, {actorUserId: c.var.viewer.id, action: 'appointment_match_changed', target: ['appointment', id], meta: {on: true, kind, nobody: 'ANYONE'}})]);
    const detail = await matchDetail(db, where);
    return detail ? c.json(detail) : noService(c);
  })

  .post('/', size, tagBody, ...write, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    try {
      const made = await db.$transaction(async tx => {
        // Two at once can't pass the most a site keeps.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('host_tags'), 0)`;
        if ((await tx.hostTag.count()) >= L.tags) return 'full' as const;
        if (!(await peopleOk(tx, input.people, []))) return 'people' as const;
        return tx.hostTag.create({data: {kind: await kindOf(tx, input.kind), name: input.name, people: {create: input.people.map(userId => ({userId}))}}, select: tagSelect});
      });
      if (made === 'full') return c.json(problem('too_many_tags', `You can have at most ${L.tags} skills and languages. Delete one first.`), 409);
      if (made === 'people') return c.json(invalid(NOT_PEOPLE), 422);
      await audit(db, {actorUserId: c.var.viewer.id, action: 'host_tag_created', target: ['host_tag', made.id], meta: {kind: made.kind, name: made.name, people: made.people.length}});
      return c.json({tag: toTag(made)}, 201);
    } catch (error) {
      if (isUnique(error)) return c.json(invalid(TAKEN), 409);
      throw error;
    }
  })

  .put('/:id', size, tagBody, ...write, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id) return noTag(c);
    try {
      const saved = await db.$transaction(async tx => {
        const locked = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "host_tags" WHERE "id" = ${id} FOR UPDATE`;
        if (!locked.length) return 'gone' as const;
        const before = await tx.hostTag.findUniqueOrThrow({where: {id}, select: tagSelect});
        if (!(await peopleOk(tx, input.people, before.people.map(p => p.userId)))) return 'people' as const;
        const kind = sameTag(before.kind, input.kind) ? input.kind : await kindOf(tx, input.kind);
        // The kind written another way: for every tag of it, and every service that matches by it.
        if (sameTag(before.kind, kind) && before.kind !== kind) {
          await tx.hostTag.updateMany({where: {kind: before.kind}, data: {kind}});
          await tx.appointment.updateMany({where: {matchKind: before.kind}, data: {matchKind: kind}});
        }
        return tx.hostTag.update({where: {id}, data: {kind, name: input.name, people: {deleteMany: {}, create: input.people.map(userId => ({userId}))}}, select: tagSelect});
      });
      if (saved === 'gone') return noTag(c);
      if (saved === 'people') return c.json(invalid(NOT_PEOPLE), 422);
      await audit(db, {actorUserId: c.var.viewer.id, action: 'host_tag_changed', target: ['host_tag', id], meta: {kind: saved.kind, name: saved.name, people: saved.people.length}});
      return c.json({tag: toTag(saved)});
    } catch (error) {
      if (isUnique(error)) return c.json(invalid(TAKEN), 409);
      throw error;
    }
  })

  .delete('/:id', ...write, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id) return noTag(c);
    try {
      const {count} = await db.hostTag.deleteMany({where: {id}});
      if (!count) return noTag(c);
    } catch (error) {
      // P2003: a rule of a routing form asks for it (Restrict); without it, the rule would send everybody to anybody.
      if ((error as {code?: unknown} | null)?.code === 'P2003') return c.json(problem('tag_in_use', 'A form’s rules use this. Take it out of those rules first, then delete it.'), 409);
      throw error;
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'host_tag_deleted', target: ['host_tag', id]});
    return c.json({ok: true});
  });
