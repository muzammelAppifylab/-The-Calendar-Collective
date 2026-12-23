import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {audit, normalizeEmail} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {type BlockedClient, BOOKING_LIMITS as L} from '../../lib/booking';
import {normalizeDomain} from '../../lib/booking-page';
import {maskEmail} from '../booking-queries';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';

/**
 * People who may not book online (docs/API.md "Blocked people"). `site:booking:manage` for everything; an address is shown
 * whole only to holders of `site:booking:emails`. Their bookings and requests of today stay as they are: this is about new ones.
 *
 *   GET    /site-api/blocked-clients        {items}, newest first
 *   POST   /site-api/blocked-clients        {value, note?} (an address, or a domain) or {bookingId, note?} (that booking's client)
 *   DELETE /site-api/blocked-clients/:id    they may book again
 */

const invalid = (fields: Record<string, string>) => ({...problem('invalid_input', 'Check the fields below.'), fields});
const idOf = (raw: unknown) => {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};

const blockBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const note = typeof v.note === 'string' ? v.note.trim().replace(/\s+/g, ' ') : '';
  if (note.length > L.blockedNote) return c.json(invalid({note: `Use at most ${L.blockedNote} characters.`}), 422);
  if (v.bookingId !== undefined) {
    const bookingId = typeof v.bookingId === 'number' ? idOf(v.bookingId) : null;
    return bookingId ? {bookingId, value: null, note} : c.json(invalid({bookingId: 'Choose a booking.'}), 422);
  }
  const raw = typeof v.value === 'string' ? v.value.trim().replace(/^@/, '') : '';
  const found = raw.includes('@') ? normalizeEmail(raw) : normalizeDomain(raw);
  return found ? {bookingId: null, value: found, note} : c.json(invalid({value: 'Enter an email address, or a domain like example.com.'}), 422);
});

export const blockedClientRoutes = new Hono()
  .get('/', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb, async c => {
    const [rows, full] = await Promise.all([
      c.var.db.blockedClient.findMany({select: {id: true, value: true, note: true, createdAt: true}, orderBy: {id: 'desc'}, take: L.blockedClients}),
      can(c, PERMISSIONS.BOOKING_EMAILS),
    ]);
    c.header('Cache-Control', 'private, no-store');
    const items: BlockedClient[] = rows.map(r => ({id: r.id, value: full || !r.value.includes('@') ? r.value : maskEmail(r.value), note: r.note, createdAt: r.createdAt.toISOString()}));
    return c.json({items});
  })

  .post('/', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE), blockBody, withDb, async c => {
    const db = c.var.db;
    const input = c.req.valid('json');
    let value = input.value;
    if (input.bookingId) {
      const booking = await db.booking.findUnique({where: {id: input.bookingId}, select: {email: true, userId: true}});
      if (!booking) return c.json(problem('not_found', 'No such booking.'), 404);
      const account = !booking.email && booking.userId ? await db.user.findUnique({where: {id: booking.userId}, select: {email: true}}) : null;
      value = (booking.email ?? account?.email ?? '').toLowerCase() || null;
      if (!value) return c.json(problem('no_email', 'There is no email address on this booking, so there is nobody to block.'), 409);
    }
    if ((await db.blockedClient.count()) >= L.blockedClients) return c.json(problem('too_many', `At most ${L.blockedClients} people can be blocked. Remove some first.`), 409);
    const {count} = await db.blockedClient.createMany({data: [{value: value!, note: input.note, createdBy: c.var.viewer.id!}], skipDuplicates: true});
    // That somebody was blocked, never who.
    if (count) await audit(db, {actorUserId: c.var.viewer.id, action: 'client_blocked', target: input.bookingId ? ['booking', input.bookingId] : undefined});
    return c.json({ok: true, added: count > 0}, 201);
  })

  .delete('/:id', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const {count} = id ? await c.var.db.blockedClient.deleteMany({where: {id}}) : {count: 0};
    if (!count) return c.json(problem('not_found', 'They aren’t blocked any more.'), 404);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'client_unblocked'});
    return c.json({ok: true});
  });
