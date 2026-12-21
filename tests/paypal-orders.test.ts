import {env} from 'cloudflare:workers';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  capturePaypalOrder,
  createPaypalOrder,
  getPaypalCapture,
  getPaypalOrder,
  paypalOrderState,
  resetPaypalOrderTokensForTests,
} from '../src/server/payments/paypal-orders';

/** The PayPal Orders client (src/server/payments/paypal-orders.ts), with PayPal's HTTP answered by a stub. */

const vars = env as Record<string, string | undefined>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
type Call = {url: string; init: RequestInit};
let calls: Call[] = [];
let answers: ((url: string, init: RequestInit) => Response | Promise<Response>)[] = [];

const price = {provider: 'paypal', mode: 'test', amountMinor: 5000, currency: 'USD'};
const input = {price, ref: '42', returnUrl: 'https://shop.example.test/thanks-provider/?ref=42', cancelUrl: 'https://shop.example.test/book/x/', idempotencyKey: 'checkout:42'};
const token = () => json(200, {access_token: 'tok-1', expires_in: 3600});
const order = (over: Record<string, unknown> = {}, capture?: Record<string, unknown>) => ({
  id: 'ORDER0000001',
  status: 'COMPLETED',
  purchase_units: [{custom_id: '42', amount: {currency_code: 'USD', value: '50.00'}, ...(capture ? {payments: {captures: [capture]}} : {})}],
  ...over,
});

