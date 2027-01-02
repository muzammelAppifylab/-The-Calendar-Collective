import {type Context, Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {audit} from '../../platform/auth';
import {can, forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {
  cleanCurrency,
  createEzypayPrice,
  createStripePrice,
  inCurrentMode,
  keyStatus,
  parseAmount,
  PROVIDER_NAMES,
  PROVIDERS,
  type Provider,
  providerMode,
  providerReady,
} from '../../platform/payment-providers';
import type {Viewer} from '../../platform/types';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {askOwnerForPrice} from '../price-ask';
import {isPaymentChoice, providerPriceOptions, readPick, webhookUrlOf} from '../payments/settings';
import {overLimit, tooMany} from './bookings';

/**
 * The API of Settings › How you get paid (docs/agent/payments-providers.md §1): how paid bookings are paid, and the picked
 * provider's prices. Reading needs `site:payments:view` (or `:manage`); every change `site:payments:manage`
 * (the read-only demo admin has only `:view`, so every write refuses it).
 *
 *   GET  /site-api/payments                      the pick, each provider's key status (names set, mode, what's
 *                                                wrong: booleans only, never a value), its webhook URL, and
 *                                                the picked provider's prices
 *   PUT  /site-api/payments                      {provider: platform|ezypay|stripe|paypal}; a provider whose
 *                                                keys aren't all set and usable: 409 provider_not_ready
 *   POST /site-api/payments/prices               {key, name, amount, currency, requestKey}: a one-time price at
 *                                                the picked provider (Stripe and Ezypay make it there, with
 *                                                the idempotency key `price:<requestKey>`; PayPal's is kept
 *                                                here, its Orders API takes the amount), stored in this mode
 *   POST /site-api/payments/prices/:id/archive   stops selling it (a new amount is a new price)
 *   POST /site-api/payments/price-request        {name, amount, currency, note?}: emails the site owner, who alone can
 *                                                add a price to the built-in payments (whoever makes services)
 *   GET  /site-api/payments/selling              PUBLIC: what a booking page sells with: `{provider}` and, for
 *                                                an owner's provider, its prices on sale now (key, name, amount;
 *                                                what the page shows anyway). `platform`: no prices here, the
 *                                                page reads the platform catalogue as before.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REQUEST_KEY = /^[A-Za-z0-9_-]{16,64}$/;

/** `site:payments:view` or `:manage`: may open the screen. */
const canSee = createMiddleware<{Variables: {viewer: Viewer}}>(async (c, next) => {
  if ((await can(c, PERMISSIONS.PAYMENTS_VIEW)) || (await can(c, PERMISSIONS.PAYMENTS_MANAGE))) return next();
  return forbidden(c);
});

const priceSelect = {id: true, key: true, name: true, provider: true, mode: true, amountMinor: true, currency: true, createdAt: true, archivedAt: true} as const;
type PriceRow = {id: number; key: string; name: string; provider: string; mode: string; amountMinor: number; currency: string; createdAt: Date; archivedAt: Date | null};

const priceOut = (row: PriceRow) => ({
  id: row.id,
  key: row.key,
  name: row.name,
  provider: row.provider,
  mode: row.mode,
  amountMinor: row.amountMinor,
  currency: row.currency,
  interval: 'one_time' as const,
  createdAt: row.createdAt.toISOString(),
  archivedAt: row.archivedAt?.toISOString() ?? null,
  /** Sells now: this provider's keys are in this price's mode. */
  sellsNow: !row.archivedAt && inCurrentMode(row),
});

function providerOut(provider: Provider, origin: string) {
  const status = keyStatus(provider);
  return {
    provider,
    name: PROVIDER_NAMES[provider],
    ready: status.ready,
    mode: status.mode,
    secrets: status.secrets,
    keyLooksWrong: status.keyLooksWrong,
    modesDiffer: status.modesDiffer,
    liveInPreview: status.liveInPreview,
    webhookUrl: webhookUrlOf(origin, provider),
  };
}

const pickBody = validator('json', (value, c) => {
  const provider = (value as {provider?: unknown} | null)?.provider;
  if (!isPaymentChoice(provider)) return c.json(invalid({provider: 'Choose how bookings are paid.'}), 422);
  return {provider};
});

const priceBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const key = typeof v.key === 'string' ? v.key.trim() : '';
  const name = typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '';
  const currency = cleanCurrency(v.currency);
  const requestKey = typeof v.requestKey === 'string' ? v.requestKey : '';
  if (!KEY.test(key)) fields.key = 'Use lower-case letters, digits and dashes, like consult-50.';
  if (!name || name.length > 120) fields.name = 'Name the price in up to 120 characters.';
  if (!currency) fields.currency = 'Choose a currency, like USD.';
  let amountMinor = 0;
  if (typeof v.amount !== 'string' && typeof v.amount !== 'number') fields.amount = 'Enter an amount like 50 or 49.50.';
  else if (currency) {
    const parsed = parseAmount(String(v.amount), currency);
    if ('error' in parsed) fields.amount = parsed.error;
    else amountMinor = parsed.minor;
  }
  if (v.interval !== undefined && v.interval !== 'one_time') fields.interval = 'A booking is paid once: one-time prices only.';
  if (!REQUEST_KEY.test(requestKey)) fields.requestKey = 'Send the form again.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {key, name, currency: currency!, amountMinor, requestKey};
});

