import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {getDb} from '../../src/platform/db';
import {resetPaypalTokensForTests, resetWebhookLimitForTests, signTimestamped} from '../../src/platform/payment-providers';
import type {Checkout} from '../../src/platform/payments';
import {inRequestScope} from '../../src/platform/request-scope';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {confirmPaidBooking} from '../../src/server/payments-hooks';
import {resetPaypalOrderTokensForTests} from '../../src/server/payments/paypal-orders';
import {recheckProviderCheckouts} from '../../src/server/payments/provider-checkout';
import {sellingMode} from '../../src/server/payments/settings';
import {addDays} from '../../src/server/slots';
import {env} from './support/cloudflare-workers';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The owner's own payment provider for paid bookings (docs/agent/payments-providers.md), end to end: the REAL
 * Site API against a real Postgres, with Stripe, Ezypay and PayPal answered by a fake of their HTTP APIs (the
 * same way the harness fakes the platform). Every provider call is recorded, so a test can say what was sent
 * (the stored price, the idempotency key) and that a repeat sent nothing more.
 */

const PLATFORM = 'https://platform.example.test';
const STRIPE = 'https://api.stripe.com/v1';
const EZYPAY = 'https://ezypay.ezycourse.com/api/v1';
const PAYPAL = 'https://api-m.sandbox.paypal.com';

const KEYS = {
  STRIPE_SECRET_KEY: 'sk_test_fakeStripeKey0001',
  STRIPE_WEBHOOK_SECRET: 'whsec_fakeStripeSigningSecret',
  EZYPAY_SECRET_KEY: 'sk_test_fakeEzypayKey0001',
  EZYPAY_PUBLISHABLE_KEY: 'pk_test_fakeEzypayKey0001',
  EZYPAY_WEBHOOK_SECRET: 'whsec_fakeEzypaySigningSecret',
  PAYPAL_CLIENT_ID: 'fake-paypal-client-id',
  PAYPAL_CLIENT_SECRET: 'fake-paypal-client-secret',
  PAYPAL_WEBHOOK_ID: 'WH-FAKE-WEBHOOK-0001',
} as const;
type KeyName = keyof typeof KEYS;
const vars = env as Record<string, string | undefined>;
const setKeys = (provider: 'stripe' | 'ezypay' | 'paypal') => {
  for (const name of Object.keys(KEYS) as KeyName[]) if (name.startsWith(provider.toUpperCase())) vars[name] = KEYS[name];
};

// ------------------------------------------------------------------ the fake providers

interface Call {
  method: string;
  url: string;
  path: string;
  headers: Headers;
  body: string;
}
const calls: Call[] = [];
const callsTo = (prefix: string, method?: string) => calls.filter(c => c.url.startsWith(prefix) && (!method || c.method === method));

type StripeSession = {id: string; ref: string; price: string; status: 'open' | 'complete' | 'expired'; paid: boolean; pi: string};
type EzPayment = {id: string; ref: string; priceId: string; status: string; amountMinor: string; currency: string};
type PpOrder = {id: string; ref: string; amount: {currency_code: string; value: string}; status: string; captureId: string | null; captureStatus: string | null; captureAmount?: {currency_code: string; value: string}};

const fake = {
  stripeSessions: new Map<string, StripeSession>(),
  stripeCharges: new Map<string, {refunded: boolean; part?: boolean; pi: string}>(),
  ezPayments: new Map<string, EzPayment>(),
  ezEvents: new Map<string, {type: string; objectId: string}>(),
  ezGateways: [{status: 'active', gateway: {slug: 'stripe', name: 'Stripe'}}] as unknown[],
  ppOrders: new Map<string, PpOrder>(),
  ppCaptureRequests: new Map<string, string>(),
  platformCheckouts: 0,
  n: 0,
};
function resetFake() {
  calls.length = 0;
  fake.stripeSessions.clear();
  fake.stripeCharges.clear();
  fake.ezPayments.clear();
  fake.ezEvents.clear();
  fake.ezGateways = [{status: 'active', gateway: {slug: 'stripe', name: 'Stripe'}}];
  fake.ppOrders.clear();
  fake.ppCaptureRequests.clear();
  fake.platformCheckouts = 0;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const seq = () => String(++fake.n).padStart(8, '0');

function stripeSessionJson(s: StripeSession) {
  return {id: s.id, object: 'checkout.session', livemode: false, mode: 'payment', status: s.status, payment_status: s.paid ? 'paid' : 'unpaid', client_reference_id: s.ref, metadata: {ref: s.ref}, payment_intent: s.pi, customer: null};
}

function fakeStripe(method: string, path: string, body: string): Response {
  const form = new URLSearchParams(body);
  if (method === 'POST' && path === '/prices') {
    return json(200, {id: `price_fake${seq()}`, product: `prod_fake${seq()}`, unit_amount: Number(form.get('unit_amount')), currency: form.get('currency'), recurring: null, livemode: false});
  }
  if (method === 'POST' && path === '/checkout/sessions') {
    const id = `cs_test_${seq()}`;
    fake.stripeSessions.set(id, {id, ref: form.get('client_reference_id') ?? '', price: form.get('line_items[0][price]') ?? '', status: 'open', paid: false, pi: `pi_fake${seq()}`});
    return json(200, {id, url: `https://checkout.stripe.com/c/pay/${id}`, livemode: false});
  }
  const session = /^\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)$/.exec(path);
  if (method === 'GET' && session) {
    const s = fake.stripeSessions.get(session[1]!);
    return s ? json(200, stripeSessionJson(s)) : json(404, {error: {code: 'resource_missing'}});
  }
  const charge = /^\/charges\/(ch_[A-Za-z0-9]+)$/.exec(path);
  if (method === 'GET' && charge) {
    const c = fake.stripeCharges.get(charge[1]!);
    return c ? json(200, {id: charge[1], object: 'charge', livemode: false, refunded: c.refunded, amount_refunded: c.refunded ? 5000 : c.part ? 2000 : 0, currency: 'usd', payment_intent: c.pi}) : json(404, {error: {code: 'resource_missing'}});
  }
  return json(404, {error: {code: 'not_faked'}});
}

function fakeEzypay(method: string, path: string, body: string): Response {
  const b = body ? (JSON.parse(body) as Record<string, unknown>) : {};
  if (method === 'POST' && path === '/products') return json(201, {data: {product: {id: `prod_ez${seq()}`}, mode: 'test'}});
  const prices = /^\/products\/(prod_[A-Za-z0-9]+)\/prices$/.exec(path);
  if (method === 'POST' && prices) return json(201, {data: {price: {id: `price_ez${seq()}`, unitAmount: String(b.unitAmount)}, mode: 'test'}});
  if (method === 'GET' && path === '/gateways/connected') return json(200, {data: {gateways: fake.ezGateways, mode: 'test'}});
  if (method === 'POST' && path === '/payments') {
    const id = `pay_ez${seq()}`;
    fake.ezPayments.set(id, {id, ref: String((b.metadata as {ref?: string})?.ref ?? ''), priceId: String(b.priceId), status: 'pending', amountMinor: '5000', currency: 'USD'});
    return json(201, {data: {payment: {id, status: 'pending'}, checkoutUrl: `https://pay.ezypay.example/checkout/${id}`, mode: 'test'}});
  }
  const payment = /^\/payments\/(pay_[A-Za-z0-9]+)$/.exec(path);
  if (method === 'GET' && payment) {
    const p = fake.ezPayments.get(payment[1]!);
    if (!p) return json(404, {code: 'not_found'});
    return json(200, {data: {payment: {id: p.id, status: p.status, metadata: {ref: p.ref}, priceId: p.priceId, amountMinor: p.amountMinor, currency: p.currency}, mode: 'test'}});
  }
  const event = /^\/events\/(evt_[A-Za-z0-9_]+)$/.exec(path);
  if (method === 'GET' && event) {
    const e = fake.ezEvents.get(event[1]!);
    return e ? json(200, {data: {event: {id: event[1], type: e.type, mode: 'test', data: {object: {id: e.objectId}}}}}) : json(404, {code: 'not_found'});
  }
  return json(404, {code: 'not_faked'});
}

function ppOrderJson(o: PpOrder) {
  const unit: Record<string, unknown> = {reference_id: 'booking', custom_id: o.ref, amount: o.amount};
  if (o.captureId) unit.payments = {captures: [{id: o.captureId, status: o.captureStatus, amount: o.captureAmount ?? o.amount, custom_id: o.ref}]};
  return {id: o.id, status: o.status, purchase_units: [unit]};
}

