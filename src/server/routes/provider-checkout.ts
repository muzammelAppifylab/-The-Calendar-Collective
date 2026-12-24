import {type Context, Hono} from 'hono';

import {createMiddleware} from 'hono/factory';

import type {Viewer} from '../../lib/types';
import {problem, withDb, withViewer} from '../../platform/guards';
import {claimedBooking} from '../claims';
import {paidBookingFor} from '../paid-booking';
import {checkoutSelect, confirmProviderCheckout} from '../payments/provider-checkout';

/**
 * The buyer's side of a booking paid at the owner's own provider (docs/agent/payments-providers.md §3).
 * Only their own checkout (the buyer is in the `where`: another one's is a 404): signed in, or a guest from the browser
 * that made the booking (claims.ts).
 *
 *   GET /site-api/provider-checkout/:id          THE confirm, for `/thanks-provider/?ref=<id>`: re-reads the
 *                                                payment from the provider (PayPal: captures an approved order)
 *                                                and settles the booking like the built-in checkout. Never the
 *                                                URL alone: only what the provider says. `booking`: the time,
 *                                                place and calendar link for the page.
 *   GET /site-api/provider-checkout/:id/status   the stored status only (no provider call), for the booking
 *                                                page while the payment window is open.
 */

const idOf = (c: Context) => {
  const raw = c.req.param('id') ?? '';
  const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Signed in, or a guest with a claim to the booking they paid for. */
const buyer = createMiddleware<{Variables: {viewer: Viewer; claimed: number | null}}>(async (c, next) => {
  const claimed = await claimedBooking(c);
  c.set('claimed', claimed);
  if (claimed || c.var.viewer.state === 'user') return next();
  return c.json(c.var.viewer.state === 'returning' ? problem('token_expired', 'Your session needs refreshing.') : problem('signed_out', 'Sign in first.'), 401);
});

/** Their own checkouts only. */
const mine = (c: {var: {viewer: Viewer; claimed: number | null}}) => ({
  OR: [...(c.var.viewer.id ? [{userId: c.var.viewer.id}] : []), ...(c.var.claimed ? [{bookingId: c.var.claimed, userId: null}] : [])],
});

const notFound = (c: Context) => c.json(problem('not_found', 'No such payment.'), 404);

export const providerCheckoutRoutes = new Hono()
  .get('/:id/status', withViewer, buyer, withDb, async c => {
    const id = idOf(c);
    if (!id) return notFound(c);
    const row = await c.var.db.providerCheckout.findFirst({where: {id, ...mine(c)}, select: {status: true}});
    if (!row) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json({status: row.status});
  })

  .get('/:id', withViewer, buyer, withDb, async c => {
    const id = idOf(c);
    if (!id) return notFound(c);
    const db = c.var.db;
    const row = await db.providerCheckout.findFirst({where: {id, ...mine(c)}, select: checkoutSelect});
    if (!row) return notFound(c);
    let status: string = row.status;
    try {
      status = await confirmProviderCheckout(db, row);
    } catch (error) {
      // The payment stands at the provider; the webhook (or the next look) records it.
      console.error(`[provider-checkout] confirm ${id}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
    }
    const booking = row.bookingId === null ? null : await paidBookingFor(db, {id: row.bookingId}, {id: c.var.viewer.id, email: c.var.viewer.email, claimed: c.var.claimed});
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      checkout: {id: row.id, provider: row.provider, mode: row.mode, status, amountCents: row.price.amountMinor, currency: row.price.currency},
      booking,
    });
  });
