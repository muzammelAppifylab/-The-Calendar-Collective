import {isReturnUrl, paypalMode, parseAmount, type ProviderResult, secretValue, toDecimal} from '../../platform/payment-providers';

/**
 * A ONE-TIME PayPal payment for a booking, through PayPal's Orders API (v2), with `fetch` (no SDK). The kit
 * (`src/platform/payment-providers/paypal.ts`) only does subscriptions; this is the "Orders API in your own
 * code" of docs/agent/payments-providers.md, written the same way: the keys only through the kit's
 * `secretValue` (`config.ownerSecret`: PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_MODE), sandbox or live
 * by PAYPAL_MODE, a timeout on every call, answers `{ok: true, data}` or `{ok: false, status, code}` and
 * never throws, never a key or the provider's message in an answer or a log. Server only.
 *
 *   createPaypalOrder()    an order for the STORED amount (never one from the browser) → PayPal's page
 *   getPaypalOrder()       what PayPal has now (the thanks page, the webhook's re-read)
 *   capturePaypalOrder()   take the money once the buyer approved (same request id on a retry: one capture)
 *   getPaypalCapture()     a capture as PayPal has it now (a refund event's re-read)
 */

const HOSTS = {test: 'https://api-m.sandbox.paypal.com', live: 'https://api-m.paypal.com'} as const;
/** Creating an order or capturing it. */
export const ORDER_TIMEOUT_MS = 10_000;
/** The token, and every re-read (a page or a webhook waits on it). */
export const READ_TIMEOUT_MS = 4_000;

const fail = (status: number, code: string) => ({ok: false as const, status, code});

/** OAuth tokens, per isolate and per mode + client id, until a minute before they run out. Never logged. */
const tokens = new Map<string, {token: string; until: number}>();
export const resetPaypalOrderTokensForTests = () => tokens.clear();

async function call<T>(url: string, init: RequestInit, label: string, timeoutMs: number): Promise<ProviderResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, {...init, signal: AbortSignal.timeout(timeoutMs)});
  } catch {
    console.error(`[paypal-orders] ${label}: unreachable`);
    return fail(0, 'unreachable');
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    // PayPal's own short code: the first detail's `issue` (ORDER_ALREADY_CAPTURED…), else `name`.
    const details = Array.isArray(body?.details) ? (body!.details as {issue?: unknown}[]) : [];
    const code = (typeof details[0]?.issue === 'string' ? details[0].issue : typeof body?.name === 'string' ? body.name : 'error').slice(0, 60);
    console.error(`[paypal-orders] ${label}: ${res.status} ${code}`);
    return fail(res.status, code);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(res.status, 'bad_response');
  return {ok: true, data: body as T};
}

async function auth(): Promise<{host: string; token: string} | null> {
  const mode = paypalMode();
  const id = secretValue('PAYPAL_CLIENT_ID');
  const secret = secretValue('PAYPAL_CLIENT_SECRET');
  if (!mode || !id || !secret) return null;
  const host = HOSTS[mode];
  const key = `${mode}:${id}`;
  const cached = tokens.get(key);
  if (cached && cached.until > Date.now()) return {host, token: cached.token};
  const res = await call<{access_token?: unknown; expires_in?: unknown}>(
    `${host}/v1/oauth2/token`,
    {
      method: 'POST',
      headers: {authorization: `Basic ${btoa(`${id}:${secret}`)}`, 'content-type': 'application/x-www-form-urlencoded'},
      body: 'grant_type=client_credentials',
    },
    'token',
    READ_TIMEOUT_MS
  );
  if (!res.ok || typeof res.data.access_token !== 'string' || !res.data.access_token) return null;
  const seconds = typeof res.data.expires_in === 'number' ? res.data.expires_in : 300;
  tokens.set(key, {token: res.data.access_token, until: Date.now() + Math.max(0, seconds - 60) * 1000});
  return {host, token: res.data.access_token};
}

async function paypal<T>(method: 'GET' | 'POST', path: string, {body, requestId, timeoutMs}: {body?: unknown; requestId?: string; timeoutMs: number}): Promise<ProviderResult<T>> {
  const a = await auth();
  if (!a) return fail(0, 'not_configured');
  const headers: Record<string, string> = {authorization: `Bearer ${a.token}`, accept: 'application/json'};
  if (body !== undefined) headers['content-type'] = 'application/json';
  // PayPal's idempotency key: the same id again answers the first result, never a second order or capture.
  if (requestId) headers['paypal-request-id'] = requestId.slice(0, 108);
  const label = `${method} ${path.replace(/\/(orders|captures)\/[A-Z0-9]+/g, '/$1/…')}`;
  return call<T>(`${a.host}${path}`, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}, label, timeoutMs);
}

