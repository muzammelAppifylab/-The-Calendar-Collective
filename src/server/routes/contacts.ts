import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {type BookingStatus, maskPhone} from '../../lib/booking';
import {CONTACT_ID_RE, CONTACT_LIMITS as L, type ContactBooking, type ContactDetail, type ContactRow, type ContactsPage} from '../../lib/contacts';
import type {PrismaClient} from '../../platform/db';
import {can as canFor, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {PERMISSIONS} from '../permissions';
import {maskEmail, staffScopeSql} from './bookings';

/**
 * Contacts (docs/CALENDLY-PARITY-DESIGN.md step 2.8; docs/API.md has the requests and answers): the people
 * who booked, one row each, with how many bookings, the last and the next.
 *
 *   GET /site-api/contacts?search=&cursor=      a page of contacts (25), keyset
 *   GET /site-api/contacts/:id?cursor=          one contact and their bookings (25 a page, newest first)
 *
 * A contact is `coalesce(user_id, email)`: a signed-in booker by their account (`u<userId>`), a guest by the
 * address they booked with (`g<bookingId>`, the newest booking of that address the viewer may see: an
 * address never goes in a URL, a cursor or a log). The list walks accounts by `user_id`, then guests by
 * address, each on its own index (`(user_id, id)`, `(email, id)`), grouping as it goes and stopping after
 * a page, so a page costs about one page of contacts whatever the table holds; ONE statement.
 *
 * Scope as the bookings list: `site:booking:read` sees every booking; `_own` only bookings of appointments
 * they host or were booked with, and a contact (and its counts) only through those. Addresses and phone
 * numbers are masked unless the viewer holds `site:booking:emails`, and only then may the search match an
 * address (else a prefix search would spell a masked address out). Never cached (per viewer, staff only).
 */

type Fields = Record<string, string>;
const can = (c: Context, codename: string) => canFor(c as unknown as Context<{Variables: {viewer: Viewer}}>, codename);

/** `u12` / `g345` → its kind and number (validated by `CONTACT_ID_RE`). */
export const handleOf = (value: string): {kind: 'u' | 'g'; id: number} | null =>
  CONTACT_ID_RE.test(value) ? {kind: value[0] as 'u' | 'g', id: Number(value.slice(1))} : null;

/** A LIKE prefix: `\`, `%` and `_` typed by the viewer match themselves. */
const prefix = (text: string) => `${text.replace(/[\\%_]/g, '\\$&')}%`;

/** The contacts search as the list takes it: spaces folded. Pure. */
export const contactSearchOf = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

const listQuery = validator('query', (value, c) => {
  const fields: Fields = {};
  const search = contactSearchOf(value.search);
  if (search.length > L.search) fields.search = `Search with at most ${L.search} characters.`;
  const raw = typeof value.cursor === 'string' ? value.cursor : '';
  const cursor = raw ? handleOf(raw) : null;
  if (raw && !cursor) fields.cursor = 'Start from the first page again.';
  if (Object.keys(fields).length) return c.json({...problem('invalid_input', Object.values(fields)[0]!), fields}, 422);
  return {search, cursor};
});

const detailQuery = validator('query', (value, c) => {
  const raw = typeof value.cursor === 'string' ? value.cursor : '';
  const match = /^(\d{1,15})\.(\d{1,10})$/.exec(raw);
  if (raw && !match) return c.json({...problem('invalid_input', 'Start from the first page again.'), fields: {cursor: 'Start from the first page again.'}}, 422);
  return {cursor: match ? {at: new Date(Number(match[1])), id: Number(match[2])} : null};
});

type GroupRow = {
  k: number;
  user_id: number | null;
  email: string | null;
  n: number;
  last_at: Date | null;
  next_at: Date | null;
  newest_id: number;
  phone: string | null;
  first_name: string;
  last_name: string;
  user_name: string | null;
  user_email: string | null;
};

/** The aggregates of one contact over the booking rows `b` in the group (fixed SQL). */
const AGGREGATES = Prisma.sql`count(*)::int AS n,
  max(b."starts_at") FILTER (WHERE b."starts_at" <= now()) AS last_at,
  min(b."starts_at") FILTER (WHERE b."starts_at" > now() AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT')) AS next_at,
  max(b."id") AS newest_id,
  (array_agg(b."location_value" ORDER BY b."id" DESC) FILTER (WHERE b."location_kind" = 'PHONE_INVITEE' AND b."location_value" IS NOT NULL))[1] AS phone`;

/** A row for the dashboard: the name from the newest booking (else the account), masked unless `full`. */
function toContact(r: GroupRow, full: boolean): ContactRow {
  const email = r.user_id !== null ? r.user_email : r.email;
  return {
    id: r.user_id !== null ? `u${r.user_id}` : `g${r.newest_id}`,
    kind: r.user_id !== null ? 'user' : 'guest',
    name: [r.first_name, r.last_name].filter(Boolean).join(' ') || r.user_name || 'Unknown',
    email: email ? (full ? email : maskEmail(email)) : null,
    phone: r.phone ? (full ? r.phone : maskPhone(r.phone)) : null,
    bookings: r.n,
    lastAt: r.last_at?.toISOString() ?? null,
    nextAt: r.next_at?.toISOString() ?? null,
  };
}

/** Which bookings are this contact's: an account's, or a guest address's (found by one of its bookings in scope). */
function whoSql(handle: {kind: 'u' | 'g'; id: number}, scope: Prisma.Sql): Prisma.Sql {
  if (handle.kind === 'u') return Prisma.sql`b."user_id" = ${handle.id}`;
  // The inner `b` is the handle's booking; it must be one the viewer may see, else nothing matches.
  return Prisma.sql`b."user_id" IS NULL AND b."email" = (SELECT b."email" FROM "bookings" b WHERE b."id" = ${handle.id} AND b."user_id" IS NULL AND ${scope})`;
}

/**
 * One page of contacts: ONE statement (accounts, then guest addresses, each walked on its index). `limit`: the
 * page's size (25 for the list; the CSV export reads 1,000 at a time).
 */
export async function listContacts(
  db: PrismaClient,
  o: {scope: Prisma.Sql; full: boolean; search: string; cursor: {kind: 'u' | 'g'; id: number} | null; limit?: number}
): Promise<ContactsPage> {
  const {scope, full, search, cursor} = o;
  const size = o.limit ?? L.page;
  const take = size + 1;
  // Accounts first (by id), then guests (by address): a guest cursor skips the accounts.
  const accounts = cursor?.kind !== 'g';
  const afterUser = cursor?.kind === 'u' ? cursor.id : 0;
  const afterEmail =
    cursor?.kind === 'g'
      ? Prisma.sql`b."email" > (SELECT b."email" FROM "bookings" b WHERE b."id" = ${cursor.id} AND b."user_id" IS NULL AND ${scope})`
      : Prisma.sql`true`;
  let userHaving = Prisma.sql`true`;
  let guestHaving = Prisma.sql`true`;
  if (search) {
    const p = prefix(search);
    const name = Prisma.sql`bool_or(b."first_name" ILIKE ${p} OR b."last_name" ILIKE ${p} OR (b."first_name" || ' ' || b."last_name") ILIKE ${p})`;
    // An address only for holders of `site:booking:emails`; stored lower-cased.
    const mail = full ? prefix(search.toLowerCase()) : null;
    userHaving = Prisma.sql`(${name} OR EXISTS (SELECT 1 FROM "users" u WHERE u."id" = b."user_id" AND (u."name" ILIKE ${p}${
      mail ? Prisma.sql` OR lower(u."email") LIKE ${mail}` : Prisma.empty
    })))`;
    guestHaving = mail ? Prisma.sql`(${name} OR b."email" LIKE ${mail})` : name;
  }
  const rows = await db.$queryRaw<GroupRow[]>`
    WITH up AS (
      SELECT b."user_id", ${AGGREGATES}
      FROM "bookings" b
      WHERE ${accounts} AND b."user_id" > ${afterUser} AND ${scope}
      GROUP BY b."user_id"
      HAVING ${userHaving}
      ORDER BY b."user_id"
      LIMIT ${take}
    ),
    gp AS (
      SELECT b."email", ${AGGREGATES}
      FROM "bookings" b
      WHERE b."user_id" IS NULL AND b."email" IS NOT NULL AND ${afterEmail} AND ${scope}
      GROUP BY b."email"
      HAVING ${guestHaving}
      ORDER BY b."email"
      LIMIT ${take}
    ),
    page AS (
      SELECT 0 AS k, up."user_id", NULL::varchar AS "email", up.n, up.last_at, up.next_at, up.newest_id, up.phone FROM up
      UNION ALL
      SELECT 1 AS k, NULL::int, gp."email", gp.n, gp.last_at, gp.next_at, gp.newest_id, gp.phone FROM gp
      ORDER BY 1, 2, 3
      LIMIT ${take}
    )
    SELECT p.*, nb."first_name", nb."last_name", u."name" AS user_name, u."email" AS user_email
    FROM page p
    JOIN "bookings" nb ON nb."id" = p.newest_id
    LEFT JOIN "users" u ON u."id" = p."user_id"
    ORDER BY p.k, p."user_id", p."email"`;
  const items = rows.slice(0, size).map(r => toContact(r, full));
  return {items, nextCursor: rows.length > size ? (items.at(-1)?.id ?? null) : null};
}

type BookingSqlRow = {id: number; status: string; starts_at: Date; ends_at: Date; appointment_id: number; title: string; has_note: boolean};

/** One contact and a page of their bookings: TWO statements, side by side. Null: not a contact the viewer may see. */
export async function readContact(
  db: PrismaClient,
  o: {scope: Prisma.Sql; full: boolean; handle: {kind: 'u' | 'g'; id: number}; cursor: {at: Date; id: number} | null}
): Promise<ContactDetail | null> {
  const {scope, full, handle, cursor} = o;
  const who = whoSql(handle, scope);
  const before = cursor ? Prisma.sql`AND (b."starts_at", b."id") < (${cursor.at}, ${cursor.id})` : Prisma.empty;
  const [summary, bookings] = await Promise.all([
    db.$queryRaw<GroupRow[]>`
      WITH s AS (
        SELECT max(b."user_id") AS "user_id", max(b."email") AS "email", ${AGGREGATES}
        FROM "bookings" b
        WHERE ${who} AND ${scope}
      )
      SELECT s.*, 0 AS k, nb."first_name", nb."last_name", u."name" AS user_name, u."email" AS user_email
      FROM s
      JOIN "bookings" nb ON nb."id" = s.newest_id
      LEFT JOIN "users" u ON u."id" = s."user_id"`,
    db.$queryRaw<BookingSqlRow[]>`
      SELECT b."id", b."status", b."starts_at", b."ends_at", b."appointment_id", a."title", (b."host_note" IS NOT NULL) AS has_note
      FROM "bookings" b
      JOIN "appointments" a ON a."id" = b."appointment_id"
      WHERE ${who} AND ${scope} ${before}
      ORDER BY b."starts_at" DESC, b."id" DESC
      LIMIT ${L.bookingsPage + 1}`,
  ]);
  const row = summary[0];
  if (!row || row.n === 0) return null;
  const page = bookings.slice(0, L.bookingsPage);
  const last = page.at(-1);
  return {
    contact: toContact(row, full),
    bookings: page.map(
      (b): ContactBooking => ({
        id: b.id,
        status: b.status as BookingStatus,
        startsAt: b.starts_at.toISOString(),
        endsAt: b.ends_at.toISOString(),
        appointment: {id: b.appointment_id, title: b.title},
        hasNote: b.has_note,
      })
    ),
    nextCursor: bookings.length > L.bookingsPage && last ? `${last.starts_at.getTime()}.${last.id}` : null,
  };
}

export const contactRoutes = new Hono()
  .get('/', listQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const [scope, full] = await Promise.all([staffScopeSql(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const page = await listContacts(c.var.db, {scope, full, search: q.search, cursor: q.cursor});
    c.header('Cache-Control', 'private, no-store');
    return c.json(page);
  })

  .get('/:id', detailQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const handle = handleOf(c.req.param('id'));
    if (!handle) return c.json(problem('not_found', 'No such contact.'), 404);
    const [scope, full] = await Promise.all([staffScopeSql(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const detail = await readContact(c.var.db, {scope, full, handle, cursor: c.req.valid('query').cursor});
    if (!detail) return c.json(problem('not_found', 'No such contact.'), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json(detail);
  });
