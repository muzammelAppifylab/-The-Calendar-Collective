import {Hono, type Context} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {BOOKING_LIMITS as L, BULK_ACTIONS, type BulkAction, type BulkAnswer, type SlotsAnswer} from '../../lib/booking';
import {audit, normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {type ActionRow, cancelBookings, cancelRefusal, declineBookings, declineRefusal, markNoShow, noShowRefusal} from '../booking-actions';
import {guestLinks, guestPlaces, saveGuests} from '../booking-guests';
import {sendMoveAsk} from '../booking-notices';
import {maskEmail, staffScopeSql} from '../booking-queries';
import {can} from '../can';
import {answerIn, answerWith} from '../client-language';
import {chainMoveSlots, chainOf} from '../chain-moves';
import {withOwnHosts} from '../choose-hosts';
import {refuseDemo} from '../demo-guard';
import {kickEffects} from '../effects';
import {PERMISSIONS} from '../permissions';
import {addDays, groupByDate, zonedToUtc} from '../slots';
import {narrowMove} from '../match';
import {slotsQuery} from '../slots-query';
import {loadBookableAppointment, loadIntervals, slotsOf} from './appointments';
import {loadBookingSettings} from './booking-settings';
import {
  approveRequest,
  cancelBody,
  changed,
  changesOf,
  idOf,
  invalid,
  minutesOf,
  noMove,
  overLimit,
  parseGuests,
  skippedFor,
  staffWhere,
  tokenParam,
  tooMany,
  viewSelect,
  type ViewRow,
} from './bookings';

/**
 * More of `/site-api/bookings`, beside the everyday routes (`bookings.ts`):
 *
 *   GET  /by-token/:token/slots, /mine/:id/slots     free times to move one's own booking to
 *   PUT  /by-token/:token/guests, /mine/:id/guests   {guests} the client changes who they bring
 *   GET  /mine/:id/guests/links                      each guest's own links again
 *   POST /admin/:id/ask-move                         {message?} ask the client to choose a new time
 *   POST /admin/:id/guests                           {add, remove} staff change the guests (by their place)
 *   POST /admin/:id/guests/:position/no-show         {missed}
 *   POST /admin/:id/host-no-show                     {missed} staff who manage every booking
 *   POST /admin/bulk                                 {ids, action, reason?} one action on many bookings
 */

const NO_BOOKING = 'No such booking.';

/** `{guests}`: the whole list as it should be now. */
const guestsBody = validator('json', (value, c) => {
  const list = parseGuests((value as {guests?: unknown} | null)?.guests ?? null, answerIn(c));
  return 'guests' in list ? list : c.json(invalid(list.fields), 422);
});

/** `{add, remove}`: staff who see masked addresses name a guest by their place. */
const guestEditBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const list = parseGuests(v.add ?? []);
  if ('fields' in list) return c.json(invalid(list.fields), 422);
  const remove = v.remove ?? [];
  if (!Array.isArray(remove) || remove.length > L.guests || !remove.every((p): p is number => Number.isInteger(p) && p >= 0 && p < L.guests)) {
    return c.json(invalid({remove: 'Choose guests from the list.'}), 422);
  }
  return {add: list.guests, remove: [...new Set(remove)]};
});

const missedBody = validator('json', (value, c) => {
  const missed = (value as {missed?: unknown} | null)?.missed;
  return typeof missed === 'boolean' ? {missed} : c.json(invalid({missed: 'Say whether they came.'}), 422);
});

const askBody = validator('json', (value, c) => {
  const raw = (value as {message?: unknown} | null)?.message;
  const message = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : '';
  if (message.length > L.clientMessage) return c.json(invalid({message: `Keep the message to ${L.clientMessage.toLocaleString('en')} characters.`}), 422);
  return {message: message || null};
});

const bulkBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const ids = Array.isArray(v.ids) ? [...new Set(v.ids)] : [];
  const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
  if (!ids.length || ids.length > L.bulk || !ids.every((id): id is number => typeof id === 'number' && idOf(id) !== undefined)) {
    return c.json(invalid({ids: `Choose 1 to ${L.bulk} bookings.`}), 422);
  }
  if (!BULK_ACTIONS.some(a => a === v.action)) return c.json(invalid({action: 'Choose what to do.'}), 422);
  if (reason.length > L.cancelNote) return c.json(invalid({reason: `Use at most ${L.cancelNote} characters.`}), 422);
  return {ids: ids.sort((a, b) => a - b), action: v.action as BulkAction, reason: reason || null};
});

