import {type Context, Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {codeText, eventDay, eventHour, EVENT_LIMITS as L, mostTickets, PEOPLE_FILTERS, readCode, roomOpensAt, zoneText} from '../../lib/events';
import {audit} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import {createMeeting, endMeeting, type MeetingResult, meetingUsage, startMeeting} from '../../platform/meetings';
import type {Viewer} from '../../platform/types';
import {kickCampaign} from '../campaigns';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {clearEvents, eventDetail, eventList, type ParsedEvent, parseEvent, peopleOf, personById} from '../event-store';
import {blockHost} from '../event-hosts';
import {kickTicketEmails, sendTicketAgain, startNotice} from '../event-notices';
import {BINDS, dropSignUp, EventStop, lockEvent, lockSignUp, takenSeats} from '../events';
import {sellingCatalogue} from '../payments/settings';
import {PERMISSIONS} from '../permissions';
import {reachesHost, reachOf} from '../reach';
import {readScope, requireReadOr} from '../read-access';
import {slugify} from './appointments';
import {BANNER_GONE, bannerFor, dropBanners} from './banners';
import {invalid, overLimit, tooMany} from './bookings';
import {eventStopped} from './events';

/**
 * Events, for staff (docs/API.md; the Events tab of Appointments). Who made an event has it: `_own` reaches those.
 *
 * `site:appointment:manage` or `_own` (`site:setup:read` reads, and so does `site:booking:read` or `_own`, for the door: the
 * event and its tickets, without the owner's own link of an online one):
 *   GET    /site-api/events/admin?past=&after=            what is to come (or was), 20 at a time
 *   GET    /site-api/events/admin/:id
 *   POST   /site-api/events/admin                         the form + Idempotency-Key
 *   PUT    /site-api/events/admin/:id                     the form, `seen`, and `tell: true` once they said a move may be told
 *   DELETE /site-api/events/admin/:id                     while nobody ever signed up (a draft somebody did sign up for is cancelled)
 *   POST   /site-api/events/admin/:id/cancel              off for everybody: they are told, what they paid is owed back
 *   POST   /site-api/events/admin/:id/notice/again        the email to everybody goes on after a problem
 *   POST   /site-api/events/admin/:id/room                opens the site's room; the host's own fresh link
 *
 * `site:booking:read` or `_own` sees who comes, `site:booking:manage` or `_own` changes it:
 *   GET    /site-api/events/admin/:id/people?show=&search=&before=
 *   POST   /site-api/events/admin/:id/check-in            {code}
 *   PUT    /site-api/events/admin/:id/people/:person/arrived   {arrived}
 *   POST   /site-api/events/admin/:id/people/:person/cancel    one person's ticket; what they paid is owed back
 *   POST   /site-api/events/admin/:id/people/:person/send      their ticket by email again; three an hour for one ticket
 */
const NO_EVENT = 'No such event.';
const NO_PERSON = 'No such ticket.';
const DATA = {timeout: 15_000};

const viewerOf = (c: Context) => (c.var as {viewer: Viewer}).viewer;
const idOf = (value: string | undefined) => (/^[1-9]\d{0,9}$/.test(value ?? '') && Number(value) <= 2_147_483_647 ? Number(value) : 0);
type Scope = 'all' | 'own' | 'none';
const mine = (scope: Scope, me: number): Prisma.EventWhereInput => (scope === 'all' ? {} : scope === 'own' ? {createdById: me} : {id: -1});
/** The event in the path, when it is one this codename (or its `_own`) reaches. */
const reach = async (c: Context, codename: string): Promise<Prisma.EventWhereInput> => ({AND: [{id: idOf(c.req.param('id'))}, mine(await permissionScope(c, codename), viewerOf(c).id!)]});
/** Which events somebody may look at: those they set up or may see the setup of, and those whose people they see (the door). */
const lookScope = async (c: Context): Promise<Scope> => {
  const scopes = await Promise.all([readScope(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE), permissionScope(c, PERMISSIONS.BOOKING_READ)]);
  return scopes.includes('all') ? 'all' : scopes.includes('own') ? 'own' : 'none';
};
const readable = async (c: Context): Promise<Prisma.EventWhereInput> => ({AND: [{id: idOf(c.req.param('id'))}, mine(await lookScope(c), viewerOf(c).id!)]});
const manages = async (c: Context, createdById: number) => {
  const scope = await permissionScope(c, PERMISSIONS.APPOINTMENT_MANAGE);
  return scope === 'all' || (scope === 'own' && createdById === viewerOf(c).id);
};
const answerOf = async (c: Context, db: PrismaClient, id: number) => {
  const createdById = (await db.event.findUnique({where: {id}, select: {createdById: true}}))?.createdById ?? 0;
  const [canManage, setup] = await Promise.all([manages(c, createdById), readScope(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE)]);
  return {event: (await eventDetail(db, {id}, {canManage, seeLink: canManage || setup === 'all'}))!};
};
const noEvent = (c: Context) => c.json(problem('not_found', NO_EVENT), 404);

const manage = [withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb] as const;
const setupGuard = requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true});
const lookGuard = createMiddleware(async (c, next) => ((await permissionScope(c, PERMISSIONS.BOOKING_READ)) === 'none' ? setupGuard(c, next) : next()));
const look = [withViewer, requireAuth, lookGuard, withDb] as const;
const people = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb] as const;
const door = [withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb] as const;

