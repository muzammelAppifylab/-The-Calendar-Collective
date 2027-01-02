import type {PrismaClient} from '../../platform/db';
import {
  type CheckoutStep,
  createStripeCheckout,
  getEzypayPayment,
  getStripeCheckout,
  type Interval,
  type Mode,
  type Provider,
  PROVIDERS,
  providerMode,
  startEzypayCheckout,
  type StoredPrice,
} from '../../platform/payment-providers';
import {failPaidHold, markBookingRefunded, recordPartRefund, settleBookingPayment} from '../payments-hooks';
import {failSale, refundSale, settleSale} from '../sales';
import {capturePaypalOrder, createPaypalOrder, getPaypalOrder} from './paypal-orders';

/**
 * A paid booking at the OWNER's own provider (docs/agent/payments-providers.md §2–§4). The book route makes
 * the same PENDING_PAYMENT hold as for the built-in payments, then `startProviderCheckout`: one
 * `provider_checkouts` row (its id is the `ref` the provider carries back, `checkout:<id>` the idempotency
 * key, `ppc_<id>` the booking's `checkout_id`), then the provider's checkout for the STORED price row.
 *
 * Whether it was paid is only ever what the PROVIDER says, re-read by `confirmProviderCheckout` (the thanks
 * page, and the webhook after its signature check): then the SAME settle as the built-in checkout
 * (`settleBookingPayment`: confirmed once, or `paid_slot_taken` + `needs_refund`), or, failed, the same as a
 * failed built-in checkout (`failPaidHold`: the time freed, a single-use link's use back). Fails closed: an
 * error, a timeout, another ref, amount or price never marks anything paid. When neither came (the page closed, the
 * webhook set up wrong), `recheckProviderCheckouts` asks again from the 15-minute cleanup.
 */

/** The booking's `checkout_id` for a provider checkout: never mistaken for a built-in `pcs_…` one. */
export const bookingCheckoutId = (id: number) => `ppc_${id}`;

export type ProviderPriceRow = {
  id: number;
  provider: string;
  mode: string;
  providerPriceId: string | null;
  amountMinor: number;
  currency: string;
  interval: string;
};

export type ProviderCheckoutRow = {
  id: number;
  /** Null: it pays for something else than a booking. */
  bookingId: number | null;
  /** The `sales` row it pays for instead (sales.ts). */
  saleId: number | null;
  /** Null: a guest paid. */
  userId: number | null;
  provider: string;
  mode: string;
  providerRef: string | null;
  status: string;
  price: ProviderPriceRow;
  /** An event's tickets are the one thing sold several at a time. */
  sale: {eventSignup: {quantity: number} | null} | null;
};

export const checkoutSelect = {
  id: true,
  bookingId: true,
  saleId: true,
  userId: true,
  provider: true,
  mode: true,
  providerRef: true,
  status: true,
  price: {select: {id: true, provider: true, mode: true, providerPriceId: true, amountMinor: true, currency: true, interval: true}},
  sale: {select: {eventSignup: {select: {quantity: true}}}},
} as const;

/** What the whole checkout costs. */
const dueOf = (row: ProviderCheckoutRow) => row.price.amountMinor * (row.sale?.eventSignup?.quantity ?? 1);

const storedOf = (p: ProviderPriceRow): StoredPrice => ({
  provider: p.provider as Provider,
  mode: p.mode as Mode,
  providerPriceId: p.providerPriceId ?? '',
  amountMinor: p.amountMinor,
  currency: p.currency,
  interval: p.interval as Interval,
});

export type Started = {ok: true; checkoutId: number; step: CheckoutStep} | {ok: false; status: number; code: string};

/**
 * Starts paying for a hold the book route just made. The price row is the one the route loaded for the
 * picked provider, in the mode its keys are in now; nothing here takes an amount from anywhere else.
 */
