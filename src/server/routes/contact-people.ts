import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {normalizePhone} from '../../lib/booking';
import {type CompaniesPage, cleanFieldValue, cleanHostNote, cleanLine, CONTACT_LIMITS as L} from '../../lib/contacts';
import {audit} from '../../platform/auth';
import {normalizeEmail} from '../../platform/auth/input';
import type {PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {readCard, readNotes, readTodo, timeCursor} from '../contact-cards';
import {contactSearchOf, handleOf} from '../contact-queries';
import {contactOfSql, contactScope, type ContactScope, ensureContact, findPerson, type Handle, isContactGone, lockContacts, type PersonRef, seenSql} from '../contact-store';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {loadFields} from './contact-setup';

/**
 * What staff keep about a person (docs/API.md; who may see and change it: src/server/contact-store.ts).
 *
 *   POST   /site-api/contacts                    `site:booking:manage`: add somebody who hasn't booked
 *   GET    /site-api/contacts/companies?cursor=  the companies of the people you may see, with how many
 *   GET    /site-api/contacts/reminders?cursor=  your own reminders still to do
 *   PATCH  /site-api/contacts/reminders/:rid     {done} ; DELETE removes it: your own only
 *   GET    /site-api/contacts/:id/card           everything saved about them
 *   PATCH  /site-api/contacts/:id/card           only what is sent changes: {firstName, lastName, phone, company, values}
 *   PUT    /site-api/contacts/:id/favourite      {on}: your own
 *   PUT    /site-api/contacts/:id/lists/:list    {on}
 *   GET    /site-api/contacts/:id/notes?cursor=  older notes; POST {body}; DELETE /:id/notes/:note: yours, or any with
 *                                                `site:booking:manage`
 *   POST   /site-api/contacts/:id/reminders      {body, dueAt, byEmail}: your own
 *
 * Reads: `site:booking:read` / `_own`. Changes: `site:booking:manage` / `_own`, for people the permission reaches
 * (anybody else: 404). A favourite and a reminder are personal, so reading is enough. Nothing here stores that a
 * person agreed to marketing email: adding somebody is not their yes.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the fields.'), fields});
const idOf = (value: unknown): number => (typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : 0);
const noContact = (c: Context) => c.json(problem('not_found', 'No such contact.'), 404);
const objectOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** Name, phone and company, each checked when it is sent; `null` = emptied. */
function personFields(v: Record<string, unknown>, fields: Fields) {
  const line = (key: 'firstName' | 'lastName' | 'company', max: number): string | null | undefined => {
    if (v[key] === undefined) return undefined;
    const text = cleanLine(v[key]);
    if (text.length > max) fields[key] = `Use at most ${max} characters.`;
    return text || null;
  };
  const phone = v.phone === undefined ? undefined : cleanLine(v.phone) ? normalizePhone(v.phone) : null;
  if (phone === null && cleanLine(v.phone)) fields.phone = 'Enter the phone number with its country code, like +44 20 7946 0000.';
  return {firstName: line('firstName', L.name), lastName: line('lastName', L.name), company: line('company', L.company), phone};
}

const addBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const fields: Fields = {};
  const person = personFields(v, fields);
  if (!person.firstName && !fields.firstName) fields.firstName = 'Enter their first name.';
  const email = normalizeEmail(v.email);
  if (!email || email.includes('•')) fields.email = 'Enter an email address like name@example.com.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {firstName: person.firstName!, lastName: person.lastName ?? null, company: person.company ?? null, phone: person.phone ?? null, email: email!};
});

const cardBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const fields: Fields = {};
  const person = personFields(v, fields);
  const values = Object.entries(objectOf(v.values));
  if (values.length > 50 || values.some(([id]) => !idOf(id))) fields.values = 'Reload the page and try again.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {person, values: values.map(([id, raw]) => ({id: Number(id), raw}))};
});

const noteBody = validator('json', (value, c) => {
  const body = cleanHostNote(typeof objectOf(value).body === 'string' ? String(objectOf(value).body) : '');
  if (!body) return c.json(invalid({body: 'Write a note first.'}), 422);
  if (body.length > L.note) return c.json(invalid({body: `Keep the note to ${L.note.toLocaleString('en')} characters.`}), 422);
  return {body};
});

