import type {PrismaClient} from '../../platform/db';
import {EVENT_BITS, type WebhookEvent} from '../../lib/webhooks';
import {type Loaded, locationOf, minutesOf, sendNotice} from '../booking-notices';
import {withOwnerAddress} from '../owner-address';
import {hintOf, isPlain, lockSecret, unlockSecret} from './seal';
import {signWebhook, ulid} from './sign';
import {slackBody, slackLink} from './slack';
import {webhookUrlProblem} from './url';

/**
 * Outgoing webhooks (docs/CALENDLY-PARITY-DESIGN.md "Outgoing webhooks", step 2.6), as IntelForm's
 * `webhooks/deliver.ts` on the siblings' outbox:
 *
 *   1. The booking outbox drain (`src/server/effects.ts`), per booking, runs `webhookStep`: from the booking's
 *      state and what the webhooks last announced for it (`booking_syncs`, target `webhooks`: the event and
 *      its times) it decides the ONE event this change is (`planWebhook`), and in ONE statement inserts a
 *      `webhook_deliveries` row per active subscription that wants it (the exact signed body, a ULID as its
 *      `webhook-id`; unique per subscription, booking, version and event, so a drain that runs twice inserts
 *      nothing new) and records the announcement. Nothing in the booking request: its round trips and rows
 *      are what they were.
 *   2. The same `booking-effects` run then posts due rows (`drainWebhooks`): it CLAIMS them in one statement
 *      (`status = 'pending' AND next_at <= now()`, `FOR UPDATE SKIP LOCKED`, `next_at` pushed out by the
 *      back-off 2, 5, 15, 60 minutes), so two drains never post the same row; works 4 at once; marks the
 *      batch in one statement.
 *   3. One POST (`postWebhook`): Standard Webhooks headers (`sign.ts`), signed per try with the row's
 *      `event_id` and body (both the same on every retry), the URL checked again (`url.ts`), a 5 s timeout,
 *      never a redirect followed, the answer's body never read (its status and a short code are kept).
 *   4. A 2xx: delivered. A 410: the subscription is turned off at once (`gone`). Anything else is tried again
 *      until 8 tries or 24 hours, then given up (`failed`). A subscription whose deliveries have failed for
 *      24 hours (`failing_since`) is turned off (`failing`), and its owner told by email (`notify_email`,
 *      else the address of the person who made it; the platform owner has none: logged).
 * Payloads hold ids, times and the appointment, never a token, an address, a phone number or a name; the client's own only in
 * a webhook whose owner ticked it (`include_client`). Erasing a client deletes the deliveries of their bookings (erase.ts).
 *
 * The Slack notices (`slack.ts`) are one more row of the same table (`kind = 'slack'`): the same queue, retries (but not after a
 * timeout: it may be in the channel already) and turning off, another message, and the site's own secret as its address.
 */

/** Tests swap `fetch` (no real outbound call in a test). */
export const webhookDeps = {fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init)};

export const WEBHOOK_TIMEOUT_MS = 5_000;
/** Tries per delivery before it is given up. */
export const WEBHOOK_MAX_ATTEMPTS = 8;
/** A delivery older than this is given up, whatever its tries. */
export const WEBHOOK_GIVE_UP_MS = 24 * 3_600_000;
/** Claimed per statement. */
export const WEBHOOK_BATCH = 25;
/** Posts at once. */
export const WEBHOOK_CONCURRENCY = 4;
/** Deliveries started per run (one outside call each, within the Worker's subrequest limit with the rest). */
export const WEBHOOK_MAX_PER_RUN = 100;
/** Stop claiming after this long (one post in flight may then take its 5 s timeout). */
export const WEBHOOK_BUDGET_MS = 10_000;
/** Purged this long after they were made, 5,000 at a time (`booking-cleanup`). */
export const WEBHOOK_KEEP_DAYS = 30;

const USER_AGENT = 'CalendarCollective-Webhooks/1';
const MARK = 'webhooks';

/* --------------------------------- one POST --------------------------------- */

export interface PostOutcome {
  ok: boolean;
  /** The receiver answered 410 Gone: stop sending to it. */
  gone: boolean;
  /** Its HTTP status (null: no answer). */
  status: number | null;
  /** A short code when it failed: `timeout`, `network`, `redirect`, `http`, `refused_url`, `no_link`, `no_secret`. */
  error: string | null;
}

