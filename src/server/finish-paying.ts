import type {Context} from 'hono';

import type {PrismaClient} from '../platform/db';
import {problem} from '../platform/guards';
import {inCurrentMode} from '../platform/payment-providers';
import {answerIn} from './client-language';
import {bookingCheckoutId, checkoutSelect, confirmProviderCheckout, startProviderCheckout} from './payments/provider-checkout';
import {toBePaid} from './to-be-paid';

/**
 * "Finish paying" for a hold at the OWNER's own provider whose client left the payment: the checkout it has already, opened again.
 * `startProviderCheckout` asks the provider with the same row, key and words as the booking did, so it answers the same payment;
 * asked with others it refuses, and nothing changes. The time is not kept any longer for it.
 */
export async function finishPaying(c: Context, db: PrismaClient, id: number, userId: number): Promise<Response> {
  const t = answerIn(c);
  const row = await db.booking.findFirst({
    where: {id, userId},
    select: {status: true, payAskedAt: true, holdExpiresAt: true, checkoutId: true, payGateway: true, appointment: {select: {slug: true}}},
  });
  if (!row) return c.json(problem('not_found', 'No such booking.'), 404);
  if (row.status === 'CONFIRMED') return c.json({paid: true});
  const over = () => c.json(problem('booking_not_pending', t('err.notPending')), 409);
  const own = /^ppc_(\d{1,9})$/.exec(row.checkoutId ?? '');
  if (!own || row.status !== 'PENDING_PAYMENT' || toBePaid(row) || !row.holdExpiresAt || row.holdExpiresAt.getTime() <= Date.now()) return over();
  const checkout = await db.providerCheckout.findFirst({where: {id: Number(own[1]), bookingId: id, userId}, select: checkoutSelect});
  if (!checkout) return over();
  // Paid in another window, and not told yet: settled now, never opened again.
  const now = await confirmProviderCheckout(db, checkout);
  if (now === 'paid') return c.json({paid: true});
  if (now !== 'open') return over();
  const failed = (status: 502 | 503) => c.json(problem('checkout_failed', t('err.checkout')), status);
  if (!inCurrentMode(checkout.price)) return failed(503);
  const started = await startProviderCheckout(db, {
    bookingId: id,
    userId,
    price: checkout.price,
    origin: new URL(c.req.url).origin,
    // As the booking page asked for it.
    cancelPath: `/book/${row.appointment.slug}/`,
    gateway: row.payGateway,
  });
  if (!started.ok) return started.code === 'not_pending' ? over() : failed(started.status === 0 ? 503 : 502);
  return c.json({checkout: {id: bookingCheckoutId(started.checkoutId), ref: started.checkoutId, mode: checkout.price.mode, embedded: started.step}}, 201);
}