const NOTE_MAX = 500;
const askBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const name = typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '';
  const note = typeof v.note === 'string' ? v.note.replace(/\r\n?/g, '\n').trim() : '';
  const currency = cleanCurrency(v.currency);
  if (!name || name.length > 120) fields.name = 'Name the price in up to 120 characters.';
  if (note.length > NOTE_MAX) fields.note = `Keep the note to ${NOTE_MAX} characters.`;
  if (!currency) fields.currency = 'Choose a currency, like USD.';
  const parsed = currency && typeof v.amount === 'string' ? parseAmount(v.amount, currency) : {error: 'Enter an amount like 50 or 49.50.'};
  if ('error' in parsed && currency) fields.amount = parsed.error;
  if (Object.keys(fields).length || 'error' in parsed) return c.json(invalid(fields), 422);
  return {name, note, currency: currency!, amountMinor: parsed.minor};
});

const idOf = (c: Context) => {
  const raw = c.req.param('id') ?? '';
  const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export const providerAdminRoutes = new Hono()
  .get('/selling', withDb, async c => {
    const db = c.var.db;
    const pick = await readPick(db);
    const mode = pick === 'platform' ? null : providerMode(pick);
    const prices = pick === 'platform' ? [] : await providerPriceOptions(db, pick, mode);
    c.header('Cache-Control', 'private, no-store');
    return c.json({provider: pick, mode, prices});
  })

  .get('/', withViewer, requireAuth, canSee, withDb, async c => {
    const db = c.var.db;
    const pick = await readPick(db);
    const origin = new URL(c.req.url).origin;
    const prices =
      pick === 'platform'
        ? []
        : await db.providerPrice.findMany({where: {provider: pick, archivedAt: null}, select: priceSelect, orderBy: {id: 'desc'}, take: 100});
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      provider: pick,
      providers: PROVIDERS.map(p => providerOut(p, origin)),
      prices: prices.map(priceOut),
      canManage: await can(c as unknown as Context<{Variables: {viewer: Viewer}}>, PERMISSIONS.PAYMENTS_MANAGE),
    });
  })

  .put('/', pickBody, withViewer, requireAuth, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const {provider} = c.req.valid('json');
    // Only a provider whose keys are all set, in a mode usable here, can take payments.
    if (provider !== 'platform' && !providerReady(provider)) {
      return c.json(problem('provider_not_ready', `Add the ${PROVIDER_NAMES[provider]} keys on the Secrets page first, then choose it.`), 409);
    }
    const db = c.var.db;
    await db.providerSettings.upsert({where: {id: 1}, create: {id: 1, provider}, update: {provider}, select: {id: true}});
    await audit(db, {actorUserId: c.var.viewer.id, action: 'payments_provider_changed', target: ['payments', 1], meta: {provider}});
    return c.json({provider});
  })

  .post('/prices', priceBody, withViewer, requireAuth, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const body = c.req.valid('json');
    const db = c.var.db;
    const pick = await readPick(db);
    if (pick === 'platform' || !providerReady(pick)) {
      return c.json(problem('provider_not_ready', 'Choose a payment provider with its keys added first.'), 409);
    }
    const mode = providerMode(pick)!;
    // A key sells one price at a time: checked before the provider is called, so no price is made there for nothing.
    const taken = await db.providerPrice.findFirst({where: {provider: pick, mode, key: body.key, archivedAt: null}, select: {id: true}});
    if (taken) return c.json(invalid({key: 'A price with this key is on sale already. Archive it first, or use another key.'}), 409);
    // One key per attempt from the form: a retry of the same create makes no second price.
    const idempotencyKey = `price:${body.requestKey}`;
    let made: {providerPriceId: string | null; providerProductId: string | null};
    if (pick === 'paypal') {
      // PayPal's one-time payments are Orders, which take the amount: the price is this row.
      made = {providerPriceId: null, providerProductId: null};
    } else {
      const input = {name: body.name, amountMinor: body.amountMinor, currency: body.currency, interval: 'one_time' as const, idempotencyKey};
      const res = pick === 'stripe' ? await createStripePrice(input) : await createEzypayPrice(input);
      if (!res.ok) {
        return c.json(problem('provider_error', `${PROVIDER_NAMES[pick]} did not make the price. Check the keys and try again.`), res.status === 0 ? 503 : 502);
      }
      if (res.data.mode !== mode) return c.json(problem('provider_error', 'The keys changed mode meanwhile. Try again.'), 409);
      made = {providerPriceId: res.data.providerPriceId, providerProductId: res.data.providerProductId};
    }
    let row: PriceRow;
    try {
      row = await db.providerPrice.create({
        data: {key: body.key, name: body.name, provider: pick, mode, amountMinor: body.amountMinor, currency: body.currency, interval: 'one_time', ...made},
        select: priceSelect,
      });
    } catch (error) {
      if ((error as {code?: unknown} | null)?.code !== 'P2002') throw error;
      // The same create sent twice at once: the first one's row is the answer.
      const same = await db.providerPrice.findFirst({where: {provider: pick, mode, key: body.key, archivedAt: null, providerPriceId: made.providerPriceId}, select: priceSelect});
      if (!same) return c.json(invalid({key: 'A price with this key is on sale already. Archive it first, or use another key.'}), 409);
      row = same;
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'payments_price_created', target: ['provider_price', row.id], meta: {provider: pick, mode, key: row.key}});
    return c.json({price: priceOut(row)}, 201);
  })

  // An email the account can't aim: only to the owner's saved address, and counted with what staff write to clients.
  .post('/price-request', askBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const viewer = c.var.viewer;
    // On the owner's own provider a price is made in Settings: a product in the dashboard would never show here.
    if ((await readPick(db)) !== 'platform') return c.json(problem('own_provider', 'Prices are added in Settings, under Payments, by whoever manages payments.'), 409);
    if (await overLimit(c, db, {kind: 'message', account: viewer.id!})) return tooMany(c);
    const outcome = await askOwnerForPrice(db, {id: viewer.id!, name: viewer.name}, c.req.valid('json'));
    if (outcome === 'no_email') return c.json(problem('no_email', 'The site owner has not saved an email address yet, so nothing was sent. Copy the request and send it another way. They can add an address in Settings, under Contact.'), 409);
    if (outcome === 'not_sent') return c.json(problem('email_not_sent', 'The email could not be sent right now. Try again in a few minutes.'), 503);
    await audit(db, {actorUserId: viewer.id, action: 'payments_price_asked', target: ['payments', 1]});
    return c.json({ok: true});
  })

  .post('/prices/:id/archive', withViewer, requireAuth, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const id = idOf(c);
    if (!id) return c.json(problem('not_found', 'No such price.'), 404);
    const db = c.var.db;
    await db.providerPrice.updateMany({where: {id, archivedAt: null}, data: {archivedAt: new Date()}});
    const row = await db.providerPrice.findUnique({where: {id}, select: priceSelect});
    if (!row) return c.json(problem('not_found', 'No such price.'), 404);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'payments_price_archived', target: ['provider_price', id]});
    return c.json({price: priceOut(row)});
  });