/** One signed POST. Never throws, never follows a redirect, never reads the answer's body. */
export async function postWebhook(target: {url: string; secret: string}, eventId: string, body: string): Promise<PostOutcome> {
  if (webhookUrlProblem(target.url)) return {ok: false, gone: false, status: null, error: 'refused_url'};
  const secret = await unlockSecret(target.secret);
  // Locked by another `JWT_SECRET`: a message nobody can check is not sent.
  if (!secret) return {ok: false, gone: false, status: null, error: 'no_secret'};
  // Per try, so a receiver's freshness window holds for a retry; the id and body never change.
  const timestamp = Math.floor(Date.now() / 1000);
  return post(target.url, body, {
    'webhook-id': eventId,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': await signWebhook(secret, eventId, timestamp, body),
  });
}

/** One message to the owner's Slack. The link is read now: a new one on the Secrets page is used by the next try. */
export async function postSlack(body: string): Promise<PostOutcome> {
  const link = slackLink();
  return link.state === 'ready' ? post(link.url, body, {}) : {ok: false, gone: false, status: null, error: 'no_link'};
}

async function post(url: string, body: string, headers: Record<string, string>): Promise<PostOutcome> {
  try {
    const res = await webhookDeps.fetch(url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      body,
      headers: {'content-type': 'application/json', 'user-agent': USER_AGENT, ...headers},
    });
    await res.body?.cancel().catch(() => {});
    // A redirect is never followed: the signed body would go to an address that was never checked.
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return {ok: false, gone: false, status: res.status || null, error: 'redirect'};
    if (res.status >= 200 && res.status < 300) return {ok: true, gone: false, status: res.status, error: null};
    return {ok: false, gone: res.status === 410, status: res.status, error: 'http'};
  } catch (error) {
    // Never the error's text: it can hold the URL, whose path is often a secret (Zapier, Slack).
    const name = (error as {name?: string} | null)?.name;
    return {ok: false, gone: false, status: null, error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network'};
  }
}

/* ------------------------------ what to announce ------------------------------ */

export type MarkKind = 'created' | 'rescheduled' | 'cancelled' | 'no_show';
/** What the webhooks last announced for a booking: `<kind>:<startMs>:<endMs>` in `booking_syncs.external_id`. */
export interface WebhookMark {
  kind: MarkKind;
  startMs: number;
  endMs: number;
}

export function parseMark(text: string | null | undefined): WebhookMark | null {
  const m = /^(created|rescheduled|cancelled|no_show):(-?\d+):(-?\d+)$/.exec(text ?? '');
  return m ? {kind: m[1] as MarkKind, startMs: Number(m[2]), endMs: Number(m[3])} : null;
}
const markText = (m: WebhookMark) => `${m.kind}:${m.startMs}:${m.endMs}`;

export interface PlanBooking {
  status: string;
  startsAt: Date;
  endsAt: Date;
  /** The newest version the drain finished before this run (0: this is its first). */
  effectsVersion: number;
  confirmationSentAt: Date | null;
  cancelReason: string | null;
}

export interface WebhookPlan {
  event: WebhookEvent;
  /** `booking.rescheduled`: where it moved from (null: not known, it was announced before webhooks). */
  previous: {startMs: number; endMs: number} | null;
  mark: WebhookMark;
}

/**
 * The event this booking's state is, against what was last announced, or null when there is nothing new.
 * Pure. A reschedule is ONE `booking.rescheduled` with the old and new times (Calendly sends cancelled +
 * created: docs/API.md says why we don't). A booking never announced (made while no webhook wanted it) is
 * `created` when it is confirmed (so is one whose no-show was undone: the same id, a higher version); cancelled or missed, only when a person had been told of it.
 */
