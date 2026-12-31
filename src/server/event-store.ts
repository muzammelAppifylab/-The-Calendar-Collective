import {googleCalendarUrl} from '../domain/ics';
import {Prisma} from '../generated/prisma/client';
import {
  type EventCard,
  type EventDetail,
  type EventInput,
  type EventNotice,
  type EventPage,
  type EventPerson,
  type EventPlace,
  type EventRow,
  type EventStatus,
  EVENT_LIMITS as L,
  type LostReason,
  type MyTicket,
  type PeopleFilter,
  PLACE_KINDS,
  type PlaceKind,
  readCode,
  roomOpensAt,
  seatsLeft,
  signUpState,
  type SignUpStatus,
  type TicketKind,
  type TicketPage,
} from '../lib/events';
import {newsProblem} from '../lib/news';
import type {Money} from '../lib/sales';
import {cache} from '../platform/cache';
import type {PrismaClient} from '../platform/db';
import {siteLink} from './booking-notices';
import {maskEmail} from './booking-queries';
import {bookingsMeanwhile} from './event-hosts';
import {BINDS, takenSeats, ticketPath} from './events';
import {sellingCatalogue} from './payments/settings';
import {maxPerSale} from './sale-checkout';
import {clearSiteMenu} from './site-menu';
import {dateIn, isCalendarDate, isTimeZone, timeIn, zonedToUtc} from './slots';

/** What the pages and the dashboard read of events, and the form staff save, checked. Seats are taken in events.ts. */

const PUBLIC_KEY = 'events:public';
const PUBLIC_TTL = 300;
/** After every change of an event: the public list is read anew. */
export const clearEvents = () => Promise.all([cache.del(PUBLIC_KEY), clearSiteMenu()]);

const placeOf = (e: {placeKind: string; placeValue: string}): EventPlace => ({kind: e.placeKind as PlaceKind, text: e.placeKind === 'ADDRESS' ? e.placeValue : null});
type Dates = {startsAt: Date; endsAt: Date; timezone: string};
const datesOf = (e: Dates) => ({startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString(), timezone: e.timezone});

/** The events anybody can see that aren't over, the next one first. The same for every visitor. */
export async function publicEvents(db: PrismaClient): Promise<EventCard[]> {
  const cards = await cache.getOrSet(PUBLIC_KEY, PUBLIC_TTL, async () => {
    const rows = await db.event.findMany({
      where: {status: 'LIVE', endsAt: {gt: new Date()}},
      include: {kinds: {select: {priceKey: true}}},
      orderBy: [{startsAt: 'asc'}, {id: 'asc'}],
      take: 100,
    });
    return rows.map((e): EventCard => ({slug: e.slug, title: e.title, banner: e.bannerUrl, ...datesOf(e), place: placeOf(e), free: e.kinds.every(k => k.priceKey === null)}));
  });
  return cards.filter(e => new Date(e.endsAt).getTime() > Date.now());
}

type Prices = {of: (key: string) => Money | null; provider: string | null};
async function pricesNow(db: PrismaClient, requestUrl: string, need: string[]): Promise<Prices> {
  const catalogue = need.length ? await sellingCatalogue(db, requestUrl, {need}) : null;
  const prices = new Map(catalogue?.ok ? catalogue.prices.map(p => [p.key, {amountMinor: p.amountCents, currency: p.currency}] as const) : []);
  return {of: key => prices.get(key) ?? null, provider: catalogue?.ok ? catalogue.provider : null};
}

