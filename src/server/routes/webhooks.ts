import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {
  eventMask,
  eventsOfMask,
  isWebhookEvent,
  type SlackNotices,
  type SubscriptionStatus,
  WEBHOOK_EVENTS,
  WEBHOOK_LIMITS as L,
  type WebhookDeliveryItem,
  type WebhookEvent,
  type WebhookSubscription,
} from '../../lib/webhooks';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {sendAgain, sendTestWebhook} from '../webhooks/deliver';
import {hintOf, lockSecret} from '../webhooks/seal';
import {newWebhookSecret} from '../webhooks/sign';
import {SLACK_EVENTS, SLACK_SECRET, slackLink} from '../webhooks/slack';
import {webhookUrlProblem} from '../webhooks/url';

/**
 * Outgoing webhooks (docs/CALENDLY-PARITY-DESIGN.md step 2.6; docs/API.md has every request and answer, and
 * how a receiver checks a signature). Holders of `site:webhook:manage` only: no role has it by default, the
 * owner always (`*`). The two GETs also let in `site:webhook:read` (read-only; the secret never, as for everyone).
 * Anything missing is a 404. As Event's `admin-webhooks.ts`:
 *
 *   GET    /site-api/webhooks                     every subscription (at most 20; the secret never, only its last 4), and the Slack notices
 *   POST   /site-api/webhooks                     {url, events, notifyEmail?, includeClient?} -> 201 {subscription, secret}: the secret ONCE
 *   PATCH  /site-api/webhooks/:id                 any of {url, events, enabled, notifyEmail, includeClient}
 *   POST   /site-api/webhooks/:id/rotate          a new secret -> {subscription, secret}: ONCE; the old one stops at once
 *   DELETE /site-api/webhooks/:id                 with its deliveries
 *   POST   /site-api/webhooks/:id/test            one signed `webhook.test` now (no retry) -> {ok, status, error}
 *   GET    /site-api/webhooks/:id/deliveries      its recent deliveries, newest first (?before=<id>: the next page)
 *   POST   /site-api/webhooks/:id/deliveries/:delivery/again   a failed one once more, now -> {ok, status, error}
 *   PUT    /site-api/webhooks/slack               {on}: the Slack notices (webhooks/slack.ts) -> {slack}
 *   POST   /site-api/webhooks/slack/test          one message to Slack now -> {ok, status, error}
 * `includeClient` puts who booked in every message (name, email, phone): only somebody who may see full addresses
 * (`site:booking:emails`) turns it on, or sends such a webhook somewhere else.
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
  includeClient?: boolean;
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
  if (v.includeClient !== undefined) {
    if (typeof v.includeClient !== 'boolean') fields.includeClient = 'Choose on or off.';
    else input.includeClient = v.includeClient;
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
  secretHint: true,
  notifyEmail: true,
  includeClient: true,
  createdAt: true,
} satisfies Prisma.WebhookSubscriptionSelect;
type Row = Prisma.WebhookSubscriptionGetPayload<{select: typeof select}>;

const toSubscription = (r: Row): WebhookSubscription => ({
  id: r.id,
  url: r.url,
  events: eventsOfMask(r.events),
  status: r.status as SubscriptionStatus,
  failingSince: r.failingSince?.toISOString() ?? null,
  // Never the secret: its last 4 characters, so the owner can tell which it is.
  secretHint: r.secretHint ?? hintOf(r.secret),
  notifyEmail: r.notifyEmail,
  includeClient: r.includeClient,
  createdAt: r.createdAt.toISOString(),
});

/** The one row of the Slack notices as the screen reads it; no row yet: off. */
async function slackOf(db: PrismaClient): Promise<SlackNotices> {
  const row = await db.webhookSubscription.findFirst({where: {kind: 'slack'}, select: {status: true, failingSince: true}});
  return {link: slackLink().state, secretName: SLACK_SECRET, status: (row?.status ?? 'off') as SubscriptionStatus, failingSince: row?.failingSince?.toISOString() ?? null};
}

const slackBody = validator('json', (value, c) => {
  const on = (value as {on?: unknown} | null)?.on;
  return typeof on === 'boolean' ? {on} : c.json(invalid({on: 'Choose on or off.'}), 422);
});

const clientRefused = (c: Context) =>
  c.json(problem('forbidden', 'Only somebody who may see clients’ full email addresses can send them to another service.'), 403);

