import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import {
  eventMask,
  eventsOfMask,
  isWebhookEvent,
  type SubscriptionStatus,
  WEBHOOK_EVENTS,
  WEBHOOK_LIMITS as L,
  type WebhookDeliveryItem,
  type WebhookEvent,
  type WebhookSubscription,
} from '../../lib/webhooks';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {sendTestWebhook} from '../webhooks/deliver';
import {newWebhookSecret} from '../webhooks/sign';
import {webhookUrlProblem} from '../webhooks/url';

/**
 * Outgoing webhooks (docs/CALENDLY-PARITY-DESIGN.md step 2.6; docs/API.md has every request and answer, and
 * how a receiver checks a signature). Holders of `site:webhook:manage` only: no role has it by default, the
 * owner always (`*`). The two GETs also let in `site:webhook:read` (read-only; the secret never, as for everyone).
 * Anything missing is a 404. As Event's `admin-webhooks.ts`:
 *
 *   GET    /site-api/webhooks                     every subscription (at most 20; the secret never, only its last 4)
 *   POST   /site-api/webhooks                     {url, events, notifyEmail?} -> 201 {subscription, secret}: the secret ONCE
 *   PATCH  /site-api/webhooks/:id                 any of {url, events, enabled, notifyEmail}
 *   POST   /site-api/webhooks/:id/rotate          a new secret -> {subscription, secret}: ONCE; the old one stops at once
 *   DELETE /site-api/webhooks/:id                 with its deliveries
 *   POST   /site-api/webhooks/:id/test            one signed `webhook.test` now (no retry) -> {ok, status, error}
 *   GET    /site-api/webhooks/:id/deliveries      its recent deliveries, newest first (?before=<id>: the next page)
 * The deliveries themselves are queued and posted by the booking outbox (`src/server/webhooks/deliver.ts`).
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});
const notFound = (c: Context) => c.json(problem('not_found', 'No such webhook.'), 404);

const idOf = (value: unknown) => {
  const n = typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The advisory lock class of the subscription cap (bookings use 1 and 2, single-use links 3). */
const WEBHOOK_LOCK = 4;
/** One test send per webhook this often. */
const TEST_EVERY_MS = 10_000;

interface Input {
  url?: string;
  events?: WebhookEvent[];
  enabled?: boolean;
  notifyEmail?: string | null;
}

/** Checks a create (`partial = false`: url and events required) or an edit, field by field. Pure. */
export function parseWebhook(raw: unknown, partial: boolean): {input: Input; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const input: Input = {};
  const fields: Fields = {};
  const need = (key: string) => v[key] !== undefined || !partial;
  if (need('url')) {
    const url = typeof v.url === 'string' ? v.url.trim() : '';
    const bad = webhookUrlProblem(url);
    if (bad) fields.url = bad;
    else input.url = url;
  }
  if (need('events')) {
    if (!Array.isArray(v.events) || !v.events.length) fields.events = 'Choose at least one event.';
    else if (v.events.length > WEBHOOK_EVENTS.length || !v.events.every(isWebhookEvent)) fields.events = 'Choose events from the list.';
    else input.events = WEBHOOK_EVENTS.filter(e => (v.events as unknown[]).includes(e));
  }
  if (v.enabled !== undefined) {
    if (typeof v.enabled !== 'boolean') fields.enabled = 'Choose on or off.';
    else input.enabled = v.enabled;
  }
  if (v.notifyEmail !== undefined) {
    const email = v.notifyEmail === null ? '' : typeof v.notifyEmail === 'string' ? v.notifyEmail.trim().toLowerCase() : null;
    if (email === null || email.length > L.email || (email && !EMAIL.test(email))) fields.notifyEmail = 'Enter an email address, or leave it empty.';
    else input.notifyEmail = email || null;
  }
  return {input, fields};
}

const webhookBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const {input, fields} = parseWebhook(value, partial);
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    if (partial && !Object.keys(input).length) return c.json(invalid({url: 'Nothing to change.'}), 422);
    return input;
  });