/** `/events/<slug>/`, or null: no such event, or not public yet. */
export async function eventPage(db: PrismaClient, slug: string, requestUrl: string, guests: EventPage['guests'], emails: boolean): Promise<EventPage | null> {
  const e = await db.event.findFirst({where: {slug, status: {not: 'DRAFT'}}, include: {kinds: {orderBy: {position: 'asc'}}, agenda: {orderBy: {position: 'asc'}}}});
  if (!e) return null;
  const [taken, prices] = await Promise.all([takenSeats(db, e.id), pricesNow(db, requestUrl, e.kinds.flatMap(k => k.priceKey ?? []))]);
  const kinds = e.kinds.map((k): TicketKind => {
    const left = seatsLeft({seats: e.seats, taken: taken.all}, {seats: k.seats, taken: taken.of(k.id)});
    const most = Math.min(k.maxPerPerson, k.priceKey ? maxPerSale(prices.provider) : L.perPerson);
    return {id: k.id, name: k.name, free: k.priceKey === null, price: k.priceKey ? prices.of(k.priceKey) : null, left: left !== null && left <= L.fewLeft ? left : null, max: Math.min(most, left ?? most)};
  });
  const state = signUpState(e);
  return {
    slug: e.slug,
    title: e.title,
    banner: e.bannerUrl,
    ...datesOf(e),
    place: placeOf(e),
    free: e.kinds.every(k => k.priceKey === null),
    description: e.description,
    agenda: e.agenda.map(a => ({at: a.startsAt.toISOString(), title: a.title, speaker: a.speaker})),
    state: state === 'open' && kinds.every(k => k.left === 0) ? 'full' : state,
    opensAt: e.opensAt?.toISOString() ?? null,
    closesAt: e.closesAt?.toISOString() ?? null,
    kinds,
    guests,
    emails,
  };
}

/* ------------------------------- one person's ticket ------------------------------- */

/** Payments that came through. */
const CAME = {status: {in: ['PAID', 'REFUNDED']}} satisfies Prisma.SaleWhereInput;
const ticketInclude = {event: true, kind: true, sales: {where: CAME, select: {status: true, needsRefund: true}}} satisfies Prisma.EventSignupInclude;
export type Ticket = Prisma.EventSignupGetPayload<{include: typeof ticketInclude}>;
export const loadTicket = (db: PrismaClient, id: number): Promise<Ticket | null> => db.eventSignup.findUnique({where: {id}, include: ticketInclude});

const refundOf = (sales: {status: string; needsRefund: boolean}[]) => (sales.some(s => s.needsRefund) ? 'owed' : sales.some(s => s.status === 'REFUNDED') ? 'sent' : null);

/** A free ticket before the start, or seats that aren't paid yet: they give those back themselves. */
export const canLeave = (t: Ticket, now = new Date()) =>
  t.status === 'HELD' ? t.holdExpiresAt! > now : t.status === 'CONFIRMED' && t.kind.priceKey === null && !t.sales.length && t.event.status === 'LIVE' && t.event.startsAt > now;

export async function ticketPage(db: PrismaClient, t: Ticket, requestUrl: string, payment: TicketPage['payment']): Promise<TicketPage> {
  const e = t.event;
  const now = new Date();
  const lapsed = t.status === 'HELD' && t.holdExpiresAt! <= now;
  const status = lapsed ? 'CANCELLED' : (t.status as SignUpStatus);
  const over = e.endsAt <= now;
  const theirs = status === 'CONFIRMED' && e.status === 'LIVE';
  const price = status === 'HELD' && t.kind.priceKey ? (await pricesNow(db, requestUrl, [t.kind.priceKey])).of(t.kind.priceKey) : null;
  return {
    event: {title: e.title, slug: e.slug, ...datesOf(e), place: placeOf(e), cancelled: e.status === 'CANCELLED', over},
    status,
    reason: lapsed ? 'expired' : (t.cancelReason as LostReason | null),
    name: t.name,
    ticket: t.kind.name,
    quantity: t.quantity,
    free: t.kind.priceKey === null,
    code: theirs ? t.code : null,
    scan: theirs ? siteLink(`/dashboard/appointments?tab=events&event=${e.id}&code=${t.code}`) : null,
    heldUntil: status === 'HELD' ? t.holdExpiresAt!.toISOString() : null,
    price: price && {amountMinor: price.amountMinor * t.quantity, currency: price.currency},
    payment,
    refund: refundOf(t.sales),
    link: theirs && !over && e.placeKind === 'LINK' ? e.placeValue : null,
    room: theirs && !over && e.placeKind === 'ROOM' ? (e.meetingId ? 'open' : 'waiting') : null,
    calendarUrl: theirs && !over ? googleCalendarUrl({title: e.title, startAt: e.startsAt, endAt: e.endsAt, timezone: e.timezone, location: e.placeKind === 'ADDRESS' ? e.placeValue : null}) : null,
    canLeave: canLeave(t, now),
    ...(t.locale ? {language: t.locale} : {}),
  };
}

