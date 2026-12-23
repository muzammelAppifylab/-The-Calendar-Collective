import type {Context} from 'hono';

import {Prisma} from '../generated/prisma/client';
import {normalizeEmail} from '../platform/auth/input';
import type {PrismaClient} from '../platform/db';
import type {Viewer} from '../platform/types';
import {permissionScope} from '../platform/guards';
import {scopeSql} from './booking-queries';

/**
 * Where a person is kept (`contacts` and its tables), beside the bookings the Contacts list is made from.
 *
 * WHO A ROW IS. A `contacts` row belongs to a person by account (`user_id`) or by address (`email`). The same
 * person is found either way: an account's row, or the row of the address that account has. So somebody added by
 * hand or imported who books later, as a guest or signed in, keeps their one row, and the list shows them from their
 * bookings with what was saved about them (twice, with the same card, when they booked both as a guest and signed in).
 * A row made by address is tied to the account once there is one (`tieAccounts`). The booking routes touch these tables
 * only when staff correct a guest's address (`followAddress`).
 *
 * ONE ROW EACH. Rows are only made under `lockContacts` (and both columns are unique), so two staff adding one
 * address, an import running meanwhile and a first note can't make two.
 *
 * WHO MAY SEE THEM. `site:booking:read`: everybody, also people nobody has booked with. `_own`: only people with a
 * booking they host, as before; somebody added or imported who hasn't booked with them doesn't exist for them (404).
 * What staff saved about a person (notes, fields, lists, deals) is shared by all who may see that person;
 * reminders and favourites are each staff member's own.
 */

const CONTACTS_LOCK = 7;