const YEAR = 366 * 86_400_000;
const reminderBody = validator('json', (value, c) => {
  const v = objectOf(value);
  const fields: Fields = {};
  const body = cleanLine(v.body);
  if (!body) fields.body = 'Write what to remember.';
  else if (body.length > L.reminder) fields.body = `Keep it to ${L.reminder} characters.`;
  const dueAt = typeof v.dueAt === 'string' && v.dueAt.length <= 40 ? new Date(v.dueAt) : new Date(NaN);
  if (Number.isNaN(dueAt.getTime())) fields.dueAt = 'Choose a day and a time.';
  else if (dueAt.getTime() < Date.now() - 60_000) fields.dueAt = 'Choose a time still to come.';
  else if (dueAt.getTime() > Date.now() + 5 * YEAR) fields.dueAt = 'Choose a day within five years.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {body, dueAt, byEmail: v.byEmail === true};
});

const peopleBody = validator('json', (value, c) => {
  const {ids, on} = objectOf(value);
  const handles = Array.isArray(ids) && ids.length <= L.tick ? [...new Set(ids)].map(id => (typeof id === 'string' ? handleOf(id) : null)) : [];
  if (!handles.length || handles.some(h => !h)) return c.json(invalid({ids: `Choose 1 to ${L.tick} people.`}), 422);
  if (on !== undefined && typeof on !== 'boolean') return c.json(invalid({on: 'Say yes or no.'}), 422);
  return {handles: handles as Handle[], on: on !== false};
});

const flagBody = (key: 'on' | 'done') =>
  validator('json', (value, c) => {
    const flag = objectOf(value)[key];
    return typeof flag === 'boolean' ? {flag} : c.json(invalid({[key]: 'Say yes or no.'}), 422);
  });

const read = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb] as const;
/** The viewer's own things: seeing the person is enough, but the demo account changes nothing. */
const personal = [withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb] as const;
const write = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb] as const;

/** The person of `:id` as `codename` reaches them. */
async function personOf(c: Context, db: PrismaClient, codename: string): Promise<{person: PersonRef; reach: ContactScope} | null> {
  const handle = handleOf(c.req.param('id') ?? '');
  if (!handle) return null;
  const reach = await contactScope(c, codename);
  const person = await findPerson(db, handle, reach);
  return person ? {person, reach} : null;
}

/** May the viewer change this person's card, and may they delete anybody's notes (`all`)? */
async function editOf(c: Context, db: PrismaClient): Promise<{canEdit: boolean; all: boolean}> {
  const scope = await permissionScope(c, PERMISSIONS.BOOKING_MANAGE);
  return {all: scope === 'all', canEdit: scope === 'all' || (scope === 'own' && (await personOf(c, db, PERMISSIONS.BOOKING_MANAGE)) !== null)};
}