/* ------------------------------- the dashboard ------------------------------- */

type Counts = {confirmed: number; held: number; arrived: number; people: number; refunds: number};
const NONE: Counts = {confirmed: 0, held: 0, arrived: 0, people: 0, refunds: 0};
async function countsOf(db: PrismaClient, ids: number[]): Promise<Map<number, Counts>> {
  if (!ids.length) return new Map();
  const rows = await db.$queryRaw<({id: number} & Counts)[]>`
    SELECT s."event_id" AS id,
      COALESCE(sum(s."quantity") FILTER (WHERE s."status" = 'CONFIRMED'), 0)::int AS confirmed,
      COALESCE(sum(s."quantity") FILTER (WHERE s."status" = 'HELD' AND s."hold_expires_at" > now()), 0)::int AS held,
      COALESCE(sum(s."arrived") FILTER (WHERE s."status" = 'CONFIRMED'), 0)::int AS arrived,
      (count(*) FILTER (WHERE s."status" = 'CONFIRMED'))::int AS people,
      (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "sales" p WHERE p."event_signup_id" = s."id" AND p."needs_refund")))::int AS refunds
    FROM "event_signups" s WHERE s."event_id" = ANY(${ids}::int[]) GROUP BY s."event_id"`;
  return new Map(rows.map(({id, ...counts}) => [id, counts]));
}

type EventFields = {id: number; title: string; slug: string; status: string; startsAt: Date; endsAt: Date; timezone: string; seats: number | null};
const rowOf = (e: EventFields, {people: _, ...counts}: Counts): EventRow => ({id: e.id, title: e.title, slug: e.slug, status: e.status as EventStatus, ...datesOf(e), seats: e.seats, ...counts});

/** The events somebody may see, a page at a time: what is to come (the next one first), or what was (the newest first). */
export async function eventList(db: PrismaClient, reach: Prisma.EventWhereInput, past: boolean, after: {at: Date; id: number} | null): Promise<{items: EventRow[]; next: string | null}> {
  const now = new Date();
  const [dir, beyond] = past ? (['desc', 'lt'] as const) : (['asc', 'gt'] as const);
  const rows = await db.event.findMany({
    where: {
      AND: [
        reach,
        past ? {OR: [{endsAt: {lte: now}}, {status: 'CANCELLED'}]} : {endsAt: {gt: now}, status: {not: 'CANCELLED'}},
        after ? {OR: [{startsAt: {[beyond]: after.at}}, {startsAt: after.at, id: {[beyond]: after.id}}]} : {},
      ],
    },
    select: {id: true, title: true, slug: true, status: true, startsAt: true, endsAt: true, timezone: true, seats: true},
    orderBy: [{startsAt: dir}, {id: dir}],
    take: L.page + 1,
  });
  const page = rows.slice(0, L.page);
  const counts = await countsOf(db, page.map(e => e.id));
  const last = page.at(-1);
  return {items: page.map(e => rowOf(e, counts.get(e.id) ?? NONE)), next: rows.length > L.page && last ? `${last.startsAt.getTime()}.${last.id}` : null};
}

const local = (at: Date, zone: string) => `${dateIn(at, zone)}T${timeIn(at, zone)}`;

