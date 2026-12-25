import {type ProviderResult, secretValue, stripeMode} from '../../platform/payment-providers';

/**
 * The one Stripe read the kit doesn't have: a charge, for the `charge.refunded` webhook, which is re-read
 * here and never taken from the event's body (docs/agent/payments-providers.md "Security rules"). Same rules
 * as the kit: STRIPE_SECRET_KEY only through `secretValue`, sent only to api.stripe.com, 4 s at most, the
 * answer's `livemode` must be the keys' mode, never a key or Stripe's message in an answer or a log.
 */

const CHARGE_ID = /^(ch|py)_[A-Za-z0-9]{6,200}$/;
const READ_TIMEOUT_MS = 4_000;

export interface StripeChargeState {
  chargeId: string;
  /** All the money went back. A part of it is not a refund here: the rest is still paid. */
  refunded: boolean;
  /** How much went back so far, in minor units. */
  refundedMinor: number;
  currency: string;
  /** The PaymentIntent it belongs to (`pi_…`): how the site finds its checkout. */
  paymentIntentId: string | null;
}

export async function getStripeCharge(chargeId: string): Promise<ProviderResult<StripeChargeState>> {
  const key = secretValue('STRIPE_SECRET_KEY');
  const mode = stripeMode();
  if (!key || !mode) return {ok: false, status: 0, code: 'not_configured'};
  if (!CHARGE_ID.test(chargeId)) return {ok: false, status: 422, code: 'invalid_input'};
  let res: Response;
  try {
    res = await fetch(`https://api.stripe.com/v1/charges/${chargeId}`, {headers: {authorization: `Bearer ${key}`}, signal: AbortSignal.timeout(READ_TIMEOUT_MS)});
  } catch {
    console.error('[stripe-charges] GET /charges/ch_…: unreachable');
    return {ok: false, status: 0, code: 'unreachable'};
  }
  const d = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !d) {
    console.error(`[stripe-charges] GET /charges/ch_…: ${res.status}`);
    return {ok: false, status: res.status, code: 'error'};
  }
  if (d.id !== chargeId) return {ok: false, status: 502, code: 'bad_response'};
  if (typeof d.livemode === 'boolean' && d.livemode !== (mode === 'live')) return {ok: false, status: 502, code: 'mode_mismatch'};
  // Stripe sets `refunded` only once the whole charge went back.
  const refunded = d.refunded === true;
  const pi = typeof d.payment_intent === 'string' && /^pi_[A-Za-z0-9]{6,200}$/.test(d.payment_intent) ? d.payment_intent : null;
  const refundedMinor = Number.isSafeInteger(d.amount_refunded) ? (d.amount_refunded as number) : 0;
  return {ok: true, data: {chargeId, refunded, refundedMinor, currency: typeof d.currency === 'string' ? d.currency.toUpperCase() : '', paymentIntentId: pi}};
}