/** Making or erasing people queues here: its own statement, so the next one sees what the one before saved. */
export const lockContacts = (tx: Pick<PrismaClient, '$executeRaw'>) => tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONTACTS_LOCK}::int, 0)`;
/** The owner's fields, lists and stages: their limits hold with two people adding at once. */
export const lockSetup = (tx: Pick<PrismaClient, '$executeRaw'>) => tx.$executeRaw`SELECT pg_advisory_xact_lock(${CONTACTS_LOCK}::int, 1)`;

export const isUniqueViolation = (error: unknown): boolean => {
  const e = error as {code?: unknown; meta?: {code?: unknown; driverAdapterError?: {cause?: {originalCode?: unknown; kind?: unknown}}}; message?: unknown} | null;
  return (
    e?.code === 'P2002' ||
    e?.meta?.code === '23505' ||
    e?.meta?.driverAdapterError?.cause?.originalCode === '23505' ||
    e?.meta?.driverAdapterError?.cause?.kind === 'UniqueConstraintViolation' ||
    (typeof e?.message === 'string' && /23505|unique constraint/i.test(e.message))
  );
};

/** What a permission reaches: the bookings (SQL on `b`), and whether that is everybody. */
export interface ContactScope {
  scope: Prisma.Sql;
  all: boolean;
  me: number;
}

export async function contactScope(c: Context, codename: string): Promise<ContactScope> {
  const all = (await permissionScope(c, codename)) === 'all';
  const me = (c.var as {viewer: Viewer}).viewer.id!;
  return {scope: scopeSql(all, me), all, me};
}

export type Handle = {kind: 'u' | 'g' | 'c'; id: number};

/** SQL: the `contacts` row (aliased `ct`) of a person known by an account id and an address: the account's row first. */
export const contactOfSql = (userId: Prisma.Sql, email: Prisma.Sql): Prisma.Sql => Prisma.sql`
  SELECT ct.* FROM "contacts" ct WHERE ct."user_id" = ${userId} OR ct."email" = ${email}
  ORDER BY (ct."user_id" IS NOT NULL) DESC, ct."id" LIMIT 1`;

/** SQL: does the person of the `contacts` row `ct` have a booking the viewer may see? Each branch on its own index. */
export const seenSql = ({scope, all}: Pick<ContactScope, 'scope' | 'all'>): Prisma.Sql =>
  all
    ? Prisma.sql`true`
    : Prisma.sql`(EXISTS (SELECT 1 FROM "bookings" b WHERE b."user_id" = ct."user_id" AND ${scope})
      OR EXISTS (SELECT 1 FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = ct."email" AND ${scope})
      OR EXISTS (SELECT 1 FROM "users" su JOIN "bookings" b ON b."user_id" = su."id" WHERE su."email" = ct."email" AND ${scope})
      OR EXISTS (SELECT 1 FROM "users" su JOIN "bookings" b ON b."user_id" IS NULL AND b."email" = su."email" WHERE su."id" = ct."user_id" AND ${scope}))`;

/** SQL: the name of the person of the `contacts` row `ct`: what staff wrote, else their newest booking's, else their account's. */
export const contactNameSql = Prisma.sql`COALESCE(
  NULLIF(concat_ws(' ', ct."first_name", ct."last_name"), ''),
  (SELECT NULLIF(concat_ws(' ', NULLIF(b."first_name", ''), NULLIF(b."last_name", '')), '') FROM "bookings" b WHERE b."user_id" = ct."user_id" ORDER BY b."id" DESC LIMIT 1),
  (SELECT NULLIF(concat_ws(' ', NULLIF(b."first_name", ''), NULLIF(b."last_name", '')), '') FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = ct."email" ORDER BY b."id" DESC LIMIT 1),
  (SELECT nu."name" FROM "users" nu WHERE nu."id" = ct."user_id"),
  (SELECT nu."name" FROM "users" nu WHERE nu."email" = ct."email"),
  'Unknown')`;

/** A person the viewer may see: found by a handle, with their `contacts` row when there is one. */
export interface PersonRef {
  /** The handle the list shows them by (a `c…` that has booked becomes its `u…` or `g…`). */
  handle: Handle;
  userId: number | null;
  email: string | null;
  contactId: number | null;
}

type PersonRow = {user_id: number | null; email: string | null; contact_id: number | null; acct: number | null; guest: number | null};

/** One statement. Null: not a person the viewer may see. */
export async function findPerson(db: Pick<PrismaClient, '$queryRaw'>, handle: Handle, {scope, all}: Pick<ContactScope, 'scope' | 'all'>): Promise<PersonRef | null> {
  if (handle.kind === 'c') {
    const [row] = await db.$queryRaw<PersonRow[]>`
      SELECT p.*,
        (SELECT p."user_id" FROM "bookings" b WHERE b."user_id" = p."user_id" AND ${scope} LIMIT 1) AS acct,
        (SELECT b."id" FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = p."email" AND ${scope} ORDER BY b."id" DESC LIMIT 1) AS guest
      FROM (
        SELECT ct."id" AS contact_id, COALESCE(ct."user_id", eu."id") AS user_id, COALESCE(ct."email", uu."email") AS email
        FROM "contacts" ct LEFT JOIN "users" eu ON eu."email" = ct."email" LEFT JOIN "users" uu ON uu."id" = ct."user_id"
        WHERE ct."id" = ${handle.id}
      ) p`;
    if (!row || (!all && row.acct === null && row.guest === null)) return null;
    const seen: Handle = row.acct !== null ? {kind: 'u', id: row.acct} : row.guest !== null ? {kind: 'g', id: row.guest} : handle;
    return {handle: seen, userId: row.user_id, email: row.email, contactId: row.contact_id};
  }
  const mine = handle.kind === 'u' ? Prisma.sql`b."user_id" = ${handle.id}` : Prisma.sql`b."id" = ${handle.id} AND b."user_id" IS NULL AND b."email" IS NOT NULL`;
  const [row] = await db.$queryRaw<PersonRow[]>`
    SELECT p.*, ct."id" AS contact_id FROM (
      SELECT b."user_id", COALESCE(b."email", u."email") AS email, COALESCE(b."user_id", eu."id") AS account
      FROM "bookings" b LEFT JOIN "users" u ON u."id" = b."user_id" LEFT JOIN "users" eu ON b."user_id" IS NULL AND eu."email" = b."email"
      WHERE ${mine} AND ${scope} LIMIT 1
    ) p LEFT JOIN LATERAL (${contactOfSql(Prisma.sql`p.account`, Prisma.sql`p.email`)}) ct ON true`;
  return row ? {handle, userId: row.user_id, email: row.email, contactId: row.contact_id} : null;
}

/**
 * Staff book straight from a contact (`POST /bookings/admin`): the address or the number they only see partly is
 * read here, so it never has to reach their screen. Null: not a contact they may book for.
 */
export async function detailsOf(db: PrismaClient, id: Handle, reach: Pick<ContactScope, 'scope' | 'all'>): Promise<{email: string | null; phone: string | null} | null> {
  const person = await findPerson(db, id, reach);
  if (!person) return null;
  const [row] = await db.$queryRaw<{phone: string | null}[]>`
    SELECT COALESCE((SELECT ct."phone" FROM "contacts" ct WHERE ct."id" = ${person.contactId}::int), (
      SELECT b."location_value" FROM "bookings" b
      WHERE ${person.handle.kind === 'u' ? Prisma.sql`b."user_id" = ${person.userId}` : Prisma.sql`b."user_id" IS NULL AND b."email" = ${person.email}`} AND ${reach.scope}
        AND b."location_kind" = 'PHONE_INVITEE' AND b."location_value" <> ''
      ORDER BY b."id" DESC LIMIT 1
    )) AS phone`;
  // The site owner's account has no real address.
  return {email: normalizeEmail(person.email), phone: row?.phone ?? null};
}

/**
 * A row made by address gets the account that address belongs to, so it stays with the person when they change their
 * address or delete the account. When something is saved about them (`only`), and for everybody every 15 minutes
 * (contact-reminders.ts). An account that has a row already keeps that one.
 */
export async function tieAccounts(db: PrismaClient, only: number | null = null): Promise<void> {
  const tie = db.$executeRaw`
    UPDATE "contacts" ct SET "user_id" = u."id" FROM "users" u
    WHERE ct."user_id" IS NULL AND u."email" = ct."email" AND (${only}::int IS NULL OR ct."id" = ${only}::int)
      AND NOT EXISTS (SELECT 1 FROM "contacts" x WHERE x."user_id" = u."id")`;
  // Under the lock rows are made under, so the account can't get a row of its own in between.
  await db.$transaction([lockContacts(db), tie]);
}

/**
 * Staff corrected a guest's address (in the caller's transaction, after `lockContacts`): what was saved about them goes
 * with it, unless another booking still has the old address (somebody else's) or the new one has a row of its own.
 */
export async function followAddress(tx: Pick<PrismaClient, '$executeRaw'>, from: string, to: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE "contacts" ct SET "email" = ${to}, "updated_at" = now()
    WHERE ct."email" = ${from} AND ct."user_id" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = ${from})
      AND NOT EXISTS (SELECT 1 FROM "contacts" x WHERE x."email" = ${to} OR x."user_id" = (SELECT u."id" FROM "users" u WHERE u."email" = ${to}))`;
}