export async function eventDetail(db: PrismaClient, where: Prisma.EventWhereInput, {canManage, seeLink}: {canManage: boolean; seeLink: boolean}): Promise<EventDetail | null> {
  const e = await db.event.findFirst({where, include: {kinds: {orderBy: {position: 'asc'}}, agenda: {orderBy: {position: 'asc'}}}});
  if (!e) return null;
  const [counts, perKind, notice, hostBookings] = await Promise.all([
    countsOf(db, [e.id]),
    db.$queryRaw<{kind_id: number; confirmed: number; held: number; binding: number}[]>`
      SELECT "kind_id", COALESCE(sum("quantity") FILTER (WHERE "status" = 'CONFIRMED'), 0)::int AS confirmed,
        COALESCE(sum("quantity") FILTER (WHERE "status" = 'HELD' AND "hold_expires_at" > now()), 0)::int AS held, (count(*) FILTER (WHERE ${BINDS}))::int AS binding
      FROM "event_signups" WHERE "event_id" = ${e.id} GROUP BY "kind_id"`,
    noticeOf(db, e.id),
    e.status === 'CANCELLED' ? 0 : bookingsMeanwhile(db, e),
  ]);
  const own = counts.get(e.id) ?? NONE;
  const now = Date.now();
  const running = e.status === 'LIVE' && e.endsAt.getTime() > now;
  const kinds = e.kinds.map(k => {
    const n = perKind.find(x => x.kind_id === k.id);
    return {id: k.id, name: k.name, priceKey: k.priceKey, seats: k.seats, perPerson: k.maxPerPerson, confirmed: n?.confirmed ?? 0, held: n?.held ?? 0, locked: Boolean(n?.binding)};
  });
  return {
    ...rowOf(e, own),
    path: e.status === 'DRAFT' ? null : `/events/${e.slug}/`,
    banner: e.bannerFileId && e.bannerUrl ? {fileId: e.bannerFileId, url: e.bannerUrl} : null,
    form: {
      title: e.title,
      description: e.description,
      startsAt: local(e.startsAt, e.timezone),
      endsAt: local(e.endsAt, e.timezone),
      timezone: e.timezone,
      // The way into an online event: not for somebody who only works at the door.
      place: {kind: e.placeKind as PlaceKind, value: e.placeKind === 'LINK' && !seeLink ? '' : e.placeValue},
      opensAt: e.opensAt && local(e.opensAt, e.timezone),
      closesAt: e.closesAt && local(e.closesAt, e.timezone),
      seats: e.seats,
      hostId: e.hostId,
      remind: e.remind,
      live: e.status === 'LIVE',
      agenda: e.agenda.map(a => ({at: local(a.startsAt, e.timezone), title: a.title, speaker: a.speaker})),
      kinds: kinds.map(({id, name, priceKey, seats, perPerson}) => ({id, name, priceKey, seats, perPerson})),
    },
    kinds,
    used: perKind.length > 0,
    seen: e.updatedAt.toISOString(),
    people: own.people,
    notice,
    hostBookings,
    roomOpen: running && e.placeKind === 'ROOM' && roomOpensAt(e) <= now,
    canEdit: canManage && e.status !== 'CANCELLED' && e.endsAt.getTime() > now,
  };
}

/** The newest email to everybody with a ticket. */
async function noticeOf(db: PrismaClient, eventId: number): Promise<EventNotice | null> {
  const n = await db.campaign.findFirst({where: {eventId}, orderBy: {id: 'desc'}, select: {id: true, eventNotice: true, status: true, problem: true, total: true, createdAt: true}});
  if (!n) return null;
  const sent = await db.campaignRecipient.count({where: {campaignId: n.id, status: 'sent'}});
  return {kind: n.eventNotice as EventNotice['kind'], status: n.status as EventNotice['status'], problem: n.status === 'sent' ? null : newsProblem(n.problem), total: n.total, sent, at: n.createdAt.toISOString()};
}

/* ------------------------------- the people ------------------------------- */

const personSelect = {
  id: true, name: true, email: true, quantity: true, status: true, cancelReason: true, code: true, arrived: true, arrivedAt: true, createdAt: true, erasedAt: true,
  kind: {select: {name: true}},
  sales: {where: CAME, select: {id: true, status: true, needsRefund: true, amountMinor: true, currency: true}, orderBy: {id: 'asc'}, take: 5},
} satisfies Prisma.EventSignupSelect;
type PersonRow = Prisma.EventSignupGetPayload<{select: typeof personSelect}>;

