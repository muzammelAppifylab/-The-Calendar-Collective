import {app} from '../../../src/server/app';
import {getDb} from '../../../src/platform/db';
import {resetWebhookLimitForTests, signTimestamped} from '../../../src/platform/payment-providers';
import type {Checkout, PaymentHooks} from '../../../src/platform/payments';
import {inRequestScope} from '../../../src/platform/request-scope';
import {paymentHooks} from '../../../src/server/payments-hooks';
import {env} from './cloudflare-workers';
import {db, ORIGIN} from './harness';

/**
 * Money in tests: the platform's built-in payments and the owner's own Stripe, both answered by a small fake of their HTTP
 * APIs. Nothing is ever paid by a test's own request: `payPlatform` / `payStripe` play the buyer, and the site only learns
 * of it the way it does live (a signed event, or the buyer's page asking again).
 */
const PAYMENTS = 'https://platform.example.test/api/site/v1/payments';
const STRIPE = 'https://api.stripe.com/v1';
const KEYS = {STRIPE_SECRET_KEY: 'sk_test_fakeStripeKey0001', STRIPE_WEBHOOK_SECRET: 'whsec_fakeStripeSigningSecret'};
const vars = env as Record<string, string | undefined>;

export type FakePrice = {key: string; name: string; amountCents: number; currency: string; interval?: string; trialDays?: number};
interface Session {
  id: string;
  ref: string;
  status: 'open' | 'complete' | 'expired';
  paid: boolean;
  pi: string;
  /** How many of the price. */
  quantity: number;
  /** Only a part of it went back so far. */
  partly?: boolean;
}

export const money = {
  prices: [] as FakePrice[],
  gateways: [{slug: 'card', name: 'Card'}] as {slug: string; name: string}[],
  checkouts: new Map<string, Checkout>(),
  /** Idempotency key → checkout id. */
  keys: new Map<string, string>(),
  sessions: new Map<string, Session>(),
  /** Every start of a payment (a repeat with the same key answers the first one, and is not counted). */
  started: 0,
  /** `down`: no payment can be started. */
  down: false,
  n: 0,
};
const seq = () => String(++money.n).padStart(8, '0');
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

function platform(method: string, path: string, headers: Headers, body: string): Response | null {
  if (method === 'GET' && path === '') return json(200, {data: {mode: 'test', ready: true, prices: money.prices.map(p => ({description: null, interval: 'one_time', intervalCount: 1, trialDays: 0, ...p}))}});
  if (method === 'GET' && path.startsWith('/checkout/gateways')) return json(200, {data: {gateways: money.gateways}});
  if (method === 'POST' && path === '/checkout') {
    if (money.down) return json(503, {errors: [{code: 'E_DOWN'}]});
    const b = JSON.parse(body) as {price: string; metadata?: Record<string, string>; customerRef?: string; email?: string; quantity?: number; idempotencyKey?: string};
    const quantity = b.quantity ?? 1;
    const key = headers.get('idempotency-key') ?? b.idempotencyKey;
    const price = money.prices.find(p => p.key === b.price);
    if (!price) return json(422, {errors: [{code: 'E_PRICE'}]});
    let id = key ? money.keys.get(key) : undefined;
    if (!id) {
      id = `pcs_platform${seq()}`;
      money.started += 1;
      if (key) money.keys.set(key, id);
      money.checkouts.set(id, {
        id, mode: 'test', status: 'open', price: price.key, quantity, email: b.email ?? null, amountCents: price.amountCents * quantity, currency: price.currency,
        paidAt: null, subscription: null, metadata: b.metadata ?? {}, customerRef: b.customerRef ?? null,
      });
    }
    return json(201, {data: {id, mode: 'test', embedded: {kind: 'window', gateway: 'card', checkoutUrl: `https://platform.example.test/pay/${id}`, returnUrl: `${ORIGIN}/thanks/`}}});
  }
  const one = /^\/checkout\/(pcs_[A-Za-z0-9]+)$/.exec(path);
  if (method === 'GET' && one) {
    const c = money.checkouts.get(one[1]!);
    return c ? json(200, {data: c}) : json(404, {errors: [{code: 'E_NOT_FOUND'}]});
  }
  return null;
}

/** The charge behind a session's payment. */
export const chargeOf = (s: {pi: string}) => `ch_${s.pi.replace('pi_', '')}`;

