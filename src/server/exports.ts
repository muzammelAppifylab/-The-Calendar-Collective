import {Prisma} from '../generated/prisma/client';
import {type BookingStatus, type LocationKind, maskPhone} from '../lib/booking';
import {cleanUtm} from '../lib/booking-page';
import {EXPORT_LIMITS as L, type ExportKind, type ExportState, type ExportStatus} from '../lib/exports';
import {PAID_HOW_LABELS, type PaidHow, paymentWords} from '../lib/prices';
import {audit} from '../platform/auth';
import {toDecimal} from '../platform/payment-providers';
import {DontRetry, type JobInfo} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {completeUpload, createUpload, deleteFile} from '../platform/files';
import {SiteKeyMissing} from '../platform/api';
import {formatMoney} from '../lib/format';
import {chargesOf, chargeState, dueText, paidOf} from './booking-money';
import {baseUrl} from './booking-notices';
import {CSV_BOM, type CsvCell, csvRow} from './csv';
import {sellingCatalogue} from './payments/settings';
import {isTimeZone} from './slots';
import {putFromServer} from './storage-put';
import {bookingLocationOf} from './locations';
import {
  adminBookingsWhere,
  adminSelect,
  afterBooking,
  maskEmail,
  parseAdminFilter,
  scopeSql,
  maskedAnswers,
  storedAnswers,
  userEmails,
  answerLine,
} from './booking-queries';
import {codeText, type EventPerson} from '../lib/events';
import {peopleOf} from './event-store';
import {handleOf, listContacts, parseContactFilter} from './contact-queries';
import type {Handle} from './contact-store';
import {asReach, reachKey, readReach, type Reach, serviceSql, type Who} from './reach';

/**
 * CSV exports (docs/CALENDLY-PARITY-DESIGN.md step 2.9; docs/API.md has the routes). A request saves a
 * `booking_exports` row (the list's filter, the scope and email permission the requester holds) and sends ONE
 * `booking-exports` job; the job reads the list in keyset batches of 1,000 (the same `where` and order as the
 * list, the same masking), writes the CSV (UTF-8 with a BOM, formula-safe: `./csv.ts`) and stores it as ONE
 * private platform file (`files.md`: `createUpload`, the PUT, `completeUpload`), then marks the row ready and
 * audits who, what filter and how many rows. The file is downloaded through `/site-api/exports/:id/download`,
 * which checks access again and answers a 5-minute link; the cleanup deletes it after 24 hours.
 *
 * No stray files: the file's id is saved on the row as soon as the storage grants it (before the bytes go), the
 * upload is cut off 55 s after the run started, and the cleanup deletes the file of a row that failed or never
 * finished (a run killed at the job's 60 s leaves its row `running`, then `failed` after 15 minutes). An `own`
 * export keeps the appointments its rows came from that the requester hosted (`appointment_ids`): the download
 * refuses it once they no longer host one of them.
 *
 * Bounded: at most 100,000 rows, read within 40 s (then the file holds what was read, `truncated`), so a run
 * fits the job's 60 s with the upload. Memory: the file's bytes once (about 250 bytes a row) plus one batch.
 * Batches are 1,000 rows, not the ≤100 a request page takes (performance.md): this is a background job, not a
 * request, each batch is one keyset read on the list's own index, and a smaller batch would only add round
 * trips (100 for a 100k-row file instead of 10x that). ONE job and ONE file, not a job per batch: the storage
 * takes a file in one upload, so a partial file can't be continued by a later job.
 */

export const EXPORTS_LIST = 'booking-exports';
/** Reading stops here (ms after the start), leaving the upload room inside the job's 60 s. */
export const EXPORT_READ_BUDGET_MS = 40_000;
/**
 * The file is built in memory (the storage takes one upload) and a Worker has 128 MB: past this size
 * the file holds what was read (`truncated`). 100,000 rows of long answers and notes would be ~100 MB.
 */
export const EXPORT_MAX_BYTES = 32 * 1024 * 1024;
/** A direct export past this is made by the job instead: an answer of a few megabytes at most. */
const DIRECT_MAX_CHARS = 4 * 1024 * 1024;
/** The upload is cut off this long after the run started (ms): a slow PUT fails inside the job's 60 s, not past it. */
export const EXPORT_STOP_MS = 55_000;
/** A running export older than this stopped (its job was lost or gave up): it reads as failed, and the cleanup marks it so. */
export const EXPORT_STALE_MINUTES = 15;
export const EXPORT_STOPPED = 'The export stopped before it finished. Try again.';