export const personOf = (p: PersonRow, fullEmails: boolean): EventPerson => ({
  id: p.id,
  name: p.name,
  email: p.email && !fullEmails ? maskEmail(p.email) : p.email,
  ticket: p.kind.name,
  quantity: p.quantity,
  status: p.status as SignUpStatus,
  reason: p.cancelReason as LostReason | null,
  code: p.code,
  arrived: p.arrived,
  arrivedAt: p.arrivedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
  erased: p.erasedAt !== null,
  paid: p.sales[0] ? {amountMinor: p.sales[0].amountMinor, currency: p.sales[0].currency} : null,
  refund: refundOf(p.sales),
  owed: p.sales.filter(s => s.needsRefund).map(s => s.id),
});

/**
 * Whose ticket staff look at: whoever got one, or paid for one. Not everybody who only began: `left` is a ticket given back when
 * it was free (`canLeave`), and seats somebody didn't want to pay for when it wasn't.
 */
const REAL: Prisma.EventSignupWhereInput = {
  OR: [{status: 'CONFIRMED'}, {status: 'CANCELLED', cancelReason: {in: ['staff', 'event', 'full']}}, {status: 'CANCELLED', cancelReason: 'left', kind: {priceKey: null}}, {sales: {some: CAME}}],
};
const SHOW: Record<PeopleFilter, Prisma.EventSignupWhereInput> = {coming: {status: 'CONFIRMED'}, here: {status: 'CONFIRMED', arrived: {gt: 0}}, cancelled: {status: 'CANCELLED'}};

/** An account's own tickets, for `/dashboard/my-bookings`: what is to come, the next one first, then what was or is off. */
export async function ticketsOf(db: PrismaClient, userId: number): Promise<MyTicket[]> {
  const now = new Date();
  const next: Prisma.EventSignupWhereInput = {OR: [{status: 'CONFIRMED'}, {status: 'HELD', holdExpiresAt: {gt: now}}], event: {status: 'LIVE', endsAt: {gt: now}}};
  const list = (where: Prisma.EventSignupWhereInput, dir: 'asc' | 'desc') =>
    db.eventSignup.findMany({
      where: {AND: [{userId}, where]},
      select: {id: true, quantity: true, status: true, holdExpiresAt: true, kind: {select: {name: true}}, event: {select: {title: true, status: true, startsAt: true, endsAt: true, placeKind: true, placeValue: true}}},
      orderBy: [{event: {startsAt: dir}}, {id: dir}],
      take: L.mine,
    });
  const [coming, rest] = await Promise.all([list(next, 'asc'), list({AND: [REAL, {NOT: next}]}, 'desc')]);
  const itemOf = async (s: (typeof coming)[number], upcoming: boolean): Promise<MyTicket> => ({
    id: s.id,
    path: await ticketPath(s.id),
    title: s.event.title,
    startsAt: s.event.startsAt.toISOString(),
    endsAt: s.event.endsAt.toISOString(),
    place: placeOf(s.event),
    ticket: s.kind.name,
    quantity: s.quantity,
    status: s.event.status === 'CANCELLED' ? 'CANCELLED' : (s.status as SignUpStatus),
    heldUntil: upcoming && s.status === 'HELD' ? s.holdExpiresAt!.toISOString() : null,
    upcoming,
  });
  return Promise.all([...coming.map(s => itemOf(s, true)), ...rest.map(s => itemOf(s, false))]);
}

export async function peopleOf(db: PrismaClient, eventId: number, o: {show: PeopleFilter; search: string; before: number | null; full: boolean; take: number}): Promise<{items: EventPerson[]; next: number | null}> {
  const code = o.search ? readCode(o.search) : null;
  const words: Prisma.EventSignupWhereInput = o.search
    ? {OR: [{name: {contains: o.search, mode: 'insensitive'}}, ...(code ? [{code}] : []), ...(o.full && o.search.includes('@') ? [{email: o.search.toLowerCase()}] : [])]}
    : {};
  const rows = await db.eventSignup.findMany({where: {AND: [{eventId}, REAL, SHOW[o.show], words, o.before ? {id: {lt: o.before}} : {}]}, select: personSelect, orderBy: {id: 'desc'}, take: o.take + 1});
  return {items: rows.slice(0, o.take).map(p => personOf(p, o.full)), next: rows.length > o.take ? rows[o.take - 1]!.id : null};
}

