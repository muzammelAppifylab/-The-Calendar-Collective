import {Prisma} from '../generated/prisma/client';
import {type BookingStatus, maskPhone} from '../lib/booking';
import {CONTACT_ID_RE, CONTACT_LIMITS as L, type ContactBooking, type ContactDetail, type ContactRow, type ContactsPage} from '../lib/contacts';
import type {PrismaClient} from '../platform/db';
import {maskEmail} from './booking-queries';

/** The contacts reads (routes/contacts.ts serves them; the CSV export reuses them). How they work: the route's header. */

/** `u12` / `g345` → its kind and number (validated by `CONTACT_ID_RE`). */
export const handleOf = (value: string): {kind: 'u' | 'g'; id: number} | null =>
  CONTACT_ID_RE.test(value) ? {kind: value[0] as 'u' | 'g', id: Number(value.slice(1))} : null;

/** A LIKE prefix: `\`, `%` and `_` typed by the viewer match themselves. */
const prefix = (text: string) => `${text.replace(/[\\%_]/g, '\\$&')}%`;

/** The contacts search as the list takes it: spaces folded. Pure. */
export const contactSearchOf = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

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
  min(b."starts_at") FILTER (WHERE b."starts_at" > now() AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')) AS next_at,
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
  let userMatch = Prisma.sql`true`;
  let guestMatch = Prisma.sql`true`;
  if (search) {
    const p = prefix(search);
    // A WHERE pre-filter, not a filter over every group: the inner scans use the trigram indexes on
    // `bookings.first_name`, `last_name` and `email` (migration 20261218160000_booking_search_trgm).
    const firstWord = prefix(search.split(' ')[0]!);
    const name = Prisma.sql`(b."first_name" ILIKE ${p} OR b."last_name" ILIKE ${p} OR (b."first_name" ILIKE ${firstWord} AND (b."first_name" || ' ' || b."last_name") ILIKE ${p}))`;
    // An address only for holders of `site:booking:emails`, by prefix: a guest's (stored lower-cased, trigram
    // index); an account's read through the accounts with a booking in scope (`users` is the template's table:
    // no index of ours on it, so never a scan of it).
    const mail = full ? search.toLowerCase() : null;
    userMatch = Prisma.sql`b."user_id" IN (
      SELECT b."user_id" FROM "bookings" b WHERE b."user_id" IS NOT NULL AND ${scope} AND ${name}
      -- The account's name (a booking may carry none) and address: only accounts with a booking in scope are read.
      UNION ALL SELECT b."user_id" FROM "bookings" b JOIN "users" u ON u."id" = b."user_id"
      WHERE ${scope} AND (u."name" ILIKE ${p}${mail ? Prisma.sql` OR lower(u."email") LIKE ${prefix(mail)}` : Prisma.empty}))`;
    guestMatch = Prisma.sql`b."email" IN (
      SELECT b."email" FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" IS NOT NULL AND ${scope} AND (${name}${
        mail ? Prisma.sql` OR b."email" LIKE ${prefix(mail)}` : Prisma.empty
      }))`;
  }
  const rows = await db.$queryRaw<GroupRow[]>`
    WITH up AS (
      SELECT b."user_id", ${AGGREGATES}
      FROM "bookings" b
      WHERE ${accounts} AND b."user_id" > ${afterUser} AND ${scope} AND ${userMatch}
      GROUP BY b."user_id"
      ORDER BY b."user_id"
      LIMIT ${take}
    ),
    gp AS (
      SELECT b."email", ${AGGREGATES}
      FROM "bookings" b
      WHERE b."user_id" IS NULL AND b."email" IS NOT NULL AND ${afterEmail} AND ${scope} AND ${guestMatch}
      GROUP BY b."email"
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