const codeBody = validator('json', (value, c) => {
  const code = readCode((value as {code?: unknown} | null)?.code);
  return code ? {code} : c.json(invalid({code: 'A code has 8 letters and digits, like K7QM-2XRA.'}), 422);
});
const arrivedBody = validator('json', (value, c) => {
  const arrived = (value as {arrived?: unknown} | null)?.arrived;
  return typeof arrived === 'number' && Number.isInteger(arrived) && arrived >= 0 && arrived <= L.perPerson ? {arrived} : c.json(invalid({arrived: 'Say how many came.'}), 422);
});

/** The prices of the form are for sale now; ones an event has already may have left the catalogue since. */
async function priceFields(c: Context, db: PrismaClient, event: ParsedEvent, had: Set<string>): Promise<Record<string, string>> {
  const wanted = event.kinds.filter(k => k.priceKey && !had.has(k.priceKey));
  if (!wanted.length) return {};
  const catalogue = await sellingCatalogue(db, c.req.url, {now: true});
  const known = new Set(catalogue.ok ? catalogue.prices.map(p => p.key) : []);
  return Object.fromEntries(event.kinds.flatMap((k, i) => (wanted.includes(k) && !known.has(k.priceKey!) ? [[`kinds.${i}`, 'This price isn’t for sale now. Choose another.']] : [])));
}

/**
 * A public event in the site's room can't sell more tickets than people fit in: 300 with whoever opens it, or what the owner's
 * meetings package holds, when the platform says so. `had`: what it could sell before, so a smaller package never stops
 * somebody from saving an event as it is.
 */
async function roomFields(c: Context, event: ParsedEvent, had = 0): Promise<Record<string, string>> {
  if (!event.live || event.place.kind !== 'ROOM') return {};
  const most = mostTickets(event);
  if (most !== null && most <= had) return {};
  const usage = await meetingUsage(c.req.url).catch(() => null);
  const people = usage?.ok && usage.data.available && usage.data.maxPeople > 1 ? Math.min(L.roomPeople, usage.data.maxPeople) : L.roomPeople;
  if (most !== null && most < people) return {};
  return {seats: `Your site’s room holds ${people} people, you included. Give ${people - 1} seats in all or fewer.`};
}
/** The room of an event that is off, or somewhere else now: nobody stays in it, and no more minutes are used. */
const closeRoom = (c: Context, meetingId: string | null) => {
  if (meetingId) background(c, ask(() => endMeeting(c.req.url, meetingId)));
};