export async function personById(db: PrismaClient, eventId: number, id: number, full: boolean): Promise<EventPerson | null> {
  const row = await db.eventSignup.findFirst({where: {id, eventId}, select: personSelect});
  return row && personOf(row, full);
}

/* ------------------------------- the form ------------------------------- */

const LOCAL_RE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
/** `2026-11-02T10:00` on that zone's clock. */
function instantOf(value: unknown, zone: string): Date | null {
  const m = typeof value === 'string' ? LOCAL_RE.exec(value) : null;
  return m && isCalendarDate(m[1]) ? zonedToUtc(m[1]!, Number(m[2]) * 60 + Number(m[3]), zone) : null;
}
const line = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const PRICE_KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const count = (value: unknown, max: number, min = 1): number | null | undefined =>
  value === null || value === undefined || value === '' ? null : typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
const DAY = 86_400_000;

export interface ParsedEvent extends Omit<EventInput, 'startsAt' | 'endsAt' | 'opensAt' | 'closesAt' | 'agenda'> {
  startsAt: Date;
  endsAt: Date;
  opensAt: Date | null;
  closesAt: Date | null;
  agenda: {at: Date; title: string; speaker: string}[];
}

/** The form, checked. A draft may still miss its place and its tickets; what everybody sees may not. Pure. */
export function parseEvent(value: unknown, now = Date.now()): {event: ParsedEvent; fields: Record<string, string>} {
  const v = record(value);
  const fields: Record<string, string> = {};
  const live = v.live === true;
  const title = line(v.title);
  if (!title || title.length > L.title) fields.title = `Give it a name, in up to ${L.title} characters.`;
  const description = typeof v.description === 'string' ? v.description.replace(/\r\n?/g, '\n').trim() : '';
  if (description.length > L.description) fields.description = `Use at most ${L.description.toLocaleString('en')} characters.`;
  const zone = isTimeZone(v.timezone) ? v.timezone : null;
  if (!zone) fields.timezone = 'Choose a time zone.';
  const none = new Date(0);
  const startsAt = instantOf(v.startsAt, zone ?? 'UTC') ?? none;
  const endsAt = instantOf(v.endsAt, zone ?? 'UTC') ?? none;
  if (startsAt === none) fields.startsAt = 'Say when it starts.';
  else if (startsAt.getTime() > now + L.aheadDays * DAY) fields.startsAt = 'Choose a day at most two years away.';
  if (endsAt === none) fields.endsAt = 'Say when it ends.';
  else if (!fields.startsAt && endsAt <= startsAt) fields.endsAt = 'It has to end after it starts.';
  else if (!fields.startsAt && endsAt.getTime() - startsAt.getTime() > L.lastsDays * DAY) fields.endsAt = `It can last at most ${L.lastsDays} days.`;
  const timed = !fields.startsAt && !fields.endsAt;

  const p = record(v.place);
  const kind = PLACE_KINDS.find(k => k === p.kind);
  let text = kind === 'ROOM' ? '' : line(p.value);
  if (!kind) fields.place = 'Choose where it is.';
  else if (text.length > L.place) fields.place = `Use at most ${L.place} characters.`;
  else if (live && kind === 'ADDRESS' && !text) fields.place = 'Give the address.';
  else if (kind === 'LINK' && (text || live)) {
    const url = URL.canParse(text) ? new URL(text) : null;
    if (url?.protocol !== 'https:' || url.username || url.password || url.href.length > L.place) fields.place = 'Give a full link, starting with https://.';
    else text = url.href;
  } else if (kind === 'ROOM' && timed && endsAt.getTime() - startsAt.getTime() > L.roomMin * 60_000) fields.endsAt = `Your site’s room can be open for ${L.roomMin / 60} hours at most. Make it shorter, or use another place.`;

  const opt = (key: 'opensAt' | 'closesAt') => {
    if (v[key] === null || v[key] === undefined || v[key] === '') return null;
    const at = instantOf(v[key], zone ?? 'UTC');
    if (!at) fields[key] = 'Choose a day and a time.';
    return at;
  };
  const [opensAt, closesAt] = [opt('opensAt'), opt('closesAt')];
  if (timed && closesAt && closesAt > endsAt) fields.closesAt = 'Sign-up can’t stay open after the event.';
  if (timed && opensAt && opensAt >= (closesAt ?? startsAt)) fields.opensAt = 'Sign-up has to open before it closes.';

  const seats = count(v.seats, L.seats);
  if (seats === undefined) fields.seats = `Give a number from 1 to ${L.seats.toLocaleString('en')}, or leave it empty.`;

  const rows = Array.isArray(v.agenda) ? v.agenda.map(record) : [];
  if (rows.length > L.agenda) fields.agenda = `At most ${L.agenda} lines.`;
  const agenda = rows.slice(0, L.agenda).map((r, i) => {
    const row = {at: instantOf(r.at, zone ?? 'UTC') ?? none, title: line(r.title), speaker: line(r.speaker)};
    if (!row.title || row.title.length > L.agendaTitle) fields[`agenda.${i}`] = `Say what happens, in up to ${L.agendaTitle} characters.`;
    else if (row.speaker.length > L.speaker) fields[`agenda.${i}`] = `Use at most ${L.speaker} characters for the speaker.`;
    else if (row.at === none) fields[`agenda.${i}`] = 'Give the time.';
    else if (timed && (row.at < startsAt || row.at > endsAt)) fields[`agenda.${i}`] = 'This time is outside the event.';
    return row;
  });
  agenda.sort((a, b) => a.at.getTime() - b.at.getTime());

  const tickets = Array.isArray(v.kinds) ? v.kinds.map(record) : [];
  if (tickets.length > L.kinds) fields.kinds = `At most ${L.kinds} kinds of ticket.`;
  else if (live && !tickets.length) fields.kinds = 'Add at least one ticket.';
  const ids = new Set<number>();
  const kinds = tickets.slice(0, L.kinds).map((r, i) => {
    const id = typeof r.id === 'number' && Number.isSafeInteger(r.id) && r.id > 0 && !ids.has(r.id) ? r.id : null;
    if (id) ids.add(id);
    const [own, perPerson] = [count(r.seats, L.seats, 0), count(r.perPerson, L.perPerson)];
    const row = {id, name: line(r.name), priceKey: typeof r.priceKey === 'string' && r.priceKey ? r.priceKey : null, seats: own ?? null, perPerson: perPerson ?? 1};
    if (!row.name || row.name.length > L.kindName) fields[`kinds.${i}`] = `Name the ticket, in up to ${L.kindName} characters.`;
    else if (row.priceKey && !PRICE_KEY.test(row.priceKey)) fields[`kinds.${i}`] = 'Choose a price.';
    else if (own === undefined) fields[`kinds.${i}`] = 'Give a number of seats, or leave it empty.';
    else if (!perPerson) fields[`kinds.${i}`] = `One person can have 1 to ${L.perPerson}.`;
    return row;
  });
  const hostId = v.hostId === undefined ? undefined : v.hostId === null ? null : typeof v.hostId === 'number' && Number.isSafeInteger(v.hostId) && v.hostId > 0 && v.hostId <= 2_147_483_647 ? v.hostId : undefined;
  if (v.hostId !== undefined && hostId === undefined) fields.hostId = 'Choose who hosts it.';
  const bannerFileId = v.bannerFileId === undefined ? undefined : typeof v.bannerFileId === 'string' ? v.bannerFileId.slice(0, 64) : null;
  return {event: {title, description, ...(bannerFileId === undefined ? {} : {bannerFileId}), startsAt, endsAt, timezone: zone ?? 'UTC', place: {kind: kind ?? 'ADDRESS', value: text}, opensAt, closesAt, seats: seats ?? null, ...(hostId === undefined ? {} : {hostId}), ...(typeof v.remind === 'boolean' ? {remind: v.remind} : {}), live, agenda, kinds}, fields};
}