/** Tests swap these (the platform's storage; the clock; when the upload is cut off). */
export const exportDeps = {
  createUpload,
  putFile: putFromServer,
  completeUpload,
  deleteFile,
  now: () => Date.now(),
  stopAfterMs: EXPORT_STOP_MS,
};

/** A failure trying again can't fix (no storage, no room): the row says it in words, the job stops. */
class ExportRefused extends Error {}

/** The row stopped running while this run built it (the cleanup marked it failed, another run finished it). */
class ExportGone extends Error {}

const STORAGE_WORDS: Record<string, string> = {
  E_STORAGE_NEEDS_PACK: 'This site has no file storage yet. The owner can add it on the dashboard’s Storage page.',
  E_STORAGE_OFF: 'File storage is off for this site. The owner can turn it on on the dashboard’s Storage page.',
  E_STORAGE_UNAVAILABLE: 'This account has no file storage. Ask the owner.',
  E_STORAGE_LIMIT: 'The file storage is full. The owner can delete files or add room on the dashboard’s Storage page.',
};

const LOCATION_WORDS: Record<LocationKind, string> = {
  IN_PERSON: 'In person',
  PHONE_INVITEE: 'Phone: the host calls the client',
  PHONE_HOST: 'Phone: the client calls the host',
  LINK: 'The host’s meeting link',
  PLATFORM_MEETING: 'Online meeting',
};

const CANCELLED_BY: Record<string, string> = {invitee: 'Client', host: 'Host', payment_failed: 'Payment failed', payment_timeout: 'Payment not finished', paid_slot_taken: 'Paid too late: refund owed', declined: 'Host declined', withdrawn: 'Client took it back', not_answered: 'Not answered'};

/** As the dashboard says them (`BOOKING_STATUS`, src/portal/booking-shared.tsx). */
const STATUS_WORDS: Record<BookingStatus, string> = {CONFIRMED: 'Confirmed', PENDING_PAYMENT: 'Pending payment', PENDING_APPROVAL: 'Request', CANCELLED: 'Cancelled', NO_SHOW: 'No-show'};

/** The time zone the file's times are in: the one the list was asked in, named in each header. */
const zoneOf = (r: Row): string => {
  const tz = (r.filter as {tz?: unknown} | null)?.tz;
  return isTimeZone(tz) ? tz : 'UTC';
};

