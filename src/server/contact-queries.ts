import {Prisma} from '../generated/prisma/client';
import {type BookingStatus, maskPhone} from '../lib/booking';
import {CONTACT_ID_RE, CONTACT_LIMITS as L, type ContactBooking, type ContactDetail, type ContactRow} from '../lib/contacts';
import type {PrismaClient} from '../platform/db';
import {maskEmail} from './booking-queries';
import {contactOfSql, findPerson, type Handle} from './contact-store';

/** The contacts reads (routes/contacts.ts serves them; the CSV export reuses them). How they work: the route's header. */

/** `u12` / `g345` / `c6` → its kind and number (validated by `CONTACT_ID_RE`). */
export const handleOf = (value: string): Handle | null =>
  CONTACT_ID_RE.test(value) ? {kind: value[0] as Handle['kind'], id: Number(value.slice(1))} : null;

/** A LIKE prefix: `\`, `%` and `_` typed by the viewer match themselves. */
const prefix = (text: string) => `${text.replace(/[\\%_]/g, '\\$&')}%`;
/** The same anywhere in the text (on the trigram indexes). */
const part = (text: string) => `%${prefix(text)}`;

/** The contacts search as the list takes it: spaces folded. Pure. */
export const contactSearchOf = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

/** A row with the id of its `contacts` row, for the server's own use. */
export type SavedContactRow = ContactRow & {savedId: number | null};

/** What the list is narrowed to, checked (`parseContactFilter`). */
export interface ContactFilterValues {
  search: string;
  listId: number | null;
  company: string;
  favourites: boolean;
}

/** The list's filter from a query or an export's saved filter; `fields`: what is wrong with it. */
export function parseContactFilter(raw: Record<string, unknown>): ContactFilterValues | {fields: Record<string, string>} {
  const fields: Record<string, string> = {};
  const search = contactSearchOf(raw.search);
  if (search.length > L.search) fields.search = `Search with at most ${L.search} characters.`;
  const company = contactSearchOf(raw.company);
  if (company.length > L.company) fields.company = 'Choose one of the companies.';
  const list = raw.list === undefined || raw.list === '' ? null : typeof raw.list === 'string' && /^[1-9]\d{0,8}$/.test(raw.list) ? Number(raw.list) : NaN;
  if (Number.isNaN(list)) fields.list = 'Choose one of the lists.';
  if (Object.keys(fields).length) return {fields};
  return {search, listId: list, company, favourites: raw.favourites === '1'};
}

type GroupRow = {
  k: number;
  contact_id: number | null;
  ct_first: string | null;
  ct_last: string | null;
  ct_phone: string | null;
  company: string | null;
  favourite: boolean;
  lists: number[] | null;
  user_id: number | null;
  email: string | null;
  n: number;
  last_at: Date | null;
  next_at: Date | null;
  newest_id: number | null;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  user_name: string | null;
  user_email: string | null;
};

/** The aggregates of one contact over the booking rows `b` in the group (fixed SQL). */
const AGGREGATES = Prisma.sql`count(*)::int AS n,
  max(b."starts_at") FILTER (WHERE b."starts_at" <= now()) AS last_at,
  min(b."starts_at") FILTER (WHERE b."starts_at" > now() AND b."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL')) AS next_at,
  max(b."id") AS newest_id,
  (array_agg(b."location_value" ORDER BY b."id" DESC) FILTER (WHERE b."location_kind" = 'PHONE_INVITEE' AND b."location_value" IS NOT NULL))[1] AS phone`;

/** What staff saved about the person of the `contacts` row `ct` (null when there is none). `me`: whose favourites. */
const savedSql = (me: number) => Prisma.sql`ct."first_name" AS ct_first, ct."last_name" AS ct_last, ct."phone" AS ct_phone, ct."company",
  EXISTS (SELECT 1 FROM "contact_favourites" cf WHERE cf."contact_id" = ct."id" AND cf."user_id" = ${me}) AS favourite,
  (SELECT array_agg(m."list_id" ORDER BY m."list_id") FROM "contact_list_members" m WHERE m."contact_id" = ct."id") AS lists`;

/** The accounts, and the addresses, of the `contacts` rows matching `cond` (SQL on `ct`): each found by account or by address. */
const accountsWhere = (cond: Prisma.Sql) => Prisma.sql`SELECT ct."user_id" FROM "contacts" ct WHERE ct."user_id" IS NOT NULL AND ${cond}
  UNION ALL SELECT cu."id" FROM "contacts" ct JOIN "users" cu ON cu."email" = ct."email" WHERE ${cond}`;