describe('PayPal Orders client', () => {
  beforeEach(() => {
    vars.PAYPAL_CLIENT_ID = 'client-id';
    vars.PAYPAL_CLIENT_SECRET = 'client-secret-value';
    delete vars.PAYPAL_MODE;
    delete vars.SITE_PREVIEW;
    resetPaypalOrderTokensForTests();
    calls = [];
    answers = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({url, init});
      const next = answers.shift();
      if (!next) throw new Error(`unexpected call ${url}`);
      return next(url, init);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete vars.PAYPAL_CLIENT_ID;
    delete vars.PAYPAL_CLIENT_SECRET;
    delete vars.PAYPAL_MODE;
  });

  it('creates an order for the stored amount, in sandbox, with our request id and a timeout', async () => {
    answers = [token, () => json(201, {id: 'ORDER0000001', status: 'PAYER_ACTION_REQUIRED', links: [{rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER0000001'}]})];
    const res = await createPaypalOrder(input);
    expect(res).toEqual({
      ok: true,
      data: {orderId: 'ORDER0000001', step: {kind: 'window', gateway: 'paypal', checkoutUrl: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER0000001', returnUrl: input.returnUrl, cancelUrl: input.cancelUrl}},
    });
    expect(calls[0]!.url).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token');
    expect(new Headers(calls[0]!.init.headers).get('authorization')).toBe(`Basic ${btoa('client-id:client-secret-value')}`);
    expect(calls[1]!.url).toBe('https://api-m.sandbox.paypal.com/v2/checkout/orders');
    const headers = new Headers(calls[1]!.init.headers);
    expect(headers.get('authorization')).toBe('Bearer tok-1');
    expect(headers.get('paypal-request-id')).toBe('checkout:42');
    expect(calls[1]!.init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(calls[1]!.init.body));
    expect(body.intent).toBe('CAPTURE');
    expect(body.purchase_units).toEqual([{reference_id: 'booking', custom_id: '42', amount: {currency_code: 'USD', value: '50.00'}}]);
    expect(body.payment_source.paypal.experience_context).toMatchObject({return_url: input.returnUrl, cancel_url: input.cancelUrl});
  });

  it('live keys go to the live host; zero-decimal currencies have no decimals; the token is reused', async () => {
    vars.PAYPAL_MODE = 'live';
    const link = {rel: 'payer-action', href: 'https://www.paypal.com/checkoutnow?token=ORDER0000002'};
    answers = [token, () => json(201, {id: 'ORDER0000002', links: [link]}), () => json(201, {id: 'ORDER0000003', links: [link]})];
    expect((await createPaypalOrder({...input, price: {...price, mode: 'live', amountMinor: 1400, currency: 'JPY'}})).ok).toBe(true);
    expect(calls[1]!.url).toBe('https://api-m.paypal.com/v2/checkout/orders');
    expect(JSON.parse(String(calls[1]!.init.body)).purchase_units[0].amount).toEqual({currency_code: 'JPY', value: '1400'});
    expect((await createPaypalOrder({...input, price: {...price, mode: 'live'}})).ok).toBe(true);
    expect(calls.filter(c => c.url.endsWith('/oauth2/token'))).toHaveLength(1);
  });

  it('refuses before any call: no keys, another provider, the other mode, a bad amount or URL', async () => {
    delete vars.PAYPAL_CLIENT_SECRET;
    expect(await createPaypalOrder(input)).toEqual({ok: false, status: 0, code: 'not_configured'});
    vars.PAYPAL_CLIENT_SECRET = 'client-secret-value';
    expect(await createPaypalOrder({...input, price: {...price, provider: 'stripe'}})).toMatchObject({ok: false, code: 'wrong_provider'});
    expect(await createPaypalOrder({...input, price: {...price, mode: 'live'}})).toMatchObject({ok: false, code: 'mode_mismatch'});
    expect(await createPaypalOrder({...input, price: {...price, amountMinor: 0}})).toMatchObject({ok: false, code: 'invalid_input'});
    expect(await createPaypalOrder({...input, returnUrl: 'javascript:alert(1)'})).toMatchObject({ok: false, code: 'invalid_input'});
    expect(calls).toHaveLength(0);
    // A live key in the Preview: unusable there.
    vars.PAYPAL_MODE = 'live';
    vars.SITE_PREVIEW = '1';
    expect(await createPaypalOrder({...input, price: {...price, mode: 'live'}})).toMatchObject({ok: false, code: 'not_configured'});
    delete vars.SITE_PREVIEW;
  });

  it('reads an order: paid only when the order AND its capture are COMPLETED', () => {
    expect(paypalOrderState(order({}, {id: 'CAP000000001', status: 'COMPLETED', amount: {currency_code: 'USD', value: '50.00'}}))).toEqual({
      orderId: 'ORDER0000001',
      status: 'paid',
      ref: '42',
      amountMinor: 5000,
      currency: 'USD',
      captureId: 'CAP000000001',
    });
    expect(paypalOrderState(order({}, {id: 'CAP000000001', status: 'PENDING'}))?.status).toBe('open');
    expect(paypalOrderState(order({}, {id: 'CAP000000001', status: 'DECLINED'}))?.status).toBe('failed');
    expect(paypalOrderState(order({}, {id: 'CAP000000001', status: 'REFUNDED'}))?.status).toBe('refunded');
    expect(paypalOrderState(order({status: 'APPROVED'}))?.status).toBe('approved');
    expect(paypalOrderState(order({status: 'VOIDED'}))?.status).toBe('failed');
    expect(paypalOrderState(order({status: 'PAYER_ACTION_REQUIRED'}))?.status).toBe('open');
    // A capture's amount is what was charged.
    expect(paypalOrderState(order({}, {id: 'CAP000000001', status: 'COMPLETED', amount: {currency_code: 'USD', value: '1.00'}}))?.amountMinor).toBe(100);
    expect(paypalOrderState({id: 'not an id!'})).toBeNull();
  });

  it('captures with our request id; an order captured already is read instead', async () => {
    answers = [token, () => json(201, order({}, {id: 'CAP000000001', status: 'COMPLETED', amount: {currency_code: 'USD', value: '50.00'}}))];
    const res = await capturePaypalOrder('ORDER0000001', 'capture:42');
    expect(res.ok && res.data.status).toBe('paid');
    expect(calls[1]!.url).toBe('https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER0000001/capture');
    expect(new Headers(calls[1]!.init.headers).get('paypal-request-id')).toBe('capture:42');

    answers = [
      () => json(422, {name: 'UNPROCESSABLE_ENTITY', details: [{issue: 'ORDER_ALREADY_CAPTURED'}]}),
      () => json(200, order({}, {id: 'CAP000000001', status: 'COMPLETED', amount: {currency_code: 'USD', value: '50.00'}})),
    ];
    const again = await capturePaypalOrder('ORDER0000001', 'capture:42');
    expect(again.ok && again.data.status).toBe('paid');
    expect(calls.at(-1)!.url).toBe('https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER0000001');
  });

  it('fails closed: an error, a timeout, an odd answer; never a key or PayPal’s message in the answer', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    answers = [token, () => json(500, {name: 'INTERNAL_SERVER_ERROR', message: 'secret details client-secret-value'})];
    expect(await getPaypalOrder('ORDER0000001')).toEqual({ok: false, status: 500, code: 'INTERNAL_SERVER_ERROR'});
    answers = [
      () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
    ];
    expect(await getPaypalOrder('ORDER0000001')).toEqual({ok: false, status: 0, code: 'unreachable'});
    answers = [() => json(200, {id: 'ORDER0000001', status: 'COMPLETED', purchase_units: 'nope'})];
    const odd = await getPaypalOrder('ORDER0000001');
    expect(odd.ok && odd.data.status).toBe('open');
    answers = [() => json(200, {id: 'other', status: 'COMPLETED'})];
    expect(await getPaypalOrder('ORDER0000001')).toEqual({ok: false, status: 502, code: 'bad_response'});
    expect(await getPaypalOrder('../evil')).toEqual({ok: false, status: 422, code: 'invalid_input'});
    const logged = errors.mock.calls.flat().join(' ');
    expect(logged).not.toContain('client-secret-value');
    expect(logged).not.toContain('tok-1');
    expect(logged).not.toContain('ORDER0000001');
    errors.mockRestore();
  });

  it('reads a capture for a refund event', async () => {
    answers = [token, () => json(200, {id: 'CAP000000001', status: 'REFUNDED', supplementary_data: {related_ids: {order_id: 'ORDER0000001'}}})];
    expect(await getPaypalCapture('CAP000000001')).toEqual({ok: true, data: {captureId: 'CAP000000001', status: 'refunded', orderId: 'ORDER0000001'}});
    expect(calls[1]!.url).toBe('https://api-m.sandbox.paypal.com/v2/payments/captures/CAP000000001');
  });
});
