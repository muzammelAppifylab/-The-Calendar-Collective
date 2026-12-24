import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS} from '../../lib/booking';
import {CONNECT_LIMITS as L} from '../../lib/instant';
import {audit, normalizeEmail} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {isBlocked} from '../blocked';
import {anybodyThere, askNow, connectMessage, connectMine, connectPage, connectPath, lockRequest, setPresence} from '../connect';
import {refuseDemo} from '../demo-guard';
import {kickEffects, runBookingEffects} from '../effects';
import {emailRefusal} from '../../lib/booking-page';
import {PERMISSIONS} from '../permissions';
import {refHolds, refId} from '../signed-ref';
import {isTimeZone} from '../slots';
import {forStaff, onlyHost, outsideHours} from '../staff-bookings';
import {connectAllowed, loadBookableAppointment} from './appointments';
import {loadBookingSettings} from './booking-settings';
import {checkCalendars, idOf, insertIfFree, invalid, overLimit, Refused, tooMany} from './bookings';

/**
 * "Connect now" (src/server/connect.ts, docs/API.md).
 *
 *   GET  /site-api/connect/available?appointment=   is somebody there for this service now
 *   POST /site-api/connect/requests                 {appointment, name, email, timezone} → {path}: its waiting page
 *   GET  /site-api/connect/by-link/:ref             waiting, taken (with the way in) or nobody; asking keeps it alive
 *   POST /site-api/connect/by-link/:ref/leave       stops waiting
 *
 * Hosts (`site:booking:manage`, or `_own`), each only for the services they host:
 *   GET  /site-api/connect/mine                     am I available, and who asks; asking keeps me available
 *   POST /site-api/connect/mine                     {on}
 *   POST /site-api/connect/requests/:id/accept      the first one gets it: a booking that starts now → {bookingId}
 */
const NOBODY = 'Nobody is free right now. Choose a time instead.';
const NOT_FOUND = 'This page does not work any more. Ask again from the booking page.';

const askBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const name = typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > L.name) fields.name = 'Enter your name.';
  const email = normalizeEmail(v.email);
  if (!email) fields.email = 'Enter an email address like name@example.com.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {appointment: typeof v.appointment === 'string' ? v.appointment : '', name, email: email!, timezone: isTimeZone(v.timezone) ? (v.timezone as string) : 'UTC'};
});
const onBody = validator('json', (value, c) => {
  const on = (value as {on?: unknown} | null)?.on;
  return typeof on === 'boolean' ? {on} : c.json(invalid({on: 'Say whether you are available.'}), 422);
});
const requestId = async (ref: string): Promise<number | null> => {
  const id = refId(ref);
  return id && (await refHolds(ref, connectMessage(id))) ? id : null;
};