const scalars = (e: ParsedEvent) => ({
  title: e.title, description: e.description, startsAt: e.startsAt, endsAt: e.endsAt, timezone: e.timezone, placeKind: e.place.kind, placeValue: e.place.value,
  opensAt: e.opensAt, closesAt: e.closesAt, seats: e.seats, status: e.live ? 'LIVE' : 'DRAFT',
  ...(e.hostId === undefined ? {} : {hostId: e.hostId}), ...(e.remind === undefined ? {} : {remind: e.remind}),
});
/** Somebody whose calendar they look after, with an active account; whoever hosts it already may stay. */
async function hostFields(c: Context, db: PrismaClient, event: ParsedEvent, had: number | null): Promise<Record<string, string>> {
  if (!event.hostId || event.hostId === had) return {};
  if (event.hostId !== viewerOf(c).id && !reachesHost(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), event.hostId)) return {hostId: 'Choose yourself, or somebody whose bookings you manage.'};
  return (await db.user.findFirst({where: {id: event.hostId, status: 'active'}, select: {id: true}})) ? {} : {hostId: 'This person has no active account here.'};
}
const agendaRows = (e: ParsedEvent) => e.agenda.map((a, position) => ({position, startsAt: a.at, title: a.title, speaker: a.speaker}));
const kindRow = (k: ParsedEvent['kinds'][number], position: number) => ({position, name: k.name, priceKey: k.priceKey, seats: k.seats, maxPerPerson: k.perPerson});