/** The free times this client's own booking may move to: its own time isn't in its way (nor offered: it has it), and it needs no public page. */
async function ownSlots(c: Context, db: PrismaClient, row: ViewRow, q: {from: string; to: string; tz: string}) {
  c.header('Cache-Control', 'private, no-store');
  const t = await answerWith(c, () => loadBookingSettings(db));
  if (!changesOf(row, row.appointment).canMove) return noMove(c, row, t);
  const live = await loadBookableAppointment(db, row.appointment.slug);
  const own = live && (await withOwnHosts(db, live, row.id));
  if (!own || own.id !== row.appointmentId) return c.json(problem('not_bookable', t('err.notBookable')), 409);
  const a = await narrowMove(db, own, row.id, row.hostId);
  const now = new Date();
  const range = {start: zonedToUtc(q.from, 0, q.tz), end: zonedToUtc(addDays(q.to, 1), 0, q.tz)};
  const chain = await chainOf(db, row.id, async (service, part) => ({a: (await withOwnHosts(db, service, part.id)) ?? service, covering: false}));
  if (chain === 'gone') return c.json(problem('not_bookable', t('err.chainGone')), 409);
  // A time kept because they were booked already (`holdSkipped`) is theirs to move to.
  const email = row.email ?? (row.userId ? (await db.user.findUnique({where: {id: row.userId}, select: {email: true}}))?.email : null);
  const holds = email ? {but: await skippedFor(email)} : true;
  const free = async () => (chain ? chainMoveSlots(db, chain, range, now, holds) : slotsOf(a, await loadIntervals(db, a, range, row.id, holds), range, now, minutesOf(row)));
  const slots = range.end.getTime() <= now.getTime() ? [] : (await free()).filter(slot => slot.start.getTime() !== row.startsAt.getTime());
  const answer: SlotsAnswer = {tag: a.tag ?? null, timezone: q.tz, from: q.from, to: q.to, days: groupByDate(slots, q.tz)};
  return c.json(answer);
}

/** The booking's own client changes the list, until the cutoff (as moving it); new addresses count as when booking. */
async function editMine(c: Context, db: PrismaClient, where: Prisma.BookingWhereUniqueInput, wanted: string[], missing: string, account?: number) {
  c.header('Cache-Control', 'private, no-store');
  const t = await answerWith(c, () => loadBookingSettings(db));
  const row = await db.booking.findUnique({where, select: {...viewSelect, guests: {select: {position: true, email: true}, orderBy: {position: 'asc'}, take: L.guests}}});
  if (!row) return c.json(problem('not_found', missing), 404);
  if (!changesOf(row, row.appointment).canEditGuests) {
    return c.json(problem('not_allowed', row.appointment.allowGuests && row.appointment.capacity === 1 ? t('err.guestsLate') : t('err.noGuests')), 409);
  }
  const booker = normalizeEmail(row.email ?? (row.userId ? ((await db.user.findUnique({where: {id: row.userId}, select: {email: true}}))?.email ?? '') : ''));
  if (booker && wanted.includes(booker)) return c.json(invalid({guests: t('err.yourself')}), 422);
  const had = new Set(row.guests.map(g => g.email));
  const added = wanted.filter(email => !had.has(email));
  if (
    await overLimit(
      c,
      db,
      account === undefined ? {kind: 'manage'} : {kind: 'manage', account},
      ...(added.length ? [{kind: 'guests' as const, weight: added.length}] : []),
      ...added.map(key => ({kind: 'guestInvite' as const, key}))
    )
  ) {
    return tooMany(c);
  }
  const remove = row.guests.filter(g => !wanted.includes(g.email)).map(g => g.position);
  if (added.length || remove.length) {
    const places = guestPlaces(row.guests.map(g => g.position), remove, added.length);
    if (!places) return c.json(invalid({guests: t('form.guestsMax', {max: L.guests})}), 422);
    const until = Prisma.sql`b."starts_at" > now() + make_interval(mins => COALESCE(ap."cancel_cutoff_min", ${L.changeCutoffMin}))`;
    if (!(await saveGuests(db, row, remove, added.map((email, i) => ({position: places[i]!, email})), until))) return changed(c);
    background(c, kickEffects(c.req.url));
  }
  return c.json({guests: await guestLinks(db, row.id)});
}

