import {Prisma} from '../generated/prisma/client';
import {maskPhone} from '../lib/booking';
import {CONTACT_LIMITS as L, type ContactCard, type ContactReminder, type Deal, type NotesPage, type TodoPage} from '../lib/contacts';
import type {PrismaClient} from '../platform/db';
import {contactNameSql, type ContactScope, seenSql} from './contact-store';

/** The reads of what staff keep about a person (routes/contact-people.ts and contact-deals.ts serve them). */

const day = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

/** A keyset place in time order: `<ms>.<id>`. */
export const timeCursor = (raw: unknown): {at: Date; id: number} | null | undefined => {
  if (raw === undefined || raw === '') return null;
  const match = typeof raw === 'string' ? /^(\d{1,15})\.(\d{1,9})$/.exec(raw) : null;
  return match ? {at: new Date(Number(match[1])), id: Number(match[2])} : undefined;
};

type NoteRow = {id: number; body: string; author_id: number; author: string | null; created_at: Date};

/** A page of a contact's notes, newest first. One statement. `edit.all`: may delete anybody's. */
export async function readNotes(db: PrismaClient, contactId: number, before: number | null, me: number, edit: {canEdit: boolean; all: boolean}): Promise<NotesPage> {
  const rows = await db.$queryRaw<NoteRow[]>`
    SELECT n."id", n."body", n."author_id", u."name" AS author, n."created_at"
    FROM "contact_notes" n LEFT JOIN "users" u ON u."id" = n."author_id"
    WHERE n."contact_id" = ${contactId} ${before ? Prisma.sql`AND n."id" < ${before}` : Prisma.empty}
    ORDER BY n."id" DESC LIMIT ${L.notesPage + 1}`;
  const page = rows.slice(0, L.notesPage);
  return {
    items: page.map(n => ({id: n.id, body: n.body, author: n.author, createdAt: n.created_at.toISOString(), canDelete: edit.canEdit && (edit.all || n.author_id === me)})),
    nextCursor: rows.length > L.notesPage ? String(page.at(-1)!.id) : null,
  };
}

type DealRow = {
  id: number;
  title: string;
  stage_id: number;
  amount_minor: number | null;
  currency: string | null;
  expected_on: Date | null;
  owner_id: number | null;
  owner: string | null;
  version: number;
  contact_id: number;
  contact: string;
  can_edit: boolean;
};

/** `mayEdit`: SQL on `ct`, may the viewer change this person's deals. */
const dealColumns = (mayEdit: Prisma.Sql) => Prisma.sql`d."id", d."title", d."stage_id", d."amount_minor", d."currency", d."expected_on", d."owner_id", o."name" AS owner, d."version", d."contact_id", ${contactNameSql} AS contact, ${mayEdit} AS can_edit`;

const toDeal = (d: DealRow): Deal => ({
  id: d.id,
  title: d.title,
  stageId: d.stage_id,
  amountMinor: d.amount_minor,
  currency: d.currency,
  expectedOn: day(d.expected_on),
  owner: d.owner_id !== null ? {id: d.owner_id, name: d.owner} : null,
  version: d.version,
  contact: {id: `c${d.contact_id}`, name: d.contact},
  canEdit: d.can_edit,
});

/** Deals matching `where` (SQL on the deal `d` and its contact `ct`), newest first. One statement. */
export async function readDeals(db: Pick<PrismaClient, '$queryRaw'>, where: Prisma.Sql, take: number, mayEdit: Prisma.Sql): Promise<Deal[]> {
  const rows = await db.$queryRaw<DealRow[]>`
    SELECT ${dealColumns(mayEdit)}
    FROM "deals" d JOIN "contacts" ct ON ct."id" = d."contact_id" LEFT JOIN "users" o ON o."id" = d."owner_id"
    WHERE ${where} ORDER BY d."id" DESC LIMIT ${take}`;
  return rows.map(toDeal);
}