/** Its last test, among its newest 20 deliveries (index (subscription_id, id)). */
const lastTest = Prisma.sql`(SELECT max(t."created_at") FROM (
  SELECT d."created_at", d."event" FROM "webhook_deliveries" d WHERE d."subscription_id" = s."id" ORDER BY d."id" DESC LIMIT 20
) t WHERE t."event" = 'webhook.test')`;
const tooSoon = (at: Date | null) => at !== null && Date.now() - new Date(at).getTime() < TEST_EVERY_MS;
const tooMany = (c: Context) => c.json(problem('too_many_tests', 'A test was just sent. Wait a few seconds and try again.'), 429);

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
    const [rows, slack] = await Promise.all([c.var.db.webhookSubscription.findMany({where: {kind: 'webhook'}, select, orderBy: {id: 'asc'}, take: L.subscriptions}), slackOf(c.var.db)]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.map(toSubscription), events: WEBHOOK_EVENTS, max: L.subscriptions, slack});
  })

  // Before `/:id`: "slack" is not a webhook's id.
  .put('/slack', slackBody, withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const {on} = c.req.valid('json');
    const db = c.var.db;
    if (on && slackLink().state !== 'ready') return c.json(problem('slack_link_missing', `Add your Slack link on the Secrets page as ${SLACK_SECRET} first.`), 409);
    // One row (the partial unique index): two people at once turn on the same one. On again: its failing clock starts over.
    if (on) {
      await db.$executeRaw`
        INSERT INTO "webhook_subscriptions" ("kind", "url", "secret", "events", "status", "created_by", "updated_at")
        VALUES ('slack', '', '', ${SLACK_EVENTS}::int, 'active', ${c.var.viewer.id!}::int, now())
        ON CONFLICT ("kind") WHERE "kind" = 'slack' DO UPDATE SET "status" = 'active', "failing_since" = NULL, "created_by" = EXCLUDED."created_by", "updated_at" = now()`;
    } else await db.webhookSubscription.updateMany({where: {kind: 'slack'}, data: {status: 'off'}});
    await audit(db, {actorUserId: c.var.viewer.id, action: on ? 'slack_on' : 'slack_off'});
    c.header('Cache-Control', 'private, no-store');
    return c.json({slack: await slackOf(db)});
  })

  .post('/slack/test', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const db = c.var.db;
    const [sub] = await db.$queryRaw<{id: number; last_test: Date | null}[]>`
      SELECT s."id", ${lastTest} AS "last_test" FROM "webhook_subscriptions" s WHERE s."kind" = 'slack' AND s."status" = 'active'`;
    if (!sub) return c.json(problem('slack_off', 'Turn Slack on first.'), 409);
    if (tooSoon(sub.last_test)) return tooMany(c);
    const r = await sendTestWebhook(db, {id: sub.id, kind: 'slack', url: '', secret: ''});
    await audit(db, {actorUserId: c.var.viewer.id, action: 'slack_tested', meta: {ok: r.ok}});
    return c.json({ok: r.ok, status: r.status, error: r.error});
  })

  .post('/', webhookBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const input = c.req.valid('json');
    if (input.includeClient && !(await can(c, PERMISSIONS.BOOKING_EMAILS))) return clientRefused(c);
    const db = c.var.db;
    const secret = newWebhookSecret();
    const locked = await lockSecret(secret);
    // One transaction: the cap's lock (two creates can't both pass it), then ONE statement that counts and inserts.
    const [, rows] = await db.$transaction([
      db.$executeRaw`SELECT pg_advisory_xact_lock(${WEBHOOK_LOCK}::int, 0)`,
      db.$queryRaw<Array<{id: number | null}>>`
        WITH n AS (SELECT count(*)::int AS "n" FROM "webhook_subscriptions" WHERE "kind" = 'webhook'),
        ins AS (
          INSERT INTO "webhook_subscriptions" ("url", "events", "status", "secret", "secret_hint", "notify_email", "include_client", "created_by", "updated_at")
          SELECT ${input.url!}, ${eventMask(input.events!)}::int, ${input.enabled === false ? 'off' : 'active'}, ${locked}, ${hintOf(secret)}, ${input.notifyEmail ?? null},
            ${input.includeClient ?? false}, ${c.var.viewer.id!}::int, now()
          FROM n WHERE n."n" < ${L.subscriptions}
          RETURNING "id"
        )
        SELECT (SELECT "id" FROM ins) AS "id"`,
    ]);
    const id = rows[0]?.id;
    if (!id) return c.json(problem('too_many_webhooks', `You can have at most ${L.subscriptions} webhooks. Delete one first.`), 409);
    const row = await db.webhookSubscription.findUniqueOrThrow({where: {id}, select});
    await audit(db, {actorUserId: c.var.viewer.id, action: 'webhook_created', target: ['webhook', id], meta: {events: input.events!, client: input.includeClient ?? false}});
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
    if (input.includeClient !== undefined) data.includeClient = input.includeClient;
    // Who booked, to a place chosen by somebody who may not see it: one that sends them stays as it is, whoever ticked it.
    const full = await can(c, PERMISSIONS.BOOKING_EMAILS);
    const guard: Prisma.WebhookSubscriptionWhereInput =
      full || input.includeClient === false || (input.url === undefined && input.includeClient === undefined)
        ? {}
        : {OR: [...(input.includeClient ? [] : [{includeClient: false}]), {includeClient: true, ...(input.url === undefined ? {} : {url: input.url})}]};
    const count = await db.$transaction(async tx => {
      const [was] = await tx.$queryRaw<{include_client: boolean}[]>`SELECT "include_client" FROM "webhook_subscriptions" WHERE "id" = ${id} AND "kind" = 'webhook' FOR UPDATE`;
      const saved = await tx.webhookSubscription.updateMany({where: {id, kind: 'webhook', ...guard}, data});
      // Off: the messages not delivered yet were written with who booked, and would go to whatever address it has next.
      if (saved.count && was?.include_client && input.includeClient === false) {
        await tx.webhookDelivery.deleteMany({where: {subscriptionId: id, status: {in: ['pending', 'failed']}}});
      }
      return saved.count;
    });
    if (!count) return (await db.webhookSubscription.count({where: {id, kind: 'webhook'}})) ? clientRefused(c) : notFound(c);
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
    const {count} = await c.var.db.webhookSubscription.updateMany({where: {id, kind: 'webhook'}, data: {secret: await lockSecret(secret), secretHint: hintOf(secret)}});
    if (!count) return notFound(c);
    const row = await c.var.db.webhookSubscription.findUniqueOrThrow({where: {id}, select});
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'webhook_secret_rotated', target: ['webhook', id]});
    c.header('Cache-Control', 'private, no-store');
    return c.json({subscription: toSubscription(row), secret});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    // Its deliveries go with it (cascade): nothing more is sent to it.
    const {count} = id ? await c.var.db.webhookSubscription.deleteMany({where: {id, kind: 'webhook'}}) : {count: 0};
    if (!count) return notFound(c);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'webhook_deleted', target: ['webhook', id!]});
    return c.json({ok: true});
  })

  .post('/:id/test', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    const db = c.var.db;
    // ONE read: the subscription and when it was last tested.
    const [sub] = await db.$queryRaw<{id: number; url: string; secret: string; kind: string; last_test: Date | null}[]>`
      SELECT s."id", s."url", s."secret", s."kind", ${lastTest} AS "last_test"
      FROM "webhook_subscriptions" s WHERE s."id" = ${id} AND s."kind" = 'webhook'`;
    if (!sub) return notFound(c);
    if (tooSoon(sub.last_test)) return tooMany(c);
    const r = await sendTestWebhook(db, sub);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'webhook_tested', target: ['webhook', id], meta: {ok: r.ok}});
    return c.json({ok: r.ok, status: r.status, error: r.error, eventId: r.eventId});
  })

  .post('/:id/deliveries/:delivery{[0-9]{1,18}}/again', withViewer, requireAuth, requirePermission(PERMISSIONS.WEBHOOK_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    const r = await sendAgain(c.var.db, id, BigInt(c.req.param('delivery')));
    if (!r) return c.json(problem('not_failed', 'There is nothing to send again here. Refresh the list.'), 409);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'webhook_sent_again', target: ['webhook', id], meta: {ok: r.ok}});
    return c.json({ok: r.ok, status: r.status, error: r.error});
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
      WHERE s."id" = ${id} AND s."kind" = 'webhook'`;
    if (!rows.length) return notFound(c);
    const items = rows.filter((r): r is DeliveryRow => r.id !== null).map(toDelivery);
    const more = items.length > L.deliveriesPage;
    const page = items.slice(0, L.deliveriesPage);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: page, next: more ? page.at(-1)!.id : null});
  });
