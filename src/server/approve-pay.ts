import type {Context} from 'hono';

import {formatMoney} from '../lib/format';
import type {PrismaClient} from '../platform/db';
import {problem} from '../platform/guards';
import {ezypayGateways, inCurrentMode} from '../platform/payment-providers';
import {createCheckout, getCheckout, listGateways} from '../platform/payments';
import type {Viewer} from '../platform/types';
import {dueOf} from './booking-money';
import {backCookie, backPath, claimCookie} from './claims';
import {answerIn} from './client-language';
import {confirmPaidBooking} from './payments-hooks';
import {bookingCheckoutId, checkoutSelect, confirmProviderCheckout, type ProviderPriceRow, startProviderCheckout} from './payments/provider-checkout';
import {pickedProvider} from './payments/settings';
import {TO_BE_PAID, toBePaid} from './to-be-paid';

/**
 * "Approve first, then the client pays" (`appointments.approve_then_pay`, a service paid online). The booking is made as a
 * request, with its price on it and nothing charged. The host's yes makes it PENDING_PAYMENT with `pay_asked_at`: its time
 * is kept until `hold_expires_at`, like any unpaid booking's, and the client gets a link to pay. Paying confirms it the way
 * every paid booking is confirmed (`settleBookingPayment`); not paid in time, the cleanup lets it go and tells them.
 *
 * One checkout at a time: the open one is handed out again, and only one that ended unpaid makes room for the next
 * (`pay_tries`, part of its key). So two clicks, two tabs or two devices never leave two checkouts to pay.
 */

/** For the manage page: what it costs, as the checkout will ask for it. */
export async function payAmountOf(db: PrismaClient, requestUrl: string, row: {status: string; payAskedAt?: Date | null; priceKey: string | null}, tag: string): Promise<{payAmount?: string}> {
  if (!toBePaid(row) || !row.priceKey) return {};
  const due = await dueOf(db, requestUrl, row.priceKey);
  return due ? {payAmount: formatMoney(due.minor, due.currency, tag)} : {};
}

const paySelect = {
  id: true,
  status: true,
  payAskedAt: true,
  holdExpiresAt: true,
  priceKey: true,
  checkoutId: true,
  payTries: true,
  userId: true,
  email: true,
  firstName: true,
  lastName: true,
  appointment: {select: {slug: true}},
} as const;

const priceOf = {id: true, provider: true, mode: true, providerPriceId: true, amountMinor: true, currency: true, interval: true} as const;

/**
 * The checkout of an approved booking: the one that is open, or a new one for the price written on it. `hash`: of
 * `token`, the link in the client's emails. `paid`: there is nothing left to pay.
 */