const select = {
  id: true,
  url: true,
  events: true,
  status: true,
  failingSince: true,
  secret: true,
  notifyEmail: true,
  createdAt: true,
} satisfies Prisma.WebhookSubscriptionSelect;
type Row = Prisma.WebhookSubscriptionGetPayload<{select: typeof select}>;

/** Never the secret: its last 4 characters (before the base64 padding), so the owner can tell which it is. */
const secretHint = (secret: string) => secret.replace(/=+$/, '').slice(-4);

const toSubscription = (r: Row): WebhookSubscription => ({
  id: r.id,
  url: r.url,
  events: eventsOfMask(r.events),
  status: r.status as SubscriptionStatus,
  failingSince: r.failingSince?.toISOString() ?? null,
  secretHint: secretHint(r.secret),
  notifyEmail: r.notifyEmail,
  createdAt: r.createdAt.toISOString(),
});

interface DeliveryRow {
  id: bigint;
  event_id: string;
  event: string;
  booking_id: number | null;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  created_at: Date;
  delivered_at: Date | null;
  next_at: Date;
}

const toDelivery = (r: DeliveryRow): WebhookDeliveryItem => ({
  id: String(r.id),
  eventId: r.event_id,
  event: r.event as WebhookDeliveryItem['event'],
  bookingId: r.booking_id,
  status: r.status as WebhookDeliveryItem['status'],
  attempts: Number(r.attempts),
  responseCode: r.response_code === null ? null : Number(r.response_code),
  error: r.last_error,
  createdAt: new Date(r.created_at).toISOString(),
  deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : null,
  nextAt: r.status === 'pending' ? new Date(r.next_at).toISOString() : null,
});

const pageQuery = validator('query', (value, c) => {
  const raw = value.before;
  if (raw === undefined || raw === '') return {before: null as bigint | null};
  return typeof raw === 'string' && /^\d{1,18}$/.test(raw) ? {before: BigInt(raw) as bigint | null} : c.json(invalid({before: 'Not a page.'}), 422);
});

