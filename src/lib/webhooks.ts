/**
 * Outgoing webhooks' shared shapes and limits (docs/CALENDLY-PARITY-DESIGN.md step 2.6): what
 * `/site-api/webhooks` answers with and the rules the dashboard's form mirrors. Browser-safe: no server
 * code. docs/API.md has every request and answer, and how a receiver checks a signature.
 */

/** The booking events a subscription can ask for, in the order the dashboard lists them. */
export const WEBHOOK_EVENTS = ['booking.created', 'booking.rescheduled', 'booking.cancelled', 'booking.no_show'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Each event's bit in `webhook_subscriptions.events`. */
export const EVENT_BITS: Record<WebhookEvent, number> = {
  'booking.created': 1,
  'booking.cancelled': 2,
  'booking.rescheduled': 4,
  'booking.no_show': 8,
};

export const EVENT_LABELS: Record<WebhookEvent, {label: string; help: string}> = {
  'booking.created': {label: 'Booking created', help: 'A booking is confirmed: a request once you accept it, a paid one once it is paid.'},
  'booking.rescheduled': {label: 'Booking moved', help: 'To another time: both the old and the new.'},
  'booking.cancelled': {label: 'Booking cancelled', help: 'The client or a host cancelled a confirmed booking.'},
  'booking.no_show': {label: 'No-show', help: 'A host marked that the client didn’t come.'},
};

export const isWebhookEvent = (value: unknown): value is WebhookEvent => WEBHOOK_EVENTS.includes(value as WebhookEvent);

/** The bitmask of a list of events. */
export const eventMask = (events: readonly WebhookEvent[]) => events.reduce((mask, e) => mask | EVENT_BITS[e], 0);

/** The events of a bitmask, in list order. */
export const eventsOfMask = (mask: number): WebhookEvent[] => WEBHOOK_EVENTS.filter(e => (mask & EVENT_BITS[e]) !== 0);

export const WEBHOOK_LIMITS = {
  /** Subscriptions per site. */
  subscriptions: 20,
  /** Characters in a receiver's address. */
  url: 500,
  /** Characters in the address told when it is turned off. */
  email: 254,
  /** Recent deliveries per page. */
  deliveriesPage: 25,
} as const;

/**
 * `active`; `off` (turned off in the dashboard); `gone` (the receiver answered 410 Gone: turned off at once);
 * `failing` (every delivery failed for 24 hours: turned off, and the owner told).
 */
export const SUBSCRIPTION_STATUSES = ['active', 'off', 'gone', 'failing'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface WebhookSubscription {
  id: number;
  url: string;
  events: WebhookEvent[];
  status: SubscriptionStatus;
  /** Since when its deliveries fail (null while they go through). */
  failingSince: string | null;
  /** The secret's last 4 characters: the secret itself is shown once, when it is made or rotated. */
  secretHint: string;
  notifyEmail: string | null;
  /** Its messages hold the client's name, email and phone. */
  includeClient: boolean;
  createdAt: string;
}

/** The notices in the owner's Slack. `link`: whether the site secret `secretName` is there, and is a Slack link. */
export interface SlackNotices {
  link: 'ready' | 'missing' | 'invalid';
  secretName: string;
  status: SubscriptionStatus;
  failingSince: string | null;
}

/** `pending` (to send, or to try again at `nextAt`), `delivered`, `failed` (given up) or `cancelled` (its webhook was off). */
export const DELIVERY_STATUSES = ['pending', 'delivered', 'failed', 'cancelled'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export interface WebhookDeliveryItem {
  id: string;
  /** The `webhook-id` header: the same on every try. */
  eventId: string;
  event: WebhookEvent | 'webhook.test';
  bookingId: number | null;
  status: DeliveryStatus;
  attempts: number;
  /** The receiver's HTTP status on the last try. */
  responseCode: number | null;
  /** Why the last try failed: `timeout`, `network`, `redirect`, `http`, `refused_url`, `no_link` (Slack: the link is gone), `no_secret` (it can't be opened: a new one is needed). */
  error: string | null;
  createdAt: string;
  deliveredAt: string | null;
  nextAt: string | null;
}