const addressesWhere = (cond: Prisma.Sql) => Prisma.sql`SELECT ct."email" FROM "contacts" ct WHERE ct."email" IS NOT NULL AND ${cond}
  UNION ALL SELECT cu."email" FROM "contacts" ct JOIN "users" cu ON cu."id" = ct."user_id" WHERE ${cond}`;

/** A row for the dashboard: the name staff wrote, else the newest booking's (else the account's), masked unless `full`. */
function toContact(r: GroupRow, full: boolean): ContactRow {
  const email = r.user_email ?? r.email;
  const phone = r.ct_phone ?? r.phone;
  const saved = r.newest_id === null;
  return {
    id: saved ? `c${r.contact_id}` : r.user_id !== null ? `u${r.user_id}` : `g${r.newest_id}`,
    kind: saved ? 'saved' : r.user_id !== null ? 'user' : 'guest',
    name: [r.ct_first, r.ct_last].filter(Boolean).join(' ') || [r.first_name, r.last_name].filter(Boolean).join(' ') || r.user_name || 'Unknown',
    email: email ? (full ? email : maskEmail(email)) : null,
    phone: phone ? (full ? phone : maskPhone(phone)) : null,
    company: r.company,
    favourite: r.favourite,
    lists: r.lists ?? [],
    bookings: r.n,
    lastAt: r.last_at?.toISOString() ?? null,
    nextAt: r.next_at?.toISOString() ?? null,
  };
}

/** Which bookings are this contact's: an account's, or a guest address's (found by one of its bookings in scope). */
function whoSql(handle: Handle, scope: Prisma.Sql): Prisma.Sql {
  if (handle.kind === 'u') return Prisma.sql`b."user_id" = ${handle.id}`;
  // The inner `b` is the handle's booking; it must be one the viewer may see, else nothing matches.
  return Prisma.sql`b."user_id" IS NULL AND b."email" = (SELECT b."email" FROM "bookings" b WHERE b."id" = ${handle.id} AND b."user_id" IS NULL AND ${scope})`;
}

/**
 * One page of contacts: ONE statement (accounts, then guest addresses, then the people staff added who haven't
 * booked, each walked on its index). `limit`: the page's size (25 for the list; the CSV export reads 1,000 at a time).
 * `all`: the viewer reaches every booking, so also the people without one.
 */
