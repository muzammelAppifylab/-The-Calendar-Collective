import {type Context, Hono} from 'hono';

import type {ApiReach} from '../../lib/api-keys';
import {reaches} from '../../lib/api-keys';
import type {BookingAdminDetail, BookingAdminRow, BookingsPage, SlotsAnswer, StaffService} from '../../lib/booking';
import type {ContactDetail, ContactRow, ContactsPage} from '../../lib/contacts';
import {audit} from '../../platform/auth';
import {normalizeEmail} from '../../platform/auth/input';
import {scopeOf} from '../../platform/auth/codenames';
import {problem} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';
import {readReach} from '../reach';
import {bookingRoutes} from '../routes/bookings';
import {contactRoutes} from '../routes/contacts';
import {staffServices} from '../staff-bookings';
import {as, type Caller} from './keys';

/**
 * What a key can do, once, for the public API (`v1.ts`) and AI assistants (`mcp.ts`). Each operation asks the
 * DASHBOARD'S OWN ROUTE as the key's maker (`dashboard`): the same guards, scope, limits, locks, emails and audit, so a
 * rule added there holds here too. The answers are built field by field: this shape is a promise to other people's code.
 */

export interface Answer {
  status: number;
  body: Record<string, unknown>;
  retryAfter?: string;
}

/** One request being answered: who asks, and the request it came with (its address, IP and execution context). */
export interface Call {
  caller: Caller;
  c: Context;
}

type Query = Record<string, string | undefined>;

const fail = (status: number, error: string, message: string): Answer => ({status, body: problem(error, message)});
const invalid = (fields: Record<string, string>): Answer => ({status: 422, body: {...problem('invalid_input', Object.values(fields)[0]!), fields}});
const notFound = (what: string) => fail(404, 'not_found', `No such ${what}.`);
const idOf = (value: unknown) => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : undefined;
};
const objectOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** The dashboard's routes a key can reach, and nothing else. Errors go up to the app's own `onError`. */
const dashboardRoutes = new Hono()
  .basePath('/site-api')
  .route('/bookings', bookingRoutes)
  .route('/contacts', contactRoutes)
  .onError(error => {
    throw error;
  });

async function dashboard<T>({caller, c}: Call, method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<{ok: true; status: number; json: T} | {ok: false; answer: Answer}> {
  const headers = new Headers({accept: 'application/json'});
  // Who is counted by the per-IP limits; never the key or a cookie.
  for (const name of ['cf-connecting-ip', 'user-agent']) {
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }
  if (idempotencyKey) headers.set('idempotency-key', idempotencyKey);
  if (method === 'POST') headers.set('content-type', 'application/json');
  const request = new Request(new URL(`/site-api${path}`, c.req.url), {method, headers, ...(method === 'POST' ? {body: JSON.stringify(body ?? {})} : {})});
  let context: Context['executionCtx'] | undefined;
  try {
    context = c.executionCtx;
  } catch {
    // None (tests, in-process calls).
  }
  const res = await as(caller, async () => dashboardRoutes.fetch(request, {}, context));
  const json = (await res.json()) as T & {error?: string; message?: string; fields?: Record<string, string>};
  if (res.ok) return {ok: true, status: res.status, json};
  const retryAfter = res.headers.get('retry-after') ?? undefined;
  return {
    ok: false,
    answer: {
      status: res.status,
      body: {...problem(json.error ?? 'refused', json.message ?? 'That did not work.'), ...(json.fields ? {fields: rename(json.fields)} : {})},
      ...(retryAfter ? {retryAfter} : {}),
    },
  };
}

/** The dashboard's field names, as this API calls them. */
const FIELD: Record<string, string> = {appointmentId: 'serviceId', location: 'place', priceKey: 'price', tz: 'timezone', when: 'period'};
const rename = (fields: Record<string, string>) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [FIELD[k] ?? k, v]));

const qs = (values: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== '') q.set(k, String(v));
  const text = q.toString();
  return text ? `?${text}` : '';
};

/** One more line in the activity log beside the dashboard's own: which key did it. */
const noted = ({caller}: Call, did: string, booking?: number) =>
  audit(caller.db, {actorUserId: caller.viewer.id, action: 'api_key_used', target: ['api_key', caller.key.id], meta: {key: caller.key.name, did, ...(booking ? {booking} : {})}});

/* ------------------------------- shapes ------------------------------- */

const serviceOut = (s: StaffService) => ({
  id: s.id,
  slug: s.slug,
  title: s.title,
  /** Clients can't book it now; the key still can. */
  paused: s.paused,
  /** Clients need a membership to book it; the key doesn't. */
  membersOnly: s.membersOnly,
  /** Clients can join a waiting list when it is full. */
  waitingList: s.waitingList,
  /** Minutes; the default first. */
  durations: s.durations,
  places: s.locations.map(l => ({position: l.position, kind: l.kind, value: l.value})),
  /** To choose from; empty: the service decides. */
  hosts: s.hosts.map(h => ({id: h.id, name: h.name})),
  prices: s.priceKeys,
  /** A length that costs something of its own, instead of `prices`. */
  lengthPrices: s.lengthPrices.map(p => ({duration: p.minutes, price: p.priceKey})),
});

