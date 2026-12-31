import {type Context, Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';

import {rateLimitIp} from '../../platform/auth/kit';
import {getDb, type PrismaClient} from '../../platform/db';
import {
  getEzypayPayment,
  getStripeCheckout,
  type ProviderEvent,
  providerMode,
  verifyEzypayWebhook,
  verifyPaypalWebhook,
  verifyStripeWebhook,
  webhookIpAllowed,
} from '../../platform/payment-providers';
import {checkoutSelect, confirmProviderCheckout, failProviderCheckout, type ProviderCheckoutRow, recordProviderPartRefund, recordProviderRefund} from '../payments/provider-checkout';
import {getPaypalCapture, getPaypalRefunded, isPaypalOrderId} from '../payments/paypal-orders';
import {getStripeCharge} from '../payments/stripe-charges';

/**
 * `POST /site-api/payment-webhooks/{stripe,ezypay,paypal}`: the owner's own provider telling this site a
 * booking's payment moved (docs/agent/payments-providers.md §4). Mounted in app.ts BEFORE `sameOrigin` and
 * `csrf` (the providers post cross-site, with no token): its own checks instead, in this order:
 *   1. a per-IP limit (`webhookIpAllowed`), before the body is read: 429;
 *   2. its own body limit (256 KB);
 *   3. the signature over the RAW body (`await c.req.text()`, never parsed first): 400 and nothing changes;
 *   4. an event of the other copy's mode (sandbox vs live): 200, ignored;
 *   5. each event id once (`provider_events`, its primary key);
 *   6. the payment RE-READ from the provider: nothing is ever taken from the event's body but which object
 *      to read. Then the same confirm as the thanks page (`confirmProviderCheckout`).
 * The event is recorded once it is done. A failure answers 500 and records nothing, so the provider's retry runs it again.
 *
 * Events handled (one-time booking payments):
 *   stripe  checkout.session.completed, checkout.session.async_payment_succeeded,
 *           checkout.session.async_payment_failed, checkout.session.expired (the session re-read),
 *           charge.refunded (the charge re-read)
 *   ezypay  payment.succeeded, payment.failed, payment.refunded (the payment re-read)
 *   paypal  CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.DENIED (the order re-read,
 *           captured when approved), PAYMENT.CAPTURE.REFUNDED (the capture re-read)
 * Anything else is recorded and answered 200.
 */

type Kind = 'stripe' | 'paypal' | 'ezypay';

/** Who posts, an IPv6 network as one. None (a local run): not limited. */
const ipOf = (c: Context) => {
  const ip = c.req.header('cf-connecting-ip');
  return ip && rateLimitIp(ip);
};

export const providerWebhooks = new Hono()
  // Per-IP limit FIRST, before the body is read: anyone can post here, and a post can cost a call to the provider.
  .use(async (c, next) => (webhookIpAllowed(ipOf(c)) ? next() : c.json({error: 'rate_limited'}, 429)))
  .use(bodyLimit({maxSize: 256 * 1024, onError: c => c.json({error: 'too_large'}, 413)}))
  .post('/stripe', async c => handle(c, 'stripe', await verifyStripeWebhook(await c.req.text(), c.req.header('stripe-signature'))))
  .post('/paypal', async c => handle(c, 'paypal', await verifyPaypalWebhook(c.req.raw.headers, await c.req.text())))
  .post('/ezypay', async c => handle(c, 'ezypay', await verifyEzypayWebhook(await c.req.text(), c.req.header('ezy-signature'))));

async function handle(c: Context, provider: Kind, event: ProviderEvent | null) {
  if (!event) return c.json({error: 'bad_signature'}, 400);
  // The other copy's (sandbox vs live): not ours to act on.
  if (event.mode !== providerMode(provider)) return c.json({ok: true});
  const db = getDb();
  if (!db) return c.json({error: 'retry'}, 503);
  // Written down only once it is DONE: a run that fails or is cut off leaves nothing, so the provider's retry runs it.
  // The same event twice at once runs twice, which every step of `act` allows (it re-reads, then settles once).
  const key = {provider, eventId: event.id.slice(0, 120)};
  try {
    if (await db.providerEvent.findUnique({where: {provider_eventId: key}, select: {provider: true}})) return c.json({ok: true});
    await act(db, provider, event);
    await db.providerEvent.createMany({data: [key], skipDuplicates: true});
    return c.json({ok: true});
  } catch (error) {
    console.error(`[payment-webhooks] ${provider} ${event.type}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
    return c.json({error: 'retry'}, 500);
  }
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const byRef = (db: PrismaClient, provider: Kind, providerRef: string) =>
  db.providerCheckout.findUnique({where: {provider_providerRef: {provider, providerRef}}, select: checkoutSelect});
const byPayment = (db: PrismaClient, provider: Kind, providerPaymentId: string) =>
  db.providerCheckout.findFirst({where: {provider, providerPaymentId}, select: checkoutSelect, orderBy: {id: 'desc'}});

/** Confirms (re-reads, then settles) the checkout. A provider that couldn't be asked: throw, so the event runs again. */
async function confirm(db: PrismaClient, row: ProviderCheckoutRow | null, mustSettle: boolean) {
  if (!row) return;
  const outcome = await confirmProviderCheckout(db, row);
  if (mustSettle && outcome === 'open') throw new Error('the provider did not confirm it yet');
}

async function act(db: PrismaClient, provider: Kind, event: ProviderEvent) {
  const id = event.objectId;
  if (provider === 'stripe') {
    if (event.type === 'checkout.session.async_payment_failed' && id?.startsWith('cs_')) {
      // A slow method (a bank debit) that didn't go through. The session stays `complete` and unpaid for good, which reads
      // like one still on its way: only this event says it is over. Re-read first: one that is paid stays paid.
      const row = await byRef(db, 'stripe', id);
      if (row?.status !== 'open') return;
      const session = await getStripeCheckout(id);
      if (!session.ok) throw new Error('session re-read failed');
      if (session.data.status === 'paid') await confirm(db, row, true);
      else if (session.data.ref === String(row.id)) await failProviderCheckout(db, row.id);
      return;
    }
    if (event.type.startsWith('checkout.session.') && id?.startsWith('cs_')) {
      const settles = event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded' || event.type === 'checkout.session.expired';
      // A completed session paid by a slow method (a bank debit) is confirmed by its async event later.
      const paidNow = event.type !== 'checkout.session.completed' || event.object?.payment_status === 'paid';
      if (settles) await confirm(db, await byRef(db, 'stripe', id), paidNow);
      return;
    }
    if (event.type === 'charge.refunded' && id) {
      const charge = await getStripeCharge(id);
      if (!charge.ok) throw new Error('charge re-read failed');
      const row = charge.data.paymentIntentId ? await byPayment(db, 'stripe', charge.data.paymentIntentId) : null;
      if (!row) return;
      if (charge.data.refunded) await recordProviderRefund(db, row.id, 'stripe');
      else await recordProviderPartRefund(db, row.id, charge.data.refundedMinor, charge.data.currency);
    }
    return;
  }

  if (provider === 'ezypay') {
    if (!id || !['payment.succeeded', 'payment.failed', 'payment.refunded'].includes(event.type)) return;
    const payment = await getEzypayPayment(id);
    if (!payment.ok) throw new Error('payment re-read failed');
    // Our row: by the payment id we stored, else by the ref the payment carries (when the start didn't return the id).
    let row = await byRef(db, 'ezypay', id);
    const ref = Number(payment.data.ref);
    if (!row && Number.isSafeInteger(ref) && ref > 0) {
      const named = await db.providerCheckout.findFirst({where: {id: ref, provider: 'ezypay', providerRef: null}, select: checkoutSelect});
      if (named) {
        await db.providerCheckout.updateMany({where: {id: named.id, providerRef: null}, data: {providerRef: id, providerPaymentId: id}});
        row = {...named, providerRef: id};
      }
    }
    if (!row) return;
    if (payment.data.status === 'refunded') {
      if (row.status === 'open') await confirm(db, row, false);
      else await recordProviderRefund(db, row.id, 'ezypay');
      return;
    }
    await confirm(db, row, event.type === 'payment.succeeded');
    return;
  }

  // PayPal: the order is what is re-read (and captured once approved).
  if (event.type === 'CHECKOUT.ORDER.APPROVED' && isPaypalOrderId(id)) {
    await confirm(db, await byRef(db, 'paypal', id), true);
    return;
  }
  if (event.type === 'PAYMENT.CAPTURE.COMPLETED' || event.type === 'PAYMENT.CAPTURE.DENIED') {
    const orderId = str(rec(rec(event.object?.supplementary_data)?.related_ids)?.order_id);
    if (isPaypalOrderId(orderId)) await confirm(db, await byRef(db, 'paypal', orderId), event.type === 'PAYMENT.CAPTURE.COMPLETED');
    return;
  }
  if (event.type === 'PAYMENT.CAPTURE.REFUNDED') {
    // The refund's own `up` link names its capture: re-read the capture, never the refund's body.
    const links = Array.isArray(event.object?.links) ? (event.object!.links as unknown[]) : [];
    const up = links.map(rec).find(l => l?.rel === 'up' && typeof l.href === 'string' && /\/v2\/payments\/captures\/[A-Z0-9]+$/.test(l.href));
    const captureId = up ? String(up.href).split('/').pop()! : null;
    if (!isPaypalOrderId(captureId)) return;
    const capture = await getPaypalCapture(captureId);
    if (!capture.ok) throw new Error('capture re-read failed');
    const row = await byPayment(db, 'paypal', captureId);
    if (!row) return;
    if (capture.data.status === 'refunded') return recordProviderRefund(db, row.id, 'paypal');
    if (!isPaypalOrderId(id)) return;
    const back = await getPaypalRefunded(id);
    if (!back.ok) throw new Error('refund re-read failed');
    if (back.data.amountMinor && back.data.currency) await recordProviderPartRefund(db, row.id, back.data.amountMinor, back.data.currency);
  }
}