function fakePaypal(method: string, path: string, headers: Headers, body: string): Response {
  if (method === 'POST' && path === '/v1/oauth2/token') {
    return headers.get('authorization') === `Basic ${btoa(`${KEYS.PAYPAL_CLIENT_ID}:${KEYS.PAYPAL_CLIENT_SECRET}`)}` ? json(200, {access_token: 'fake-access-token', expires_in: 3600}) : json(401, {name: 'invalid_client'});
  }
  if (headers.get('authorization') !== 'Bearer fake-access-token') return json(401, {name: 'AUTHENTICATION_FAILURE'});
  if (method === 'POST' && path === '/v1/notifications/verify-webhook-signature') {
    const b = JSON.parse(body) as {transmission_sig?: string; webhook_id?: string};
    return json(200, {verification_status: b.transmission_sig === 'good-signature' && b.webhook_id === KEYS.PAYPAL_WEBHOOK_ID ? 'SUCCESS' : 'FAILURE'});
  }
  if (method === 'POST' && path === '/v2/checkout/orders') {
    const b = JSON.parse(body) as {purchase_units: {custom_id: string; amount: {currency_code: string; value: string}}[]};
    const id = `ORDER${seq()}`;
    const o: PpOrder = {id, ref: b.purchase_units[0]!.custom_id, amount: b.purchase_units[0]!.amount, status: 'PAYER_ACTION_REQUIRED', captureId: null, captureStatus: null};
    fake.ppOrders.set(id, o);
    return json(200, {id, status: o.status, links: [{rel: 'self', href: `${PAYPAL}/v2/checkout/orders/${id}`}, {rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}`}]});
  }
  const capture = /^\/v2\/checkout\/orders\/([A-Z0-9]+)\/capture$/.exec(path);
  if (method === 'POST' && capture) {
    const o = fake.ppOrders.get(capture[1]!);
    if (!o) return json(404, {name: 'RESOURCE_NOT_FOUND'});
    const requestId = headers.get('paypal-request-id') ?? '';
    if (o.status === 'COMPLETED') {
      // The same request id answers the first capture again; another one is refused.
      return fake.ppCaptureRequests.get(o.id) === requestId ? json(201, ppOrderJson(o)) : json(422, {name: 'UNPROCESSABLE_ENTITY', details: [{issue: 'ORDER_ALREADY_CAPTURED'}]});
    }
    if (o.status !== 'APPROVED') return json(422, {name: 'UNPROCESSABLE_ENTITY', details: [{issue: 'ORDER_NOT_APPROVED'}]});
    o.status = 'COMPLETED';
    o.captureId = `CAP${seq()}`;
    o.captureStatus = 'COMPLETED';
    fake.ppCaptureRequests.set(o.id, requestId);
    return json(201, ppOrderJson(o));
  }
  const order = /^\/v2\/checkout\/orders\/([A-Z0-9]+)$/.exec(path);
  if (method === 'GET' && order) {
    const o = fake.ppOrders.get(order[1]!);
    return o ? json(200, ppOrderJson(o)) : json(404, {name: 'RESOURCE_NOT_FOUND'});
  }
  const cap = /^\/v2\/payments\/captures\/([A-Z0-9]+)$/.exec(path);
  if (method === 'GET' && cap) {
    const o = [...fake.ppOrders.values()].find(x => x.captureId === cap[1]);
    return o ? json(200, {id: o.captureId, status: o.captureStatus, supplementary_data: {related_ids: {order_id: o.id}}}) : json(404, {name: 'RESOURCE_NOT_FOUND'});
  }
  // A refund of a part, as PayPal answers it: `total_refunded_amount` is all that went back so far.
  const back = /^\/v2\/payments\/refunds\/([A-Z0-9]+)$/.exec(path);
  if (method === 'GET' && back) return json(200, {id: back[1], status: 'COMPLETED', amount: {currency_code: 'USD', value: '2.50'}, seller_payable_breakdown: {total_refunded_amount: {currency_code: 'USD', value: '12.50'}}});
  return json(404, {name: 'NOT_FAKED'});
}

/** The built-in payments (`src/platform/payments.ts`): its catalogue, ways to pay and checkout. */
function fakePlatformPayments(method: string, path: string): Response | null {
  if (method === 'GET' && path === '') {
    return json(200, {data: {mode: 'test', ready: true, prices: [{key: 'consult-50', name: 'Consult', description: null, amountCents: 5000, currency: 'USD', interval: 'one_time', intervalCount: 1, trialDays: 0}]}});
  }
  if (method === 'GET' && path.startsWith('/checkout/gateways')) return json(200, {data: {gateways: [{slug: 'stripe', name: 'Card'}]}});
  if (method === 'POST' && path === '/checkout') {
    fake.platformCheckouts += 1;
    const id = `pcs_platform${seq()}`;
    return json(201, {data: {id, mode: 'test', embedded: {kind: 'window', gateway: 'stripe', checkoutUrl: `https://platform.example.test/pay/${id}`, returnUrl: `${ORIGIN}/thanks/`}}});
  }
  return null;
}

const harnessFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = new Headers(init?.headers);
  const body = typeof init?.body === 'string' ? init.body : '';
  const record = (base: string) => {
    const path = new URL(url).pathname.slice(new URL(base).pathname.replace(/\/$/, '').length);
    calls.push({method, url, path, headers, body});
    return path;
  };
  if (url.startsWith(STRIPE)) {
    if (headers.get('authorization') !== `Bearer ${KEYS.STRIPE_SECRET_KEY}`) return json(401, {error: {code: 'invalid_api_key'}});
    return fakeStripe(method, record(STRIPE), body);
  }
  if (url.startsWith(EZYPAY)) {
    const auth = headers.get('authorization');
    if (auth !== `Bearer ${KEYS.EZYPAY_SECRET_KEY}` && auth !== `Bearer ${KEYS.EZYPAY_PUBLISHABLE_KEY}`) return json(401, {code: 'unauthorized'});
    return fakeEzypay(method, record(EZYPAY), body);
  }
  if (url.startsWith(PAYPAL)) return fakePaypal(method, record(PAYPAL), headers, body);
  if (url.startsWith(`${PLATFORM}/api/site/v1/payments`)) {
    const path = record(`${PLATFORM}/api/site/v1/payments`);
    const answer = fakePlatformPayments(method, path.replace(/\?.*$/, ''));
    if (answer) return answer;
  }
  return harnessFetch(input, init);
};

// ------------------------------------------------------------------ helpers

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

/** A webhook post as the provider sends it: cross-site, no cookie, no CSRF token. */
async function postWebhook(provider: string, raw: string, headers: Record<string, string>) {
  return inRequestScope(async () => {
    const pending: Promise<unknown>[] = [];
    const ctx = {waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {}};
    const res = await app.request(
      `${ORIGIN}/site-api/payment-webhooks/${provider}`,
      {method: 'POST', headers: {origin: 'https://hooks.provider.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json', ...headers}, body: raw},
      {},
      ctx as never
    );
    while (pending.length) await pending.shift();
    await getDb()?.$disconnect();
    return {status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown>};
  });
}

const stripeEvent = async (type: string, object: Record<string, unknown>, {secret = KEYS.STRIPE_WEBHOOK_SECRET, t}: {secret?: string; t?: number} = {}) => {
  const raw = JSON.stringify({id: `evt_test${seq()}`, type, livemode: false, data: {object}});
  return {raw, headers: {'stripe-signature': await signTimestamped(raw, secret, t)}};
};

async function ezypayEvent(type: string, objectId: string, {sign = true, secret = KEYS.EZYPAY_WEBHOOK_SECRET}: {sign?: boolean; secret?: string} = {}) {
  const id = `evt_ez${seq()}`;
  fake.ezEvents.set(id, {type, objectId});
  // The posted body says something else on purpose: only Ezypay's own copy (re-read by id) is used.
  const raw = JSON.stringify({id, type: 'payment.succeeded', data: {object: {id: 'pay_forged000'}}});
  return {raw, headers: sign ? {'ezy-signature': await signTimestamped(raw, secret)} : ({} as Record<string, string>)};
}

function paypalEvent(type: string, resource: Record<string, unknown>, sig = 'good-signature') {
  const raw = JSON.stringify({id: `WH-${seq()}-EVENT`, event_type: type, resource});
  return {
    raw,
    headers: {
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
      'paypal-transmission-id': `tx-${seq()}`,
      'paypal-transmission-sig': sig,
      'paypal-transmission-time': new Date().toISOString(),
    },
  };
}

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

const bookingOf = (id: number) =>
  db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true, needsRefund: true, checkoutId: true, version: true, holdExpiresAt: true}});

