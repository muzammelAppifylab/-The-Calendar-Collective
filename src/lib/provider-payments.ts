/**
 * The Payments screen's shapes (`GET /site-api/payments`, src/server/routes/provider-admin.ts). Browser-safe.
 * Keys are never here: only which secret NAMES are set (docs/agent/payments-providers.md).
 */

export type PaymentChoice = 'platform' | 'ezypay' | 'stripe' | 'paypal';
export type ProviderName = Exclude<PaymentChoice, 'platform'>;

export interface ProviderStatus {
  provider: ProviderName;
  name: string;
  /** Every secret set, in a mode usable here: it can be picked. */
  ready: boolean;
  mode: 'test' | 'live' | null;
  secrets: {name: string; set: boolean}[];
  /** The secret key isn't one (a publishable `pk_…` key pasted in its place, say). */
  keyLooksWrong: boolean;
  /** Ezypay: the publishable key is of the other mode than the secret key. */
  modesDiffer: boolean;
  /** A live key in the Preview, which only takes test payments. */
  liveInPreview: boolean;
  /** Where the owner points the provider's webhook. */
  webhookUrl: string;
}

export interface ProviderPriceItem {
  id: number;
  key: string;
  name: string;
  provider: ProviderName;
  mode: 'test' | 'live';
  amountMinor: number;
  currency: string;
  interval: 'one_time';
  createdAt: string;
  archivedAt: string | null;
  /** Sells now: the provider's keys are in this price's mode. */
  sellsNow: boolean;
}

export interface PaymentsSettings {
  provider: PaymentChoice;
  providers: ProviderStatus[];
  prices: ProviderPriceItem[];
  canManage: boolean;
}

export interface NewProviderPrice {
  key: string;
  name: string;
  amount: string;
  currency: string;
  /** One per form opening: a retry of the same create makes no second price at the provider. */
  requestKey: string;
}

/** The events each provider's webhook sends: `name` as the provider lists it (what the owner ticks there), and what it means. */
export const WEBHOOK_EVENTS_OF: Record<ProviderName, {name: string; means: string}[]> = {
  stripe: [
    {name: 'checkout.session.completed', means: 'Somebody paid'},
    {name: 'checkout.session.async_payment_succeeded', means: 'A slow payment came through'},
    {name: 'checkout.session.async_payment_failed', means: 'A slow payment failed'},
    {name: 'checkout.session.expired', means: 'Somebody left without paying'},
    {name: 'charge.refunded', means: 'Money went back'},
  ],
  ezypay: [
    {name: 'payment.succeeded', means: 'Somebody paid'},
    {name: 'payment.failed', means: 'A payment failed'},
    {name: 'payment.refunded', means: 'Money went back'},
  ],
  paypal: [
    {name: 'CHECKOUT.ORDER.APPROVED', means: 'Somebody agreed to pay'},
    {name: 'PAYMENT.CAPTURE.COMPLETED', means: 'The money came in'},
    {name: 'PAYMENT.CAPTURE.DENIED', means: 'A payment failed'},
    {name: 'PAYMENT.CAPTURE.REFUNDED', means: 'Money went back'},
  ],
};
