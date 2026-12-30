import type {Context} from 'hono';
import {validator} from 'hono/validator';

import type {PriceOption} from '../lib/booking';
import type {SaleStatus} from '../lib/sales';
import type {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {ezypayGateways, inCurrentMode} from '../platform/payment-providers';
import {createCheckout, getCheckout, listGateways, type PaymentEventInfo} from '../platform/payments';
import {problem} from '../platform/guards';
import {answerIn} from './client-language';
import {paymentHooks} from './payments-hooks';
import {bookingCheckoutId, checkoutSelect, confirmProviderCheckout, openAtProvider, type ProviderPriceRow} from './payments/provider-checkout';
import {pickedProvider, sellingCatalogue} from './payments/settings';
import {failSale} from './sales';

/**
 * The buyer's side of a sale (sales.ts): which way to pay, the one checkout of an attempt, and "was it paid?". The same
 * steps as a booking's payment (routes/bookings.ts): the amount is the catalogue's, the way to pay is the owner's pick,
 * and only what the provider answers ever says "paid".
 */

/** How long an unpaid checkout is opened again instead of a new one (providers let go of theirs after a day). */
const REUSE_MS = 20 * 3600_000;

export interface Way {
  price: PriceOption;
  /** The owner's own provider: its stored price. Null = the built-in payments. */
  own: ProviderPriceRow | null;
  gateway: string | null;
  /** How many of it (an event's tickets); everything else is one. */
  quantity: number;
}

/** `{gateway?}`: the way to pay, where the buyer picked one. */
export const gatewayBody = validator('json', value => {
  const gateway = (value as {gateway?: unknown} | null)?.gateway;
  return {gateway: typeof gateway === 'string' && /^[a-z0-9_-]{1,40}$/.test(gateway) ? gateway : null};
});

/** What `priceKey` costs now and how it is paid, or the answer that stops it (choose a way to pay, not for sale). */
export async function wayToPay(c: Context, db: PrismaClient, priceKey: string, chosen: string | null, quantity = 1): Promise<Way | Response> {
  const t = answerIn(c);
  const gone = () => c.json(problem('price_unavailable', t('err.sale.cant')), 409);
  const picked = await pickedProvider(db);
  if (picked && quantity > maxPerSale(picked.provider)) return c.json(problem('one_at_a_time', t('err.sale.one')), 409);
  let own: ProviderPriceRow | null = null;
  let price: PriceOption | undefined;
  if (picked) {
    const row = picked.mode
      ? await db.providerPrice.findFirst({
          where: {provider: picked.provider, mode: picked.mode, key: priceKey, archivedAt: null},
          select: {id: true, name: true, provider: true, mode: true, providerPriceId: true, amountMinor: true, currency: true, interval: true},
        })
      : null;
    if (!row || !inCurrentMode(row)) return gone();
    own = row;
    price = {key: priceKey, name: row.name, amountCents: row.amountMinor, currency: row.currency, interval: 'one_time'};
  } else {
    const catalogue = await sellingCatalogue(db, c.req.url, {need: [priceKey]});
    price = catalogue.ok ? catalogue.prices.find(p => p.key === priceKey) : undefined;
    if (!price) return gone();
  }
  let gateway = chosen;
  if (!gateway && (!picked || picked.provider === 'ezypay')) {
    const ways = picked ? await ezypayGateways() : await listGateways(c.req.url, priceKey);
    if (ways.ok && ways.data.length > 1) return c.json({...problem('choose_gateway', t('err.choosePay')), gateways: ways.data}, 409);
    if (ways.ok && ways.data.length === 1) gateway = ways.data[0]!.slug;
  }
  return {price, own, gateway, quantity};
}

/** Ezypay charges a price once: it can't be told "three of these". */
export const maxPerSale = (provider: string | null | undefined) => (provider === 'ezypay' ? 1 : 99);

type Target = {packageId: number; userId: number} | {eventSignupId: number; userId: number | null};
const targetOf = (t: Target) => ('packageId' in t ? {packageId: t.packageId, userId: t.userId} : {eventSignupId: t.eventSignupId, userId: t.userId});

/**
 * The sale of this attempt, in the caller's transaction and behind the caller's lock: the one still open for the same
 * price and way to pay (a second click, the page opened again), else a new one.
 */
export async function takeSale(tx: Prisma.TransactionClient, target: Target, way: Way, o: {title: string; email: string | null}): Promise<number> {
  const {price, own, gateway} = way;
  const amountMinor = price.amountCents * way.quantity;
  const open = await tx.sale.findFirst({
    where: {
      ...targetOf(target), status: 'OPEN', priceKey: price.key, amountMinor, currency: price.currency, gateway, createdAt: {gt: new Date(Date.now() - REUSE_MS)},
      ...(own ? {providerCheckouts: {some: {status: 'open', priceId: own.id}}} : {providerCheckouts: {none: {}}}),
    },
    orderBy: {id: 'desc'},
    select: {id: true},
  });
  if (open) return open.id;
  const sale = await tx.sale.create({
    data: {
      ...targetOf(target), kind: 'packageId' in target ? 'PACKAGE' : 'EVENT', title: o.title, email: o.email, priceKey: price.key, amountMinor, currency: price.currency, gateway,
    },
    select: {id: true},
  });
  // At the owner's own provider: its checkout row with it, so a payment always finds its sale.
  if (own) {
    const row = await tx.providerCheckout.create({
      data: {saleId: sale.id, userId: target.userId, priceId: own.id, provider: own.provider, mode: own.mode},
      select: {id: true},
    });
    await tx.sale.update({where: {id: sale.id}, data: {checkoutId: bookingCheckoutId(row.id)}, select: {id: true}});
  }
  return sale.id;
}

/** Opens the sale's checkout and answers with it (201), as `POST /site-api/bookings` does. The same sale: the same checkout. */
export async function openSale(c: Context, db: PrismaClient, saleId: number, way: Way, o: {returnPath: string; buyer?: {id: number; name: string | null; email: string | null} | null; email?: string | null}): Promise<Response> {
  const t = answerIn(c);
  const failed = (status: number) => c.json(problem('checkout_failed', t('err.checkout')), status === 422 ? 422 : status === 0 ? 503 : 502);
  if (way.own) {
    const row = await db.providerCheckout.findFirst({where: {saleId, status: 'open'}, orderBy: {id: 'desc'}, select: {id: true}});
    // Never one that is over: a payment made in it would be looked for nowhere.
    if (!row) return c.json(problem('checkout_over', t('err.sale.over')), 409);
    const id = bookingCheckoutId(row.id);
    // The page itself takes the buyer back; `checkout=` closes the payment window (notifyPaymentOpener).
    const back = `${new URL(c.req.url).origin}${o.returnPath}?checkout=${id}`;
    const started = await openAtProvider(db, {checkoutId: row.id, price: way.own, quantity: way.quantity, gateway: way.gateway, successUrl: back, cancelUrl: back});
    if (!started.ok) {
      await failSale(db, id);
      return failed(started.status);
    }
    return c.json({checkout: {id, mode: way.own.mode, embedded: started.step, redirectUrl: null}}, 201);
  }
  const email = o.buyer?.email ?? o.email;
  const started = await createCheckout(c.req.url, {
    price: way.price.key,
    ...(way.quantity > 1 ? {quantity: way.quantity} : {}),
    successPath: o.returnPath,
    cancelPath: o.returnPath,
    metadata: {saleId: String(saleId)},
    // One checkout per sale: a retry gets the same one, never a second charge.
    idempotencyKey: `sale-checkout-${String(saleId).padStart(8, '0')}`,
    ...(o.buyer ? {customerRef: String(o.buyer.id), ...(o.buyer.name ? {name: o.buyer.name} : {})} : {}),
    ...(email ? {email} : {}),
    ...(way.gateway ? {gateway: way.gateway} : {}),
  });
  if (!started.ok) {
    // Nothing was opened: the next try is a new sale. Were this one paid after all, its payment still finds it.
    await db.sale.updateMany({where: {id: saleId, status: 'OPEN', checkoutId: null}, data: {status: 'FAILED'}});
    return failed(started.status);
  }
  const {id, mode, embedded, paid} = started.data;
  await db.sale.updateMany({where: {id: saleId, checkoutId: null}, data: {checkoutId: id}});
  return c.json({checkout: {id, mode, embedded: embedded ?? null, redirectUrl: paid ? `${o.returnPath}?checkout=${encodeURIComponent(id)}` : `/checkout/?id=${encodeURIComponent(id)}`}}, 201);
}

/**
 * What became of this checkout, asked where the money is, and recorded: the Preview gets no events, and a live one may still
 * be on its way. A provider that doesn't answer: what is recorded.
 */
export async function confirmSale(c: Context, db: PrismaClient, checkoutId: string): Promise<SaleStatus> {
  const stored = async () => ((await db.sale.findUnique({where: {checkoutId}, select: {status: true}}))?.status.toLowerCase() ?? 'open') as SaleStatus;
  const before = await stored();
  if (before === 'paid' || before === 'refunded') return before;
  try {
    const own = /^ppc_(\d{1,9})$/.exec(checkoutId);
    if (own) {
      const row = await db.providerCheckout.findUnique({where: {id: Number(own[1])}, select: checkoutSelect});
      if (row) await confirmProviderCheckout(db, row);
    } else {
      const found = await getCheckout(c.req.url, checkoutId);
      if (found.ok && found.data.status === 'paid') {
        const event: PaymentEventInfo = {id: `confirm_${checkoutId}`, type: 'checkout.paid', mode: found.data.mode, createdAt: new Date().toISOString(), source: 'confirm'};
        await paymentHooks.onCheckoutPaid?.(found.data, event);
      } else if (found.ok && (found.data.status === 'failed' || found.data.status === 'expired')) await failSale(db, checkoutId);
    }
  } catch (error) {
    // The payment stands where it was made; the event (or the next look) records it.
    console.error(`[sales] confirm: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
  }
  return stored();
}

/** Before asking for money again: the target's checkouts still open are asked about first (the newest three). True: one was paid. */
export async function confirmOpenSales(c: Context, db: PrismaClient, target: Target): Promise<boolean> {
  const open = await db.sale.findMany({
    where: {...targetOf(target), status: 'OPEN', checkoutId: {not: null}, createdAt: {gt: new Date(Date.now() - 2 * 86_400_000)}},
    orderBy: {id: 'desc'},
    select: {checkoutId: true},
    take: 3,
  });
  return (await Promise.all(open.map(s => confirmSale(c, db, s.checkoutId!)))).includes('paid');
}

/** `?checkout=` as a payment's return address carries it; anything else is no checkout. */
export const checkoutParam = (value: string | undefined): string | null => (value && /^(?:pcs_[A-Za-z0-9]{8,64}|ppc_\d{1,9})$/.test(value) ? value : null);