export async function startProviderCheckout(
  db: PrismaClient,
  input: {bookingId: number; userId: number | null; price: ProviderPriceRow; origin: string; cancelPath: string; gateway?: string | null}
): Promise<Started> {
  const provider = input.price.provider as Provider;
  const mode = providerMode(provider);
  if (!mode || mode !== input.price.mode) return {ok: false, status: 0, code: 'not_configured'};
  // The row and the booking's pointer to it together, under the booking's row lock: a payment can always find
  // its booking, and a repeat of the same booking attempt (`idempotent` answers it with the same booking) gets
  // the SAME checkout (and so the same idempotency key at the provider), never a second one.
  const checkout = await db.$transaction(async tx => {
    const [hold] = await tx.$queryRaw<{status: string; checkout_id: string | null}[]>`
      SELECT "status", "checkout_id" FROM "bookings" WHERE "id" = ${input.bookingId} FOR UPDATE`;
    if (hold?.status !== 'PENDING_PAYMENT') return null;
    const open = hold.checkout_id?.startsWith('ppc_')
      ? await tx.providerCheckout.findFirst({
          where: {id: Number(hold.checkout_id.slice(4)), bookingId: input.bookingId, priceId: input.price.id, status: 'open'},
          select: {id: true},
        })
      : null;
    if (open) return open;
    const row = await tx.providerCheckout.create({
      data: {bookingId: input.bookingId, userId: input.userId, priceId: input.price.id, provider, mode},
      select: {id: true},
    });
    await tx.booking.update({where: {id: input.bookingId}, data: {checkoutId: bookingCheckoutId(row.id)}, select: {id: true}});
    return row;
  });
  if (!checkout) return {ok: false, status: 409, code: 'not_pending'};
  return openAtProvider(db, {
    checkoutId: checkout.id,
    price: input.price,
    gateway: input.gateway,
    // `checkout=` makes the page loaded in the payment window tell this tab and close (notifyPaymentOpener).
    successUrl: `${input.origin}/thanks-provider/?ref=${checkout.id}&checkout=${bookingCheckoutId(checkout.id)}`,
    // Cancelled at the provider: back to the booking page, which closes the payment window the same way.
    cancelUrl: `${input.origin}${input.cancelPath}${input.cancelPath.includes('?') ? '&' : '?'}checkout=${bookingCheckoutId(checkout.id)}`,
  });
}

/** Opens a `provider_checkouts` row at its provider, for the STORED price. Asked again, the provider answers with the same checkout. */
export async function openAtProvider(
  db: Pick<PrismaClient, 'providerCheckout'>,
  {checkoutId, price, quantity = 1, gateway, successUrl, cancelUrl}: {checkoutId: number; price: ProviderPriceRow; quantity?: number; gateway?: string | null; successUrl: string; cancelUrl: string}
): Promise<Started> {
  const provider = price.provider as Provider;
  const ref = String(checkoutId);
  const key = `checkout:${checkoutId}`;
  const stored = storedOf(price);
  let started: {ok: true; providerRef: string | null; step: CheckoutStep} | {ok: false; status: number; code: string};
  if (provider === 'stripe') {
    const res = await createStripeCheckout({price: stored, quantity, ref, idempotencyKey: key, successUrl, cancelUrl});
    started = res.ok ? {ok: true, providerRef: res.data.sessionId, step: res.data.step} : res;
  } else if (provider === 'ezypay') {
    const res = await startEzypayCheckout({price: stored, ref, idempotencyKey: key, successUrl, cancelUrl, gateway: gateway ?? null});
    started = res.ok ? {ok: true, providerRef: res.data.paymentId, step: res.data.step} : res;
  } else {
    const res = await createPaypalOrder({price: {...price, amountMinor: price.amountMinor * quantity}, ref, idempotencyKey: key, returnUrl: successUrl, cancelUrl});
    started = res.ok ? {ok: true, providerRef: res.data.orderId, step: res.data.step} : res;
  }
  if (!started.ok) {
    await db.providerCheckout.updateMany({where: {id: checkoutId, status: 'open'}, data: {status: 'failed'}});
    return started;
  }
  if (started.providerRef) {
    await db.providerCheckout.update({
      where: {id: checkoutId},
      data: {providerRef: started.providerRef, ...(provider === 'ezypay' ? {providerPaymentId: started.providerRef} : {})},
      select: {id: true},
    });
  }
  return {ok: true, checkoutId, step: started.step};
}

type Read = {outcome: 'paid'; paymentId: string | null} | {outcome: 'failed'} | {outcome: 'refunded'} | {outcome: 'open'};

