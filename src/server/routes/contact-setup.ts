import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {cleanLine, CONTACT_LIMITS as L, type ContactFieldDef, type ContactSetup, FIELD_KINDS, type FieldKind} from '../../lib/contacts';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {isUniqueViolation, lockSetup} from '../contact-store';
import {PERMISSIONS} from '../permissions';

/**
 * How the business sets up its Contacts (docs/API.md): the owner's own fields, and the lists people are put in.
 *
 *   GET    /site-api/contacts/setup                    whoever sees contacts: what the screen needs
 *   POST   /site-api/contacts/setup/:part              {name, kind?, options?}; part: fields or lists
 *   PATCH  /site-api/contacts/setup/:part/:id          {name?, options?}
 *   POST   /site-api/contacts/setup/:part/order        {ids}: every id, in the new order
 *   DELETE /site-api/contacts/setup/:part/:id          a field takes its answers with it, a list lets its people go
 *
 * Writes: `site:booking:settings`. The limits hold with two people adding at once (one lock).
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the fields.'), fields});
const idOf = (value: unknown): number => (typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : 0);

type Part = 'fields' | 'lists';
const PARTS = {
  fields: {table: Prisma.sql`"contact_fields"`, max: L.fields, name: L.label, one: 'field', target: 'contact_field'},
  lists: {table: Prisma.sql`"contact_lists"`, max: L.lists, name: L.label, one: 'list', target: 'contact_list'},
} as const;
const partOf = (c: Context): Part | null => {
  const part = c.req.param('part');
  return part === 'fields' || part === 'lists' ? part : null;
};

const optionsOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);

export const toField = (f: {id: number; name: string; kind: string; options: unknown}): ContactFieldDef => ({id: f.id, name: f.name, kind: f.kind as FieldKind, options: optionsOf(f.options)});

export const loadFields = async (db: Pick<PrismaClient, 'contactField'>): Promise<ContactFieldDef[]> =>
  (await db.contactField.findMany({select: {id: true, name: true, kind: true, options: true}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: 50})).map(toField);

export async function loadSetup(db: PrismaClient): Promise<ContactSetup> {
  const [fields, lists] = await Promise.all([
    loadFields(db),
    db.contactList.findMany({select: {id: true, name: true}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: 50}),
  ]);
  return {fields, lists};
}

/** `{name?, kind?, options?}`, each checked when given. */
const itemBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const name = v.name === undefined ? undefined : cleanLine(v.name);
  if (name === '') fields.name = 'Enter a name.';
  const kind = v.kind === undefined ? undefined : FIELD_KINDS.find(k => k === v.kind);
  if (v.kind !== undefined && !kind) fields.kind = 'Choose text, number, date or choice.';
  let options: string[] | undefined;
  if (v.options !== undefined) {
    options = [];
    for (const raw of Array.isArray(v.options) ? v.options.slice(0, L.fieldOptions + 1) : []) {
      const option = cleanLine(raw);
      if (option && !options.some(o => o.toLowerCase() === option.toLowerCase())) options.push(option);
    }
    if (options.length > L.fieldOptions) fields.options = `Use at most ${L.fieldOptions} choices.`;
    else if (options.some(o => o.length > L.fieldOption)) fields.options = `Keep each choice to ${L.fieldOption} characters.`;
  }
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {name, kind, options};
});

const orderBody = validator('json', (value, c) => {
  const ids = (value as {ids?: unknown} | null)?.ids;
  if (!Array.isArray(ids) || ids.length > 100 || !ids.every((id): id is number => Number.isSafeInteger(id) && id > 0) || new Set(ids).size !== ids.length) {
    return c.json(invalid({ids: 'Send every id once, in the new order.'}), 422);
  }
  return {ids: ids as number[]};
});

const read = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb] as const;
const write = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb] as const;

const noPart = (c: Context) => c.json(problem('not_found', 'Nothing here.'), 404);
const taken = (c: Context, one: string) => c.json(invalid({name: `There is already a ${one} with that name.`}), 422);
const tooLong = (c: Context, max: number) => c.json(invalid({name: `Use at most ${max} characters.`}), 422);