/** The first deals of every stage, `take` each. One statement, each stage walked on its own index. */
export async function readStageDeals(db: PrismaClient, where: Prisma.Sql, take: number, mayEdit: Prisma.Sql): Promise<Deal[]> {
  const rows = await db.$queryRaw<DealRow[]>`
    SELECT x.* FROM "deal_stages" s CROSS JOIN LATERAL (
      SELECT ${dealColumns(mayEdit)}
      FROM "deals" d JOIN "contacts" ct ON ct."id" = d."contact_id" LEFT JOIN "users" o ON o."id" = d."owner_id"
      WHERE d."stage_id" = s."id" AND ${where} ORDER BY d."id" DESC LIMIT ${take}
    ) x`;
  return rows.map(toDeal);
}

const toReminder = (r: {id: number; body: string; dueAt: Date; byEmail: boolean}): ContactReminder => ({id: r.id, body: r.body, dueAt: r.dueAt.toISOString(), byEmail: r.byEmail});

/** Everything saved about one contact: a few reads side by side. `contactId` null: nothing yet. */
export async function readCard(
  db: PrismaClient,
  contactId: number | null,
  o: {me: number; full: boolean; canEdit: boolean; all: boolean}
): Promise<ContactCard> {
  const empty: ContactCard = {
    firstName: null,
    lastName: null,
    company: null,
    phone: null,
    values: {},
    lists: [],
    favourite: false,
    reminders: [],
    notes: {items: [], nextCursor: null},
    deals: [],
    canEdit: o.canEdit,
  };
  if (contactId === null) return empty;
  const [row, notes, deals] = await Promise.all([
    db.contact.findUnique({
      where: {id: contactId},
      select: {
        firstName: true,
        lastName: true,
        company: true,
        phone: true,
        values: {select: {fieldId: true, value: true}, take: 50},
        lists: {select: {listId: true}, orderBy: {listId: 'asc'}, take: 100},
        favourites: {where: {userId: o.me}, select: {userId: true}, take: 1},
        reminders: {where: {userId: o.me, doneAt: null}, select: {id: true, body: true, dueAt: true, byEmail: true}, orderBy: [{dueAt: 'asc'}, {id: 'asc'}], take: 50},
      },
    }),
    readNotes(db, contactId, null, o.me, o),
    // None while deals are off.
    readDeals(db, Prisma.sql`d."contact_id" = ${contactId} AND EXISTS (SELECT 1 FROM "platform_settings" ps WHERE ps."id" = 1 AND ps."deals_enabled")`, L.deals, Prisma.sql`${o.canEdit}::boolean`),
  ]);
  if (!row) return empty;
  return {
    firstName: row.firstName,
    lastName: row.lastName,
    company: row.company,
    phone: row.phone ? (o.full ? row.phone : maskPhone(row.phone)) : null,
    values: Object.fromEntries(row.values.map(v => [String(v.fieldId), v.value])),
    lists: row.lists.map(l => l.listId),
    favourite: row.favourites.length > 0,
    reminders: row.reminders.map(toReminder),
    notes,
    deals,
    canEdit: o.canEdit,
  };
}

/** The viewer's own reminders still to do, the soonest (and overdue) first. One statement. */
export async function readTodo(db: PrismaClient, reach: ContactScope, cursor: {at: Date; id: number} | null): Promise<TodoPage> {
  const rows = await db.$queryRaw<{id: number; body: string; due_at: Date; by_email: boolean; contact_id: number; name: string | null}[]>`
    SELECT r."id", r."body", r."due_at", r."by_email", r."contact_id", CASE WHEN ${seenSql(reach)} THEN ${contactNameSql} END AS name
    FROM "contact_reminders" r JOIN "contacts" ct ON ct."id" = r."contact_id"
    WHERE r."user_id" = ${reach.me} AND r."done_at" IS NULL ${cursor ? Prisma.sql`AND (r."due_at", r."id") > (${cursor.at}, ${cursor.id})` : Prisma.empty}
    ORDER BY r."due_at", r."id" LIMIT ${L.remindersPage + 1}`;
  const page = rows.slice(0, L.remindersPage);
  const last = page.at(-1);
  return {
    items: page.map(r => ({
      ...toReminder({id: r.id, body: r.body, dueAt: r.due_at, byEmail: r.by_email}),
      contact: r.name !== null ? {id: `c${r.contact_id}`, name: r.name} : null,
    })),
    nextCursor: rows.length > L.remindersPage && last ? `${last.due_at.getTime()}.${last.id}` : null,
  };
}