export const webhookRoutes = new Hono()
  .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.WEBHOOK_READ, PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    // Bounded by the cap; index (status, id) isn't needed for 20 rows.
    const rows = await c.var.db.webhookSubscription.findMany({select, orderBy: {id: 'asc'}, take: L.subscriptions});
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.map(toSubscription), events: WEBHOOK_EVENTS, max: L.subscriptions});
  })

  .post('/', webhookBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const secret = newWebhookSecret();
    // One transaction: the cap's lock (two creates can't both pass it), then ONE statement that counts and inserts.
    const [, rows] = await db.$transaction([
      db.$executeRaw`SELECT pg_advisory_xact_lock(${WEBHOOK_LOCK}::int, 0)`,
      db.$queryRaw<Array<{id: number | null}>>`
        WITH n AS (SELECT count(*)::int AS "n" FROM "webhook_subscriptions"),
        ins AS (
          INSERT INTO "webhook_subscriptions" ("url", "events", "status", "secret", "notify_email", "created_by", "updated_at")
          SELECT ${input.url!}, ${eventMask(input.events!)}::int, ${input.enabled === false ? 'off' : 'active'}, ${secret}, ${input.notifyEmail ?? null},
            ${c.var.viewer.id!}::int, now()
          FROM n WHERE n."n" < ${L.subscriptions}
          RETURNING "id"
        )
        SELECT (SELECT "id" FROM ins) AS "id"`,
    ]);
    const id = rows[0]?.id;
    if (!id) return c.json(problem('too_many_webhooks', `You can have at most ${L.subscriptions} webhooks. Delete one first.`), 409);
    const row = await db.webhookSubscription.findUniqueOrThrow({where: {id}, select});
    await audit(db, {actorUserId: c.var.viewer.id, action: 'webhook_created', target: ['webhook', id], meta: {events: input.events!}});
    c.header('Cache-Control', 'private, no-store');
    // The secret leaves the server here (and on a rotate) only: the dashboard shows it once.
    return c.json({subscription: toSubscription(row), secret}, 201);
  })

  .patch('/:id', webhookBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const input = c.req.valid('json');
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    const db = c.var.db;
    const data: Prisma.WebhookSubscriptionUpdateManyMutationInput = {};
    if (input.url !== undefined) data.url = input.url;
    if (input.events !== undefined) data.events = eventMask(input.events);
    if (input.notifyEmail !== undefined) data.notifyEmail = input.notifyEmail;
    // Turned on: its failing clock starts over. Off: its pending deliveries are cancelled when the drain reaches them.
    if (input.enabled === true) Object.assign(data, {status: 'active', failingSince: null});
    if (input.enabled === false) data.status = 'off';
    const {count} = await db.webhookSubscription.updateMany({where: {id}, data});
    if (!count) return notFound(c);
    const row = await db.webhookSubscription.findUniqueOrThrow({where: {id}, select});
    await audit(db, {
      actorUserId: c.var.viewer.id,
      action: input.enabled === true ? 'webhook_on' : input.enabled === false ? 'webhook_off' : 'webhook_updated',
      target: ['webhook', id],
      meta: {fields: Object.keys(input)},
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({subscription: toSubscription(row)});
  })

  .post('/:id/rotate', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    const secret = newWebhookSecret();
    const {count} = await c.var.db.webhookSubscription.updateMany({where: {id}, data: {secret}});
    if (!count) return notFound(c);
    const row = await c.var.db.webhookSubscription.findUniqueOrThrow({where: {id}, select});
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'webhook_secret_rotated', target: ['webhook', id]});
    c.header('Cache-Control', 'private, no-store');
    return c.json({subscription: toSubscription(row), secret});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    // Its deliveries go with it (cascade): nothing more is sent to it.
    const {count} = id ? await c.var.db.webhookSubscription.deleteMany({where: {id}}) : {count: 0};
    if (!count) return notFound(c);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'webhook_deleted', target: ['webhook', id!]});
    return c.json({ok: true});
  })

  .post('/:id/test', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    const db = c.var.db;
    // ONE read: the subscription and when it was last tested (among its newest 20 deliveries; index (subscription_id, id)).
    const [sub] = await db.$queryRaw<{id: number; url: string; secret: string; last_test: Date | null}[]>`
      SELECT s."id", s."url", s."secret",
        (SELECT max(t."created_at") FROM (
          SELECT d."created_at", d."event" FROM "webhook_deliveries" d WHERE d."subscription_id" = s."id" ORDER BY d."id" DESC LIMIT 20
        ) t WHERE t."event" = 'webhook.test') AS "last_test"
      FROM "webhook_subscriptions" s WHERE s."id" = ${id}`;
    if (!sub) return notFound(c);
    if (sub.last_test && Date.now() - new Date(sub.last_test).getTime() < TEST_EVERY_MS) {
      return c.json(problem('too_many_tests', 'A test was just sent. Wait a few seconds and try again.'), 429);
    }
    const r = await sendTestWebhook(db, sub);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'webhook_tested', target: ['webhook', id], meta: {ok: r.ok}});
    return c.json({ok: r.ok, status: r.status, error: r.error, eventId: r.eventId});
  })

  .get('/:id/deliveries', pageQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.WEBHOOK_READ, PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    const {before} = c.req.valid('query');
    // ONE query: the subscription (404 when missing) and a page of its deliveries (index (subscription_id, id)).
    const rows = await c.var.db.$queryRaw<Array<DeliveryRow | {id: null}>>`
      SELECT d."id", d."event_id", d."event", d."booking_id", d."status", d."attempts", d."response_code", d."last_error",
        d."created_at", d."delivered_at", d."next_at"
      FROM "webhook_subscriptions" s
      LEFT JOIN LATERAL (
        SELECT * FROM "webhook_deliveries" d
        WHERE d."subscription_id" = s."id" AND (${before}::bigint IS NULL OR d."id" < ${before}::bigint)
        ORDER BY d."id" DESC LIMIT ${L.deliveriesPage + 1}
      ) d ON true
      WHERE s."id" = ${id}`;
    if (!rows.length) return notFound(c);
    const items = rows.filter((r): r is DeliveryRow => r.id !== null).map(toDelivery);
    const more = items.length > L.deliveriesPage;
    const page = items.slice(0, L.deliveriesPage);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: page, next: more ? page.at(-1)!.id : null});
  });