const ORDER_ID = /^[A-Z0-9]{8,36}$/;
export const isPaypalOrderId = (value: unknown): value is string => typeof value === 'string' && ORDER_ID.test(value);

// ---------------------------------------------------------------- the order

export interface PaypalOrderInput {
  /** The STORED price (the row the admin made): its amount and currency are the ones charged. */
  price: {provider: string; mode: string; amountMinor: number; currency: string};
  /** Your own id for this payment (`provider_checkouts.id`): PayPal keeps it as `custom_id`. */
  ref: string;
  returnUrl: string;
  cancelUrl: string;
  /** `checkout:<id>`: a retry gets the same order. */
  idempotencyKey: string;
}

/** The step `openCheckout()` opens: PayPal's own page, in a payment window. */
export interface PaypalWindowStep {
  kind: 'window';
  gateway: 'paypal';
  checkoutUrl: string;
  returnUrl: string;
  cancelUrl: string;
}

export async function createPaypalOrder(input: PaypalOrderInput): Promise<ProviderResult<{orderId: string; step: PaypalWindowStep}>> {
  const mode = paypalMode();
  if (!mode) return fail(0, 'not_configured');
  if (input.price.provider !== 'paypal') return fail(422, 'wrong_provider');
  if (input.price.mode !== mode) return fail(422, 'mode_mismatch');
  const currency = /^[A-Z]{3}$/.test(input.price.currency) ? input.price.currency : null;
  if (!currency || !Number.isInteger(input.price.amountMinor) || input.price.amountMinor <= 0) return fail(422, 'invalid_input');
  if (!isReturnUrl(input.returnUrl) || !isReturnUrl(input.cancelUrl) || !/^[A-Za-z0-9_-]{1,127}$/.test(input.ref) || !input.idempotencyKey) return fail(422, 'invalid_input');
  const res = await paypal<{id?: unknown; links?: {href?: unknown; rel?: unknown}[]}>('POST', '/v2/checkout/orders', {
    requestId: input.idempotencyKey,
    timeoutMs: ORDER_TIMEOUT_MS,
    body: {
      intent: 'CAPTURE',
      purchase_units: [{reference_id: 'booking', custom_id: input.ref, amount: {currency_code: currency, value: toDecimal(input.price.amountMinor, currency)}}],
      payment_source: {
        paypal: {experience_context: {return_url: input.returnUrl, cancel_url: input.cancelUrl, user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING'}},
      },
    },
  });
  if (!res.ok) return res;
  const links = Array.isArray(res.data.links) ? res.data.links : [];
  const url = links.find(l => l?.rel === 'payer-action' || l?.rel === 'approve')?.href;
  if (!isPaypalOrderId(res.data.id) || typeof url !== 'string' || !url.startsWith('https://')) return fail(502, 'bad_response');
  return {ok: true, data: {orderId: res.data.id, step: {kind: 'window', gateway: 'paypal', checkoutUrl: url, returnUrl: input.returnUrl, cancelUrl: input.cancelUrl}}};
}

export interface PaypalOrderState {
  orderId: string;
  /** `paid` only when the order is COMPLETED and its capture COMPLETED, or refunded in part. `refunded`: all of it. `approved`: the buyer approved, not captured yet. */
  status: 'paid' | 'approved' | 'open' | 'failed' | 'refunded';
  /** Your `custom_id`. */
  ref: string | null;
  /** In minor units, from what PayPal charged (the capture) or was asked to (the order). */
  amountMinor: number | null;
  currency: string | null;
  captureId: string | null;
}

const minorOf = (amount: unknown): {amountMinor: number | null; currency: string | null} => {
  const a = amount && typeof amount === 'object' ? (amount as {currency_code?: unknown; value?: unknown}) : {};
  const currency = typeof a.currency_code === 'string' && /^[A-Z]{3}$/.test(a.currency_code) ? a.currency_code : null;
  if (!currency || typeof a.value !== 'string') return {amountMinor: null, currency};
  const parsed = parseAmount(a.value, currency, {min: 0});
  return {amountMinor: 'minor' in parsed ? parsed.minor : null, currency};
};

/** An order as PayPal answers it (create, get, capture) → what the site keeps. Pure. */
export function paypalOrderState(order: Record<string, unknown>): PaypalOrderState | null {
  if (!isPaypalOrderId(order.id)) return null;
  const unit = Array.isArray(order.purchase_units) ? (order.purchase_units[0] as Record<string, unknown> | undefined) : undefined;
  const captures = (unit?.payments as {captures?: unknown} | undefined)?.captures;
  const capture = Array.isArray(captures) ? (captures[0] as Record<string, unknown> | undefined) : undefined;
  const captureStatus = typeof capture?.status === 'string' ? capture.status : null;
  let status: PaypalOrderState['status'] = 'open';
  if (captureStatus === 'REFUNDED') status = 'refunded';
  else if (captureStatus === 'DECLINED' || captureStatus === 'FAILED' || order.status === 'VOIDED') status = 'failed';
  else if (order.status === 'COMPLETED' && (captureStatus === 'COMPLETED' || captureStatus === 'PARTIALLY_REFUNDED')) status = 'paid';
  else if (order.status === 'APPROVED') status = 'approved';
  const money = minorOf(capture?.amount ?? unit?.amount);
  const ref = typeof unit?.custom_id === 'string' ? unit.custom_id : typeof capture?.custom_id === 'string' ? capture.custom_id : null;
  return {orderId: order.id, status, ref, ...money, captureId: typeof capture?.id === 'string' && ORDER_ID.test(capture.id) ? capture.id : null};
}

/** The order as PayPal has it now (4 s at most). */
export async function getPaypalOrder(orderId: string): Promise<ProviderResult<PaypalOrderState>> {
  if (!isPaypalOrderId(orderId)) return fail(422, 'invalid_input');
  const res = await paypal<Record<string, unknown>>('GET', `/v2/checkout/orders/${orderId}`, {timeoutMs: READ_TIMEOUT_MS});
  if (!res.ok) return res;
  const state = paypalOrderState(res.data);
  return state ? {ok: true, data: state} : fail(502, 'bad_response');
}

/**
 * Take the money for an approved order. `requestId` is your own (`capture:<checkout id>`): a retry, or the
 * thanks page and the webhook at once, make ONE capture. Already captured → the order as it is now.
 */
export async function capturePaypalOrder(orderId: string, requestId: string): Promise<ProviderResult<PaypalOrderState>> {
  if (!isPaypalOrderId(orderId) || !requestId) return fail(422, 'invalid_input');
  const res = await paypal<Record<string, unknown>>('POST', `/v2/checkout/orders/${orderId}/capture`, {body: {}, requestId, timeoutMs: ORDER_TIMEOUT_MS});
  if (!res.ok) return res.code === 'ORDER_ALREADY_CAPTURED' ? getPaypalOrder(orderId) : res;
  const state = paypalOrderState(res.data);
  return state ? {ok: true, data: state} : fail(502, 'bad_response');
}

export interface PaypalCaptureState {
  captureId: string;
  status: 'paid' | 'refunded' | 'failed' | 'open';
  orderId: string | null;
}

/** How much of its capture went back so far, as PayPal has it now: read from a refund, never from the event's body. */
export async function getPaypalRefunded(refundId: string): Promise<ProviderResult<{amountMinor: number | null; currency: string | null}>> {
  if (!isPaypalOrderId(refundId)) return fail(422, 'invalid_input');
  const res = await paypal<Record<string, unknown>>('GET', `/v2/payments/refunds/${refundId}`, {timeoutMs: READ_TIMEOUT_MS});
  if (!res.ok) return res;
  if (res.data.id !== refundId) return fail(502, 'bad_response');
  return {ok: true, data: minorOf((res.data.seller_payable_breakdown as {total_refunded_amount?: unknown} | undefined)?.total_refunded_amount)};
}

/** A capture as PayPal has it now: a refund event is re-read here, never taken from its body. */
export async function getPaypalCapture(captureId: string): Promise<ProviderResult<PaypalCaptureState>> {
  if (!isPaypalOrderId(captureId)) return fail(422, 'invalid_input');
  const res = await paypal<Record<string, unknown>>('GET', `/v2/payments/captures/${captureId}`, {timeoutMs: READ_TIMEOUT_MS});
  if (!res.ok) return res;
  const d = res.data;
  if (d.id !== captureId) return fail(502, 'bad_response');
  const s = d.status;
  const status = s === 'COMPLETED' || s === 'PARTIALLY_REFUNDED' ? 'paid' : s === 'REFUNDED' ? 'refunded' : s === 'DECLINED' || s === 'FAILED' ? 'failed' : 'open';
  const related = (d.supplementary_data as {related_ids?: {order_id?: unknown}} | undefined)?.related_ids?.order_id;
  return {ok: true, data: {captureId, status, orderId: isPaypalOrderId(related) ? related : null}};
}