export function planWebhook(b: PlanBooking, mark: WebhookMark | null): WebhookPlan | null {
  const startMs = b.startsAt.getTime();
  const endMs = b.endsAt.getTime();
  const at = (kind: MarkKind): WebhookMark => ({kind, startMs, endMs});
  if (b.status === 'CONFIRMED') {
    if (!mark || mark.kind === 'cancelled' || mark.kind === 'no_show') return {event: 'booking.created', previous: null, mark: at('created')};
    if (mark.startMs === startMs && mark.endMs === endMs) return null;
    return {event: 'booking.rescheduled', previous: {startMs: mark.startMs, endMs: mark.endMs}, mark: at('rescheduled')};
  }
  if (b.status === 'CANCELLED') {
    if (mark) return mark.kind === 'cancelled' ? null : {event: 'booking.cancelled', previous: null, mark: at('cancelled')};
    // Never announced: only one confirmed in an earlier run and told to someone (never an unpaid hold that ran out).
    const told = b.effectsVersion > 0 && (Boolean(b.confirmationSentAt) || b.cancelReason === 'invitee' || b.cancelReason === 'host');
    return told ? {event: 'booking.cancelled', previous: null, mark: at('cancelled')} : null;
  }
  if (b.status === 'NO_SHOW') {
    if (mark) return mark.kind === 'no_show' ? null : {event: 'booking.no_show', previous: null, mark: at('no_show')};
    return b.effectsVersion > 0 ? {event: 'booking.no_show', previous: null, mark: at('no_show')} : null;
  }
  return null;
}

/**
 * The body (the exact bytes signed and stored): Standard Webhooks' `{type, timestamp, data}`. Ids, times,
 * the appointment and the location's kind; never a token, an email address, a phone number, a name, the
 * answers or the cancel note. `client`: with who booked, for a webhook that asked for it.
 */
export function webhookBody(loaded: Loaded, plan: Pick<WebhookPlan, 'event' | 'previous'>, now = new Date(), client = false): string {
  const b = loaded.booking;
  const iso = (ms: number) => new Date(ms).toISOString();
  const data: Record<string, unknown> = {
    booking: {
      id: b.id,
      version: b.version,
      status: b.status,
      startsAt: b.startsAt.toISOString(),
      endsAt: b.endsAt.toISOString(),
      durationMin: minutesOf(b),
      timezone: b.timezone,
      appointment: {id: b.appointmentId, slug: b.appointment.slug, title: b.appointment.title},
      hostIds: loaded.hosts.map(h => h.id),
      userId: b.userId,
      guestCount: b.guests.length,
      location: {kind: locationOf(b).kind},
      ...(client ? {client: clientOf(loaded)} : {}),
    },
  };
  if (plan.event === 'booking.rescheduled') data.previous = plan.previous ? {startsAt: iso(plan.previous.startMs), endsAt: iso(plan.previous.endMs)} : null;
  if (plan.event === 'booking.cancelled') data.cancellation = {by: b.cancelReason, at: b.cancelledAt?.toISOString() ?? null};
  if (plan.event === 'booking.no_show') data.noShowAt = b.noShowAt?.toISOString() ?? null;
  return JSON.stringify({type: plan.event, timestamp: now.toISOString(), data});
}

/** Who booked: what they gave; null for what they didn't. */
function clientOf(loaded: Loaded): {name: string | null; email: string | null; phone: string | null} {
  const where = locationOf(loaded.booking);
  return {
    name: loaded.named ? loaded.inviteeName : null,
    email: loaded.inviteeEmail,
    phone: (where.kind === 'PHONE_INVITEE' && where.value) || null,
  };
}

/**
 * The outbox drain's webhook step for one booking (safe to repeat). One read (which events any active
 * subscription wants, and the booking's mark); with neither, done. Else, when there is something new, ONE
 * statement: a delivery per subscription that wants the event (each once) and the new mark. Answers how many
 * deliveries it queued. A client erased while this ran gets none: their name would stay behind in it.
 */