export async function payApproved(c: Context, db: PrismaClient, token: string, hash: string, viewer: Viewer, asked: string | null): Promise<Response> {
  const t = answerIn(c);
  const read = () => db.booking.findUnique({where: {manageTokenHash: hash}, select: paySelect});
  let row = await read();
  if (!row) return c.json(problem('not_found', t('err.linkDead')), 404);
  if (row.status === 'CONFIRMED') return c.json({paid: true});
  const over = () => c.json(problem('booking_not_pending', t('err.notPending')), 409);
  const waits = () => row !== null && toBePaid(row) && row.priceKey !== null && row.holdExpiresAt !== null && row.holdExpiresAt.getTime() > Date.now();
  if (!waits()) return over();
  // An account's booking is paid by that account: the payment is found by it afterwards.
  if (row.userId !== null && viewer.id !== row.userId) {
    if (viewer.state === 'returning') return c.json(problem('token_expired', 'Your session needs refreshing.'), 401);
    return c.json(problem('sign_in_required', t('err.paySignIn')), 401);
  }
  const {id, priceKey, userId, appointment} = row as typeof row & {priceKey: string};
  const {origin} = new URL(c.req.url);
  // Leaving the payment leads back to this request. Its link is never told to the provider: this browser keeps it (claims.ts).
  const cancelPath = backPath(id);
  const failed = (status: number) => c.json(problem('checkout_failed', t('err.checkout')), status === 422 ? 422 : status === 0 ? 503 : 502);

  const claim = async () => {
    // A guest is known by a claim on the page after paying, as when they book.
    const cookie = userId === null ? await claimCookie(c.req.url, id) : null;
    if (cookie) c.header('Set-Cookie', cookie, {append: true});
    c.header('Set-Cookie', backCookie(c.req.url, id, token), {append: true});
  };
  const atProvider = async (price: ProviderPriceRow, gateway: string | null) => {
    const started = await startProviderCheckout(db, {bookingId: id, userId, price, origin, cancelPath, gateway});
    if (!started.ok) return started.code === 'not_pending' ? over() : failed(started.status);
    await claim();
    return c.json({checkout: {id: bookingCheckoutId(started.checkoutId), ref: started.checkoutId, provider: price.provider, mode: price.mode, embedded: started.step, redirectUrl: null}}, 201);
  };
  const builtIn = async (checkoutId: string) => {
    await claim();
    return c.json({checkout: {id: checkoutId, embedded: null, redirectUrl: `/checkout/?id=${encodeURIComponent(checkoutId)}`}}, 201);
  };

  if (row.checkoutId) {
    const own = /^ppc_(\d{1,9})$/.exec(row.checkoutId);
    if (own) {
      const checkout = await db.providerCheckout.findFirst({where: {id: Number(own[1]), bookingId: id}, select: checkoutSelect});
      // Paid in another window, or by the time they came back: settled now, never opened again.
      const now = checkout ? await confirmProviderCheckout(db, checkout) : 'failed';
      if (now === 'paid') return c.json({paid: true});
      if (checkout && now === 'open' && inCurrentMode(checkout.price)) {
        const saved = await db.booking.findUnique({where: {id}, select: {payGateway: true}});
        return atProvider(checkout.price, saved?.payGateway || null);
      }
    } else {
      const found = await getCheckout(c.req.url, row.checkoutId);
      if (!found.ok && found.status !== 404) return failed(0);
      if (found.ok && found.data.status === 'paid') {
        await confirmPaidBooking(found.data);
        return c.json({paid: true});
      }
      if (found.ok && found.data.status === 'open') return builtIn(row.checkoutId);
    }
    // It ended unpaid: room for the next, once however many ask.
    await db.booking.updateMany({where: {id, checkoutId: row.checkoutId, status: 'PENDING_PAYMENT'}, data: {checkoutId: null, payGateway: null, payTries: {increment: 1}}});
    row = await read();
    if (!waits()) return over();
    // Somebody else's click opened the next one in the meantime.
    if (row!.checkoutId) return c.json(problem('try_again', t('err.checkout')), 503);
  }
  const tries = row!.payTries;

  const picked = await pickedProvider(db);
  const price = picked?.mode ? await db.providerPrice.findFirst({where: {provider: picked.provider, mode: picked.mode, key: priceKey, archivedAt: null}, select: priceOf}) : null;
  if (picked && (!price || !inCurrentMode(price))) return c.json(problem('price_unavailable', t('err.priceGone')), 409);
  let gateway = asked;
  if (!gateway && (!picked || picked.provider === 'ezypay')) {
    const ways = picked ? await ezypayGateways() : await listGateways(c.req.url, priceKey);
    if (ways.ok && ways.data.length > 1) return c.json({...problem('choose_gateway', t('err.choosePay')), gateways: ways.data}, 409);
    if (ways.ok && ways.data.length === 1) gateway = ways.data[0]!.slug;
  }
  // The first click's way to pay is this checkout's: the same key is never sent with another.
  const [kept] = await db.$queryRaw<{gateway: string}[]>`
    UPDATE "bookings" b SET "pay_gateway" = COALESCE(b."pay_gateway", ${gateway ?? ''}), "updated_at" = now()
    WHERE b."id" = ${id} AND ${TO_BE_PAID} AND b."hold_expires_at" > now() AND b."pay_tries" = ${tries}
    RETURNING b."pay_gateway" AS gateway`;
  if (!kept) return over();
  if (price) return atProvider(price, kept.gateway || null);

  const email = userId === null ? row!.email : viewer.email;
  const name = [row!.firstName, row!.lastName].filter(Boolean).join(' ');
  const started = await createCheckout(c.req.url, {
    price: priceKey,
    successPath: '/thanks/',
    cancelPath,
    metadata: {bookingId: String(id), appointment: appointment.slug},
    idempotencyKey: `booking-pay-${String(id).padStart(8, '0')}-${tries}`,
    ...(userId ? {customerRef: String(userId)} : {}),
    ...(email ? {email} : {}),
    ...(name ? {name} : {}),
    ...(kept.gateway ? {gateway: kept.gateway} : {}),
  });
  if (!started.ok) {
    // Refused for good: they may try another way. No answer at all: it may exist, so the same key asks for it again.
    if (started.status >= 400 && started.status < 500) {
      await db.booking.updateMany({where: {id, checkoutId: null, payTries: tries, status: 'PENDING_PAYMENT'}, data: {payGateway: null, payTries: {increment: 1}}});
    }
    return failed(started.status);
  }
  const written = await db.$executeRaw`
    UPDATE "bookings" b SET "checkout_id" = ${started.data.id}, "updated_at" = now()
    WHERE b."id" = ${id} AND ${TO_BE_PAID} AND b."pay_tries" = ${tries} AND (b."checkout_id" IS NULL OR b."checkout_id" = ${started.data.id})`;
  // Taken back, or out of time, while it was being made: it is never handed out.
  if (!written) return over();
  return builtIn(started.data.id);
}