/** The person was erased in the same moment: the row this one belongs to is gone (its foreign key). */
export const isContactGone = (error: unknown): boolean => {
  const e = error as {code?: unknown; meta?: {code?: unknown; field_name?: unknown; driverAdapterError?: {cause?: unknown}}; message?: unknown} | null;
  const text = `${String(e?.message ?? '')} ${JSON.stringify(e?.meta ?? {})}`;
  return (e?.code === 'P2003' || /23503|foreign key/i.test(text)) && /contact_id/.test(text);
};

/**
 * The person's `contacts` row, made now if there is none (`null`: they were erased meanwhile). Under the lock their
 * booking is read again, so an erase in the same moment never leaves a row behind it.
 */
export async function ensureContact(db: PrismaClient, person: PersonRef, me: number): Promise<number | null> {
  if (person.contactId !== null) {
    if (person.userId !== null) await tieAccounts(db, person.contactId);
    return person.contactId;
  }
  const {kind, id} = person.handle;
  const booking = kind === 'u' ? Prisma.sql`b."user_id" = ${id}` : Prisma.sql`b."id" = ${id} AND b."user_id" IS NULL AND b."email" IS NOT NULL`;
  return db.$transaction(async tx => {
    await lockContacts(tx);
    const [row] = await tx.$queryRaw<{id: number}[]>`
      WITH p AS (
        SELECT b."user_id", b."email", COALESCE(b."user_id", eu."id") AS account, COALESCE(b."email", u."email") AS address
        FROM "bookings" b LEFT JOIN "users" u ON u."id" = b."user_id" LEFT JOIN "users" eu ON b."user_id" IS NULL AND eu."email" = b."email"
        WHERE ${booking} LIMIT 1
      ),
      old AS (SELECT ct."id" FROM p JOIN LATERAL (${contactOfSql(Prisma.sql`p.account`, Prisma.sql`p.address`)}) ct ON true),
      made AS (
        INSERT INTO "contacts" ("user_id", "email", "source", "created_by_id")
        SELECT p."user_id", p."email", 'booking', ${me}::int FROM p WHERE NOT EXISTS (SELECT 1 FROM old)
        RETURNING "id"
      )
      SELECT "id" FROM old UNION ALL SELECT "id" FROM made`;
    return row?.id ?? null;
  });
}