export async function webhookStep(db: Pick<PrismaClient, '$queryRaw'>, loaded: Loaded): Promise<number> {
  const b = loaded.booking;
  const [read] = await db.$queryRaw<{mask: number | null; mark: string | null}[]>`
    SELECT (SELECT bit_or("events") FROM "webhook_subscriptions" WHERE "status" = 'active')::int AS "mask",
      (SELECT "external_id" FROM "booking_syncs" WHERE "booking_id" = ${b.id} AND "host_id" = 0 AND "target" = ${MARK}) AS "mark"`;
  const mark = parseMark(read?.mark);
  if (!read?.mask && !read?.mark) return 0;
  const plan = planWebhook(b, mark);
  if (!plan) return 0;
  const wanted = (Number(read.mask ?? 0) & EVENT_BITS[plan.event]) !== 0;
  const now = new Date();
  const body = webhookBody(loaded, plan, now);
  const withClient = webhookBody(loaded, plan, now, true);
  const slack = slackBody(loaded, plan, mark);
  const [row] = await db.$queryRaw<{queued: number}[]>`
    WITH b AS (SELECT "id" FROM "bookings" WHERE "id" = ${b.id} AND "erased_at" IS NULL FOR SHARE),
    s AS (
      SELECT w."id", CASE WHEN w."kind" = 'slack' THEN ${slack}::text WHEN w."include_client" THEN ${withClient} ELSE ${body} END AS "body"
      FROM "webhook_subscriptions" w, b
      WHERE ${wanted} AND w."status" = 'active' AND (w."events" & ${EVENT_BITS[plan.event]}::int) <> 0
      ORDER BY w."id" LIMIT 21
    ),
    d AS (
      INSERT INTO "webhook_deliveries" ("subscription_id", "event_id", "event", "booking_id", "booking_version", "body")
      SELECT s."id", ${ulid()}, ${plan.event}, ${b.id}, ${b.version}, s."body" FROM s WHERE s."body" IS NOT NULL
      ON CONFLICT ("subscription_id", "booking_id", "booking_version", "event") DO NOTHING
      RETURNING "id"
    ),
    m AS (
      INSERT INTO "booking_syncs" ("booking_id", "host_id", "target", "external_id", "applied_version", "status", "updated_at")
      VALUES (${b.id}, 0, ${MARK}, ${markText(plan.mark)}, ${b.version}, 'active', now())
      ON CONFLICT ("booking_id", "host_id", "target") DO UPDATE SET
        "external_id" = EXCLUDED."external_id", "applied_version" = EXCLUDED."applied_version", "updated_at" = now()
      RETURNING "id"
    )
    SELECT (SELECT count(*) FROM d)::int AS "queued", (SELECT count(*) FROM m)::int AS "marked"`;
  return Number(row?.queued ?? 0);
}

/* --------------------------------- the drain --------------------------------- */

export interface WebhookDrainResult {
  delivered: number;
  /** Given up, cancelled, or a 410. */
  settled: number;
  /** Failed this run, tried again after the back-off. */
  retrying: number;
  /** Subscriptions turned off this run (410, or failing for 24 hours). */
  disabled: number;
  /** Due rows are still waiting: this run ran out of time or its quota. */
  more: boolean;
}

export interface WebhookDrainOptions {
  budgetMs?: number;
  batch?: number;
  concurrency?: number;
  maxPerRun?: number;
  now?: () => number;
}

interface Claimed {
  id: bigint;
  subscription_id: number;
  event_id: string;
  body: string;
  attempts: number;
  created_at: Date;
  url: string;
  secret: string;
  sub_status: string;
  kind: string;
}

/** Takes up to `limit` due rows, soonest first, and sets when each may be taken again (its back-off): ONE statement. */
async function claimDeliveries(db: Pick<PrismaClient, '$queryRaw'>, limit: number): Promise<Claimed[]> {
  return db.$queryRaw<Claimed[]>`
    WITH c AS (
      UPDATE "webhook_deliveries" w SET "claimed_at" = now(), "attempts" = w."attempts" + 1,
        "next_at" = now() + make_interval(mins => CASE
          WHEN w."attempts" + 1 <= 1 THEN 2 WHEN w."attempts" + 1 = 2 THEN 5 WHEN w."attempts" + 1 = 3 THEN 15 ELSE 60 END)
      WHERE w."id" IN (
        SELECT "id" FROM "webhook_deliveries"
        WHERE "status" = 'pending' AND "next_at" <= now()
        ORDER BY "next_at"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING w."id", w."subscription_id", w."event_id", w."body", w."attempts", w."created_at"
    )
    SELECT c.*, s."url", s."secret", s."status" AS "sub_status", s."kind"
    FROM c JOIN "webhook_subscriptions" s ON s."id" = c."subscription_id"`;
}