/** What the provider says about this checkout now. Anything that doesn't match the stored row is `open` (never paid). */
async function readFromProvider(row: ProviderCheckoutRow, capture: boolean): Promise<Read> {
  const ref = String(row.id);
  if (!row.providerRef) return {outcome: 'open'};
  if (row.provider === 'stripe') {
    const res = await getStripeCheckout(row.providerRef);
    if (!res.ok || res.data.ref !== ref || (res.data.mode !== null && res.data.mode !== 'payment')) return {outcome: 'open'};
    if (res.data.status === 'paid') return {outcome: 'paid', paymentId: res.data.paymentIntentId};
    return res.data.status === 'expired' ? {outcome: 'failed'} : {outcome: 'open'};
  }
  if (row.provider === 'ezypay') {
    const res = await getEzypayPayment(row.providerRef);
    if (!res.ok || res.data.ref !== ref) return {outcome: 'open'};
    const p = res.data;
    // The price and the amount the provider charged must be the stored ones.
    const same = p.priceId === row.price.providerPriceId && (p.amountMinor === null || p.amountMinor === dueOf(row)) && (p.currency === null || p.currency === row.price.currency);
    if (p.status === 'paid') return same ? {outcome: 'paid', paymentId: p.id} : {outcome: 'open'};
    if (p.status === 'refunded') return same ? {outcome: 'refunded'} : {outcome: 'open'};
    return p.status === 'failed' ? {outcome: 'failed'} : {outcome: 'open'};
  }
  let res = await getPaypalOrder(row.providerRef);
  if (!res.ok || res.data.ref !== ref) return {outcome: 'open'};
  // Approved by the buyer: take the money now (one capture, whoever asks first).
  if (res.data.status === 'approved' && capture) {
    res = await capturePaypalOrder(row.providerRef, `capture:${row.id}`);
    if (!res.ok || res.data.ref !== ref) return {outcome: 'open'};
  }
  const o = res.data;
  const same = o.amountMinor === dueOf(row) && o.currency === row.price.currency;
  if (o.status === 'paid') return same ? {outcome: 'paid', paymentId: o.captureId} : {outcome: 'open'};
  if (o.status === 'refunded') return same ? {outcome: 'refunded'} : {outcome: 'open'};
  return o.status === 'failed' ? {outcome: 'failed'} : {outcome: 'open'};
}

/**
 * The confirm: re-read from the provider, then settle. `paid`, `failed`, `refunded` or `open` (not yet, or
 * the provider couldn't be asked). Runs any number of times, from the thanks page and the webhook at once:
 * the booking is confirmed once. A checkout already settled is answered from the row (no provider call).
 * `capture: false`: a PayPal order the buyer approved is left alone, its money not taken.
 */
export async function confirmProviderCheckout(db: PrismaClient, row: ProviderCheckoutRow, {capture = true}: {capture?: boolean} = {}): Promise<'paid' | 'failed' | 'refunded' | 'open'> {
  if (row.status !== 'open') return row.status as 'paid' | 'failed' | 'refunded';
  const read = await readFromProvider(row, capture);
  if (read.outcome === 'paid') {
    if (row.bookingId !== null) await settleBookingPayment(db, row.bookingId, bookingCheckoutId(row.id));
    else await settleSale(db, {checkoutId: bookingCheckoutId(row.id), saleId: row.saleId, amountMinor: dueOf(row), currency: row.price.currency});
    await db.providerCheckout.updateMany({where: {id: row.id, status: 'open'}, data: {status: 'paid', paidAt: new Date(), providerPaymentId: read.paymentId}});
    return 'paid';
  }
  if (read.outcome === 'refunded') {
    // Paid and already refunded before we heard of it: the booking stays unconfirmed, the refund is recorded.
    await failProviderCheckout(db, row.id);
    await recordProviderRefund(db, row.id, row.provider as Provider);
    return 'refunded';
  }
  if (read.outcome === 'failed') {
    await failProviderCheckout(db, row.id);
    return 'failed';
  }
  return 'open';
}

/** The provider said this payment failed (or its session expired): the hold is cancelled and its time freed. */
export async function failProviderCheckout(db: PrismaClient, id: number): Promise<void> {
  await db.providerCheckout.updateMany({where: {id, status: 'open'}, data: {status: 'failed'}});
  await failPaidHold(db, bookingCheckoutId(id));
  await failSale(db, bookingCheckoutId(id));
}