const bookingOut = (b: BookingAdminRow) => ({
  id: b.id,
  status: b.status,
  start: b.startsAt,
  end: b.endsAt,
  /** The client's. */
  timezone: b.timezone,
  service: {id: b.appointment.id, slug: b.appointment.slug, title: b.appointment.title},
  hosts: b.hosts.map(h => ({id: h.id, name: h.name})),
  client: {name: b.invitee.name, email: b.invitee.email},
  place: {kind: b.location.kind, value: b.location.value},
  price: b.priceKey,
  cancelledBy: b.cancelReason,
  cancelNote: b.cancelNote,
  refundOwed: b.needsRefund,
  createdAt: b.createdAt,
});

const detailOut = (b: BookingAdminDetail) => ({
  ...bookingOut(b),
  answers: b.answers.map(a => ({question: a.label, answer: a.values?.length ? a.values.join(', ') : a.value})),
  guests: b.guests,
  note: b.hostNote,
});

const contactOut = (p: ContactRow) => ({
  id: p.id,
  name: p.name,
  email: p.email,
  phone: p.phone,
  company: p.company,
  bookings: p.bookings,
  lastVisit: p.lastAt,
  nextVisit: p.nextAt,
});

export type ApiService = ReturnType<typeof serviceOut>;
export type ApiBooking = ReturnType<typeof detailOut>;

/* ------------------------------ operations ------------------------------ */

/** A key's reach, checked before anything is read. */
const needs = (reach: ApiReach, run: (call: Call, ...args: any[]) => Promise<Answer>) => ({
  reach,
  run: (call: Call, ...args: unknown[]): Promise<Answer> =>
    reaches(call.caller.key.reach, reach)
      ? run(call, ...args)
      : Promise.resolve(fail(403, 'key_reach', reach === 'all' ? 'This key can’t see or change contacts. Make one that can do everything.' : 'This key can only read. Make one that can also book.')),
});

const FORBIDDEN = fail(403, 'forbidden', 'The person who made this key does not have access to this.');

/** The services the key's maker may book clients into (the dashboard's "New booking" list). */
async function services({caller}: Call, id?: number) {
  const scope = scopeOf(new Set(caller.access.permissions), PERMISSIONS.BOOKING_MANAGE);
  return scope === 'none' ? null : staffServices(caller.db, scope === 'all', scope === 'all' ? caller.viewer.id! : await readReach(caller.db, caller.viewer.id!), id);
}

async function readBooking(call: Call, id: number): Promise<Answer> {
  const got = await dashboard<{booking: BookingAdminDetail}>(call, 'GET', `/bookings/admin/${id}`);
  return got.ok ? {status: 200, body: {booking: detailOut(got.json.booking)}} : got.answer;
}

/** A change to one booking by the dashboard's route, then the booking as it is now. */
async function change(call: Call, raw: unknown, did: string, path: string, body?: unknown): Promise<Answer> {
  const id = idOf(raw);
  if (!id) return notFound('booking');
  const done = await dashboard(call, 'POST', `/bookings/admin/${id}/${path}`, body);
  if (!done.ok) return done.answer;
  await noted(call, did, id);
  return readBooking(call, id);
}

async function eraseHandle(call: Call, handle: string): Promise<Answer> {
  const done = await dashboard<{bookings: number}>(call, 'POST', `/contacts/${handle}/erase`);
  if (!done.ok) return done.answer;
  await noted(call, 'erase');
  return {status: 200, body: {ok: true, bookings: done.json.bookings}};
}