export const contactSetupRoutes = new Hono()
  .get('/setup', ...read, async c => {
    const setup = await loadSetup(c.var.db);
    c.header('Cache-Control', 'private, no-store');
    return c.json(setup);
  })

  .post('/setup/:part/order', orderBody, ...write, async c => {
    const part = partOf(c);
    if (!part) return noPart(c);
    const {ids} = c.req.valid('json');
    const db = c.var.db;
    const [, count] = await db.$transaction([
      lockSetup(db),
      // Every one of them or none: something added or removed meanwhile is a 409.
      db.$executeRaw`
        UPDATE ${PARTS[part].table} t SET "position" = o."n" FROM unnest(${ids}::int[]) WITH ORDINALITY AS o("id", "n")
        WHERE t."id" = o."id" AND (SELECT count(*) FROM ${PARTS[part].table}) = ${ids.length}::int
          AND (SELECT count(*) FROM ${PARTS[part].table} x WHERE x."id" = ANY(${ids}::int[])) = ${ids.length}::int`,
    ]);
    if (count !== ids.length) return c.json(problem('changed', 'Somebody changed these in the meantime. Try again.'), 409);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_setup_changed', meta: {part, change: 'order'}});
    return c.json({ok: true});
  })

  .post('/setup/:part', itemBody, ...write, async c => {
    const part = partOf(c);
    if (!part) return noPart(c);
    const {table, max, name: long, one, target} = PARTS[part];
    const {name, kind, options = []} = c.req.valid('json');
    if (!name) return c.json(invalid({name: 'Enter a name.'}), 422);
    if (name.length > long) return tooLong(c, long);
    if (part === 'fields' && !kind) return c.json(invalid({kind: 'Choose text, number, date or choice.'}), 422);
    if (part === 'fields' && kind === 'choice' && !options.length) return c.json(invalid({options: 'Add at least one choice.'}), 422);
    const db = c.var.db;
    const extra = part === 'fields' ? {columns: Prisma.sql`, "kind", "options"`, values: Prisma.sql`, ${kind!}, ${JSON.stringify(kind === 'choice' ? options : [])}::jsonb`} : {columns: Prisma.empty, values: Prisma.empty};
    let id: number | undefined;
    try {
      const [, rows] = await db.$transaction([
        lockSetup(db),
        db.$queryRaw<{id: number}[]>`
          INSERT INTO ${table} ("name", "position"${extra.columns})
          SELECT ${name}, n."last" + 1${extra.values} FROM (SELECT count(*) AS "count", COALESCE(max("position"), 0) AS "last" FROM ${table}) n
          WHERE n."count" < ${max} RETURNING "id"`,
      ]);
      id = rows[0]?.id;
    } catch (error) {
      if (isUniqueViolation(error)) return taken(c, one);
      throw error;
    }
    if (!id) return c.json(problem('too_many', `You can have at most ${max}. Remove one first.`), 409);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_setup_changed', target: [target, id], meta: {part, change: 'added'}});
    return c.json({id}, 201);
  })

  .patch('/setup/:part/:id', itemBody, ...write, async c => {
    const part = partOf(c);
    const id = idOf(c.req.param('id'));
    if (!part || !id) return noPart(c);
    const {name: long, one, target} = PARTS[part];
    const {name, options} = c.req.valid('json');
    if (name && name.length > long) return tooLong(c, long);
    const db = c.var.db;
    let count: number;
    try {
      if (part === 'fields') {
        if (options && !options.length) {
          const field = await db.contactField.findUnique({where: {id}, select: {kind: true}});
          if (field?.kind === 'choice') return c.json(invalid({options: 'Add at least one choice.'}), 422);
        }
        // What it holds can't change (the answers would no longer fit). An answer whose choice goes stays as it was.
        count = await db.$executeRaw`
          UPDATE "contact_fields" SET "name" = COALESCE(${name ?? null}, "name"),
            "options" = CASE WHEN "kind" = 'choice' THEN COALESCE(${options ? JSON.stringify(options) : null}::jsonb, "options") ELSE "options" END
          WHERE "id" = ${id}`;
      } else {
        count = await db.$executeRaw`UPDATE ${PARTS[part].table} SET "name" = COALESCE(${name ?? null}, "name") WHERE "id" = ${id}`;
      }
    } catch (error) {
      if (isUniqueViolation(error)) return taken(c, one);
      throw error;
    }
    if (!count) return noPart(c);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_setup_changed', target: [target, id], meta: {part, change: 'edited'}});
    return c.json({ok: true});
  })

  .delete('/setup/:part/:id', ...write, async c => {
    const part = partOf(c);
    const id = idOf(c.req.param('id'));
    if (!part || !id) return noPart(c);
    const db = c.var.db;
    const {count} = part === 'fields' ? await db.contactField.deleteMany({where: {id}}) : await db.contactList.deleteMany({where: {id}});
    if (!count) return noPart(c);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_setup_changed', target: [PARTS[part].target, id], meta: {part, change: 'removed'}});
    return c.json({ok: true});
  });