/** What a refused answer says, for the list of the ones left alone. */
async function wordsOf(res: Response): Promise<string> {
  const said = (await res.json().catch(() => null)) as {message?: unknown} | null;
  return typeof said?.message === 'string' ? said.message : 'That did not work.';
}

const BULK_SQL: Record<Exclude<BulkAction, 'approve'>, {run: (db: PrismaClient, ids: number[], reason: string | null, scope: Prisma.Sql) => Promise<ActionRow[]>; why: (row: ActionRow) => string}> = {
  cancel: {run: cancelBookings, why: row => (row.status === 'CANCELLED' ? 'It is cancelled already.' : cancelRefusal(row.status))},
  decline: {run: declineBookings, why: () => declineRefusal},
  no_show: {run: (db, ids, _reason, scope) => markNoShow(db, ids, scope), why: row => (row.status === 'NO_SHOW' ? 'It is marked already.' : noShowRefusal)},
};

export const bookingToolRoutes = new Hono()
  .get('/by-token/:token/slots', tokenParam, slotsQuery, withDb, async c => {
    const row = await c.var.db.booking.findUnique({where: {manageTokenHash: await sha256Hex(c.req.valid('param').token)}, select: viewSelect});
    if (!row) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    return ownSlots(c, c.var.db, row, c.req.valid('query'));
  })
  .get('/mine/:id/slots', slotsQuery, withViewer, requireAuth, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const row = id ? await c.var.db.booking.findFirst({where: {id, userId: c.var.viewer.id!}, select: viewSelect}) : null;
    if (!row) return c.json(problem('not_found', NO_BOOKING), 404);
    return ownSlots(c, c.var.db, row, c.req.valid('query'));
  })

  .put('/by-token/:token/guests', tokenParam, guestsBody, withDb, async c =>
    editMine(c, c.var.db, {manageTokenHash: await sha256Hex(c.req.valid('param').token)}, c.req.valid('json').guests, answerIn(c)('err.linkDead'))
  )
  .put('/mine/:id/guests', withViewer, requireAuth, refuseDemo, guestsBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', NO_BOOKING), 404);
    const me = c.var.viewer.id!;
    return editMine(c, c.var.db, {id, userId: me}, c.req.valid('json').guests, NO_BOOKING, me);
  })
  // The same links as after a change, whenever the client needs them again.
  .get('/mine/:id/guests/links', withViewer, requireAuth, refuseDemo, withDb, async c => {
    const id = idOf(c.req.param('id'));
    c.header('Cache-Control', 'private, no-store');
    const row = id ? await c.var.db.booking.findFirst({where: {id, userId: c.var.viewer.id!}, select: {id: true, status: true, endsAt: true, erasedAt: true}}) : null;
    if (!row) return c.json(problem('not_found', NO_BOOKING), 404);
    if (row.status !== 'CONFIRMED' || row.erasedAt || row.endsAt.getTime() <= Date.now()) return c.json({guests: []});
    return c.json({guests: await guestLinks(c.var.db, row.id)});
  })

  // The booking stays as it is until the client chooses: their link lets them, even past the cutoff.
  .post('/admin/:id/ask-move', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), askBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', NO_BOOKING), 404);
    const db = c.var.db;
    const {message} = c.req.valid('json');
    const [over, where] = await Promise.all([overLimit(c, db, {kind: 'message', account: c.var.viewer.id!}), staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id)]);
    if (over) return tooMany(c);
    const row = await db.booking.findFirst({where, select: {id: true, status: true, startsAt: true, endsAt: true, moveAskedAt: true, appointmentId: true, appointment: {select: {slug: true}}}});
    if (!row) return c.json(problem('not_found', NO_BOOKING), 404);
    if (row.status !== 'CONFIRMED' || row.endsAt.getTime() <= Date.now()) return c.json(problem('not_allowed', 'Only a confirmed booking that isn’t over can be moved.'), 409);
    const a = await loadBookableAppointment(db, row.appointment.slug);
    if (!a || a.id !== row.appointmentId) return c.json(problem('not_bookable', 'This service isn’t taking bookings, so the client has no times to choose from. Move the booking yourself instead.'), 409);
    // Before the email: its link must work when it is opened. Not sent: as it was.
    const at = new Date();
    const {count} = await db.booking.updateMany({where: {id, status: 'CONFIRMED', startsAt: row.startsAt, endsAt: {gt: at}}, data: {moveAskedAt: at}});
    if (!count) return changed(c);
    const outcome = await sendMoveAsk(db, id, c.var.viewer.name, message);
    if (outcome !== 'sent') {
      await db.booking.updateMany({where: {id, moveAskedAt: at}, data: {moveAskedAt: row.moveAskedAt}});
      return outcome === 'no_email'
        ? c.json(problem('no_email', 'There is no email address on this booking.'), 409)
        : c.json(problem('email_not_sent', 'The email could not be sent right now. Try again in a few minutes.'), 503);
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_move_asked', target: ['booking', id]});
    return c.json({ok: true});
  })

  .post('/admin/:id/guests', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), guestEditBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', NO_BOOKING), 404);
    const db = c.var.db;
    const {add, remove} = c.req.valid('json');
    const [where, fullEmails, over] = await Promise.all([
      staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id),
      can(c, PERMISSIONS.BOOKING_EMAILS),
      overLimit(c, db, {kind: 'staffBook', account: c.var.viewer.id!}, ...add.map(key => ({kind: 'guestInvite' as const, key}))),
    ]);
    if (over) return tooMany(c);
    const row = await db.booking.findFirst({
      where,
      select: {
        id: true, version: true, status: true, startsAt: true, endsAt: true, email: true, userId: true, erasedAt: true,
        guests: {select: {position: true, email: true}, orderBy: {position: 'asc'}, take: L.guests},
        appointment: {select: {allowGuests: true, capacity: true}},
      },
    });
    if (!row) return c.json(problem('not_found', NO_BOOKING), 404);
    if (row.status !== 'CONFIRMED' || row.endsAt.getTime() <= Date.now() || row.erasedAt) return c.json(problem('not_allowed', 'Guests can be changed on a confirmed booking that isn’t over.'), 409);
    if (!row.appointment.allowGuests || row.appointment.capacity > 1) return c.json(problem('not_allowed', 'This service doesn’t take guests.'), 409);
    const taken = row.guests.map(g => g.position);
    if (remove.some(p => !taken.includes(p))) return changed(c);
    const booker = normalizeEmail(row.email ?? (row.userId ? ((await db.user.findUnique({where: {id: row.userId}, select: {email: true}}))?.email ?? '') : ''));
    if (booker && add.includes(booker)) return c.json(invalid({add: 'That is the client’s own address. Add other people as guests.'}), 422);
    const stay = new Set(row.guests.filter(g => !remove.includes(g.position)).map(g => g.email));
    const added = add.filter(email => !stay.has(email));
    if (added.length || remove.length) {
      const places = stay.size + added.length > L.guests ? null : guestPlaces(taken, remove, added.length);
      if (!places) return c.json(invalid({add: `A booking has at most ${L.guests} guests.`}), 422);
      if (!(await saveGuests(db, row, remove, added.map((email, i) => ({position: places[i]!, email})), Prisma.sql`b."ends_at" > now()`))) return changed(c);
      // How many, never who.
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_guests_changed', target: ['booking', id], meta: {added: added.length, removed: remove.length}});
      background(c, kickEffects(c.req.url));
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json({guests: await guestLinks(db, id, fullEmails ? undefined : maskEmail)});
  })

  // The same links as after a change, whenever staff need them again.
  .get('/admin/:id/guests/links', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    c.header('Cache-Control', 'private, no-store');
    const [where, fullEmails] = await Promise.all([id ? staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id) : null, can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const row = where && (await c.var.db.booking.findFirst({where, select: {id: true, status: true, endsAt: true, erasedAt: true}}));
    if (!row) return c.json(problem('not_found', NO_BOOKING), 404);
    if (row.status !== 'CONFIRMED' || row.erasedAt || row.endsAt.getTime() <= Date.now()) return c.json({guests: []});
    return c.json({guests: await guestLinks(c.var.db, row.id, fullEmails ? undefined : maskEmail)});
  })

  // Nobody is emailed: it is for the record (the drawer and the bookings file).
  .post('/admin/:id/guests/:position/no-show', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), missedBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const place = c.req.param('position');
    if (!id || !/^\d$/.test(place)) return c.json(problem('not_found', NO_BOOKING), 404);
    const db = c.var.db;
    const {missed} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const [row] = await db.$queryRaw<{open: boolean; is_missed: boolean; changed: boolean}[]>`
      WITH t AS (
        SELECT b."id", (b."status" IN ('CONFIRMED', 'NO_SHOW') AND b."starts_at" <= now()) AS open, g."no_show_at" IS NOT NULL AS is_missed
        FROM "bookings" b JOIN "booking_guests" g ON g."booking_id" = b."id" AND g."position" = ${Number(place)}
        WHERE b."id" = ${id} AND ${scope}
      ),
      u AS (
        UPDATE "booking_guests" g SET "no_show_at" = CASE WHEN ${missed} THEN now() END FROM t
        WHERE t.open AND t.is_missed <> ${missed} AND g."booking_id" = t."id" AND g."position" = ${Number(place)}
        RETURNING 1
      )
      SELECT t.open, t.is_missed, EXISTS (SELECT 1 FROM u) AS changed FROM t`;
    if (!row) return c.json(problem('not_found', 'No such guest on this booking.'), 404);
    if (!row.open) return c.json(problem('not_allowed', 'You can mark this once the visit has started.'), 409);
    if (row.changed) await audit(db, {actorUserId: c.var.viewer.id, action: missed ? 'booking_guest_no_show' : 'booking_guest_came', target: ['booking', id]});
    return c.json({ok: true, missed});
  })

  .post('/admin/:id/host-no-show', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE), missedBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', NO_BOOKING), 404);
    const db = c.var.db;
    const {missed} = c.req.valid('json');
    const [row] = await db.$queryRaw<{open: boolean; changed: boolean}[]>`
      WITH u AS (
        UPDATE "bookings" SET "host_no_show_at" = CASE WHEN ${missed} THEN now() END, "updated_at" = now()
        WHERE "id" = ${id} AND "status" IN ('CONFIRMED', 'NO_SHOW') AND "starts_at" <= now() AND ("host_no_show_at" IS NOT NULL) <> ${missed}
        RETURNING 1
      )
      SELECT ("status" IN ('CONFIRMED', 'NO_SHOW') AND "starts_at" <= now()) AS open, EXISTS (SELECT 1 FROM u) AS changed FROM "bookings" WHERE "id" = ${id}`;
    if (!row) return c.json(problem('not_found', NO_BOOKING), 404);
    if (!row.open) return c.json(problem('not_allowed', 'You can mark this once the visit has started.'), 409);
    if (row.changed) await audit(db, {actorUserId: c.var.viewer.id, action: missed ? 'booking_host_no_show' : 'booking_host_came', target: ['booking', id]});
    return c.json({ok: true, missed});
  })

  // Each booking obeys the rule of its single action (`booking-actions.ts`); the ones that can't are named with the reason.
  .post('/admin/bulk', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), bulkBody, withDb, async c => {
    const db = c.var.db;
    const {ids, action, reason} = c.req.valid('json');
    const done: number[] = [];
    const skipped: BulkAnswer['skipped'] = [];
    if (action === 'approve') {
      // One after another: two requests for one time are answered in order, and the second is left alone.
      for (const id of ids) {
        const answer = await approveRequest(c, db, id, null);
        if ('refused' in answer) {
          const said = answer.refused.status === 422 ? 'The client offered several times. Open the request to choose one.' : await wordsOf(answer.refused);
          skipped.push({id, reason: said});
        } else if (answer.changed) done.push(id);
        else skipped.push({id, reason: 'It is confirmed already.'});
      }
      // A busy moment for one of them isn't this answer's.
      c.header('Retry-After', undefined);
    } else {
      const {run, why} = BULK_SQL[action];
      const rows = new Map((await run(db, ids, reason, await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE))).map(r => [Number(r.id), r]));
      for (const id of ids) {
        const row = rows.get(id);
        if (row?.changed) done.push(id);
        else skipped.push({id, reason: row ? why(row) : NO_BOOKING});
      }
    }
    if (done.length) {
      await audit(db, {actorUserId: c.var.viewer.id, action: `bookings_${action}`, target: ['booking', done[0]!], meta: {bookings: done.length, ids: done.map(String)}});
      background(c, kickEffects(c.req.url));
    }
    return c.json({done: done.length, skipped} satisfies BulkAnswer);
  });