type RowStatus = 'delivered' | 'failed' | 'cancelled' | 'retry';
type SubOutcome = 'ok' | 'gone' | 'fail';
interface Settled {
  id: bigint;
  status: RowStatus;
  code: number | null;
  error: string | null;
}
interface Disabled {
  id: number;
  status: 'gone' | 'failing';
  url: string;
  kind: string;
  notify_email: string | null;
  created_by: number;
  updated_at: Date;
}

/**
 * Marks a batch, and its subscriptions, in ONE statement. A subscription is written only when something
 * changes: its first failure (`failing_since`), a success after failures, a 410 (`gone`), or a failure 24
 * hours after the first (`failing`). Answers the subscriptions this turned off.
 */
async function settleBatch(db: Pick<PrismaClient, '$queryRaw'>, rows: Settled[], subs: Map<number, SubOutcome>): Promise<Disabled[]> {
  if (!rows.length) return [];
  const subIds = [...subs.keys()];
  return db.$queryRaw<Disabled[]>`
    WITH u AS (
      SELECT * FROM unnest(${rows.map(r => r.id)}::bigint[], ${rows.map(r => r.status)}::text[], ${rows.map(r => r.code)}::int[], ${rows.map(r => r.error)}::text[])
        AS u("id", "s", "code", "err")
    ),
    d AS (
      UPDATE "webhook_deliveries" w SET
        "status" = CASE WHEN u."s" = 'retry' THEN 'pending' ELSE u."s" END,
        "response_code" = u."code"::smallint, "last_error" = u."err", "claimed_at" = NULL,
        "delivered_at" = CASE WHEN u."s" = 'delivered' THEN now() ELSE w."delivered_at" END
      FROM u WHERE w."id" = u."id" AND w."status" = 'pending'
      RETURNING w."id"
    ),
    v AS (SELECT * FROM unnest(${subIds}::int[], ${subIds.map(id => subs.get(id)!)}::text[]) AS v("id", "o")),
    x AS (
      UPDATE "webhook_subscriptions" s SET
        "failing_since" = CASE WHEN v."o" = 'ok' THEN NULL ELSE COALESCE(s."failing_since", now()) END,
        "status" = CASE
          WHEN v."o" = 'gone' THEN 'gone'
          WHEN v."o" = 'fail' AND s."failing_since" <= now() - interval '24 hours' THEN 'failing'
          ELSE s."status" END,
        "updated_at" = now()
      FROM v
      WHERE s."id" = v."id" AND s."status" = 'active' AND (
        v."o" = 'gone'
        OR (v."o" = 'ok' AND s."failing_since" IS NOT NULL)
        OR (v."o" = 'fail' AND (s."failing_since" IS NULL OR s."failing_since" <= now() - interval '24 hours'))
      )
      RETURNING s."id", s."status", s."url", s."kind", s."notify_email", s."created_by", s."updated_at"
    )
    -- \`d\` runs to completion whether or not it is read (as every data-modifying WITH).
    SELECT * FROM x WHERE "status" <> 'active'`;
}

/**
 * Tells the owner a webhook was turned off: the address saved on it, else its maker's (an active account's).
 * Best effort: a failed email is logged, never retried (the dashboard shows the state and why).
 */
async function tellOwner(db: PrismaClient, subs: Disabled[]): Promise<void> {
  const makers = [...new Set(subs.filter(s => !s.notify_email).map(s => s.created_by))];
  const users = makers.length
    ? await db.user.findMany({where: {id: {in: makers}, status: 'active'}, select: {id: true, email: true}, take: makers.length})
    : [];
  const byId = new Map((await withOwnerAddress(db, users)).map(u => [u.id, u.email]));
  for (const sub of subs) {
    const maker = byId.get(sub.created_by);
    const to = sub.notify_email ?? (maker || null);
    const slack = sub.kind === 'slack';
    // The host only: a hook URL's path is often its secret.
    let host = slack ? 'Slack' : 'your receiver';
    try {
      if (!slack) host = new URL(sub.url).host;
    } catch {
      // stored URLs always parse
    }
    if (!to) {
      console.warn(`[webhooks] webhook ${sub.id} turned off (${sub.status}); no address to tell (set one on the Webhooks screen)`);
      continue;
    }
    const why =
      sub.status === 'gone'
        ? `${host} answered 410 Gone, which means it no longer wants these events.`
        : `every delivery to ${host} has failed for 24 hours.`;
    await sendNotice({
      to,
      subject: slack ? 'Your Slack notices were turned off' : 'A webhook was turned off',
      key: `webhook-${sub.id}-off-${sub.status}-${new Date(sub.updated_at).getTime()}`,
      text: slack ? SLACK_OFF : [
        'Hello,',
        '',
        `Your webhook to ${host} was turned off: ${why}`,
        'Booking events are not sent to it until you turn it back on. Check the receiver, then turn the webhook on in your dashboard (Webhooks).',
      ].join('\n'),
      path: '/dashboard/webhooks',
    }).catch(error => console.warn(`[webhooks] notice for webhook ${sub.id} not sent: ${(error as Error).message}`.slice(0, 300)));
  }
}

