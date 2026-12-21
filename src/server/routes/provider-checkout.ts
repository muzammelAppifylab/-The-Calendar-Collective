import {type Context, Hono} from 'hono';

import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {checkoutSelect, confirmProviderCheckout} from '../payments/provider-checkout';

/**
 * The buyer's side of a booking paid at the owner's own provider (docs/agent/payments-providers.md §3).
 * Signed in, and only their own checkout (the buyer is in the `where`: another one's is a 404).
 *
 *   GET /site-api/provider-checkout/:id          THE confirm, for `/thanks-provider/?ref=<id>`: re-reads the
 *                                                payment from the provider (PayPal: captures an approved order)
 *                                                and settles the booking like the built-in checkout. Never the
 *                                                URL alone: only what the provider says.
 *   GET /site-api/provider-checkout/:id/status   the stored status only (no provider call), for the booking
 *                                                page while the payment window is open.
 */

const idOf = (c: Context) => {
  const raw = c.req.param('id') ?? '';
  const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const notFound = (c: Context) => c.json(problem('not_found', 'No such payment.'), 404);

export const providerCheckoutRoutes = new Hono()
  .get('/:id/status', withViewer, requireAuth, withDb, async c => {
    const id = idOf(c);
    if (!id) return notFound(c);
    const row = await c.var.db.providerCheckout.findFirst({where: {id, userId: c.var.viewer.id!}, select: {status: true}});
    if (!row) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json({status: row.status});
  })

  .get('/:id', withViewer, requireAuth, withDb, async c => {
    const id = idOf(c);
    if (!id) return notFound(c);
    const db = c.var.db;
    const row = await db.providerCheckout.findFirst({where: {id, userId: c.var.viewer.id!}, select: checkoutSelect});
    if (!row) return notFound(c);
    let status: string = row.status;
    try {
      status = await confirmProviderCheckout(db, row);
    } catch (error) {
      // The payment stands at the provider; the webhook (or the next look) records it.
      console.error(`[provider-checkout] confirm ${id}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
    }
    const booking = await db.booking.findUnique({
      where: {id: row.bookingId},
      select: {status: true, cancelReason: true, needsRefund: true, startsAt: true, appointment: {select: {title: true, slug: true}}},
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      checkout: {id: row.id, provider: row.provider, mode: row.mode, status, amountCents: row.price.amountMinor, currency: row.price.currency},
      booking: booking
        ? {
            status: booking.status,
            cancelReason: booking.cancelReason,
            needsRefund: booking.needsRefund,
            startsAt: booking.startsAt.toISOString(),
            appointment: booking.appointment,
          }
        : null,
    });
  });
