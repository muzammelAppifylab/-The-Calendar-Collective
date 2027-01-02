import type {PriceOption} from '../../lib/booking';
import {SiteKeyMissing} from '../../platform/api';
import type {PrismaClient} from '../../platform/db';
import {isProvider, type Mode, type Provider, providerMode} from '../../platform/payment-providers';
import {type Catalogue, listPrices, type PaymentResult} from '../../platform/payments';

/**
 * How paid bookings are paid: the owner's pick (docs/agent/payments-providers.md). `platform` is the site's
 * built-in payments (docs/agent/payments.md), the default and what a site that never chose has; the others
 * are the owner's OWN account, with their keys on the Secrets page. Read on every request that sells (one
 * small row), never cached: a change applies at once.
 *
 * An appointment charges its prices by KEY (`appointment_prices.price_key`). The pick decides which
 * catalogue the key is looked up in: the platform's (`listPrices`), or `provider_prices` for the picked
 * provider in the mode its keys are in NOW, not archived. So the same key can be made at each provider, and
 * an appointment keeps charging when the owner switches.
 */

export const PAYMENT_CHOICES = ['platform', 'ezypay', 'stripe', 'paypal'] as const;
export type PaymentChoice = (typeof PAYMENT_CHOICES)[number];
export const isPaymentChoice = (value: unknown): value is PaymentChoice => value === 'platform' || isProvider(value);

/** The owner's pick; `platform` when they never chose (no row). */
export async function readPick(db: Pick<PrismaClient, 'providerSettings'>): Promise<PaymentChoice> {
  const row = await db.providerSettings.findUnique({where: {id: 1}, select: {provider: true}});
  return isPaymentChoice(row?.provider) ? row.provider : 'platform';
}

/** The picked provider and the mode its keys are in now, or null for the built-in payments. */
export async function pickedProvider(db: Pick<PrismaClient, 'providerSettings'>): Promise<{provider: Provider; mode: Mode | null} | null> {
  const pick = await readPick(db);
  return pick === 'platform' ? null : {provider: pick, mode: providerMode(pick)};
}

/** What a provider price row looks like to the dashboard (the same shape as a platform price). */
export const priceOptionOf = (row: {key: string; name: string; amountMinor: number; currency: string}): PriceOption => ({
  key: row.key,
  name: row.name,
  amountCents: row.amountMinor,
  currency: row.currency,
  interval: 'one_time',
});

/** The picked provider's one-time prices that sell now (this mode, not archived), oldest first. Bounded. */
export async function providerPriceOptions(db: Pick<PrismaClient, 'providerPrice'>, provider: Provider, mode: Mode | null): Promise<PriceOption[]> {
  if (!mode) return [];
  const rows = await db.providerPrice.findMany({
    where: {provider, mode, archivedAt: null},
    select: {key: true, name: true, amountMinor: true, currency: true},
    orderBy: {id: 'asc'},
    take: 100,
  });
  return rows.map(priceOptionOf);
}

export interface PriceRead {
  /** Ask again instead of using the kept list: for the owner's own screens and what they save. */
  now?: boolean;
  /** The prices this page is about: when the kept list misses one, it is asked again (at most every 5 seconds). */
  need?: readonly string[];
}

/**
 * The built-in payments' prices. They are made OUTSIDE this site, so nothing here knows when one is added: the list
 * is kept for a minute for visitors, and never trusted to say that a price does not exist.
 */
export async function builtInPrices(requestUrl: string | URL, {now = false, need = []}: PriceRead = {}): Promise<PaymentResult<Catalogue>> {
  if (now) return listPrices(requestUrl);
  const kept = await listPrices(requestUrl, {ttlSeconds: 60});
  if (!kept.ok || need.every(key => kept.data.prices.some(p => p.key === key))) return kept;
  const again = await listPrices(requestUrl, {ttlSeconds: 5});
  return again.ok ? again : kept;
}

/**
 * The one-time prices an appointment can charge, from the catalogue the owner picked:
 * `{ok: true, provider, prices}`, or `{ok: false, message}` when the platform's catalogue can't be read.
 */
export async function sellingCatalogue(
  db: Pick<PrismaClient, 'providerSettings' | 'providerPrice'>,
  requestUrl: string | URL,
  wanted: PriceRead = {}
): Promise<{ok: true; provider: PaymentChoice; mode: Mode | null; ready: boolean; prices: PriceOption[]} | {ok: false; message: string}> {
  const picked = await pickedProvider(db);
  if (picked) {
    const prices = await providerPriceOptions(db, picked.provider, picked.mode);
    return {ok: true, provider: picked.provider, mode: picked.mode, ready: picked.mode !== null, prices};
  }
  const catalogue = await builtInPrices(requestUrl, wanted).catch((error: unknown) => {
    // Your own computer has no Site Key: say so, instead of a 500 on every screen that shows a price.
    if (error instanceof SiteKeyMissing) return {ok: false as const, message: 'Built-in payments aren’t connected on this computer (no Site Key).'};
    throw error;
  });
  if (!catalogue.ok) return {ok: false, message: catalogue.message};
  const prices = catalogue.data.prices
    .filter(p => p.interval === 'one_time')
    .slice(0, 100)
    .map(p => ({key: p.key, name: p.name, amountCents: p.amountCents, currency: p.currency, interval: p.interval}));
  return {ok: true, provider: 'platform', mode: catalogue.data.mode, ready: catalogue.data.ready, prices};
}

/**
 * Whether a payment made here now is a test, for the "Test mode" note. `selling` = `GET /site-api/payments/selling`.
 * The owner's own account says so by its keys, whatever the built-in payments are in; null = not known, so say nothing.
 */
export async function sellingMode(requestUrl: string | URL, selling: {provider: string; mode: Mode | null} | null): Promise<Mode | null> {
  if (!selling) return null;
  if (selling.provider !== 'platform') return selling.mode;
  const catalogue = await listPrices(requestUrl, {ttlSeconds: 60}).catch(() => null);
  return catalogue?.ok ? catalogue.data.mode : null;
}

/** The webhook address the owner pastes at their provider. */
export const webhookUrlOf = (origin: string, provider: Provider) => `${origin}/site-api/payment-webhooks/${provider}`;