export const operations = {
  listServices: needs('read', async call => {
    const list = await services(call);
    return list ? {status: 200, body: {items: list.items.map(serviceOut), more: list.truncated}} : FORBIDDEN;
  }),

  getService: needs('read', async (call, raw: unknown) => {
    const id = idOf(raw);
    if (!id) return notFound('service');
    const list = await services(call, id);
    if (!list) return FORBIDDEN;
    return list.items[0] ? {status: 200, body: {service: serviceOut(list.items[0])}} : notFound('service');
  }),

  listTimes: needs('read', async (call, raw: unknown, q: Query) => {
    const id = idOf(raw);
    if (!id) return notFound('service');
    if (q.hostId && !idOf(q.hostId)) return invalid({hostId: 'Choose one of the hosts.'});
    const got = await dashboard<SlotsAnswer>(call, 'GET', `/bookings/admin/services/${id}/slots${qs({from: q.from, to: q.to, tz: q.timezone || 'UTC', duration: q.duration, hostId: q.hostId})}`);
    if (!got.ok) return got.answer;
    return {
      status: 200,
      body: {timezone: got.json.timezone, times: got.json.days.flatMap(day => day.slots.map(s => ({start: s.start, end: s.end, date: day.date, time: s.time, placesLeft: s.remaining})))},
    };
  }),

  listBookings: needs('read', async (call, q: Query) => {
    if (q.serviceId && !idOf(q.serviceId)) return invalid({serviceId: 'Choose a service.'});
    const got = await dashboard<BookingsPage>(
      call,
      'GET',
      `/bookings/admin${qs({when: q.period, from: q.from, to: q.to, tz: q.timezone, status: q.status, appointmentId: q.serviceId, hostId: q.hostId, search: q.search, cursor: q.cursor})}`
    );
    return got.ok ? {status: 200, body: {items: got.json.items.map(bookingOut), nextCursor: got.json.nextCursor}} : got.answer;
  }),

  getBooking: needs('read', async (call, raw: unknown) => {
    const id = idOf(raw);
    return id ? readBooking(call, id) : notFound('booking');
  }),

  createBooking: needs('book', async (call, raw: unknown, idempotencyKey: string | undefined) => {
    const v = objectOf(raw);
    // Only these: whatever else is sent (a time outside the hours, a contact's saved address) is not part of this API.
    const got = await dashboard<{id: number; startsAt: string; endsAt: string}>(
      call,
      'POST',
      '/bookings/admin',
      {appointmentId: v.serviceId, start: v.start, timezone: v.timezone, firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone, location: v.place, duration: v.duration, hostId: v.hostId, priceKey: v.price, note: v.note},
      idempotencyKey
    );
    if (!got.ok) return got.answer;
    await noted(call, 'book', got.json.id);
    const booked = await readBooking(call, got.json.id);
    // Booked, but its maker may not read bookings: the id is still theirs to know.
    return booked.status === 200 ? {status: 201, body: booked.body} : {status: 201, body: {booking: {id: got.json.id, start: got.json.startsAt, end: got.json.endsAt}}};
  }),

  moveBooking: needs('book', async (call, id: unknown, raw: unknown) => {
    const v = objectOf(raw);
    return change(call, id, 'move', 'move', {start: v.start, hostId: v.hostId});
  }),

  cancelBooking: needs('book', async (call, id: unknown, raw: unknown) => change(call, id, 'cancel', 'cancel', {reason: objectOf(raw).reason, emailClient: objectOf(raw).emailClient})),

  markNoShow: needs('book', async (call, id: unknown) => change(call, id, 'no_show', 'no-show')),

  listContacts: needs('all', async (call, q: Query) => {
    const got = await dashboard<ContactsPage>(call, 'GET', `/contacts${qs({search: q.search, cursor: q.cursor})}`);
    return got.ok ? {status: 200, body: {items: got.json.items.map(contactOut), nextCursor: got.json.nextCursor}} : got.answer;
  }),

  getContact: needs('all', async (call, raw: unknown, q: Query) => {
    const got = await dashboard<ContactDetail>(call, 'GET', `/contacts/${encodeURIComponent(String(raw))}${qs({cursor: q.cursor})}`);
    if (!got.ok) return got.answer;
    return {
      status: 200,
      body: {
        contact: contactOut(got.json.contact),
        bookings: got.json.bookings.map(b => ({id: b.id, status: b.status, start: b.startsAt, end: b.endsAt, service: {id: b.appointment.id, title: b.appointment.title}})),
        nextCursor: got.json.nextCursor,
      },
    };
  }),

  eraseContact: needs('all', async (call, raw: unknown) => eraseHandle(call, encodeURIComponent(String(raw)))),

  /** By address, in the body: an address never goes in a URL or a log. */
  eraseByEmail: needs('all', async (call, raw: unknown) => {
    const email = normalizeEmail(objectOf(raw).email);
    if (!email) return invalid({email: 'Enter an email address like name@example.com.'});
    // Every host's bookings with them: the dashboard's own rule, checked before saying whether they exist.
    const held = new Set(call.caller.access.permissions);
    if (scopeOf(held, PERMISSIONS.BOOKING_MANAGE) !== 'all') return FORBIDDEN;
    const [found] = await call.caller.db.$queryRaw<{saved: number | null; account: number | null; booking: number | null}[]>`
      SELECT (SELECT ct."id" FROM "contacts" ct WHERE ct."email" = ${email} OR ct."user_id" = (SELECT u."id" FROM "users" u WHERE u."email" = ${email}) LIMIT 1) AS "saved",
        (SELECT u."id" FROM "users" u WHERE u."email" = ${email}) AS "account",
        (SELECT b."id" FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = ${email} ORDER BY b."id" DESC LIMIT 1) AS "booking"`;
    // What staff saved leads to both the account and the address; somebody who only booked is found by one of the two.
    const handle = found?.saved ? `c${found.saved}` : found?.account ? `u${found.account}` : found?.booking ? `g${found.booking}` : null;
    return handle ? eraseHandle(call, handle) : notFound('contact');
  }),
};

export type OperationName = keyof typeof operations;