describe.skipIf(!DATABASE_URL)('payments at the owner’s own provider (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    for (const name of [...Object.keys(KEYS), 'PAYPAL_MODE']) delete vars[name];
    resetFake();
    resetWebhookLimitForTests();
    resetPaypalTokensForTests();
    resetPaypalOrderTokensForTests();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
  });

  /** The owner picks `provider` (its keys set), makes `consult-50` there and a LIVE appointment charging it. */
  async function sellWith(provider: 'stripe' | 'ezypay' | 'paypal', {amount = '50', currency = 'USD'} = {}) {
    setKeys(provider);
    expect((await owner.request('PUT', '/site-api/payments', {provider})).status).toBe(200);
    const made = await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount, currency, requestKey: `rk-${provider}-${seq()}-abcdefgh`});
    expect(made.status).toBe(201);
    const appt = await owner.post('/site-api/appointments/manage', {
      title: 'Paid call',
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
      questions: [],
      priceKeys: ['consult-50'],
    });
    expect(appt.status, JSON.stringify(appt.json)).toBe(201);
    calls.length = 0;
    return made.json.price as {id: number; key: string};
  }

  async function book(browser: Browser, extra: Record<string, unknown> = {}, start = slot()) {
    return browser.post('/site-api/bookings', {appointment: 'paid-call', start, timezone: 'UTC', answers: {}, priceKey: 'consult-50', ...extra});
  }

  const lastBookingId = async () => (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;

  // ---------------------------------------------------------------- the admin

  it('the owner picks a provider: a not-ready one is refused, a ready one saved; keys are only ever booleans', async () => {
    let read = await owner.get('/site-api/payments');
    expect(read.status).toBe(200);
    expect(read.json.provider).toBe('platform');
    const stripe = (read.json.providers as {provider: string; ready: boolean; secrets: {name: string; set: boolean}[]; webhookUrl: string}[]).find(p => p.provider === 'stripe')!;
    expect(stripe.ready).toBe(false);
    expect(stripe.secrets).toEqual([
      {name: 'STRIPE_SECRET_KEY', set: false},
      {name: 'STRIPE_WEBHOOK_SECRET', set: false},
    ]);
    expect(stripe.webhookUrl).toBe(`${ORIGIN}/site-api/payment-webhooks/stripe`);

    // Not ready: refused, nothing saved.
    const refused = await owner.request('PUT', '/site-api/payments', {provider: 'stripe'});
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('provider_not_ready');
    expect(await db.providerSettings.count()).toBe(0);
    // Only the secret key: still not ready (the webhook secret is required too).
    vars.STRIPE_SECRET_KEY = KEYS.STRIPE_SECRET_KEY;
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'stripe'})).status).toBe(409);
    // A publishable key pasted as the secret key: refused, and the screen says the key looks wrong.
    vars.STRIPE_SECRET_KEY = 'pk_test_notASecretKey01';
    vars.STRIPE_WEBHOOK_SECRET = KEYS.STRIPE_WEBHOOK_SECRET;
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'stripe'})).status).toBe(409);
    read = await owner.get('/site-api/payments');
    expect((read.json.providers as {provider: string; keyLooksWrong: boolean}[]).find(p => p.provider === 'stripe')!.keyLooksWrong).toBe(true);

    setKeys('stripe');
    const saved = await owner.request('PUT', '/site-api/payments', {provider: 'stripe'});
    expect(saved.status).toBe(200);
    expect(await db.providerSettings.findUniqueOrThrow({where: {id: 1}, select: {provider: true}})).toEqual({provider: 'stripe'});
    read = await owner.get('/site-api/payments');
    expect(read.json.provider).toBe('stripe');
    const ready = (read.json.providers as {provider: string; ready: boolean; mode: string}[]).find(p => p.provider === 'stripe')!;
    expect(ready).toMatchObject({ready: true, mode: 'test'});
    // Never a key's value in an answer.
    const text = JSON.stringify(read.json);
    for (const value of Object.values(KEYS)) expect(text).not.toContain(value);
    // Back to the built-in payments: always allowed.
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'platform'})).status).toBe(200);
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'bitcoin'})).status).toBe(422);
    // Audited.
    expect(await db.auditEvent.count({where: {action: 'payments_provider_changed'}})).toBe(2);
  });

  it('the screen opens read-only with site:payments:view (the demo role), and every change needs site:payments:manage', async () => {
    setKeys('stripe');
    expect((await member.get('/site-api/payments')).status).toBe(403);
    expect((await member.request('PUT', '/site-api/payments', {provider: 'stripe'})).status).toBe(403);
    await giveRole('member@example.test', 'viewer', ['site:payments:view']);
    const read = await member.get('/site-api/payments');
    expect(read.status).toBe(200);
    expect(read.json.canManage).toBe(false);
    expect((await member.request('PUT', '/site-api/payments', {provider: 'stripe'})).status).toBe(403);
    expect((await member.post('/site-api/payments/prices', {key: 'x-1', name: 'X', amount: '5', currency: 'USD', requestKey: 'rk-viewer-0123456789'})).status).toBe(403);
    expect((await member.post('/site-api/payments/prices/1/archive')).status).toBe(403);
    expect(await db.providerSettings.count()).toBe(0);
    expect(calls).toHaveLength(0);
    // The demo role (prisma/demo-login.sql) holds it; the admin role gets both.
    const sql = (await import('node:fs')).readFileSync(new URL('../../prisma/demo-login.sql', import.meta.url), 'utf8');
    expect(/JOIN "permissions" p ON p\."codename" IN \(([^)]*)\)\nWHERE r\."slug" = 'demo-read-only'/.exec(sql)?.[1]).toContain("'site:payments:view'");
  });

  it('creates a price at the picked provider with the form’s idempotency key, and stores the row', async () => {
    setKeys('stripe');
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'stripe'})).status).toBe(200);
    // A bad amount: refused before any call.
    const bad = await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '50.505', currency: 'USD', requestKey: 'rk-stripe-0123456789'});
    expect(bad.status).toBe(422);
    expect((bad.json.fields as Record<string, string>).amount).toMatch(/decimals/);
    expect(calls).toHaveLength(0);

    const made = await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '49.50', currency: 'usd', requestKey: 'rk-stripe-0123456789'});
    expect(made.status).toBe(201);
    const create = callsTo(STRIPE, 'POST');
    expect(create).toHaveLength(1);
    expect(create[0]!.path).toBe('/prices');
    expect(create[0]!.headers.get('idempotency-key')).toBe('price:rk-stripe-0123456789');
    expect(new URLSearchParams(create[0]!.body).get('unit_amount')).toBe('4950');
    const row = await db.providerPrice.findFirstOrThrow({select: {key: true, provider: true, mode: true, amountMinor: true, currency: true, providerPriceId: true, interval: true}});
    expect(row).toMatchObject({key: 'consult-50', provider: 'stripe', mode: 'test', amountMinor: 4950, currency: 'USD', interval: 'one_time'});
    expect(row.providerPriceId).toMatch(/^price_fake/);
    expect(made.json.price).toMatchObject({key: 'consult-50', amountMinor: 4950, sellsNow: true});

    // The same key while it sells: refused, and Stripe is not called for nothing.
    expect((await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '60', currency: 'USD', requestKey: 'rk-stripe-9999999999'})).status).toBe(409);
    expect(callsTo(STRIPE, 'POST')).toHaveLength(1);
    // Archived, its key takes the new amount.
    const id = (made.json.price as {id: number}).id;
    expect((await owner.post(`/site-api/payments/prices/${id}/archive`)).status).toBe(200);
    expect((await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '60', currency: 'USD', requestKey: 'rk-stripe-9999999999'})).status).toBe(201);
    expect(await db.providerPrice.count({where: {key: 'consult-50', archivedAt: null}})).toBe(1);

    // Ezypay: its product and price, each with a key made from the form's.
    setKeys('ezypay');
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'ezypay'})).status).toBe(200);
    expect((await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '50', currency: 'USD', requestKey: 'rk-ezypay-0123456789'})).status).toBe(201);
    expect(callsTo(EZYPAY, 'POST').map(c => [c.path.replace(/prod_ez\d+/, 'prod_…'), c.headers.get('idempotency-key')])).toEqual([
      ['/products', 'price:rk-ezypay-0123456789:product'],
      ['/products/prod_…/prices', 'price:rk-ezypay-0123456789:price'],
    ]);
    // PayPal: one-time payments are Orders, which take the amount: the row is the price (no call).
    setKeys('paypal');
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'paypal'})).status).toBe(200);
    const before = calls.length;
    expect((await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '50', currency: 'USD', requestKey: 'rk-paypal-0123456789'})).status).toBe(201);
    expect(calls.length).toBe(before);
    expect(await db.providerPrice.findFirstOrThrow({where: {provider: 'paypal'}, select: {amountMinor: true, providerPriceId: true}})).toEqual({amountMinor: 5000, providerPriceId: null});
  });

  // ---------------------------------------------------------------- checkout

  it('a booking checkout starts from the STORED price: anything the browser sends about money is ignored', async () => {
    const price = await sellWith('stripe');
    const answer = await book(member, {amount: 1, amountCents: 1, amountMinor: 1, currency: 'EUR', providerPriceId: 'price_evil000001', price: 'price_evil000001'});
    expect(answer.status, JSON.stringify(answer.json)).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, bookingId: true, priceId: true, status: true, providerRef: true, provider: true, mode: true}});
    expect(checkout).toMatchObject({bookingId: id, priceId: price.id, status: 'open', provider: 'stripe', mode: 'test'});
    expect(await bookingOf(id)).toMatchObject({status: 'PENDING_PAYMENT', checkoutId: `ppc_${checkout.id}`});
    // What went to Stripe: the stored price's id, our ref, `checkout:<id>`, and never an amount or a currency.
    const sent = callsTo(STRIPE, 'POST');
    expect(sent).toHaveLength(1);
    const form = new URLSearchParams(sent[0]!.body);
    const stored = await db.providerPrice.findUniqueOrThrow({where: {id: price.id}, select: {providerPriceId: true}});
    expect(form.get('line_items[0][price]')).toBe(stored.providerPriceId);
    expect(form.get('client_reference_id')).toBe(String(checkout.id));
    expect(sent[0]!.headers.get('idempotency-key')).toBe(`checkout:${checkout.id}`);
    expect([...form.keys()].filter(k => /amount|currency|unit/.test(k))).toEqual([]);
    expect(form.get('success_url')).toBe(`${ORIGIN}/thanks-provider/?ref=${checkout.id}&checkout=ppc_${checkout.id}&session_id={CHECKOUT_SESSION_ID}`);
    // Cancelled at Stripe: back to the booking page, with `checkout=` so the payment window closes itself.
    expect(form.get('cancel_url')).toBe(`${ORIGIN}/book/paid-call/?checkout=ppc_${checkout.id}`);
    // The answer the booking page opens with openCheckout().
    expect(answer.json.checkout).toMatchObject({id: `ppc_${checkout.id}`, ref: checkout.id, provider: 'stripe', mode: 'test', embedded: {kind: 'window', gateway: 'stripe', checkoutUrl: `https://checkout.stripe.com/c/pay/${checkout.providerRef}`}});

    // A key the provider doesn't sell (archived): refused before any hold is made.
    await db.providerPrice.updateMany({data: {archivedAt: new Date()}});
    const member2 = await signedIn(app, 'member2@example.test', undefined, '203.0.113.4');
    const refused = await book(member2, {}, slot(12));
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('price_unavailable');
    expect(await db.booking.count()).toBe(1);
  });

  it('the same booking attempt again gets the same checkout, never a second one', async () => {
    await sellWith('stripe');
    const key = {'idempotency-key': 'provider-retry-key-0123456789'};
    const body = {appointment: 'paid-call', start: slot(), timezone: 'UTC', answers: {}, priceKey: 'consult-50'};
    const first = await member.request('POST', '/site-api/bookings', body, key);
    const again = await member.request('POST', '/site-api/bookings', body, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect((again.json.checkout as {id: string}).id).toBe((first.json.checkout as {id: string}).id);
    expect(await db.providerCheckout.count()).toBe(1);
    // Stripe was asked twice with the same key: it answers the same session, nothing charged twice.
    expect(new Set(callsTo(STRIPE, 'POST').map(c => c.headers.get('idempotency-key')))).toEqual(new Set([`checkout:${(first.json.checkout as {ref: number}).ref}`]));
  });

  it('Stripe: the thanks page and the webhook each confirm, the booking is confirmed ONCE, a repeated event is ignored', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});

    // Not paid yet: the confirm says open, nothing changes.
    let thanks = await member.get(`/site-api/provider-checkout/${checkout.id}`);
    expect(thanks.status).toBe(200);
    expect((thanks.json.checkout as {status: string}).status).toBe('open');
    expect((await bookingOf(id)).status).toBe('PENDING_PAYMENT');
    // Someone else's checkout: not found.
    const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    expect((await other.get(`/site-api/provider-checkout/${checkout.id}`)).status).toBe(404);

    // Paid at Stripe. The thanks page confirms (re-read from Stripe).
    fake.stripeSessions.get(checkout.providerRef!)!.status = 'complete';
    fake.stripeSessions.get(checkout.providerRef!)!.paid = true;
    thanks = await member.get(`/site-api/provider-checkout/${checkout.id}`);
    expect((thanks.json.checkout as {status: string}).status).toBe('paid');
    expect(thanks.json.booking).toMatchObject({status: 'CONFIRMED'});
    const confirmed = await bookingOf(id);
    expect(confirmed).toMatchObject({status: 'CONFIRMED', needsRefund: false, holdExpiresAt: null});
    expect(await db.providerCheckout.findUniqueOrThrow({where: {id: checkout.id}, select: {status: true, providerPaymentId: true}})).toMatchObject({status: 'paid', providerPaymentId: expect.stringMatching(/^pi_fake/)});
    expect((await db.bookingHost.findFirstOrThrow({where: {bookingId: id}, select: {active: true, holdUntil: true}}))).toEqual({active: true, holdUntil: null});

    // The webhook arrives after: verified, recorded, nothing more happens to the booking.
    const reads = callsTo(STRIPE, 'GET').length;
    const event = await stripeEvent('checkout.session.completed', {id: checkout.providerRef, object: 'checkout.session', payment_status: 'paid'});
    const hook = await postWebhook('stripe', event.raw, event.headers);
    expect(hook.status).toBe(200);
    expect(await db.providerEvent.count()).toBe(1);
    // Already settled: answered from the row, no second read, the booking unchanged.
    expect(callsTo(STRIPE, 'GET').length).toBe(reads);
    expect(await bookingOf(id)).toEqual(confirmed);
    // The same event again (providers send more than once): ignored.
    expect((await postWebhook('stripe', event.raw, event.headers)).status).toBe(200);
    expect(await db.providerEvent.count()).toBe(1);
    expect(await bookingOf(id)).toEqual(confirmed);
    // And the thanks page again: the same answer, no provider call.
    expect(((await member.get(`/site-api/provider-checkout/${checkout.id}`)).json.checkout as {status: string}).status).toBe('paid');
    expect(callsTo(STRIPE, 'GET').length).toBe(reads);
  });

  it('a guest pays without an account, when the owner allows it: the browser that booked sees it, nobody else', async () => {
    await sellWith('stripe');
    const guest = new Browser(app, '198.51.100.21');
    const who = {firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test'};
    expect((await book(guest, who)).json.error).toBe('sign_in_required');
    expect((await owner.request('PUT', '/site-api/booking-settings', {guestPayEnabled: true})).status).toBe(200);
    const made = await book(guest, who);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const id = await lastBookingId();
    const ref = (made.json.checkout as {ref: number}).ref;
    // The claim is an http-only cookie, never in the answer.
    const claim = made.headers.getSetCookie().find(line => line.startsWith('bk_claim='))!;
    expect(claim).toMatch(/HttpOnly; SameSite=Lax; Secure$/);
    expect(JSON.stringify(made.json)).not.toContain(claim.split(/[=;]/)[1]!);

    // The checkout page and the thanks page are that browser's only.
    expect((await guest.get(`/site-api/provider-checkout/${ref}`)).json.booking).toMatchObject({status: 'PENDING_PAYMENT'});
    expect((await new Browser(app, '198.51.100.22').get(`/site-api/provider-checkout/${ref}`)).status).toBe(401);
    expect((await member.get(`/site-api/provider-checkout/${ref}`)).status).toBe(404);
    const forged = new Browser(app, '198.51.100.23');
    forged.jar.set('bk_claim', `${id}.${'A'.repeat(43)}`);
    expect((await forged.get(`/site-api/provider-checkout/${ref}`)).status).toBe(401);

    // Somebody else typing the same address doesn't let the running hold go; the same browser may start again.
    expect((await book(new Browser(app, '198.51.100.24'), who, slot(14))).status).toBe(409);
    expect((await bookingOf(id)).status).toBe('PENDING_PAYMENT');

    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});
    Object.assign(fake.stripeSessions.get(checkout.providerRef!)!, {status: 'complete', paid: true});
    const thanks = await guest.get(`/site-api/provider-checkout/${ref}`);
    expect(thanks.json.booking).toMatchObject({status: 'CONFIRMED'});
    expect(await bookingOf(id)).toMatchObject({status: 'CONFIRMED', needsRefund: false});
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {userId: true, email: true}})).toEqual({userId: null, email: 'maria@example.test'});
  });

  it('Stripe: the webhook confirms before the thanks page; a refund is re-read and recorded', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});
    // A forged "completed" for an unpaid session: the re-read says unpaid, so nothing is confirmed.
    const early = await stripeEvent('checkout.session.completed', {id: checkout.providerRef, payment_status: 'paid'});
    const res = await postWebhook('stripe', early.raw, early.headers);
    expect(res.status).toBe(500); // not confirmed yet: Stripe sends it again later
    expect(await db.providerEvent.count()).toBe(0); // so the retry runs
    expect((await bookingOf(id)).status).toBe('PENDING_PAYMENT');

    const s = fake.stripeSessions.get(checkout.providerRef!)!;
    s.status = 'complete';
    s.paid = true;
    expect((await postWebhook('stripe', early.raw, early.headers)).status).toBe(200);
    expect((await bookingOf(id)).status).toBe('CONFIRMED');
    expect(((await member.get(`/site-api/provider-checkout/${checkout.id}`)).json.checkout as {status: string}).status).toBe('paid');

    // Part of it back: still paid, and cancelling later still owes the rest.
    fake.stripeCharges.set('ch_fake0000001', {refunded: false, part: true, pi: s.pi});
    const part = await stripeEvent('charge.refunded', {id: 'ch_fake0000001', refunded: false});
    expect((await postWebhook('stripe', part.raw, part.headers)).status).toBe(200);
    expect(await db.providerCheckout.findUniqueOrThrow({where: {id: checkout.id}, select: {status: true}})).toEqual({status: 'paid'});
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {refundedAt: true, partRefundMinor: true, partRefundCurrency: true}})).toEqual({refundedAt: null, partRefundMinor: 2000, partRefundCurrency: 'USD'});

    // A refund made in Stripe's dashboard: the charge is re-read, the checkout says refunded.
    fake.stripeCharges.set('ch_fake0000001', {refunded: true, pi: s.pi});
    const refund = await stripeEvent('charge.refunded', {id: 'ch_fake0000001', refunded: true});
    expect((await postWebhook('stripe', refund.raw, refund.headers)).status).toBe(200);
    expect(await db.providerCheckout.findUniqueOrThrow({where: {id: checkout.id}, select: {status: true}})).toEqual({status: 'refunded'});
    expect((await db.booking.findUniqueOrThrow({where: {id}, select: {refundedAt: true}})).refundedAt).not.toBeNull();
    expect(callsTo(STRIPE, 'GET').some(c => c.path === '/charges/ch_fake0000001')).toBe(true);
  });

  it('Stripe: a slow payment that fails frees the time and is answered once; one that is paid after all stays paid', async () => {
    await sellWith('stripe');
    const start = async (hour: number) => {
      expect((await book(member, {}, slot(hour))).status).toBe(201);
      return {id: await lastBookingId(), ...(await db.providerCheckout.findFirstOrThrow({orderBy: {id: 'desc'}, select: {providerRef: true}}))};
    };
    const first = await start(10);
    // Complete and not paid yet: how a bank debit looks until it is decided.
    fake.stripeSessions.get(first.providerRef!)!.status = 'complete';
    const waiting = await stripeEvent('checkout.session.completed', {id: first.providerRef, payment_status: 'unpaid'});
    expect((await postWebhook('stripe', waiting.raw, waiting.headers)).status).toBe(200);
    expect((await bookingOf(first.id)).status).toBe('PENDING_PAYMENT');
    const failed = await stripeEvent('checkout.session.async_payment_failed', {id: first.providerRef, payment_status: 'unpaid'});
    expect((await postWebhook('stripe', failed.raw, failed.headers)).status).toBe(200);
    expect((await bookingOf(first.id)).status).toBe('CANCELLED');
    expect(await db.providerCheckout.findFirstOrThrow({where: {providerRef: first.providerRef}, select: {status: true}})).toEqual({status: 'failed'});
    const reads = callsTo(STRIPE, 'GET').length;
    expect((await postWebhook('stripe', failed.raw, failed.headers)).status).toBe(200);
    expect(callsTo(STRIPE, 'GET')).toHaveLength(reads);

    const second = await start(12);
    Object.assign(fake.stripeSessions.get(second.providerRef!)!, {status: 'complete', paid: true});
    const wrong = await stripeEvent('checkout.session.async_payment_failed', {id: second.providerRef, payment_status: 'unpaid'});
    expect((await postWebhook('stripe', wrong.raw, wrong.headers)).status).toBe(200);
    expect((await bookingOf(second.id)).status).toBe('CONFIRMED');
  });

  it('an event is written down only once it is done: until then its retry runs it', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const {providerRef} = await db.providerCheckout.findFirstOrThrow({select: {providerRef: true}});
    Object.assign(fake.stripeSessions.get(providerRef!)!, {status: 'complete', paid: true});
    const paid = await stripeEvent('checkout.session.completed', {id: providerRef, payment_status: 'paid'});
    // What was written down at the moment the payment is read again: nothing, so a run cut off there is not lost.
    const seen: number[] = [];
    const outer = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes('/checkout/sessions/')) seen.push(await db.providerEvent.count());
      return outer(input, init);
    };
    try {
      // The same event twice at once: confirmed once.
      const both = await Promise.all([postWebhook('stripe', paid.raw, paid.headers), postWebhook('stripe', paid.raw, paid.headers)]);
      expect(both.map(r => r.status)).toEqual([200, 200]);
    } finally {
      globalThis.fetch = outer;
    }
    expect(seen[0]).toBe(0);
    expect(await bookingOf(id)).toMatchObject({status: 'CONFIRMED', needsRefund: false});
    expect(await db.providerEvent.count()).toBe(1);
  });

  it('webhooks: a bad, a stale or a missing signature is 400 and changes nothing; a good one is accepted cross-site with no CSRF token', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});
    const s = fake.stripeSessions.get(checkout.providerRef!)!;
    s.status = 'complete';
    s.paid = true;
    const object = {id: checkout.providerRef, payment_status: 'paid'};
    const wrong = await stripeEvent('checkout.session.completed', object, {secret: 'whsec_notTheSecret'});
    expect((await postWebhook('stripe', wrong.raw, wrong.headers)).status).toBe(400);
    const stale = await stripeEvent('checkout.session.completed', object, {t: Math.floor(Date.now() / 1000) - 600});
    expect((await postWebhook('stripe', stale.raw, stale.headers)).status).toBe(400);
    expect((await postWebhook('stripe', wrong.raw, {})).status).toBe(400);
    // A body changed after signing.
    const good = await stripeEvent('checkout.session.completed', object);
    expect((await postWebhook('stripe', good.raw.replace('"paid"', '"paid" '), good.headers)).status).toBe(400);
    expect(await db.providerEvent.count()).toBe(0);
    expect(callsTo(STRIPE, 'GET')).toHaveLength(0); // nothing re-read for a refused post
    expect((await bookingOf(id)).status).toBe('PENDING_PAYMENT');
    // The good one: accepted without a CSRF token, from another origin.
    expect((await postWebhook('stripe', good.raw, good.headers)).status).toBe(200);
    expect((await bookingOf(id)).status).toBe('CONFIRMED');

    // PayPal: PayPal's own check says no → 400. Ezypay: a bad signature → 400, no re-read.
    setKeys('paypal');
    const pp = paypalEvent('CHECKOUT.ORDER.APPROVED', {id: 'ORDER99999999'}, 'forged-signature');
    expect((await postWebhook('paypal', pp.raw, pp.headers)).status).toBe(400);
    const ppStale = paypalEvent('CHECKOUT.ORDER.APPROVED', {id: 'ORDER99999999'});
    const verifies = callsTo(PAYPAL).filter(c => c.path.includes('verify')).length;
    expect((await postWebhook('paypal', ppStale.raw, {...ppStale.headers, 'paypal-transmission-time': new Date(Date.now() - 600_000).toISOString()})).status).toBe(400);
    expect(callsTo(PAYPAL).filter(c => c.path.includes('verify')).length).toBe(verifies); // dropped before PayPal's call
    setKeys('ezypay');
    const ez = await ezypayEvent('payment.succeeded', 'pay_ez0000001', {secret: 'whsec_notTheSecret'});
    expect((await postWebhook('ezypay', ez.raw, ez.headers)).status).toBe(400);
    expect(callsTo(EZYPAY)).toHaveLength(0);
    expect(await db.providerEvent.count()).toBe(1);
  });

  it('a late payment after the time was taken: CANCELLED paid_slot_taken with needs_refund, never ignored', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const first = await lastBookingId();
    const firstCheckout = await db.providerCheckout.findFirstOrThrow({where: {bookingId: first}, select: {id: true, providerRef: true}});
    // The hold runs out while the buyer is still on Stripe's page; the cleanup frees the time.
    const past = new Date(Date.now() - 60_000);
    await db.booking.update({where: {id: first}, data: {holdExpiresAt: past}});
    await db.bookingHost.updateMany({where: {bookingId: first}, data: {holdUntil: past}});
    await runBookingCleanup(db);
    expect(await bookingOf(first)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_timeout'});

    // Someone else books and pays for the same time.
    const member2 = await signedIn(app, 'member2@example.test', undefined, '203.0.113.4');
    expect((await book(member2)).status).toBe(201);
    const second = await lastBookingId();
    const secondCheckout = await db.providerCheckout.findFirstOrThrow({where: {bookingId: second}, select: {id: true, providerRef: true}});
    Object.assign(fake.stripeSessions.get(secondCheckout.providerRef!)!, {status: 'complete', paid: true});
    expect(((await member2.get(`/site-api/provider-checkout/${secondCheckout.id}`)).json.checkout as {status: string}).status).toBe('paid');
    expect((await bookingOf(second)).status).toBe('CONFIRMED');

    // Now the first payment goes through: the money is never ignored.
    Object.assign(fake.stripeSessions.get(firstCheckout.providerRef!)!, {status: 'complete', paid: true});
    const event = await stripeEvent('checkout.session.completed', {id: firstCheckout.providerRef, payment_status: 'paid'});
    expect((await postWebhook('stripe', event.raw, event.headers)).status).toBe(200);
    expect(await bookingOf(first)).toMatchObject({status: 'CANCELLED', cancelReason: 'paid_slot_taken', needsRefund: true, checkoutId: `ppc_${firstCheckout.id}`});
    expect((await db.providerCheckout.findUniqueOrThrow({where: {id: firstCheckout.id}, select: {status: true}})).status).toBe('paid');
    // The other person keeps their time.
    expect((await bookingOf(second)).status).toBe('CONFIRMED');
    expect(await db.bookingHost.count({where: {active: true}})).toBe(1);
  });

  it('a late payment while the time is still free takes it again (the hold had run out)', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});
    const past = new Date(Date.now() - 60_000);
    await db.booking.update({where: {id}, data: {holdExpiresAt: past}});
    await db.bookingHost.updateMany({where: {bookingId: id}, data: {holdUntil: past}});
    await runBookingCleanup(db);
    expect((await bookingOf(id)).cancelReason).toBe('payment_timeout');
    Object.assign(fake.stripeSessions.get(checkout.providerRef!)!, {status: 'complete', paid: true});
    expect(((await member.get(`/site-api/provider-checkout/${checkout.id}`)).json.checkout as {status: string}).status).toBe('paid');
    expect(await bookingOf(id)).toMatchObject({status: 'CONFIRMED', cancelReason: null, needsRefund: false});
  });

  it('Ezypay: a failed payment frees the time and gives a single-use link its use back; a paid one confirms once', async () => {
    await sellWith('ezypay');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true, providerPaymentId: true}});
    expect(checkout.providerRef).toMatch(/^pay_ez/);
    // The one gateway was chosen for the buyer; the payment was asked for with the stored price and our key.
    const start = callsTo(EZYPAY, 'POST').find(c => c.path === '/payments')!;
    const sent = JSON.parse(start.body) as Record<string, unknown>;
    const stored = await db.providerPrice.findFirstOrThrow({select: {providerPriceId: true}});
    expect(sent).toMatchObject({priceId: stored.providerPriceId, metadata: {ref: String(checkout.id)}, gateway: 'stripe'});
    expect(Object.keys(sent).filter(k => /amount|currency/i.test(k))).toEqual([]);
    expect(start.headers.get('idempotency-key')).toBe(`checkout:${checkout.id}`);

    // Booked through a single-use link (its one use spent).
    const {appointmentId} = await db.booking.findUniqueOrThrow({where: {id}, select: {appointmentId: true}});
    const link = await db.oneOffLink.create({data: {appointmentId, tokenHash: 'b'.repeat(64), maxUses: 1, uses: 1, expiresAt: new Date(Date.now() + 86_400_000), createdBy: 1}, select: {id: true}});
    await db.booking.update({where: {id}, data: {oneOffLinkId: link.id}});

    // Ezypay says it failed (the posted body says "succeeded": only Ezypay's own copy counts).
    fake.ezPayments.get(checkout.providerRef!)!.status = 'failed';
    const failed = await ezypayEvent('payment.failed', checkout.providerRef!);
    expect((await postWebhook('ezypay', failed.raw, failed.headers)).status).toBe(200);
    expect(await bookingOf(id)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_failed', needsRefund: false});
    expect(await db.bookingHost.count({where: {bookingId: id, active: true}})).toBe(0);
    expect((await db.providerCheckout.findUniqueOrThrow({where: {id: checkout.id}, select: {status: true}})).status).toBe('failed');
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id: link.id}, select: {uses: true}})).uses).toBe(0);

    // The time is free: someone else books it and pays.
    const member2 = await signedIn(app, 'member2@example.test', undefined, '203.0.113.4');
    expect((await book(member2)).status).toBe(201);
    const second = await lastBookingId();
    const c2 = await db.providerCheckout.findFirstOrThrow({where: {bookingId: second}, select: {id: true, providerRef: true}});
    fake.ezPayments.get(c2.providerRef!)!.status = 'succeeded';
    const paid = await ezypayEvent('payment.succeeded', c2.providerRef!);
    expect((await postWebhook('ezypay', paid.raw, paid.headers)).status).toBe(200);
    const confirmed = await bookingOf(second);
    expect(confirmed.status).toBe('CONFIRMED');
    // The same delivery again, and an unsigned copy of it: each event once, the booking as it was.
    expect((await postWebhook('ezypay', paid.raw, paid.headers)).status).toBe(200);
    expect((await postWebhook('ezypay', paid.raw, {})).status).toBe(200);
    expect(await bookingOf(second)).toEqual(confirmed);
    expect(((await member2.get(`/site-api/provider-checkout/${c2.id}`)).json.checkout as {status: string}).status).toBe('paid');

    // A payment for another price or amount than the stored one is never taken as paid.
    expect((await book(member, {}, slot(14))).status).toBe(201);
    const third = await lastBookingId();
    const c3 = await db.providerCheckout.findFirstOrThrow({where: {bookingId: third}, select: {id: true, providerRef: true}});
    Object.assign(fake.ezPayments.get(c3.providerRef!)!, {status: 'succeeded', amountMinor: '100'});
    expect(((await member.get(`/site-api/provider-checkout/${c3.id}`)).json.checkout as {status: string}).status).toBe('open');
    expect((await bookingOf(third)).status).toBe('PENDING_PAYMENT');
  });

  it('Ezypay with several gateways: the buyer chooses first (choose_gateway), then pays with the one chosen', async () => {
    await sellWith('ezypay');
    fake.ezGateways = [
      {status: 'active', gateway: {slug: 'stripe', name: 'Stripe'}},
      {status: 'active', gateway: {slug: 'razorpay', name: 'Razorpay'}},
    ];
    const ask = await book(member);
    expect(ask.status).toBe(409);
    expect(ask.json.error).toBe('choose_gateway');
    expect(ask.json.gateways).toEqual([
      {slug: 'stripe', name: 'Stripe'},
      {slug: 'razorpay', name: 'Razorpay'},
    ]);
    expect(await db.booking.count()).toBe(0);
    expect((await book(member, {gateway: 'razorpay'})).status).toBe(201);
    expect(JSON.parse(callsTo(EZYPAY, 'POST').find(c => c.path === '/payments')!.body)).toMatchObject({gateway: 'razorpay'});
  });

  describe('the page was closed and the webhook never came', () => {
    const minutes = (n: number) => new Date(Date.now() - n * 60_000);
    /** Raw: Prisma would set `updated_at` to now. */
    const aged = (id: number, made: number, asked = made) => db.$executeRaw`UPDATE "provider_checkouts" SET "created_at" = ${minutes(made)}, "updated_at" = ${minutes(asked)} WHERE "id" = ${id}`;
    const statusOf = async (id: number) => (await db.providerCheckout.findUniqueOrThrow({where: {id}, select: {status: true}})).status;
    async function started(provider: 'stripe' | 'ezypay' | 'paypal') {
      await sellWith(provider);
      expect((await book(member)).status).toBe(201);
      const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});
      calls.length = 0;
      return {id: await lastBookingId(), checkout, ref: checkout.providerRef!};
    }

    it('Stripe: the cleanup asks, and the paid booking is confirmed once', async () => {
      const {id, checkout, ref} = await started('stripe');
      Object.assign(fake.stripeSessions.get(ref)!, {status: 'complete', paid: true});
      // Too new: the buyer is likely still on the page.
      await recheckProviderCheckouts(db);
      expect(callsTo(STRIPE)).toHaveLength(0);
      await aged(checkout.id, 10);
      await recheckProviderCheckouts(db);
      const confirmed = await bookingOf(id);
      expect(confirmed).toMatchObject({status: 'CONFIRMED', needsRefund: false});
      expect(await statusOf(checkout.id)).toBe('paid');
      await recheckProviderCheckouts(db);
      expect(callsTo(STRIPE)).toHaveLength(1);
      expect(await bookingOf(id)).toEqual(confirmed);
    });

    it('Ezypay: paid is found, a payment that failed frees the time', async () => {
      const {id, checkout, ref} = await started('ezypay');
      fake.ezPayments.get(ref)!.status = 'succeeded';
      await aged(checkout.id, 10);
      await recheckProviderCheckouts(db);
      expect((await bookingOf(id)).status).toBe('CONFIRMED');
      const member2 = await signedIn(app, 'member2@example.test', undefined, '203.0.113.4');
      expect((await book(member2, {}, slot(14))).status).toBe(201);
      const second = await db.providerCheckout.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true, providerRef: true}});
      fake.ezPayments.get(second.providerRef!)!.status = 'failed';
      await aged(second.id, 10);
      await recheckProviderCheckouts(db);
      expect(await bookingOf(await lastBookingId())).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_failed'});
    });

    it('PayPal: the money is taken while the time is held, and never after', async () => {
      const {id, checkout, ref} = await started('paypal');
      const captures = () => callsTo(PAYPAL, 'POST').filter(c => c.path.endsWith('/capture'));
      fake.ppOrders.get(ref)!.status = 'APPROVED';
      await db.booking.update({where: {id}, data: {holdExpiresAt: minutes(1)}});
      await aged(checkout.id, 10);
      await recheckProviderCheckouts(db);
      expect(captures()).toHaveLength(0);
      expect(await statusOf(checkout.id)).toBe('open');
      await db.booking.update({where: {id}, data: {holdExpiresAt: new Date(Date.now() + 10 * 60_000)}});
      await aged(checkout.id, 20);
      await recheckProviderCheckouts(db);
      expect(captures()).toHaveLength(1);
      expect((await bookingOf(id)).status).toBe('CONFIRMED');
    });

    it('an unpaid one is asked about now and then, and never after 3 days', async () => {
      const {id, checkout} = await started('stripe');
      const asked = async (made: number, last: number) => {
        calls.length = 0;
        await aged(checkout.id, made, last);
        await recheckProviderCheckouts(db);
        return callsTo(STRIPE).length;
      };
      expect(await asked(90, 30)).toBe(0);
      expect(await asked(300, 130)).toBe(1);
      expect(await asked(4 * 24 * 60, 4 * 24 * 60)).toBe(0);
      expect((await bookingOf(id)).status).toBe('PENDING_PAYMENT');
      // Its keys are gone, or are the other mode's: nobody is asked.
      delete vars.STRIPE_SECRET_KEY;
      expect(await asked(300, 130)).toBe(0);
      vars.STRIPE_SECRET_KEY = 'sk_live_fakeStripeKey0001';
      expect(await asked(300, 130)).toBe(0);
    });
  });

  it('"Test mode" follows whoever takes the money, never the built-in payments behind an own account', async () => {
    const selling = async () => (await new Browser(app, '203.0.113.79').get('/site-api/payments/selling')).json as {provider: string; mode: 'test' | 'live' | null};
    // The fake built-in payments are in test mode all along.
    expect(await inRequestScope(async () => sellingMode(ORIGIN, {provider: 'platform', mode: null}))).toBe('test');
    await sellWith('stripe');
    expect(await sellingMode(ORIGIN, await selling())).toBe('test');
    vars.STRIPE_SECRET_KEY = 'sk_live_fakeStripeKey0001';
    expect(await sellingMode(ORIGIN, await selling())).toBe('live');
    delete vars.STRIPE_SECRET_KEY;
    expect(await sellingMode(ORIGIN, await selling())).toBeNull();
    expect(await sellingMode(ORIGIN, null)).toBeNull();
  });

  it('PayPal: an order for the stored amount, captured once on return; a refund recorded; another amount never confirms', async () => {
    await sellWith('paypal', {amount: '50'});
    const answer = await book(member, {amount: '0.01', currency: 'EUR'});
    expect(answer.status, JSON.stringify(answer.json)).toBe(201);
    const id = await lastBookingId();
    const checkout = await db.providerCheckout.findFirstOrThrow({select: {id: true, providerRef: true}});
    const create = callsTo(PAYPAL, 'POST').find(c => c.path === '/v2/checkout/orders')!;
    const body = JSON.parse(create.body) as {intent: string; purchase_units: {custom_id: string; amount: {currency_code: string; value: string}}[]};
    expect(body.intent).toBe('CAPTURE');
    expect(body.purchase_units).toEqual([{reference_id: 'booking', custom_id: String(checkout.id), amount: {currency_code: 'USD', value: '50.00'}}]);
    expect(create.headers.get('paypal-request-id')).toBe(`checkout:${checkout.id}`);
    expect(answer.json.checkout).toMatchObject({provider: 'paypal', embedded: {kind: 'window', gateway: 'paypal', checkoutUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${checkout.providerRef}`}});

    // Not approved yet: nothing captured.
    expect(((await member.get(`/site-api/provider-checkout/${checkout.id}`)).json.checkout as {status: string}).status).toBe('open');
    expect(callsTo(PAYPAL, 'POST').filter(c => c.path.endsWith('/capture'))).toHaveLength(0);
    // The buyer approved on PayPal's page: the thanks page captures, ONCE.
    fake.ppOrders.get(checkout.providerRef!)!.status = 'APPROVED';
    expect(((await member.get(`/site-api/provider-checkout/${checkout.id}`)).json.checkout as {status: string}).status).toBe('paid');
    const captures = callsTo(PAYPAL, 'POST').filter(c => c.path.endsWith('/capture'));
    expect(captures).toHaveLength(1);
    expect(captures[0]!.headers.get('paypal-request-id')).toBe(`capture:${checkout.id}`);
    const confirmed = await bookingOf(id);
    expect(confirmed.status).toBe('CONFIRMED');
    // The webhook for the same order, twice: no second capture, the booking as it was.
    const approved = paypalEvent('CHECKOUT.ORDER.APPROVED', {id: checkout.providerRef});
    expect((await postWebhook('paypal', approved.raw, approved.headers)).status).toBe(200);
    expect((await postWebhook('paypal', approved.raw, approved.headers)).status).toBe(200);
    expect(callsTo(PAYPAL, 'POST').filter(c => c.path.endsWith('/capture'))).toHaveLength(1);
    expect(await db.providerEvent.count({where: {provider: 'paypal'}})).toBe(1);
    expect(await bookingOf(id)).toEqual(confirmed);

    // Part of it back: still paid. All of it: the capture is re-read, the checkout says refunded.
    const order = fake.ppOrders.get(checkout.providerRef!)!;
    order.captureStatus = 'PARTIALLY_REFUNDED';
    const part = paypalEvent('PAYMENT.CAPTURE.REFUNDED', {id: 'REFUND000000', links: [{rel: 'up', href: `${PAYPAL}/v2/payments/captures/${order.captureId}`}]});
    expect((await postWebhook('paypal', part.raw, part.headers)).status).toBe(200);
    expect((await db.providerCheckout.findUniqueOrThrow({where: {id: checkout.id}, select: {status: true}})).status).toBe('paid');
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {refundedAt: true, partRefundMinor: true, partRefundCurrency: true}})).toEqual({refundedAt: null, partRefundMinor: 1250, partRefundCurrency: 'USD'});
    order.captureStatus = 'REFUNDED';
    const refund = paypalEvent('PAYMENT.CAPTURE.REFUNDED', {id: 'REFUND000001', links: [{rel: 'up', href: `${PAYPAL}/v2/payments/captures/${order.captureId}`}]});
    expect((await postWebhook('paypal', refund.raw, refund.headers)).status).toBe(200);
    expect((await db.providerCheckout.findUniqueOrThrow({where: {id: checkout.id}, select: {status: true}})).status).toBe('refunded');

    // PayPal capturing another amount than the stored one: never confirmed.
    const member2 = await signedIn(app, 'member2@example.test', undefined, '203.0.113.4');
    expect((await book(member2, {}, slot(14))).status).toBe(201);
    const other = await lastBookingId();
    const c2 = await db.providerCheckout.findFirstOrThrow({where: {bookingId: other}, select: {id: true, providerRef: true}});
    const o2 = fake.ppOrders.get(c2.providerRef!)!;
    o2.status = 'APPROVED';
    o2.captureAmount = {currency_code: 'USD', value: '1.00'};
    expect(((await member2.get(`/site-api/provider-checkout/${c2.id}`)).json.checkout as {status: string}).status).toBe('open');
    expect((await bookingOf(other)).status).toBe('PENDING_PAYMENT');
  });

  it('a provider that does not answer: the hold is released, the attempt key freed, nothing left open', async () => {
    await sellWith('stripe');
    vars.STRIPE_SECRET_KEY = 'sk_test_wrongKeyForStripe01'; // Stripe answers 401
    const answer = await book(member);
    expect(answer.status).toBe(502);
    expect(answer.json.error).toBe('checkout_failed');
    expect(await db.booking.findFirstOrThrow({select: {status: true, cancelReason: true}})).toEqual({status: 'CANCELLED', cancelReason: 'payment_failed'});
    expect(await db.bookingHost.count({where: {active: true}})).toBe(0);
    expect(await db.providerCheckout.findFirstOrThrow({select: {status: true}})).toEqual({status: 'failed'});
    expect(await db.idempotencyKey.count()).toBe(0);
    // Never the key in the answer.
    expect(JSON.stringify(answer.json)).not.toContain('sk_test_');
  });

  it('the built-in payments (the default pick) work exactly as before: the platform checkout, no provider call', async () => {
    // Every provider's keys are set, but the owner never picked one.
    setKeys('stripe');
    setKeys('ezypay');
    setKeys('paypal');
    const appt = await owner.post('/site-api/appointments/manage', {
      title: 'Paid call',
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
      questions: [],
      priceKeys: ['consult-50'],
    });
    expect(appt.status).toBe(201);
    const prices = await owner.get('/site-api/appointments/prices');
    expect(prices.json).toMatchObject({provider: 'platform', prices: [{key: 'consult-50', amountCents: 5000}]});
    const answer = await book(member);
    expect(answer.status).toBe(201);
    const checkout = answer.json.checkout as {id: string; redirectUrl: string};
    expect(checkout.id).toMatch(/^pcs_platform/);
    expect(checkout.redirectUrl).toBe(`/checkout/?id=${checkout.id}`);
    expect(fake.platformCheckouts).toBe(1);
    const sent = JSON.parse(callsTo(`${PLATFORM}/api/site/v1/payments`, 'POST')[0]!.body) as Record<string, unknown>;
    const id = await lastBookingId();
    expect(sent).toMatchObject({price: 'consult-50', idempotencyKey: `booking-hold-${String(id).padStart(8, '0')}`, metadata: {bookingId: String(id)}});
    expect(callsTo(STRIPE)).toHaveLength(0);
    expect(callsTo(EZYPAY)).toHaveLength(0);
    expect(callsTo(PAYPAL)).toHaveLength(0);
    expect(await db.providerCheckout.count()).toBe(0);
    expect(await bookingOf(id)).toMatchObject({status: 'PENDING_PAYMENT', checkoutId: checkout.id});
    // Paid through the platform: the same settle confirms it.
    const memberId = await userId('member@example.test');
    const paid: Checkout = {id: checkout.id, mode: 'test', status: 'paid', price: 'consult-50', quantity: 1, email: null, amountCents: 5000, currency: 'USD', paidAt: new Date().toISOString(), subscription: null, metadata: {bookingId: String(id)}, customerRef: String(memberId)};
    expect(await confirmPaidBooking(paid)).toBe(true);
    expect((await bookingOf(id)).status).toBe('CONFIRMED');

    // Picked back explicitly: still the platform.
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'platform'})).status).toBe(200);
    const member2 = await signedIn(app, 'member2@example.test', undefined, '203.0.113.4');
    expect((await book(member2, {}, slot(14))).status).toBe(201);
    expect(fake.platformCheckouts).toBe(2);
    expect(await db.providerCheckout.count()).toBe(0);
  });

  it('switching provider: an appointment keeps charging by key, from the picked provider’s catalogue', async () => {
    await sellWith('stripe');
    // The appointment form's price list is the picked provider's.
    expect((await owner.get('/site-api/appointments/prices')).json).toMatchObject({provider: 'stripe', prices: [{key: 'consult-50', amountCents: 5000, currency: 'USD', interval: 'one_time'}]});
    // The booking page's prices (public, signed out): the picked provider's, on sale now.
    const anon = new Browser(app, '203.0.113.77');
    expect((await anon.get('/site-api/payments/selling')).json).toEqual({provider: 'stripe', mode: 'test', prices: [{key: 'consult-50', name: expect.any(String), amountCents: 5000, currency: 'USD', interval: 'one_time'}]});
    // A key the picked provider doesn't sell can't be put on an appointment.
    const made = await owner.get('/site-api/appointments/manage');
    const apptId = ((made.json.items ?? made.json.appointments) as {id: number}[])[0]!.id;
    const bad = await owner.request('PATCH', `/site-api/appointments/manage/${apptId}`, {priceKeys: ['nope-1']});
    expect(bad.status).toBe(422);
    // One it has that left the catalogue since: it stays while nothing about the prices is changed, is named when they are, and can be swapped.
    const edit = (body: object) => owner.request('PATCH', `/site-api/appointments/manage/${apptId}`, body);
    await db.appointmentPrice.updateMany({where: {appointmentId: apptId}, data: {priceKey: 'old-40'}});
    expect((await edit({title: 'Still editable'})).status).toBe(200);
    const kept = await edit({priceKeys: ['old-40', 'consult-50']});
    expect(kept.status).toBe(422);
    expect((kept.json.fields as Record<string, string>).priceKeys).toContain('old-40');
    expect((await edit({priceKeys: ['consult-50']})).status).toBe(200);
    // Switch to PayPal with the same key made there: the same appointment now books through PayPal.
    setKeys('paypal');
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'paypal'})).status).toBe(200);
    expect((await owner.post('/site-api/payments/prices', {key: 'consult-50', name: 'Consult', amount: '45', currency: 'USD', requestKey: 'rk-switch-0123456789'})).status).toBe(201);
    calls.length = 0;
    const answer = await book(member);
    expect(answer.status).toBe(201);
    expect((answer.json.checkout as {provider: string}).provider).toBe('paypal');
    expect(callsTo(STRIPE)).toHaveLength(0);
    const order = JSON.parse(callsTo(PAYPAL, 'POST').find(c => c.path === '/v2/checkout/orders')!.body) as {purchase_units: {amount: {value: string}}[]};
    expect(order.purchase_units[0]!.amount.value).toBe('45.00');
  });

  it('the picked account loses its key: nobody is charged, the screen knows, and going back to the built-in payments works', async () => {
    await sellWith('stripe');
    delete vars.STRIPE_SECRET_KEY;
    const read = await owner.get('/site-api/payments');
    expect(read.json.provider).toBe('stripe');
    expect((read.json.providers as {provider: string}[]).find(p => p.provider === 'stripe')).toMatchObject({ready: false, mode: null});
    expect((await new Browser(app, '203.0.113.78').get('/site-api/payments/selling')).json).toEqual({provider: 'stripe', mode: null, prices: []});
    // Refused before a time is held or anybody is asked for money: never a free booking.
    const refused = await book(member);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.json.checkout).toBeUndefined();
    expect(callsTo(STRIPE)).toHaveLength(0);
    expect(await db.booking.count({where: {status: 'CONFIRMED'}})).toBe(0);
    // No price can be made there, and picking it again is refused.
    expect((await owner.post('/site-api/payments/prices', {key: 'late-1', name: 'Late', amount: '5', currency: 'USD', requestKey: 'rk-lost-0123456789'})).status).toBe(409);
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'stripe'})).status).toBe(409);
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'platform'})).status).toBe(200);
    const paid = await book(member);
    expect(paid.status).toBe(201);
    expect(fake.platformCheckouts).toBe(1);
    expect(callsTo(STRIPE)).toHaveLength(0);
  });

  it('a payment already started still confirms after the owner switches back to the built-in payments', async () => {
    await sellWith('stripe');
    expect((await book(member)).status).toBe(201);
    const id = await lastBookingId();
    const session = [...fake.stripeSessions.values()][0]!;
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'platform'})).status).toBe(200);
    Object.assign(session, {status: 'complete', paid: true});
    const event = await stripeEvent('checkout.session.completed', {id: session.id, payment_status: 'paid'});
    expect((await postWebhook('stripe', event.raw, event.headers)).status).toBe(200);
    expect((await bookingOf(id)).status).toBe('CONFIRMED');
  });

  it('nobody signed out, and no other site, can change how the site is paid', async () => {
    setKeys('stripe');
    const anon = new Browser(app, '203.0.113.79');
    expect((await anon.get('/site-api/payments')).status).toBe(401);
    expect([401, 403]).toContain((await anon.request('PUT', '/site-api/payments', {provider: 'stripe'})).status);
    // The owner's own cookies, sent from another site or without the token: refused.
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'stripe'}, {origin: 'https://evil.example', 'sec-fetch-site': 'cross-site'})).status).toBe(403);
    expect((await owner.request('PUT', '/site-api/payments', {provider: 'stripe'}, {'x-csrf-token': ''})).status).toBe(403);
    expect(await db.providerSettings.count()).toBe(0);
  });
});