export const contactPeopleRoutes = new Hono()
  // They were erased while this was being saved.
  .onError((error, c) => {
    if (isContactGone(error)) return noContact(c);
    throw error;
  })
  .post('/', addBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb, async c => {
    const p = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const row = await db.$transaction(async tx => {
      await lockContacts(tx);
      const [answer] = await tx.$queryRaw<{made: number | null; old: number | null; account: number | null; guest: number | null}[]>`
        WITH who AS (SELECT ${p.email}::varchar AS email, (SELECT "id" FROM "users" WHERE "email" = ${p.email}) AS account),
        old AS (SELECT ct."id" FROM who JOIN LATERAL (${contactOfSql(Prisma.sql`who.account`, Prisma.sql`who.email`)}) ct ON true),
        booked AS (
          SELECT (SELECT b."user_id" FROM "bookings" b, who WHERE b."user_id" = who.account LIMIT 1) AS account,
            (SELECT max(b."id") FROM "bookings" b, who WHERE b."user_id" IS NULL AND b."email" = who.email) AS guest
        ),
        made AS (
          INSERT INTO "contacts" ("email", "first_name", "last_name", "phone", "company", "source", "created_by_id")
          SELECT ${p.email}, ${p.firstName}, ${p.lastName}, ${p.phone}, ${p.company}, 'manual', ${me}::int FROM booked
          WHERE NOT EXISTS (SELECT 1 FROM old) AND booked.account IS NULL AND booked.guest IS NULL AND (SELECT count(*) FROM "contacts") < ${L.saved}
          RETURNING "id"
        )
        SELECT (SELECT "id" FROM made) AS made, (SELECT "id" FROM old) AS old, booked.account, booked.guest FROM booked`;
      return answer!;
    });
    if (row.made === null) {
      // Added by somebody else a moment ago, imported, or they booked: open that one.
      const id = row.old !== null ? `c${row.old}` : row.account !== null ? `u${row.account}` : row.guest !== null ? `g${row.guest}` : null;
      return id
        ? c.json({...problem('contact_exists', 'This person is already in your contacts.'), fields: {email: 'This person is already in your contacts.'}, id}, 409)
        : c.json(problem('too_many', `You can keep at most ${L.saved.toLocaleString('en')} people.`), 409);
    }
    await audit(db, {actorUserId: me, action: 'contact_added', target: ['contact', row.made]});
    return c.json({id: `c${row.made}`}, 201);
  })

  .get('/companies', ...read, async c => {
    const after = contactSearchOf(c.req.query('cursor')).slice(0, L.company);
    const reach = await contactScope(c, PERMISSIONS.BOOKING_READ);
    // Grouped whatever the capitals; on the index of `lower(company)`.
    const rows = await c.var.db.$queryRaw<{key: string; name: string; people: number}[]>`
      SELECT lower(ct."company") AS key, min(ct."company") AS name, count(*)::int AS people
      FROM "contacts" ct WHERE ct."company" IS NOT NULL AND lower(ct."company") > lower(${after}::text) AND ${seenSql(reach)}
      GROUP BY 1 ORDER BY 1 LIMIT ${L.companiesPage + 1}`;
    const items = rows.slice(0, L.companiesPage);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: items.map(({name, people}) => ({name, people})), nextCursor: rows.length > L.companiesPage ? items.at(-1)!.key : null} satisfies CompaniesPage);
  })

  .get('/reminders', ...read, async c => {
    const cursor = timeCursor(c.req.query('cursor'));
    if (cursor === undefined) return c.json(invalid({cursor: 'Start from the first page again.'}), 422);
    const reach = await contactScope(c, PERMISSIONS.BOOKING_READ);
    const page = await readTodo(c.var.db, reach, cursor);
    c.header('Cache-Control', 'private, no-store');
    return c.json(page);
  })

  // Theirs alone: somebody else's reminder is a 404, the owner's viewer included.
  .patch('/reminders/:rid', flagBody('done'), ...personal, async c => {
    const {flag} = c.req.valid('json');
    const {count} = await c.var.db.contactReminder.updateMany({where: {id: idOf(c.req.param('rid')), userId: c.var.viewer.id!}, data: {doneAt: flag ? new Date() : null}});
    return count ? c.json({ok: true}) : c.json(problem('not_found', 'No such reminder.'), 404);
  })
  .delete('/reminders/:rid', ...personal, async c => {
    const {count} = await c.var.db.contactReminder.deleteMany({where: {id: idOf(c.req.param('rid')), userId: c.var.viewer.id!}});
    return count ? c.json({ok: true}) : c.json(problem('not_found', 'No such reminder.'), 404);
  })

  .get('/:id/card', ...read, async c => {
    const db = c.var.db;
    const [found, edit, full] = await Promise.all([personOf(c, db, PERMISSIONS.BOOKING_READ), editOf(c, db), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    if (!found) return noContact(c);
    const card = await readCard(db, found.person.contactId, {me: c.var.viewer.id!, full, ...edit});
    c.header('Cache-Control', 'private, no-store');
    return c.json(card);
  })

  .patch('/:id/card', cardBody, ...write, async c => {
    const db = c.var.db;
    const {person: p, values} = c.req.valid('json');
    const [found, defs] = await Promise.all([personOf(c, db, PERMISSIONS.BOOKING_MANAGE), values.length ? loadFields(db) : []]);
    if (!found) return noContact(c);
    const fields: Fields = {};
    // Never booked, so there is no other name to show.
    if (p.firstName === null && found.person.handle.kind === 'c') fields.firstName = 'Enter their first name.';
    const set: {id: number; value: string}[] = [];
    for (const {id, raw} of values) {
      const def = defs.find(f => f.id === id);
      // Removed by the owner since the form opened: nothing to save it in.
      if (!def) continue;
      const clean = cleanFieldValue(def, raw);
      if ('error' in clean) fields[`values.${id}`] = clean.error;
      else set.push({id, value: clean.value});
    }
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    const id = await ensureContact(db, found.person, c.var.viewer.id!);
    if (id === null) return noContact(c);
    const kept = set.filter(v => v.value);
    const put = (column: Prisma.Sql, value: string | null | undefined) => (value === undefined ? column : Prisma.sql`${value}`);
    const [saved] = await db.$queryRaw<{id: number}[]>`
      WITH c AS (
        UPDATE "contacts" SET "first_name" = ${put(Prisma.sql`"first_name"`, p.firstName)}, "last_name" = ${put(Prisma.sql`"last_name"`, p.lastName)},
          "phone" = ${put(Prisma.sql`"phone"`, p.phone)}, "company" = ${put(Prisma.sql`"company"`, p.company)}, "updated_at" = now()
        WHERE "id" = ${id} RETURNING "id"
      ),
      gone AS (DELETE FROM "contact_values" WHERE "contact_id" = ${id} AND "field_id" = ANY(${set.filter(v => !v.value).map(v => v.id)}::int[])),
      kept AS (
        INSERT INTO "contact_values" ("contact_id", "field_id", "value")
        SELECT c."id", f."id", v."value" FROM c, unnest(${kept.map(v => v.id)}::int[], ${kept.map(v => v.value)}::text[]) AS v("id", "value") JOIN "contact_fields" f ON f."id" = v."id"
        ON CONFLICT ("contact_id", "field_id") DO UPDATE SET "value" = EXCLUDED."value"
      )
      SELECT "id" FROM c`;
    if (!saved) return noContact(c);
    // Which details changed; never what they say.
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_edited', target: ['contact', id], meta: {fields: [...Object.keys(p).filter(key => p[key as keyof typeof p] !== undefined), ...(set.length ? ['own'] : [])]}});
    return c.json({ok: true});
  })

  .put('/:id/favourite', flagBody('on'), ...personal, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const found = await personOf(c, db, PERMISSIONS.BOOKING_READ);
    if (!found) return noContact(c);
    if (!c.req.valid('json').flag) {
      if (found.person.contactId !== null) await db.contactFavourite.deleteMany({where: {userId: me, contactId: found.person.contactId}});
      return c.json({ok: true});
    }
    const id = await ensureContact(db, found.person, me);
    const count = id === null ? 0 : await db.$executeRaw`INSERT INTO "contact_favourites" ("user_id", "contact_id") SELECT ${me}::int, "id" FROM "contacts" WHERE "id" = ${id} ON CONFLICT ("user_id", "contact_id") DO UPDATE SET "user_id" = EXCLUDED."user_id"`;
    return count ? c.json({ok: true}) : noContact(c);
  })

  .put('/:id/lists/:list', flagBody('on'), ...write, async c => {
    const db = c.var.db;
    const list = idOf(c.req.param('list'));
    const {flag} = c.req.valid('json');
    const [found, known] = await Promise.all([personOf(c, db, PERMISSIONS.BOOKING_MANAGE), db.contactList.findUnique({where: {id: list}, select: {id: true}})]);
    if (!found) return noContact(c);
    if (!known) return c.json(problem('not_found', 'That list is gone. Reload the page.'), 404);
    if (!flag && found.person.contactId === null) return c.json({ok: true});
    const id = await ensureContact(db, found.person, c.var.viewer.id!);
    if (id === null) return noContact(c);
    const changed = flag
      ? await db.$executeRaw`
          INSERT INTO "contact_list_members" ("contact_id", "list_id") SELECT ct."id", l."id" FROM "contacts" ct, "contact_lists" l WHERE ct."id" = ${id} AND l."id" = ${list}
          ON CONFLICT ("contact_id", "list_id") DO NOTHING`
      : (await db.contactListMember.deleteMany({where: {contactId: id, listId: list}})).count;
    if (changed) await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_listed', target: ['contact', id], meta: {list, on: flag}});
    return c.json({ok: true});
  })

  // Several people onto one list, or off it with `on: false` (ticked on the screen). Somebody the viewer may not change is left out.
  .post('/lists/:list', peopleBody, ...write, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const {handles, on} = c.req.valid('json');
    const list = idOf(c.req.param('list'));
    const [reach, known] = await Promise.all([contactScope(c, PERMISSIONS.BOOKING_MANAGE), db.contactList.findUnique({where: {id: list}, select: {id: true}})]);
    if (!known) return c.json(problem('not_found', 'That list is gone. Reload the page.'), 404);
    const ids: number[] = [];
    // A few at a time: each may need a row of their own first (nobody without one is on a list).
    for (let at = 0; at < handles.length; at += 5) {
      const found = await Promise.all(
        handles.slice(at, at + 5).map(async handle => {
          const person = await findPerson(db, handle, reach);
          return person && (on ? ensureContact(db, person, me) : person.contactId);
        })
      );
      ids.push(...found.filter(id => id !== null));
    }
    const changed = on
      ? await db.$executeRaw`
          INSERT INTO "contact_list_members" ("contact_id", "list_id") SELECT ct."id", l."id" FROM "contacts" ct, "contact_lists" l WHERE ct."id" = ANY(${ids}::int[]) AND l."id" = ${list}
          ON CONFLICT ("contact_id", "list_id") DO NOTHING`
      : (await db.contactListMember.deleteMany({where: {listId: list, contactId: {in: ids}}})).count;
    if (changed) await audit(db, {actorUserId: me, action: 'contact_listed', target: ['contact_list', list], meta: {list, on, people: changed}});
    return c.json({changed});
  })

  .get('/:id/notes', ...read, async c => {
    const db = c.var.db;
    const raw = c.req.query('cursor');
    const before = raw ? idOf(raw) : null;
    if (before === 0) return c.json(invalid({cursor: 'Start from the first page again.'}), 422);
    const [found, edit] = await Promise.all([personOf(c, db, PERMISSIONS.BOOKING_READ), editOf(c, db)]);
    if (!found) return noContact(c);
    const page = found.person.contactId === null ? {items: [], nextCursor: null} : await readNotes(db, found.person.contactId, before, c.var.viewer.id!, edit);
    c.header('Cache-Control', 'private, no-store');
    return c.json(page);
  })

  .post('/:id/notes', noteBody, ...write, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const found = await personOf(c, db, PERMISSIONS.BOOKING_MANAGE);
    const id = found && (await ensureContact(db, found.person, me));
    if (!id) return noContact(c);
    const [row] = await db.$queryRaw<{id: number | null; there: boolean}[]>`
      WITH made AS (
        INSERT INTO "contact_notes" ("contact_id", "author_id", "body")
        SELECT ct."id", ${me}::int, ${c.req.valid('json').body} FROM "contacts" ct
        WHERE ct."id" = ${id} AND (SELECT count(*) FROM "contact_notes" n WHERE n."contact_id" = ct."id") < ${L.notes}
        RETURNING "id"
      )
      SELECT (SELECT "id" FROM made) AS id, EXISTS (SELECT 1 FROM "contacts" WHERE "id" = ${id}) AS there`;
    if (!row?.there) return noContact(c);
    if (!row.id) return c.json(problem('too_many', `One contact holds at most ${L.notes.toLocaleString('en')} notes. Delete an old one first.`), 409);
    await audit(db, {actorUserId: me, action: 'contact_note_added', target: ['contact', id], meta: {length: c.req.valid('json').body.length}});
    return c.json({id: row.id}, 201);
  })

  .delete('/:id/notes/:note', ...write, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const found = await personOf(c, db, PERMISSIONS.BOOKING_MANAGE);
    if (!found || found.person.contactId === null) return noContact(c);
    const {count} = await db.contactNote.deleteMany({
      where: {id: idOf(c.req.param('note')), contactId: found.person.contactId, ...(found.reach.all ? {} : {authorId: me})},
    });
    if (!count) return c.json(problem('not_found', 'No such note.'), 404);
    await audit(db, {actorUserId: me, action: 'contact_note_deleted', target: ['contact', found.person.contactId]});
    return c.json({ok: true});
  })

  .post('/:id/reminders', reminderBody, ...personal, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const {body, dueAt, byEmail} = c.req.valid('json');
    const found = await personOf(c, db, PERMISSIONS.BOOKING_READ);
    const id = found && (await ensureContact(db, found.person, me));
    if (!id) return noContact(c);
    const [row] = await db.$queryRaw<{id: number | null; there: boolean}[]>`
      WITH made AS (
        INSERT INTO "contact_reminders" ("contact_id", "user_id", "body", "due_at", "by_email")
        SELECT ct."id", ${me}::int, ${body}, ${dueAt}, ${byEmail} FROM "contacts" ct
        WHERE ct."id" = ${id} AND (SELECT count(*) FROM "contact_reminders" r WHERE r."user_id" = ${me} AND r."done_at" IS NULL) < ${L.reminders}
        RETURNING "id"
      )
      SELECT (SELECT "id" FROM made) AS id, EXISTS (SELECT 1 FROM "contacts" WHERE "id" = ${id}) AS there`;
    if (!row?.there) return noContact(c);
    if (!row.id) return c.json(problem('too_many', `You have ${L.reminders} reminders still to do. Finish some first.`), 409);
    return c.json({id: row.id}, 201);
  });