export const connectRoutes = new Hono()
  .get('/available', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const [a, settings] = await Promise.all([loadBookableAppointment(db, c.req.query('appointment') ?? ''), loadBookingSettings(db)]);
    return c.json({available: a !== null && connectAllowed(a, settings) && (await anybodyThere(db, a.id))});
  })

  .post('/requests', askBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const input = c.req.valid('json');
    const [over, a, settings] = await Promise.all([overLimit(c, db, {kind: 'book'}), loadBookableAppointment(db, input.appointment), loadBookingSettings(db)]);
    if (over) return tooMany(c);
    if (!a || !connectAllowed(a, settings)) return c.json(problem('not_found', 'This appointment is not taking calls right now.'), 404);
    const refused = emailRefusal(a.emailRule, a.emailDomains, input.email);
    if (refused) return c.json(invalid({email: refused}), 422);
    if (await isBlocked(db, input.email)) return c.json(problem('not_allowed', 'You can’t book this online. Please contact us instead.'), 403);
    if (!(await anybodyThere(db, a.id))) return c.json(problem('nobody_free', NOBODY), 409);
    const asked = await askNow(db, {appointmentId: a.id, name: input.name, email: input.email, timezone: input.timezone});
    const path = asked && (await connectPath(asked));
    return path ? c.json({path}, 201) : c.json(problem('try_again', 'You asked twice at once. Press the button again.'), 409);
  })

  .get('/by-link/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const id = await requestId(c.req.param('ref'));
    const page = id && (await connectPage(c.var.db, id));
    return page ? c.json(page) : c.json(problem('not_found', NOT_FOUND), 404);
  })

  .post('/by-link/:ref/leave', withDb, async c => {
    const id = await requestId(c.req.param('ref'));
    if (!id) return c.json(problem('not_found', NOT_FOUND), 404);
    await c.var.db.connectRequest.updateMany({where: {id, status: 'waiting'}, data: {status: 'left'}});
    return c.json({ok: true});
  })

  .get('/mine', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await connectMine(c.var.db, c.var.viewer.id!));
  })

  .post('/mine', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), onBody, withDb, async c => {
    const db = c.var.db;
    await setPresence(db, c.var.viewer.id!, c.req.valid('json').on);
    return c.json(await connectMine(db, c.var.viewer.id!));
  })

  .post('/requests/:id/accept', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const gone = () => c.json(problem('gone', 'Somebody else answered, or the client stopped waiting.'), 409);
    const asked = id ? await db.connectRequest.findUnique({where: {id}, select: {appointment: {select: {slug: true}}}}) : null;
    const live = asked && (await loadBookableAppointment(db, asked.appointment.slug));
    // Changed by the owner while they waited: no room any more.
    const room = live?.locations.find(l => l.kind === 'PLATFORM_MEETING');
    if (!live || !room) return gone();
    // The next whole minute: a meeting can't be made for a time that has passed.
    const start = new Date(Math.ceil((Date.now() + 1000) / 60_000) * 60_000);
    const end = new Date(start.getTime() + live.durationMin * 60_000);
    const mine = forStaff(live);
    const a = outsideHours(live.assignment === 'ROUND_ROBIN' ? (onlyHost(mine, me) ?? mine) : mine, start);
    await checkCalendars(db, a, start, end);
    let bookingId: number | null;
    try {
      bookingId = await db.$transaction(async tx => {
        const r = await lockRequest(tx, id!, me);
        if (!r) return null;
        const [firstName, ...lastName] = r.name.split(' ');
        const made = await insertIfFree(tx, a, {
          start,
          end,
          userId: null,
          email: r.email,
          firstName: firstName!.slice(0, BOOKING_LIMITS.firstName),
          lastName: lastName.join(' ').slice(0, BOOKING_LIMITS.lastName),
          status: 'CONFIRMED',
          timezone: r.timezone,
          answers: [],
          priceKey: null,
          holdExpiresAt: null,
          linkHash: null,
          location: room,
          guests: [],
          utm: null,
          staff: {createdById: me, note: null},
        });
        await tx.connectRequest.update({where: {id: id!}, data: {status: 'taken', bookingId: made}, select: {id: true}});
        // Busy now: not available until they say so again.
        await setPresence(tx, me, false);
        return made;
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (error.reason === 'already' || error.reason === 'many') return c.json(problem('already_booked', 'This client already has a booking for this service. Open it in Bookings.'), 409);
      return c.json(problem('slot_unavailable', error.reason === 'limit' ? 'Your meeting limit is reached, so this can’t be booked.' : `You have something else in the next ${live.durationMin} minutes.`), 409);
    }
    if (bookingId === null) return gone();
    await audit(db, {actorUserId: me, action: 'connect_answered', target: ['booking', bookingId]});
    // Both are waiting: its room and emails at once, not with the next run (which finds them done).
    await runBookingEffects(db, c.req.url, bookingId).catch((error: Error) => console.warn(`[connect] booking ${bookingId}: ${error.message}`));
    background(c, kickEffects(c.req.url));
    return c.json({bookingId}, 201);
  });