export const eventAdminRoutes = new Hono()
  .get('/', ...look, async c => {
    const [, at, id] = /^(\d{1,15})\.(\d{1,10})$/.exec(c.req.query('after') ?? '') ?? [];
    const scope = await lookScope(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await eventList(c.var.db, mine(scope, c.var.viewer.id!), c.req.query('past') === '1', at ? {at: new Date(Number(at)), id: Number(id)} : null));
  })

  .get('/:id', ...look, async c => {
    const db = c.var.db;
    const found = await db.event.findFirst({where: await readable(c), select: {id: true}});
    if (!found) return noEvent(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await answerOf(c, db, found.id));
  })

  .post('/', ...manage, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each new event.'), 400);
    const {event, fields} = parseEvent(await c.req.json().catch(() => null));
    if (!fields.startsAt && event.startsAt <= new Date()) fields.startsAt = 'Choose a time from now on.';
    if (!Object.keys(fields).length) Object.assign(fields, await priceFields(c, db, event, new Set()), await roomFields(c, event), await hostFields(c, db, event, null));
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    const banner = await bannerFor(db, event.bannerFileId, me, null);
    if (!banner) return c.json(invalid({banner: BANNER_GONE}), 422);
    const base = slugify(event.title).slice(0, 80).replace(/-+$/, '') || 'event';
    try {
      const {value, replayed} = await idempotent(db, {scope: `event-new:${me}`, key, request: event}, async tx => {
        const taken = await tx.event.findUnique({where: {slug: base}, select: {id: true}});
        const made = await tx.event.create({
          data: {
            hostId: me, ...scalars(event), ...banner, slug: taken ? `${base}-${crypto.randomUUID().slice(0, 6)}` : base, createdById: me,
            agenda: {create: agendaRows(event)}, kinds: {create: event.kinds.map(kindRow)},
          },
          select: {id: true},
        });
        await blockHost(tx, made.id);
        return made;
      });
      if (!replayed) await audit(db, {actorUserId: me, action: 'event_created', target: ['event', value.id], meta: {live: event.live, kinds: event.kinds.length}});
      await clearEvents();
      return c.json(await answerOf(c, db, value.id), 201);
    } catch (error) {
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different event.'), 409);
      // Two events of one name, or one picture for both, in the same moment.
      if ((error as {code?: unknown} | null)?.code === 'P2002') return c.json(problem('try_again', 'Somebody saved the same thing in this moment. Save again.'), 409);
      throw error;
    }
  })

  .put('/:id', ...manage, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.APPOINTMENT_MANAGE), select: {id: true, bannerFileId: true, status: true, placeKind: true, seats: true, hostId: true, kinds: {select: {priceKey: true, seats: true}}}});
    if (!found) return noEvent(c);
    const raw = (await c.req.json().catch(() => null)) as {seen?: unknown; tell?: unknown} | null;
    const {event, fields} = parseEvent(raw);
    if (!Object.keys(fields).length) Object.assign(fields, await priceFields(c, db, event, new Set(found.kinds.flatMap(k => (k.priceKey ? [k.priceKey] : [])))), await roomFields(c, event, found.status === 'LIVE' && found.placeKind === 'ROOM' ? (mostTickets(found) ?? 0) : 0), await hostFields(c, db, event, found.hostId));
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    const banner = await bannerFor(db, event.bannerFileId, me, found.bannerFileId);
    if (!banner) return c.json(invalid({banner: BANNER_GONE}), 422);
    let done: {notice: number | null; moved: boolean; room: string | null};
    try {
      done = await db.$transaction(async tx => {
        if (!(await lockEvent(tx, found.id))) throw new EventStop('not_found', NO_EVENT, 404);
        const now = await tx.event.findUniqueOrThrow({where: {id: found.id}, include: {kinds: true}});
        if (now.status === 'CANCELLED') throw new EventStop('cancelled', 'This event was cancelled, so it stays as it is.');
        if (now.endsAt <= new Date()) throw new EventStop('over', 'This event is over, so it stays as it is.');
        if (raw?.seen !== now.updatedAt.toISOString()) throw new EventStop('changed', 'Somebody changed this event since you opened it. Load it again, then make your change.');
        const retimed = now.startsAt.getTime() !== event.startsAt.getTime() || now.endsAt.getTime() !== event.endsAt.getTime();
        const moved = retimed || now.placeKind !== event.place.kind || now.placeValue !== event.place.value;
        // Another start or place is another room. A later end alone sends nobody out of the one they are in.
        const newRoom = !event.live || now.startsAt.getTime() !== event.startsAt.getTime() || now.placeKind !== event.place.kind;
        if (retimed && event.endsAt <= new Date()) throw new EventStop('invalid_input', 'Choose a time from now on.', 422, {endsAt: 'Choose a time from now on.'});

        const taken = await takenSeats(tx, found.id);
        // Somebody who only began, or gave a free ticket back, keeps no kind of ticket as it is.
        const used = new Set((await tx.$queryRaw<{kind_id: number}[]>`SELECT DISTINCT "kind_id" FROM "event_signups" WHERE "event_id" = ${found.id} AND ${BINDS}`).map(s => s.kind_id));
        const wrong: Record<string, string> = {};
        if (now.status === 'LIVE' && !event.live && taken.all) throw new EventStop('has_people', 'People have tickets already, so it stays public. Cancel the event if it is off.');
        if (event.seats !== null && event.seats < taken.all) wrong.seats = `${taken.all} seats are taken already.`;
        const kept = event.kinds.map((k, i) => {
          const old = k.id === null ? undefined : now.kinds.find(x => x.id === k.id);
          if (old && used.has(old.id) && old.priceKey !== k.priceKey) wrong[`kinds.${i}`] = 'People signed up for this ticket, so its price stays. Add another ticket for a new price.';
          else if (old && k.seats !== null && k.seats < taken.of(old.id)) wrong[`kinds.${i}`] = `${taken.of(old.id)} of these are taken already. Give it ${taken.of(old.id)} to stop selling it.`;
          return old?.id ?? null;
        });
        const gone = now.kinds.filter(k => !kept.includes(k.id));
        const stays = gone.find(k => used.has(k.id));
        if (stays) wrong.kinds = `People signed up for “${stays.name}”, so it can’t be removed. To stop selling it, give it ${taken.of(stays.id)} under “How many”.`;
        if (Object.keys(wrong).length) throw new EventStop('invalid_input', Object.values(wrong)[0]!, 422, wrong);

        // Everybody with a ticket hears of a new time or place once, and only when whoever changes it said so.
        const holders = now.status === 'LIVE' && moved ? await tx.eventSignup.findMany({where: {eventId: found.id, status: 'CONFIRMED', email: {not: null}}, distinct: ['email'], select: {id: true}}) : [];
        if (holders.length && raw?.tell !== true) throw new EventStop('confirm_move', 'People have tickets for this event. Saving emails them the new time and place.', 409, null, {people: holders.length});
        await tx.eventAgendaItem.deleteMany({where: {eventId: found.id}});
        if (gone.length) {
          // What is left of them was never paid for and takes no seat: it goes with its ticket.
          await tx.eventSignup.deleteMany({where: {eventId: found.id, kindId: {in: gone.map(k => k.id)}}});
          await tx.eventTicketKind.deleteMany({where: {id: {in: gone.map(k => k.id)}}});
        }
        for (const [i, k] of event.kinds.entries()) {
          if (kept[i]) await tx.eventTicketKind.update({where: {id: kept[i]!}, data: kindRow(k, i), select: {id: true}});
          else await tx.eventTicketKind.create({data: {...kindRow(k, i), eventId: found.id}, select: {id: true}});
        }
        // A new start has a reminder of its own. Not when it is so near that the email about the new time, or the ticket, just came.
        const near = event.live && event.startsAt.getTime() <= Date.now() + 86_400_000;
        const newStart = now.startsAt.getTime() !== event.startsAt.getTime();
        const reminded = near && (newStart || now.status !== 'LIVE') ? {remindedAt: new Date()} : newStart ? {remindedAt: null} : {};
        await tx.event.update({
          where: {id: found.id},
          data: {...scalars(event), ...banner, ...(moved ? {version: {increment: 1}} : {}), ...(newRoom ? {meetingId: null} : {}), ...reminded, agenda: {create: agendaRows(event)}},
          select: {id: true},
        });
        await blockHost(tx, found.id);
        return {moved, room: newRoom ? now.meetingId : null, notice: holders.length ? await startNotice(tx, {id: found.id, title: event.title}, 'moved', me) : null};
      }, DATA);
    } catch (error) {
      if (error instanceof EventStop) return eventStopped(c, error);
      throw error;
    }
    await clearEvents();
    await audit(db, {actorUserId: me, action: 'event_changed', target: ['event', found.id], meta: {live: event.live, moved: done.moved, told: done.notice !== null}});
    if (done.notice) background(c, kickCampaign(c.req.url, done.notice));
    closeRoom(c, done.room);
    if (event.bannerFileId !== undefined && found.bannerFileId && event.bannerFileId !== found.bannerFileId) background(c, dropBanners(db, c.req.url, [found.bannerFileId]));
    return c.json(await answerOf(c, db, found.id));
  })

  .delete('/:id', ...manage, async c => {
    const db = c.var.db;
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.APPOINTMENT_MANAGE), select: {id: true, title: true, bannerFileId: true}});
    if (!found) return noEvent(c);
    const gone = await db.$transaction(async tx => {
      if (!(await lockEvent(tx, found.id)) || (await tx.eventSignup.findFirst({where: {eventId: found.id}, select: {id: true}}))) return false;
      await tx.event.delete({where: {id: found.id}, select: {id: true}});
      return true;
    });
    if (!gone) return c.json(problem('not_allowed', 'People signed up for this event, so it stays. Cancel it if it is off.'), 409);
    await clearEvents();
    await audit(db, {actorUserId: c.var.viewer.id, action: 'event_deleted', target: ['event', found.id], meta: {name: found.title}});
    if (found.bannerFileId) background(c, dropBanners(db, c.req.url, [found.bannerFileId]));
    return c.json({ok: true});
  })

  .post('/:id/cancel', ...manage, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.APPOINTMENT_MANAGE), select: {id: true, title: true}});
    if (!found) return noEvent(c);
    let done: {notice: number | null; owed: number; room: string | null} | null;
    try {
      done = await db.$transaction(async tx => {
        const event = await lockEvent(tx, found.id);
        // Pressed twice, or by two people at once: everybody hears of it once.
        if (event?.status === 'CANCELLED') return null;
        if (!event) throw new EventStop('not_found', NO_EVENT, 404);
        // A draft that was public once can't be deleted any more: it can be called off.
        if (event.status === 'DRAFT' && !(await tx.eventSignup.findFirst({where: {eventId: found.id}, select: {id: true}}))) throw new EventStop('not_allowed', 'This event isn’t public. Delete it instead.');
        if (event.ends_at <= new Date()) throw new EventStop('over', 'This event is over, so it can’t be cancelled.');
        const notice = await startNotice(tx, found, 'cancelled', me);
        const {meetingId: room} = await tx.event.findUniqueOrThrow({where: {id: found.id}, select: {meetingId: true}});
        const now = new Date();
        // Everybody hears of it by the email to all; one that was still due says nothing new.
        await tx.eventSignup.updateMany({where: {eventId: found.id, status: {in: ['CONFIRMED', 'HELD']}}, data: {status: 'CANCELLED', cancelReason: 'event', cancelledAt: now, holdExpiresAt: null, tell: null, tellAt: null}});
        const owed = await tx.sale.updateMany({where: {eventSignup: {eventId: found.id, cancelReason: 'event'}, status: 'PAID'}, data: {needsRefund: true}});
        await tx.event.update({where: {id: found.id}, data: {status: 'CANCELLED', cancelledAt: now, version: {increment: 1}, meetingId: null}, select: {id: true}});
        await blockHost(tx, found.id);
        return {notice, owed: owed.count, room};
      }, {timeout: 30_000});
    } catch (error) {
      if (error instanceof EventStop) return eventStopped(c, error);
      throw error;
    }
    if (done) {
      await clearEvents();
      await audit(db, {actorUserId: me, action: 'event_cancelled', target: ['event', found.id], meta: {refunds: done.owed, told: done.notice !== null}});
      if (done.notice) background(c, kickCampaign(c.req.url, done.notice));
      closeRoom(c, done.room);
    }
    return c.json(await answerOf(c, db, found.id));
  })

  .post('/:id/notice/again', ...manage, async c => {
    const db = c.var.db;
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.APPOINTMENT_MANAGE), select: {id: true}});
    if (!found) return noEvent(c);
    const last = await db.campaign.findFirst({where: {eventId: found.id}, orderBy: {id: 'desc'}, select: {id: true, eventNotice: true, event: {select: {startsAt: true}}}});
    if (last?.eventNotice === 'reminder' && last.event && last.event.startsAt <= new Date()) return c.json(problem('over', 'This event has started, so a reminder is too late.'), 409);
    // Its parts keep their keys: nobody gets it twice.
    const done = last ? await db.campaign.updateMany({where: {id: last.id, status: 'stopped', recipients: {some: {status: 'waiting'}}}, data: {status: 'sending', problem: null, finishedAt: null, tries: 0, nextAt: new Date()}}) : null;
    if (!done?.count) return c.json(problem('nothing_left', 'There is nothing left to send.'), 409);
    background(c, kickCampaign(c.req.url, last!.id, 1, true));
    return c.json(await answerOf(c, db, found.id));
  })

  .post('/:id/room', ...manage, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const e = await db.event.findFirst({where: await reach(c, PERMISSIONS.APPOINTMENT_MANAGE), select: {id: true, title: true, status: true, placeKind: true, startsAt: true, endsAt: true, timezone: true, meetingId: true, version: true}});
    if (!e) return noEvent(c);
    const now = Date.now();
    if (e.status !== 'LIVE' || e.placeKind !== 'ROOM' || e.endsAt.getTime() <= now) return c.json(problem('not_allowed', 'This event has no room to open.'), 409);
    // Never so early that its longest time is over before the event is.
    const opens = roomOpensAt(e);
    if (opens > now) return c.json(problem('too_early', `The room can be opened from ${eventDay(new Date(opens).toISOString(), e.timezone)}, ${eventHour(new Date(opens).toISOString(), e.timezone)} (${zoneText(e.timezone)}).`), 409);
    const {viewer} = c.var;
    const host = {id: `user-${viewer.id}`, name: (viewer.name || 'Host').slice(0, 80)};
    /** Opens this one; a host who comes back gets into the same room. */
    const start = (id: string | number) => ask(() => startMeeting(c.req.url, id, host));
    let meetingId = e.meetingId;
    let started = meetingId ? await start(meetingId) : null;
    if (!started || (!started.ok && started.code === 'E_MEETING_OVER')) {
      // Two people at once: the same reference is the same meeting. One that was ended too early is followed by another.
      const made = await ask(() =>
        createMeeting(c.req.url, {
          title: e.title, kind: 'webinar', startsAt: new Date(now).toISOString(), durationMinutes: Math.min(L.roomMin, Math.max(1, Math.ceil((e.endsAt.getTime() - now) / 60_000))),
          externalRef: e.meetingId ? `event-${e.id}-after-${e.meetingId}` : `event-${e.id}-v${e.version}`,
        })
      );
      if (!made.ok) return refusal(c, made.code);
      meetingId = String(made.data.meeting.id);
      started = await start(meetingId);
    }
    if (!started.ok) return refusal(c, started.code);
    if (meetingId !== e.meetingId) {
      // Moved or called off in this moment: nobody is sent into this one. Raw: a form somebody has open stays good.
      if (!(await db.$executeRaw`UPDATE "events" SET "meeting_id" = ${meetingId} WHERE "id" = ${e.id} AND "version" = ${e.version} AND "status" = 'LIVE'`)) {
        closeRoom(c, meetingId);
        return c.json(problem('changed', 'Somebody changed this event in this moment. Load it again.'), 409);
      }
      await audit(db, {actorUserId: viewer.id, action: 'event_room_opened', target: ['event', e.id]});
    }
    return c.json({url: started.data.link.url});
  })

  /* ------------------------------- who comes ------------------------------- */

  .get('/:id/people', ...people, async c => {
    const db = c.var.db;
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.BOOKING_READ), select: {id: true}});
    if (!found) return noEvent(c);
    const show = PEOPLE_FILTERS.find(f => f === c.req.query('show')) ?? 'coming';
    c.header('Cache-Control', 'private, no-store');
    return c.json(await peopleOf(db, found.id, {show, search: (c.req.query('search') ?? '').trim().slice(0, 100), before: idOf(c.req.query('before')) || null, full: await can(c, PERMISSIONS.BOOKING_EMAILS), take: L.people}));
  })

  .post('/:id/check-in', codeBody, ...door, async c => {
    const db = c.var.db;
    const {code} = c.req.valid('json');
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.BOOKING_MANAGE), select: {id: true}});
    if (!found) return noEvent(c);
    const who = await db.eventSignup.findUnique({where: {code}, select: {id: true, eventId: true, status: true, cancelReason: true}});
    // Another event's ticket isn't named: whoever stands at this door may not have that one.
    if (!who || who.eventId !== found.id) return c.json(problem('unknown_code', `${codeText(code)} is not a ticket for this event.`), 404);
    if (who.status !== 'CONFIRMED') return c.json(problem('not_valid', who.status === 'HELD' ? 'This ticket isn’t paid yet.' : who.cancelReason === 'refunded' ? 'This ticket was refunded, so it isn’t valid any more.' : 'This ticket was cancelled.'), 409);
    // One statement: of two doors at once, one lets them in and the other hears they are in.
    const inNow = await db.$executeRaw`
      UPDATE "event_signups" SET "arrived" = "quantity", "arrived_at" = now(), "updated_at" = now() WHERE "id" = ${who.id} AND "status" = 'CONFIRMED' AND "arrived" = 0`;
    if (inNow) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'event_checked_in', target: ['event', found.id], meta: {signUp: who.id}});
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({person: (await personById(db, found.id, who.id, await can(c, PERMISSIONS.BOOKING_EMAILS)))!, again: !inNow});
  })

  .put('/:id/people/:person/arrived', arrivedBody, ...door, async c => {
    const db = c.var.db;
    const {arrived} = c.req.valid('json');
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.BOOKING_MANAGE), select: {id: true}});
    if (!found) return noEvent(c);
    const id = idOf(c.req.param('person'));
    const done = await db.eventSignup.updateMany({where: {id, eventId: found.id, status: 'CONFIRMED', quantity: {gte: arrived}}, data: {arrived, arrivedAt: arrived ? new Date() : null}});
    if (!done.count) return c.json(problem('not_found', NO_PERSON), 404);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'event_arrival_changed', target: ['event', found.id], meta: {signUp: id, arrived}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({person: (await personById(db, found.id, id, await can(c, PERMISSIONS.BOOKING_EMAILS)))!});
  })

  .post('/:id/people/:person/cancel', ...door, async c => {
    const db = c.var.db;
    const found = await db.event.findFirst({where: await reach(c, PERMISSIONS.BOOKING_MANAGE), select: {id: true}});
    if (!found) return noEvent(c);
    const id = idOf(c.req.param('person'));
    const done = await db.$transaction(async tx => {
      const locked = (await tx.eventSignup.findFirst({where: {id, eventId: found.id}, select: {id: true}})) && (await lockSignUp(tx, id));
      if (!locked) return null;
      if (locked.signUp.status === 'CANCELLED') return {changed: false, owed: 0};
      if (locked.event.ends_at <= new Date()) return 'over' as const;
      return {changed: true, ...(await dropSignUp(tx, locked.signUp, 'staff'))};
    });
    if (!done) return c.json(problem('not_found', NO_PERSON), 404);
    if (done === 'over') return c.json(problem('over', 'This event is over, so its tickets stay as they are.'), 409);
    if (done.changed) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'event_ticket_cancelled', target: ['event', found.id], meta: {signUp: id, refund: done.owed > 0}});
      background(c, kickTicketEmails(id));
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({person: (await personById(db, found.id, id, await can(c, PERMISSIONS.BOOKING_EMAILS)))!});
  })

  // They lost the link. It goes to the address on the ticket only; staff never see the link itself.
  .post('/:id/people/:person/send', ...door, async c => {
    const db = c.var.db;
    const person = await db.eventSignup.findFirst({
      where: {id: idOf(c.req.param('person')), event: await reach(c, PERMISSIONS.BOOKING_MANAGE)},
      select: {id: true, eventId: true, status: true, email: true, event: {select: {endsAt: true}}},
    });
    if (!person) return c.json(problem('not_found', NO_PERSON), 404);
    if (person.status !== 'CONFIRMED' || person.event.endsAt <= new Date()) return c.json(problem('not_allowed', 'Only a valid ticket of an event still to come can be sent.'), 409);
    if (!person.email) return c.json(problem('no_email', 'There is no email address on this ticket.'), 409);
    // What one staff account may send, and what one ticket's address may get.
    if (await overLimit(c, db, {kind: 'message', account: c.var.viewer.id!}, {kind: 'findEmail', key: `event-ticket:${person.id}`})) return tooMany(c);
    if (!(await sendTicketAgain(db, person.id))) return c.json(problem('email_not_sent', 'The email could not be sent right now. Try again in a few minutes.'), 503);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'event_ticket_sent', target: ['event', person.eventId], meta: {signUp: person.id}});
    return c.json({ok: true});
  });

/* ------------------------------- the room ------------------------------- */

/** A meetings call whose platform can't be reached at all, as an ordinary answer. */
async function ask<T>(call: () => Promise<MeetingResult<T>>): Promise<MeetingResult<T>> {
  try {
    return await call();
  } catch {
    return {ok: false, status: 503, code: 'E_PLATFORM_UNREACHABLE', message: ''};
  }
}
/** Why there is no room, for the staff member who asked. */
function refusal(c: Context, code: string) {
  if (code === 'E_MEETING_MINUTES_OUT') return c.json(problem('minutes_out', 'This month’s meeting minutes are used up. Add minutes on the dashboard’s Plugins → Meetings page.'), 409);
  if (code === 'E_MEETING_NEEDS_PACKAGE') return c.json(problem('needs_package', 'Add a meetings package on the dashboard’s Plugins → Meetings page.'), 409);
  if (code === 'E_MEETING_OVER') return c.json(problem('meeting_over', 'This room has ended.'), 410);
  return c.json(problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), 503);
}