/** A part of the money went back at the provider (re-read first): the checkout stays paid, staff see how much. */
export async function recordProviderPartRefund(db: PrismaClient, id: number, minor: number, currency: string): Promise<void> {
  await recordPartRefund(db, bookingCheckoutId(id), minor, currency);
}

/**
 * Money went back at the provider (re-read first): recorded on the checkout, and on its booking (no refund owed any
 * more) only when ALL of it went back. Ezypay's kit answers the same for a part of it, so there staff mark it.
 */
export async function recordProviderRefund(db: PrismaClient, id: number, provider: Provider): Promise<void> {
  await db.providerCheckout.updateMany({where: {id, status: {in: ['paid', 'failed']}}, data: {status: 'refunded', refundedAt: new Date()}});
  if (provider === 'ezypay') return;
  await markBookingRefunded(db, bookingCheckoutId(id));
  await refundSale(db, {checkoutId: bookingCheckoutId(id)});
}

const MINUTE = 60_000;
/** Checkouts asked about in one run, and at the same moment. */
const RECHECK_MAX = 12;
const RECHECK_AT_ONCE = 4;
const recheckSelect = {
  ...checkoutSelect,
  booking: {select: {status: true, holdExpiresAt: true}},
  sale: {select: {status: true, eventSignup: {select: {quantity: true, status: true, holdExpiresAt: true}}}},
} as const;

/**
 * Asks the provider about checkouts that are still open, from the 15-minute cleanup: the buyer paid and closed the
 * page, and the webhook never came (a wrong address or secret). Without it that money has no booking and nobody knows.
 * The same confirm as the thanks page. Small on purpose: a few a run, the ones never asked about first, then each at most
 * every 2 hours for 3 days. PayPal takes the money only when we say so: never here once what it pays for is no longer held.
 */
export async function recheckProviderCheckouts(db: PrismaClient): Promise<void> {
  const usable = PROVIDERS.flatMap(provider => {
    const mode = providerMode(provider);
    return mode ? [{provider, mode}] : [];
  });
  if (!usable.length) return;
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * MINUTE);
  const open = {status: 'open', providerRef: {not: null}, OR: usable};
  const fresh = await db.providerCheckout.findMany({
    where: {...open, createdAt: {gt: ago(60), lt: ago(3)}},
    select: recheckSelect,
    orderBy: {updatedAt: 'asc'},
    take: RECHECK_MAX,
  });
  const older =
    fresh.length < RECHECK_MAX
      ? await db.providerCheckout.findMany({
          where: {...open, createdAt: {gt: ago(3 * 24 * 60), lte: ago(60)}, updatedAt: {lt: ago(120)}},
          select: recheckSelect,
          orderBy: {updatedAt: 'asc'},
          take: RECHECK_MAX - fresh.length,
        })
      : [];
  const rows = [...fresh, ...older];
  // Its turn is over, whatever the provider answers: one that keeps failing never holds the others back.
  if (rows.length) await db.providerCheckout.updateMany({where: {id: {in: rows.map(r => r.id)}, status: 'open'}, data: {updatedAt: new Date(now)}});
  const held = (until: Date | null | undefined) => Boolean(until && until.getTime() > Date.now());
  for (let i = 0; i < rows.length; i += RECHECK_AT_ONCE) {
    await Promise.all(
      rows.slice(i, i + RECHECK_AT_ONCE).map(async row => {
        const ticket = row.sale?.eventSignup;
        const capture = row.booking
          ? row.booking.status === 'PENDING_PAYMENT' && held(row.booking.holdExpiresAt)
          : row.sale?.status === 'OPEN' && (!ticket || (ticket.status === 'HELD' && held(ticket.holdExpiresAt)));
        try {
          const outcome = await confirmProviderCheckout(db, row, {capture});
          // Said out loud: the webhook should have told us long before.
          if (outcome === 'paid') console.warn(`[provider-checkout] ${row.provider} ${row.id}: paid, found by asking again; check its webhook`);
        } catch (error) {
          console.error(`[provider-checkout] ask again ${row.id}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
        }
      })
    );
  }
}