const SLACK_OFF = [
  'Hello,',
  '',
  'Your booking site could not send its messages to Slack, so it stopped.',
  'Make a new link in Slack and put it on the app’s Secrets page. Then turn Slack on again in your dashboard (Webhooks and API).',
].join('\n');

/** Posts due deliveries until none are due, `budgetMs` is spent or `maxPerRun` started. */
export async function drainWebhooks(db: PrismaClient, opts: WebhookDrainOptions = {}): Promise<WebhookDrainResult> {
  const now = opts.now ?? Date.now;
  const until = now() + (opts.budgetMs ?? WEBHOOK_BUDGET_MS);
  const batch = Math.max(1, opts.batch ?? WEBHOOK_BATCH);
  const concurrency = Math.max(1, opts.concurrency ?? WEBHOOK_CONCURRENCY);
  const maxPerRun = Math.max(1, opts.maxPerRun ?? WEBHOOK_MAX_PER_RUN);
  const out: WebhookDrainResult = {delivered: 0, settled: 0, retrying: 0, disabled: 0, more: false};
  let started = 0;
  for (;;) {
    if (now() >= until || started >= maxPerRun) {
      out.more = true;
      break;
    }
    const take = Math.min(batch, maxPerRun - started);
    const claimed = await claimDeliveries(db, take);
    started += claimed.length;
    if (!claimed.length) break;
    // Those from before secrets were locked. Never over a new one made meanwhile.
    for (const [id, secret] of new Map(claimed.flatMap(r => (isPlain(r.secret) ? [[r.subscription_id, r.secret] as const] : [])))) {
      await db.$executeRaw`UPDATE "webhook_subscriptions" SET "secret" = ${await lockSecret(secret)}, "secret_hint" = ${hintOf(secret)} WHERE "id" = ${id} AND "secret" = ${secret}`;
    }
    const settled: Settled[] = [];
    const subs = new Map<number, SubOutcome>();
    const note = (id: number, o: SubOutcome) => {
      const was = subs.get(id);
      // A 410 wins; one success in the batch clears the failing clock.
      if (was === 'gone' || (was === 'ok' && o === 'fail')) return;
      subs.set(id, o);
    };
    let next = 0;
    const worker = async () => {
      while (next < claimed.length) {
        const row = claimed[next++]!;
        const attempts = Number(row.attempts);
        if (row.sub_status !== 'active') {
          settled.push({id: row.id, status: 'cancelled', code: null, error: null});
          out.settled++;
          continue;
        }
        const expired = now() - new Date(row.created_at).getTime() >= WEBHOOK_GIVE_UP_MS;
        // Claimed past its last try (a run died during it), or too old: given up without a post.
        if (attempts > WEBHOOK_MAX_ATTEMPTS || expired) {
          settled.push({id: row.id, status: 'failed', code: null, error: null});
          out.settled++;
          continue;
        }
        const r = row.kind === 'slack' ? await postSlack(row.body) : await postWebhook({url: row.url, secret: row.secret}, row.event_id, row.body);
        if (r.ok) {
          settled.push({id: row.id, status: 'delivered', code: r.status, error: null});
          note(row.subscription_id, 'ok');
          out.delivered++;
        } else if (r.gone) {
          settled.push({id: row.id, status: 'failed', code: r.status, error: r.error});
          note(row.subscription_id, 'gone');
          out.settled++;
        } else {
          // Slack that answers too late has most likely taken it, and can't know a repeat (a receiver knows `webhook-id`).
          const last = attempts >= WEBHOOK_MAX_ATTEMPTS || r.error === 'refused_url' || (row.kind === 'slack' && r.error === 'timeout');
          settled.push({id: row.id, status: last ? 'failed' : 'retry', code: r.status, error: r.error});
          note(row.subscription_id, 'fail');
          if (last) out.settled++;
          else out.retrying++;
        }
      }
    };
    await Promise.all(Array.from({length: Math.min(concurrency, claimed.length)}, worker));
    const disabled = await settleBatch(db, settled, subs);
    if (disabled.length) {
      out.disabled += disabled.length;
      for (const s of disabled) console.warn(`[webhooks] webhook ${s.id} turned off: ${s.status}`);
      await tellOwner(db, disabled);
    }
    if (claimed.length < take) break;
  }
  return out;
}