export async function listContacts(
  db: PrismaClient,
  o: {scope: Prisma.Sql; all: boolean; me: number; full: boolean; filter: ContactFilterValues; cursor: Handle | null; limit?: number}
): Promise<{items: SavedContactRow[]; nextCursor: string | null}> {
  const {scope, full, cursor} = o;
  const {search, listId, company, favourites} = o.filter;
  const size = o.limit ?? L.page;
  const take = size + 1;
  // Accounts first (by id), then guests (by address), then those who haven't booked (by id): a cursor skips the ones before.
  const accounts = !cursor || cursor.kind === 'u';
  const guests = cursor?.kind !== 'c';
  const afterUser = cursor?.kind === 'u' ? cursor.id : 0;
  const afterEmail =
    cursor?.kind === 'g'
      ? Prisma.sql`b."email" > (SELECT b."email" FROM "bookings" b WHERE b."id" = ${cursor.id} AND b."user_id" IS NULL AND ${scope})`
      : Prisma.sql`true`;
  let userMatch = Prisma.sql`true`;
  let guestMatch = Prisma.sql`true`;
  let savedMatch = Prisma.sql`true`;
  if (search) {
    // Any part of a name or a company; an address only from its start (below).
    const p = part(search);
    // A WHERE pre-filter, not a filter over every group: the inner scans use the trigram indexes on
    // `bookings.first_name`, `last_name` and `email` (migration 20261218160000_booking_search_trgm).
    const firstWord = part(search.split(' ')[0]!);
    const name = Prisma.sql`(b."first_name" ILIKE ${p} OR b."last_name" ILIKE ${p} OR (b."first_name" ILIKE ${firstWord} AND (b."first_name" || ' ' || b."last_name") ILIKE ${p}))`;
    // An address only for holders of `site:booking:emails`, by prefix: a guest's (stored lower-cased, trigram
    // index); an account's read through the accounts with a booking in scope (`users` is the template's table:
    // no index of ours on it, so never a scan of it).
    const mail = full ? search.toLowerCase() : null;
    // What staff wrote: the name, and the company (trigram indexes on each, migration 20261223110000).
    const written = Prisma.sql`(ct."first_name" ILIKE ${p} OR ct."last_name" ILIKE ${p} OR (ct."first_name" ILIKE ${firstWord} AND concat_ws(' ', ct."first_name", ct."last_name") ILIKE ${p}) OR ct."company" ILIKE ${p})`;
    savedMatch = mail ? Prisma.sql`(${written} OR ct."email" LIKE ${prefix(mail)})` : written;
    userMatch = Prisma.sql`b."user_id" IN (
      SELECT b."user_id" FROM "bookings" b WHERE b."user_id" IS NOT NULL AND ${scope} AND ${name}
      -- The account's name (a booking may carry none) and address: only accounts with a booking in scope are read.
      UNION ALL SELECT b."user_id" FROM "bookings" b JOIN "users" u ON u."id" = b."user_id"
      WHERE ${scope} AND (u."name" ILIKE ${p}${mail ? Prisma.sql` OR lower(u."email") LIKE ${prefix(mail)}` : Prisma.empty})
      UNION ALL ${accountsWhere(written)})`;
    guestMatch = Prisma.sql`b."email" IN (
      SELECT b."email" FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" IS NOT NULL AND ${scope} AND (${name}${
        mail ? Prisma.sql` OR b."email" LIKE ${prefix(mail)}` : Prisma.empty
      })
      UNION ALL ${addressesWhere(written)})`;
  }
  if (listId !== null || company || favourites) {
    const narrowed = Prisma.join(
      [
        ...(listId !== null ? [Prisma.sql`EXISTS (SELECT 1 FROM "contact_list_members" m WHERE m."contact_id" = ct."id" AND m."list_id" = ${listId})`] : []),
        ...(company ? [Prisma.sql`lower(ct."company") = lower(${company})`] : []),
        ...(favourites ? [Prisma.sql`EXISTS (SELECT 1 FROM "contact_favourites" cf WHERE cf."contact_id" = ct."id" AND cf."user_id" = ${o.me})`] : []),
      ],
      ' AND '
    );
    userMatch = Prisma.sql`${userMatch} AND b."user_id" IN (${accountsWhere(narrowed)})`;
    guestMatch = Prisma.sql`${guestMatch} AND b."email" IN (${addressesWhere(narrowed)})`;
    savedMatch = Prisma.sql`${savedMatch} AND ${narrowed}`;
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
      WHERE ${guests} AND b."user_id" IS NULL AND b."email" IS NOT NULL AND ${afterEmail} AND ${scope} AND ${guestMatch}
      GROUP BY b."email"
      ORDER BY b."email"
      LIMIT ${take}
    ),
    -- Added by staff, no booking of theirs under any of their two names here. Each a probe that stops at one row, never a
    -- join over the bookings.
    sp AS (
      SELECT ct."id" FROM "contacts" ct
      -- Only read when the people who booked don't fill the page.
      WHERE ${o.all} AND (SELECT count(*) FROM up) + (SELECT count(*) FROM gp) < ${take} AND ct."id" > ${cursor?.kind === 'c' ? cursor.id : 0} AND ${savedMatch}
        AND (SELECT b."id" FROM "bookings" b WHERE b."user_id" = ct."user_id" LIMIT 1) IS NULL
        AND (SELECT b."id" FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = ct."email" LIMIT 1) IS NULL
        AND (SELECT b."id" FROM "users" su JOIN "bookings" b ON b."user_id" = su."id" WHERE su."email" = ct."email" LIMIT 1) IS NULL
        AND (SELECT b."id" FROM "users" su JOIN "bookings" b ON b."user_id" IS NULL AND b."email" = su."email" WHERE su."id" = ct."user_id" LIMIT 1) IS NULL
      ORDER BY ct."id"
      LIMIT ${take}
    ),
    page AS (
      SELECT 0 AS k, up."user_id", NULL::varchar AS "email", NULL::int AS saved_id, up.n, up.last_at, up.next_at, up.newest_id, up.phone FROM up
      UNION ALL
      SELECT 1 AS k, NULL::int, gp."email", NULL::int, gp.n, gp.last_at, gp.next_at, gp.newest_id, gp.phone FROM gp
      UNION ALL
      SELECT 2 AS k, NULL::int, NULL::varchar, sp."id", 0, NULL::timestamptz, NULL::timestamptz, NULL::int, NULL::varchar FROM sp
      ORDER BY 1, 2, 3, 4
      LIMIT ${take}
    )
    SELECT p.k, p."user_id", COALESCE(p."email", ct."email") AS "email", p.n, p.last_at, p.next_at, p.newest_id, p.phone,
      nb."first_name", nb."last_name", u."name" AS user_name, u."email" AS user_email, ct."id" AS contact_id, ${savedSql(o.me)}
    FROM page p
    LEFT JOIN "bookings" nb ON nb."id" = p.newest_id
    -- The account a guest's address belongs to: what was saved about it is about them too.
    LEFT JOIN "users" ga ON ga."email" = p."email"
    LEFT JOIN LATERAL (
      SELECT ct.* FROM "contacts" ct
      WHERE ct."id" = p.saved_id OR ct."user_id" = COALESCE(p."user_id", ga."id") OR ct."email" = COALESCE(p."email", (SELECT pu."email" FROM "users" pu WHERE pu."id" = p."user_id"))
      ORDER BY (ct."user_id" IS NOT NULL) DESC, ct."id" LIMIT 1
    ) ct ON true
    LEFT JOIN "users" u ON u."id" = COALESCE(p."user_id", CASE WHEN p.k = 2 THEN ct."user_id" END)
    ORDER BY p.k, p."user_id", p."email", p.saved_id`;
  const items = rows.slice(0, size).map(r => ({...toContact(r, full), savedId: r.contact_id}));
  return {items, nextCursor: rows.length > size ? (items.at(-1)?.id ?? null) : null};
}

/** Somebody staff added who hasn't booked. */
async function savedContact(db: PrismaClient, id: number, me: number, full: boolean): Promise<ContactDetail | null> {
  const [row] = await db.$queryRaw<GroupRow[]>`
    SELECT 2 AS k, ct."user_id", ct."email", 0 AS n, NULL::timestamptz AS last_at, NULL::timestamptz AS next_at, NULL::int AS newest_id, NULL::varchar AS phone,
      NULL::varchar AS first_name, NULL::varchar AS last_name, u."name" AS user_name, u."email" AS user_email, ct."id" AS contact_id, ${savedSql(me)}
    FROM "contacts" ct LEFT JOIN "users" u ON u."id" = ct."user_id" WHERE ct."id" = ${id}`;
  return row ? {contact: toContact(row, full), bookings: [], nextCursor: null} : null;
}

type BookingSqlRow = {id: number; status: string; starts_at: Date; ends_at: Date; appointment_id: number; title: string; has_note: boolean};

/**
 * One contact and a page of their bookings: TWO statements, side by side (a `c…` handle: one before them, to see
 * whether they booked since). Null: not a contact the viewer may see.
 */
export async function readContact(
  db: PrismaClient,
  o: {scope: Prisma.Sql; all: boolean; me: number; full: boolean; handle: Handle; cursor: {at: Date; id: number} | null}
): Promise<ContactDetail | null> {
  const {scope, full, cursor} = o;
  const handle = o.handle.kind === 'c' ? (await findPerson(db, o.handle, o))?.handle : o.handle;
  if (!handle) return null;
  if (handle.kind === 'c') return savedContact(db, handle.id, o.me, full);
  const who = whoSql(handle, scope);
  const before = cursor ? Prisma.sql`AND (b."starts_at", b."id") < (${cursor.at}, ${cursor.id})` : Prisma.empty;
  const [summary, bookings] = await Promise.all([
    db.$queryRaw<GroupRow[]>`
      WITH s AS (
        SELECT max(b."user_id") AS "user_id", max(b."email") AS "email", ${AGGREGATES}
        FROM "bookings" b
        WHERE ${who} AND ${scope}
      )
      SELECT s.*, 0 AS k, nb."first_name", nb."last_name", u."name" AS user_name, u."email" AS user_email, ct."id" AS contact_id, ${savedSql(o.me)}
      FROM s
      JOIN "bookings" nb ON nb."id" = s.newest_id
      LEFT JOIN "users" u ON u."id" = s."user_id"
      LEFT JOIN "users" ga ON s."user_id" IS NULL AND ga."email" = s."email"
      LEFT JOIN LATERAL (${contactOfSql(Prisma.sql`COALESCE(s."user_id", ga."id")`, Prisma.sql`COALESCE(s."email", u."email")`)}) ct ON true`,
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
