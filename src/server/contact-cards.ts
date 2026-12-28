import {Prisma} from '../generated/prisma/client';
import {maskPhone} from '../lib/booking';
import {CONTACT_LIMITS as L, type ContactCard, type NotesPage} from '../lib/contacts';
import type {PrismaClient} from '../platform/db';

/** The reads of what staff keep about a person (routes/contact-people.ts serves them). */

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
    notes: {items: [], nextCursor: null},
    canEdit: o.canEdit,
  };
  if (contactId === null) return empty;
  const [row, notes] = await Promise.all([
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
      },
    }),
    readNotes(db, contactId, null, o.me, o),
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
    notes,
    canEdit: o.canEdit,
  };
}