/* ----------------------------------- tests ----------------------------------- */

/**
 * "Send a test": one signed `webhook.test` POST now (no retry), kept in the subscription's deliveries.
 * Never changes the subscription's failing clock.
 */
export async function sendTestWebhook(db: PrismaClient, sub: {id: number; url: string; secret: string; kind: string}): Promise<PostOutcome & {eventId: string}> {
  const eventId = ulid();
  const slack = sub.kind === 'slack';
  const body = slack ? JSON.stringify({text: 'A test from your booking site. New, moved and cancelled bookings show here.'}) : JSON.stringify({
    type: 'webhook.test',
    timestamp: new Date().toISOString(),
    data: {subscriptionId: sub.id, message: 'A test from your booking site. Your receiver is connected.'},
  });
  const r = await (slack ? postSlack(body) : postWebhook(sub, eventId, body));
  await db.$executeRaw`
    INSERT INTO "webhook_deliveries" ("subscription_id", "event_id", "event", "body", "status", "attempts", "response_code", "last_error", "delivered_at", "claimed_at")
    VALUES (${sub.id}, ${eventId}, 'webhook.test', ${body}, ${r.ok ? 'delivered' : 'failed'}, 1, ${r.status}::smallint, ${r.error},
      ${r.ok ? new Date() : null}::timestamptz, NULL)`;
  return {...r, eventId};
}

/* --------------------------------- send again --------------------------------- */

/** One given-up message once more, now: the same id and body, so a receiver that did get it knows it. Null: nothing to send. */
export async function sendAgain(db: PrismaClient, subscriptionId: number, deliveryId: bigint): Promise<PostOutcome | null> {
  // Taken by one click: a second one within ten seconds finds nothing.
  const [row] = await db.$queryRaw<{event_id: string; body: string; url: string; secret: string}[]>`
    UPDATE "webhook_deliveries" w SET "claimed_at" = now(), "attempts" = LEAST(w."attempts" + 1, 999)
    FROM "webhook_subscriptions" s
    WHERE w."id" = ${deliveryId} AND w."subscription_id" = ${subscriptionId} AND s."id" = w."subscription_id" AND s."kind" = 'webhook'
      AND w."status" = 'failed' AND w."event" <> 'webhook.test' AND (w."claimed_at" IS NULL OR w."claimed_at" < now() - interval '10 seconds')
    RETURNING w."event_id", w."body", s."url", s."secret"`;
  if (!row) return null;
  const r = await postWebhook(row, row.event_id, row.body);
  await db.$executeRaw`
    UPDATE "webhook_deliveries" SET "status" = ${r.ok ? 'delivered' : 'failed'}, "response_code" = ${r.status}::smallint, "last_error" = ${r.error},
      "delivered_at" = ${r.ok ? new Date() : null}::timestamptz
    WHERE "id" = ${deliveryId}`;
  return r;
}

/* ---------------------------------- cleanup ---------------------------------- */

/** Deliveries go 30 days after they were made, 5,000 at a time (index `webhook_deliveries_created_at_idx`). */
export async function purgeWebhookDeliveries(db: Pick<PrismaClient, '$executeRaw'>, now = new Date()): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "webhook_deliveries" WHERE "id" IN (
      SELECT "id" FROM "webhook_deliveries" WHERE "created_at" < ${new Date(now.getTime() - WEBHOOK_KEEP_DAYS * 86_400_000)}
      ORDER BY "created_at" LIMIT 5000
    )`;
}