function stripe(method: string, path: string, headers: Headers, body: string): Response {
  if (method === 'POST' && path === '/checkout/sessions') {
    if (money.down) return json(500, {error: {code: 'down'}});
    const key = headers.get('idempotency-key') ?? '';
    let id = money.keys.get(key);
    if (!id) {
      id = `cs_test_${seq()}`;
      money.started += 1;
      money.keys.set(key, id);
      money.sessions.set(id, {id, ref: new URLSearchParams(body).get('client_reference_id') ?? '', status: 'open', paid: false, pi: `pi_fake${seq()}`, quantity: Number(new URLSearchParams(body).get('line_items[0][quantity]') ?? 1)});
    }
    return json(200, {id, url: `https://checkout.stripe.com/c/pay/${id}`, livemode: false});
  }
  const one = /^\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)$/.exec(path);
  const s = one ? money.sessions.get(one[1]!) : undefined;
  if (method === 'GET' && s) {
    return json(200, {id: s.id, object: 'checkout.session', livemode: false, mode: 'payment', status: s.status, payment_status: s.paid ? 'paid' : 'unpaid', client_reference_id: s.ref, metadata: {ref: s.ref}, payment_intent: s.pi, customer: null});
  }
  const charge = /^\/charges\/(ch_[A-Za-z0-9]+)$/.exec(path);
  const paid = charge ? [...money.sessions.values()].find(x => chargeOf(x) === charge[1]) : undefined;
  if (method === 'GET' && paid) return json(200, {id: charge![1], object: 'charge', livemode: false, refunded: !paid.partly, amount_refunded: 1, payment_intent: paid.pi});
  return json(404, {error: {code: 'not_faked'}});
}

const before = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = typeof init?.body === 'string' ? init.body : '';
  if (url.startsWith(STRIPE)) return stripe(method, new URL(url).pathname.slice(3), new Headers(init?.headers), body);
  if (url.startsWith(PAYMENTS)) {
    const answer = platform(method, url.slice(PAYMENTS.length).replace(/\?.*$/, ''), new Headers(init?.headers), body);
    if (answer) return answer;
  }
  return before(input, init);
};

export function resetMoney() {
  money.prices = [
    {key: 'short-20', name: 'Short', amountCents: 2000, currency: 'GBP'},
    {key: 'long-50', name: 'Long', amountCents: 5000, currency: 'GBP'},
    {key: 'extra-80', name: 'Extra', amountCents: 8000, currency: 'GBP'},
  ];
  money.gateways = [{slug: 'card', name: 'Card'}];
  money.checkouts.clear();
  money.keys.clear();
  money.sessions.clear();
  money.started = 0;
  money.down = false;
  for (const name of Object.keys(KEYS)) delete vars[name];
  resetWebhookLimitForTests();
}

/** The owner's own Stripe takes the money from here on, with the same prices. */
export async function useStripe() {
  Object.assign(vars, KEYS);
  await db.providerSettings.upsert({where: {id: 1}, create: {id: 1, provider: 'stripe'}, update: {provider: 'stripe'}});
  await db.providerPrice.createMany({data: money.prices.map(p => ({key: p.key, name: p.name, provider: 'stripe', mode: 'test', providerPriceId: `price_fake${p.amountCents}`, amountMinor: p.amountCents, currency: p.currency}))});
}

async function scoped<T>(work: (ctx: unknown) => Promise<T>): Promise<T> {
  return inRequestScope(async () => {
    const pending: Promise<unknown>[] = [];
    const answer = await work({waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {}});
    while (pending.length) await pending.shift();
    await getDb()?.$disconnect();
    return answer;
  });
}

const EVENT = {mode: 'test'} as Parameters<NonNullable<PaymentHooks['onCheckoutPaid']>>[1];

/** The buyer pays at the platform; `tell`: how many times its signed event arrives (0: only the page may ask). */
export async function payPlatform(id: string, {tell = 1}: {tell?: number} = {}) {
  const c = money.checkouts.get(id)!;
  Object.assign(c, {status: 'paid', paidAt: new Date().toISOString(), email: c.email ?? 'payer@example.test'});
  for (let i = 0; i < tell; i++) await scoped(async () => paymentHooks.onCheckoutPaid!({...c}, EVENT));
}
export async function failPlatform(id: string) {
  const c = money.checkouts.get(id)!;
  c.status = 'failed';
  await scoped(async () => paymentHooks.onCheckoutFailed!({...c}, EVENT));
}
export const refundPlatform = (id: string, full = true) =>
  scoped(async () => paymentHooks.onRefund!({checkoutId: id, amountCents: 1, currency: 'GBP', full, refundedAt: new Date().toISOString()}, EVENT));

/** One signed Stripe event. */
export async function stripeSays(type: string, object: Record<string, unknown>) {
  const raw = JSON.stringify({id: `evt_test${seq()}`, type, livemode: false, data: {object}});
  const headers = {origin: 'https://hooks.provider.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json', 'stripe-signature': await signTimestamped(raw, KEYS.STRIPE_WEBHOOK_SECRET)};
  return scoped(async ctx => (await app.request(`${ORIGIN}/site-api/payment-webhooks/stripe`, {method: 'POST', headers, body: raw}, {}, ctx as never)).status);
}
/** The Stripe session behind a `ppc_<id>` checkout. */
export const sessionOf = (checkoutId: string) => [...money.sessions.values()].find(s => s.ref === checkoutId.replace('ppc_', ''))!;
export async function payStripe(checkoutId: string, {tell = 1}: {tell?: number} = {}) {
  const s = sessionOf(checkoutId);
  Object.assign(s, {status: 'complete', paid: true});
  for (let i = 0; i < tell; i++) await stripeSays('checkout.session.completed', {id: s.id, payment_status: 'paid'});
}