/** `2026-12-30 17:00` in `tz`: every spreadsheet reads it as a date and a time. */
function stamper(tz: string): (at: Date | string | null | undefined) => string {
  const format = new Intl.DateTimeFormat('sv-SE', {timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  return at => (at ? format.format(new Date(at)) : '');
}

/** The file's name: the list and today (UTC). */
export const exportFileName = (kind: ExportKind, now: Date, name = '') => `${kind}${name && ` ${name.slice(0, 60)}`} ${now.toISOString().slice(0, 10)}.csv`;

/** A `booking_exports` row, as SQL names it. */
export type ExportRow = Row;

type Row = {
  id: number;
  user_id: number;
  kind: string;
  filter: unknown;
  scope: string;
  full_emails: boolean;
  status: string;
  rows: number;
  truncated: boolean;
  file_name: string;
  file_id: string | null;
  error: string | null;
  /** `own`: the appointments the requester hosted among its rows' (empty for `all`). */
  appointment_ids: number[];
  /** `own`: the team it was built for (`reachKey`); '' = none. */
  reach_key: string;
  created_at: Date;
  finished_at: Date | null;
};

const rowSelect = {
  id: true,
  userId: true,
  kind: true,
  filter: true,
  scope: true,
  fullEmails: true,
  status: true,
  rows: true,
  truncated: true,
  fileName: true,
  fileId: true,
  error: true,
  appointmentIds: true,
  reachKey: true,
  createdAt: true,
  finishedAt: true,
} as const;

const toRow = (r: Prisma.BookingExportGetPayload<{select: typeof rowSelect}>): Row => ({
  id: r.id,
  user_id: r.userId,
  kind: r.kind,
  filter: r.filter,
  scope: r.scope,
  full_emails: r.fullEmails,
  status: r.status,
  rows: r.rows,
  truncated: r.truncated,
  file_name: r.fileName,
  file_id: r.fileId,
  error: r.error,
  appointment_ids: r.appointmentIds ?? [],
  reach_key: r.reachKey,
  created_at: r.createdAt,
  finished_at: r.finishedAt,
});

export async function loadExport(db: PrismaClient, id: number): Promise<Row | null> {
  const r = await db.bookingExport.findUnique({where: {id}, select: rowSelect});
  return r ? toRow(r) : null;
}

/** The newest export matching `where` (one query; on the `[userId, id]` index when `where` has the user). */
export async function newestExport(db: PrismaClient, where: Prisma.BookingExportWhereInput): Promise<Row | null> {
  const r = await db.bookingExport.findFirst({where, select: rowSelect, orderBy: {id: 'desc'}});
  return r ? toRow(r) : null;
}

/**
 * Of `among` (or, null, of every appointment), the ones `who` hosts now: its host, or in its pool (any
 * `appointment_hosts` row), as `_own` reaches an appointment's bookings; and their teams' (`reach.ts`). ONE statement, on the primary keys and
 * `appointment_hosts(user_id)`; at most 1,000.
 */
export async function hostedAppointments(db: PrismaClient, who: Who, among: number[] | null): Promise<number[]> {
  const {me, groups, hosts} = asReach(who);
  const only = among ? Prisma.sql`AND a."id" = ANY(${among}::int[])` : Prisma.empty;
  const onlyPool = among ? Prisma.sql`AND ah."appointment_id" = ANY(${among}::int[])` : Prisma.empty;
  const rows = await db.$queryRaw<Array<{id: number}>>`
    SELECT a."id" FROM "appointments" a WHERE ${serviceSql(who)} ${only}
    UNION
    SELECT ah."appointment_id" FROM "appointment_hosts" ah WHERE ah."user_id" = ${me} ${onlyPool}
    ${groups.length ? Prisma.sql`UNION SELECT ah."appointment_id" FROM "appointment_hosts" ah JOIN "appointments" a ON a."id" = ah."appointment_id" WHERE a."group_id" IS NULL AND ah."user_id" = ANY(${[...hosts]}::int[]) ${onlyPool}` : Prisma.empty}
    ORDER BY 1 LIMIT 1000`;
  return rows.map(r => r.id);
}

/** What the requester sees. A ready file older than a day reads as expired, even before the cleanup ran. */
export function statusOf(r: Row, now = Date.now()): ExportStatus {
  const expiresAt = r.status === 'ready' && r.finished_at ? new Date(r.finished_at.getTime() + L.keepHours * 3_600_000) : null;
  const status: ExportState = expiresAt && expiresAt.getTime() <= now ? 'expired' : (r.status as ExportState);
  return {
    id: r.id,
    kind: r.kind as ExportKind,
    status,
    rows: r.rows,
    truncated: r.truncated,
    fileName: r.file_name,
    error: r.error,
    createdAt: r.created_at.toISOString(),
    finishedAt: r.finished_at?.toISOString() ?? null,
    expiresAt: status === 'ready' ? (expiresAt?.toISOString() ?? null) : null,
  };
}

/* ------------------------------- the rows ------------------------------- */

const bookingHeader = (tz: string) => [
  'Booking ID',
  'Status',
  `Starts (${tz})`,
  `Ends (${tz})`,
  'Client time zone',
  'Appointment',
  'Hosts',
  'Name',
  'Email',
  'Booked as',
  'Where',
  'Where (details)',
  'Guests',
  'Price',
  'Cancelled by',
  'Cancel reason',
  'Host note',
  'Answers',
  `Booked at (${tz})`,
  'Campaign',
  'Guests who didn’t come',
  'Host didn’t come',
  'To pay at the location',
  'Paid at the location',
  'Paid with a package',
  'Included in a membership',
  'Rating',
  'What the client said',
  'Payment',
  'Paid',
  'Refunded',
  'Refund owed',
  'Currency',
];

/** Its money, in the Bookings screen's words, then as plain numbers to add up: what was paid, what went back, what still has to. */
function moneyCells(b: ExportBooking, charges: Awaited<ReturnType<typeof chargesOf>>, prices: Map<string, string> | null): CsvCell[] {
  const state = chargeState(b);
  const part = b.partRefundMinor && b.partRefundCurrency ? {amountMinor: b.partRefundMinor, currency: b.partRefundCurrency} : null;
  const paid = state || part ? paidOf(b, charges) : null;
  const text = paymentWords(
    {
      status: b.status as BookingStatus,
      priceKey: b.priceKey,
      due: b.dueMinor === null || !b.dueCurrency ? null : {amountMinor: b.dueMinor, currency: b.dueCurrency, paidAt: b.duePaidAt?.toISOString() ?? null},
      fromPackage: b.clientPackageId !== null,
      fromMembership: b.membershipUseId !== null,
      cancelReason: b.cancelReason,
      needsRefund: b.needsRefund,
      refundedAt: b.refundedAt?.toISOString() ?? null,
      staffMade: b.createdById !== null,
    },
    key => prices?.get(key) ?? null,
    paid,
    formatMoney
  );
  const number = (m: {amountMinor: number; currency: string} | null) => (m ? toDecimal(m.amountMinor, m.currency) : '');
  const left = paid && {...paid, amountMinor: Math.max(0, paid.amountMinor - (part?.currency === paid.currency ? part.amountMinor : 0))};
  // An amount nobody can tell any more still says that there was a refund.
  return [text, number(paid), state === 'refunded' ? number(paid) || 'Yes' : number(part), state === 'owed' ? (left && left.amountMinor > 0 ? number(left) : 'Yes') : '', (paid ?? part)?.currency ?? ''];
}

/** Then the owner's own fields, by name. The importer reads the names back (`src/lib/contact-import.ts`). */
const contactHeader = (tz: string) => ['Name', 'Email', 'Phone', 'Booked as', 'Bookings', `Last booking (${tz})`, `Next booking (${tz})`, 'Company', 'Lists'];
const BOOKED_AS = {user: 'Account', guest: 'Guest', saved: 'Not booked yet'} as const;

type Batch = CsvCell[][];

const exportSelect = {...adminSelect, hostNote: true, utm: true, hostNoShowAt: true, rating: {select: {stars: true, comment: true}}, guests: {select: {email: true, noShowAt: true}, orderBy: {position: 'asc'}, take: 10}} as const;
type ExportBooking = Prisma.BookingGetPayload<{select: typeof exportSelect}>;

/**
 * The Bookings list, 1,000 rows a batch: a few statements a batch (the bookings; their bookers' and hosts' names; what was paid online).
 * Each row's appointment goes in `seen`.
 */
async function* bookingBatches(db: PrismaClient, r: Row, who: Reach, limit: number, seen: Set<number>): AsyncGenerator<Batch> {
  const parsed = parseAdminFilter((r.filter ?? {}) as Record<string, unknown>);
  if ('fields' in parsed) throw new ExportRefused('The filter of this export is no longer valid. Export again.');
  const full = r.full_emails;
  const stamp = stamper(zoneOf(r));
  // What each price key costs, as the list shows it: read once, and only when a booking has one.
  let prices: Map<string, string> | null = null;
  const {where, order} = await adminBookingsWhere(db, parsed, {all: r.scope === 'all', me: who, fullEmails: full, now: new Date(r.created_at)});
  let after: {at: Date; id: number} | null = null;
  let left = limit;
  while (left > 0) {
    const take = Math.min(L.batch, left);
    const rows: ExportBooking[] = await db.booking.findMany({
      where: {AND: [where, after ? afterBooking(order, after.at, after.id) : {}]},
      select: exportSelect,
      orderBy: [{startsAt: order}, {id: order}],
      take,
    });
    if (!rows.length) return;
    const [users, charges] = await Promise.all([
      userEmails(db, [...rows.map(b => b.userId), ...rows.flatMap(b => b.hosts.map(h => h.hostId))], true),
      chargesOf(db, rows.flatMap(b => ((chargeState(b) || b.partRefundMinor) && b.checkoutId ? [b.checkoutId] : []))),
    ]);
    for (const b of rows) seen.add(b.appointment.id);
    if (!prices && rows.some(b => b.priceKey)) {
      const catalogue = await sellingCatalogue(db, baseUrl()).catch(() => null);
      prices = new Map(catalogue?.ok ? catalogue.prices.map(p => [p.key, formatMoney(p.amountCents, p.currency, 'en-GB')]) : []);
    }
    yield rows.map(b => {
      const user = b.userId ? users.get(b.userId) : undefined;
      const email = b.email ?? user?.email ?? null;
      const where = bookingLocationOf(b, b.appointment);
      // The guest's own number is as private as their address (step 2.8).
      const detail = where.kind === 'PHONE_INVITEE' && where.value && !full ? maskPhone(where.value) : where.value;
      const given = storedAnswers(b.answers);
      const answers = (full ? given : maskedAnswers(given))
        .filter(a => a.value !== '')
        .map(a => answerLine(a.label, a.value))
        .join('; ');
      return [
        b.id,
        STATUS_WORDS[b.status as BookingStatus] ?? b.status,
        stamp(b.startsAt),
        stamp(b.endsAt),
        b.timezone,
        b.appointment.title,
        b.hosts.map(h => users.get(h.hostId)?.name ?? 'Deleted user').join('; '),
        [b.firstName, b.lastName].filter(Boolean).join(' ') || user?.name || '',
        email ? (full ? email : maskEmail(email)) : '',
        b.userId ? 'Account' : 'Guest',
        LOCATION_WORDS[where.kind],
        detail ?? '',
        b.guests.map(g => (full ? g.email : maskEmail(g.email))).join('; '),
        dueText(b) ?? (b.priceKey ? (prices?.get(b.priceKey) ?? 'No longer for sale') : ''),
        b.cancelReason ? (CANCELLED_BY[b.cancelReason] ?? b.cancelReason) : '',
        b.cancelNote ?? '',
        b.hostNote ?? '',
        answers,
        stamp(b.createdAt),
        // `source=google; campaign=spring`: the tags of the link they booked through.
        Object.entries(cleanUtm(b.utm) ?? {}).map(([key, value]) => `${key}=${value}`).join('; '),
        b.guests.filter(g => g.noShowAt).map(g => (full ? g.email : maskEmail(g.email))).join('; '),
        b.hostNoShowAt ? 'Yes' : '',
        dueText(b) ?? '',
        b.duePaidHow ? PAID_HOW_LABELS[b.duePaidHow as PaidHow] : '',
        b.clientPackageId ? 'Yes' : '',
        b.membershipUseId ? 'Yes' : '',
        b.rating?.stars ?? '',
        b.rating?.comment ?? '',
        ...moneyCells(b, charges, prices),
      ];
    });
    left -= rows.length;
    if (rows.length < take) return;
    const last: ExportBooking = rows.at(-1)!;
    after = {at: last.startsAt, id: last.id};
  }
}

type ContactFields = {id: number; name: string; kind: string}[];

/** The Contacts list, 1,000 people a batch: ONE statement a batch, and one for their own fields when the owner has any. */
async function* contactBatches(db: PrismaClient, r: Row, who: Reach, limit: number, fields: ContactFields): AsyncGenerator<Batch> {
  const filter = parseContactFilter((r.filter ?? {}) as Record<string, unknown>);
  if ('fields' in filter) throw new ExportRefused('The filter of this export is no longer valid. Export again.');
  const all = r.scope === 'all';
  const stamp = stamper(zoneOf(r));
  const scope = scopeSql(all, who);
  const names = new Map((await db.contactList.findMany({select: {id: true, name: true}, take: 100})).map(l => [l.id, l.name]));
  let cursor: Handle | null = null;
  let left = limit;
  while (left > 0) {
    const size = Math.min(L.batch, left);
    const page = await listContacts(db, {scope, all, me: r.user_id, full: r.full_emails, filter, cursor, limit: size});
    if (!page.items.length) return;
    const saved = page.items.flatMap(c => (c.savedId ? [c.savedId] : []));
    const values = new Map<string, string>();
    if (fields.length && saved.length) {
      for (const v of await db.contactValue.findMany({where: {contactId: {in: saved}}, select: {contactId: true, fieldId: true, value: true}, take: saved.length * fields.length})) {
        values.set(`${v.contactId}.${v.fieldId}`, v.value);
      }
    }
    yield page.items.map(c => [
      c.name,
      c.email ?? '',
      c.phone ?? '',
      BOOKED_AS[c.kind],
      c.bookings,
      stamp(c.lastAt),
      stamp(c.nextAt),
      c.company ?? '',
      c.lists.flatMap(id => names.get(id) ?? []).join('; '),
      ...fields.map(f => {
        const value = values.get(`${c.savedId}.${f.id}`) ?? '';
        return f.kind === 'number' && value ? Number(value) : value;
      }),
    ]);
    left -= page.items.length;
    if (!page.nextCursor) return;
    cursor = handleOf(page.nextCursor);
  }
}

const eventHeader = (tz: string) => ['Name', 'Email', 'Ticket', 'Seats', 'Code', 'Status', 'Arrived', `Arrived at (${tz})`, 'Paid', 'Currency', 'Refund', `Signed up (${tz})`];
const REFUND_WORDS = {owed: 'Owed', sent: 'Sent back'} as const;
const LEFT_WORDS: Record<string, string> = {staff: 'Cancelled by staff', event: 'Event cancelled', full: 'Paid too late', left: 'Given back', expired: 'Not paid in time'};
const personCells = (p: EventPerson, stamp: ReturnType<typeof stamper>): CsvCell[] => [
  p.name, p.email ?? '', p.ticket, p.quantity, codeText(p.code), p.status === 'CONFIRMED' ? 'Coming' : LEFT_WORDS[p.reason ?? ''] ?? 'Cancelled', p.arrived, stamp(p.arrivedAt),
  p.paid ? toDecimal(p.paid.amountMinor, p.paid.currency) : '', p.paid?.currency ?? '', p.refund ? REFUND_WORDS[p.refund] : '', stamp(p.createdAt),
];

/** Who has a ticket of one event, then whose ticket was cancelled, 1,000 a batch. `own`: only of an event the requester made. */
async function* eventBatches(db: PrismaClient, r: Row, limit: number): AsyncGenerator<Batch> {
  const id = Number((r.filter as {eventId?: unknown} | null)?.eventId);
  const event = Number.isSafeInteger(id) && id > 0 ? await db.event.findFirst({where: {id, ...(r.scope === 'all' ? {} : {createdById: r.user_id})}, select: {id: true}}) : null;
  if (!event) throw new ExportRefused('This event is not there any more.');
  const stamp = stamper(zoneOf(r));
  let left = limit;
  for (const show of ['coming', 'cancelled'] as const) {
    let before: number | null = null;
    while (left > 0) {
      const page: Awaited<ReturnType<typeof peopleOf>> = await peopleOf(db, event.id, {show, search: '', before, full: r.full_emails, take: Math.min(L.batch, left)});
      if (page.items.length) yield page.items.map(p => personCells(p, stamp));
      left -= page.items.length;
      if (!page.next) break;
      before = page.next;
    }
  }
}

/** An export's header row, its batches, and (bookings) the services seen in them. */
async function readExport(db: PrismaClient, r: Row, who: Reach, limit: number): Promise<{header: string; batches: AsyncGenerator<Batch>; seen: Set<number>}> {
  const own: ContactFields = r.kind === 'contacts' ? await db.contactField.findMany({select: {id: true, name: true, kind: true}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: 50}) : [];
  const seen = new Set<number>();
  const tz = zoneOf(r);
  return {
    header: CSV_BOM + csvRow(r.kind === 'contacts' ? [...contactHeader(tz), ...own.map(f => f.name)] : r.kind === 'event' ? eventHeader(tz) : bookingHeader(tz)),
    batches: r.kind === 'contacts' ? contactBatches(db, r, who, limit, own) : r.kind === 'event' ? eventBatches(db, r, limit) : bookingBatches(db, r, who, limit, seen),
    seen,
  };
}

/**
 * A small list, made while they wait and sent straight to the browser: nothing is stored, so it works on a site without file
 * storage. Null = more than `EXPORT_LIMITS.directRows` rows, or too big: that one is made by the job.
 */
export async function exportNow(
  db: PrismaClient,
  input: {userId: number; kind: ExportKind; filter: Record<string, string>; scope: 'all' | 'own'; fullEmails: boolean; fileName: string}
): Promise<{fileName: string; rows: number; csv: string} | null> {
  const r: Row = {
    id: 0, user_id: input.userId, kind: input.kind, filter: input.filter, scope: input.scope, full_emails: input.fullEmails, status: 'running', rows: 0, truncated: false,
    file_name: input.fileName, file_id: null, error: null, appointment_ids: [], reach_key: '', created_at: new Date(), finished_at: null,
  };
  const {header, batches} = await readExport(db, r, await readReach(db, r.user_id), L.directRows + 1);
  let csv = header;
  let rows = 0;
  for await (const batch of batches) {
    rows += batch.length;
    if (rows > L.directRows) return null;
    csv += batch.map(csvRow).join('');
    if (csv.length > DIRECT_MAX_CHARS) return null;
  }
  await audit(db, {
    actorUserId: r.user_id,
    action: 'booking_export_downloaded',
    target: ['list', r.kind],
    meta: {kind: r.kind, rows, direct: true, scope: r.scope, emails: r.full_emails, ...filterFacts(r)},
  });
  return {fileName: r.file_name, rows, csv};
}

export interface ExportResult {
  rows: number;
  bytes: number;
  truncated: boolean;
  fileId: string;
  /** `own`: the appointments the requester hosts among the rows' (contacts: every one they host); `all`: empty. */
  appointmentIds: number[];
  /** `own`: the team the rows were read for (`reachKey`). */
  reachKey: string;
  /** How long each batch took to read and write (ms). */
  batchMs: number[];
}

/**
 * Builds one export's file and stores it. The rows are read one past the cap, so `truncated` is exact; a read
 * that runs past `EXPORT_READ_BUDGET_MS` stops there (also `truncated`). The upload is cut off
 * `exportDeps.stopAfterMs` after `startedAt` (the run's start).
 */
export async function buildExport(db: PrismaClient, r: Row, requestUrl: string | URL, startedAt = Date.now()): Promise<ExportResult> {
  const start = exportDeps.now();
  const encoder = new TextEncoder();
  // Whose rows: the requester's own, and the teams they look after NOW (kept on the row: the download asks again).
  const who = await readReach(db, r.user_id);
  const {header, batches, seen} = await readExport(db, r, who, L.maxRows + 1);
  const chunks: Uint8Array[] = [encoder.encode(header)];
  const batchMs: number[] = [];
  let rows = 0;
  let bytes = chunks[0]!.byteLength;
  let truncated = false;
  let mark = exportDeps.now();
  for await (const batch of batches) {
    const room = L.maxRows - rows;
    const kept = batch.length > room ? batch.slice(0, room) : batch;
    if (kept.length) {
      const chunk = encoder.encode(kept.map(csvRow).join(''));
      chunks.push(chunk);
      bytes += chunk.byteLength;
    }
    rows += kept.length;
    const now = exportDeps.now();
    batchMs.push(now - mark);
    mark = now;
    // Past the cap (the row read past it), past the size cap, or out of time with more to read: the file
    // holds what was read.
    if (batch.length > room || (bytes >= EXPORT_MAX_BYTES && batch.length >= L.batch) || (now - start > EXPORT_READ_BUDGET_MS && batch.length >= L.batch)) {
      truncated = true;
      break;
    }
  }
  const body = new Blob(chunks as BlobPart[], {type: 'text/csv'});
  chunks.length = 0;

  // Side by side: the upload's grant, the appointments an `own` export may hold (contacts: every one the
  // requester hosts), and the file an earlier try of this export left behind, deleted.
  let grant: Awaited<ReturnType<typeof createUpload>>;
  let appointmentIds: number[];
  try {
    [grant, appointmentIds] = await Promise.all([
      exportDeps.createUpload(requestUrl, {name: r.file_name, contentType: 'text/csv', size: body.size, visibility: 'private'}),
      r.scope === 'all' ? [] : r.kind === 'contacts' ? hostedAppointments(db, who, null) : seen.size ? hostedAppointments(db, who, [...seen]) : [],
      r.file_id ? exportDeps.deleteFile(requestUrl, r.file_id).catch(() => undefined) : undefined,
    ]);
  } catch (error) {
    if (error instanceof SiteKeyMissing) throw new ExportRefused('File storage isn’t reachable from this computer (no Site Key).');
    throw error;
  }
  if (!grant.ok) {
    if (STORAGE_WORDS[grant.code]) throw new ExportRefused(STORAGE_WORDS[grant.code]!);
    throw new Error(`storage refused the upload (${grant.code})`);
  }
  // The storage itself (direct), or the platform's relay (a path on SITE_URL): `putFromServer` knows which.
  const upload = grant.data.upload;
  const fileId = grant.data.file.id;
  try {
    // The file's id on the row BEFORE any byte goes: a run killed past here leaves a file the cleanup finds.
    const {count} = await db.bookingExport.updateMany({where: {id: r.id, status: 'running'}, data: {fileId}});
    if (!count) throw new ExportGone();
    // Cut off inside the job's 60 s: a PUT still going then fails here, and its file is deleted below.
    const signal = AbortSignal.timeout(Math.max(1, exportDeps.stopAfterMs - (Date.now() - startedAt)));
    const put = await exportDeps.putFile(upload, body, {signal});
    if (!put.ok) throw new Error(`the upload failed (${put.code})`);
    const done = await exportDeps.completeUpload(requestUrl, fileId);
    if (!done.ok) throw new Error(`the upload was not accepted (${done.code})`);
  } catch (error) {
    // The file this try started is never left behind: the retry makes its own.
    await exportDeps.deleteFile(requestUrl, fileId).catch(() => undefined);
    throw error;
  }
  return {rows, bytes: body.size, truncated, fileId, appointmentIds, reachKey: r.scope === 'all' ? '' : await reachKey(who), batchMs};
}

/** Non-personal words about the filter for the audit log: never the search text, only whether there was one. */
function filterFacts(r: Row): Record<string, string | number | boolean | null> {
  const f = (r.filter ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof f[key] === 'string' && f[key] ? String(f[key]).slice(0, 40) : null);
  if (r.kind === 'event') return {eventId: text('eventId')};
  return r.kind === 'contacts'
    ? {search: Boolean(text('search')), list: text('list'), company: Boolean(text('company')), favourites: Boolean(text('favourites'))}
    : {when: text('when') ?? 'upcoming', from: text('from'), to: text('to'), status: text('status'), appointmentId: text('appointmentId'), search: Boolean(text('search'))};
}

/**
 * The `booking-exports` handler: builds the file for a `running` row and marks it ready (rows, bytes, the file),
 * or failed with words for people (no storage: at once; anything else: on the last try). Safe to repeat: a row
 * that is no longer running is left alone.
 */
export async function runExportJob(db: PrismaClient, data: unknown, job: Pick<JobInfo, 'attempt' | 'maxAttempts'>): Promise<ExportResult | null> {
  const startedAt = Date.now();
  const id = Number((data as {id?: unknown} | null)?.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new DontRetry('Not an export.');
  const r = await loadExport(db, id);
  if (!r || r.status !== 'running') return null;
  let result: ExportResult;
  try {
    result = await buildExport(db, r, baseUrl(), startedAt);
  } catch (error) {
    if (error instanceof ExportGone) return null;
    const refused = error instanceof ExportRefused;
    if (refused || job.attempt >= job.maxAttempts) {
      const words = refused ? error.message : 'The export stopped before it finished. Try again.';
      await db.bookingExport.updateMany({where: {id, status: 'running'}, data: {status: 'failed', error: words.slice(0, 200), finishedAt: new Date()}});
      if (refused) throw new DontRetry(words);
    }
    throw error;
  }
  const {count} = await db.bookingExport.updateMany({
    where: {id, status: 'running'},
    data: {status: 'ready', rows: result.rows, bytes: result.bytes, truncated: result.truncated, fileId: result.fileId, appointmentIds: result.appointmentIds, reachKey: result.reachKey, finishedAt: new Date()},
  });
  if (!count) {
    // Another run finished it meanwhile: this file is one too many.
    await exportDeps.deleteFile(baseUrl(), result.fileId).catch(() => undefined);
    return result;
  }
  await audit(db, {
    actorUserId: r.user_id,
    action: 'booking_export_made',
    target: ['booking_export', id],
    meta: {kind: r.kind, rows: result.rows, truncated: result.truncated, scope: r.scope, emails: r.full_emails, ...filterFacts(r)},
  });
  return result;
}

/**
 * The cleanup's step. A running export past its time is marked failed first (a later try of its job then does
 * nothing, and no run can mark it ready after its file is gone). Then files are deleted, at most 10 a run, side by
 * side: of exports made ready more than a day ago (their rows say `expired`), and of exports that failed or
 * stopped (a run killed at the job's 60 s leaves the file it had started). Rows go after 30 days. A delete the
 * storage refuses is tried again next run.
 */
export async function purgeExports(db: PrismaClient, now = new Date()): Promise<number> {
  await db.bookingExport.updateMany({
    where: {status: 'running', createdAt: {lt: new Date(now.getTime() - EXPORT_STALE_MINUTES * 60_000)}},
    data: {status: 'failed', error: EXPORT_STOPPED, finishedAt: now},
  });
  const old = await db.bookingExport.findMany({
    where: {
      fileId: {not: null},
      OR: [{status: 'ready', finishedAt: {lt: new Date(now.getTime() - L.keepHours * 3_600_000)}}, {status: 'failed'}],
    },
    select: {id: true, fileId: true},
    orderBy: {id: 'asc'},
    take: 10,
  });
  const settled = await Promise.all(
    old.map(async e => {
      const res = await exportDeps.deleteFile(baseUrl(), e.fileId!).catch(() => null);
      return res && (res.ok || res.code === 'E_FILE_NOT_FOUND') ? e.id : null;
    })
  );
  const gone = settled.filter((x): x is number => x !== null);
  // ONE statement for both kinds: a ready row reads `expired`, a failed one stays failed; neither keeps the id.
  if (gone.length) {
    await db.$executeRaw`
      UPDATE "booking_exports" SET "file_id" = NULL, "status" = CASE WHEN "status" = 'ready' THEN 'expired' ELSE "status" END
      WHERE "id" = ANY(${gone}::int[]) AND "status" IN ('ready', 'failed')`;
  }
  await db.$executeRaw`
    DELETE FROM "booking_exports" WHERE "id" IN (
      SELECT "id" FROM "booking_exports" WHERE "status" <> 'running' AND "created_at" < ${new Date(now.getTime() - 30 * 86_400_000)}
      ORDER BY "created_at" LIMIT 1000
    )`;
  return gone.length;
}
