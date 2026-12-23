import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {PAID_HOW, type PaidHow} from '../../lib/prices';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {staffScopeSql} from '../booking-queries';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {idOf, invalid} from './bookings';

/**
 * A payment taken at the location, as staff write it down (`appointments.pay_where`):
 *
 *   POST /site-api/bookings/admin/:id/paid   {how: 'cash' | 'card' | 'other'}; {how: null} = it wasn't after all
 *
 * No money moves here. Marked paid, the booking owes a refund when it is cancelled, like one paid online.
 */
const paidBody = validator('json', (value, c) => {
  const how = (value as {how?: unknown} | null)?.how;
  return how === null || (PAID_HOW as readonly unknown[]).includes(how) ? {how: how as PaidHow | null} : c.json(invalid({how: 'Say how it was paid.'}), 422);
});

export const bookingMoneyRoutes = new Hono().post(
  '/admin/:id/paid',
  withViewer,
  requireAuth,
  refuseDemo,
  requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}),
  paidBody,
  withDb,
  async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return c.json(problem('not_found', 'No such booking.'), 404);
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const {how} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    // ONE statement on the row as it is now: of "mark paid" and "cancel" at once, the second sees what the first did.
    const changed = await db.$executeRaw`
      UPDATE "bookings" b SET "due_paid_at" = CASE WHEN ${how}::text IS NULL THEN NULL ELSE now() END, "due_paid_how" = ${how},
        "due_paid_by_id" = CASE WHEN ${how}::text IS NULL THEN NULL ELSE ${me}::int END, "updated_at" = now()
      WHERE b."id" = ${id} AND b."due_minor" IS NOT NULL AND b."status" IN ('CONFIRMED', 'NO_SHOW') AND (b."due_paid_at" IS NULL) = (${how}::text IS NOT NULL) AND ${scope}`;
    // Why not: read after it, so a press that waited for another one sees what that one did.
    const [row] = changed
      ? [{due: true, how}]
      : await db.$queryRaw<{due: boolean; how: PaidHow | null}[]>`
          SELECT b."due_minor" IS NOT NULL AS due, b."due_paid_how" AS how FROM "bookings" b WHERE b."id" = ${id} AND ${scope}`;
    if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
    if (!changed) {
      // Pressed twice: the same answer.
      if (row.due && row.how === how) return c.json({ok: true, how});
      const why = !row.due
        ? 'This booking isn’t paid at the location.'
        : row.how
          ? 'It is marked as paid already. Take that back first to change how it was paid.'
          : 'This booking is cancelled, so nothing is to be paid.';
      return c.json(problem('not_allowed', why), 409);
    }
    await audit(db, {actorUserId: me, action: how ? 'booking_paid' : 'booking_not_paid', target: ['booking', id], meta: how ? {how} : {}});
    return c.json({ok: true, how});
  }
);
