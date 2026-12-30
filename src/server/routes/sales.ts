import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';

import {audit} from '../../platform/auth';
import {forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {sellingCatalogue} from '../payments/settings';
import {PERMISSIONS} from '../permissions';
import {refundSale} from '../sales';
import {idOf} from './bookings';

/**
 * What packages, coupons and tickets share about money, for staff (docs/API.md, src/server/sales.ts):
 *
 *   GET  /site-api/sales/prices          what a package can cost (`site:payments:view` or `site:payments:manage`)
 *   POST /site-api/sales/:id/refunded    the money of one payment (a package's or a ticket's) went back (`site:payments:manage`)
 */

/** `site:payments:view` or `:manage`: may look. */
export const canSee = createMiddleware<{Variables: {viewer: Viewer}}>(async (c, next) => {
  if ((await can(c, PERMISSIONS.PAYMENTS_VIEW)) || (await can(c, PERMISSIONS.PAYMENTS_MANAGE))) return next();
  return forbidden(c);
});

export const saleRoutes = new Hono()
  /** The picked catalogue's one-time prices. */
  .get('/prices', withViewer, requireAuth, canSee, withDb, async c => {
    const catalogue = await sellingCatalogue(c.var.db, c.req.url, {now: true});
    c.header('Cache-Control', 'private, no-store');
    return catalogue.ok ? c.json({prices: catalogue.prices}) : c.json(problem('payments_unavailable', catalogue.message), 503);
  })

  // Only written down: the money goes back at the payment provider. Of a package, what is left of it stops.
  .post('/:id/refunded', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    if (id && (await refundSale(db, {id}, c.var.viewer.id))) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'sale_refunded', target: ['sale', id]});
      return c.json({ok: true});
    }
    const sale = id ? await db.sale.findUnique({where: {id}, select: {status: true}}) : null;
    if (!sale) return c.json(problem('not_found', 'No such payment.'), 404);
    // Pressed twice: the same answer.
    return sale.status === 'REFUNDED' ? c.json({ok: true}) : c.json(problem('not_allowed', 'This was not paid, so nothing can go back.'), 409);
  });
