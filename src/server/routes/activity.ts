import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {ACTIVITY_KINDS, ACTIVITY_PERIODS, ACTIVITY_SEARCH_MAX, type ActivityKind, type ActivityPeriod, type ActivityRow, isActivityKind, isActivityPeriod} from '../../lib/activity';
import {CORE} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {can} from '../can';
import {PERMISSIONS as P} from '../permissions';

/**
 * `/site-api/activity` (site:audit:read): the audit log with filters, for the dashboard's
 * Activity screen and the overview. The managed `GET /admin/audit` has the same rows; these also say what each was done
 * to by its name (`namesOf`: only what this reader may open elsewhere), and are narrowed by:
 *
 *   GET /activity?before=&kind=&period=&who=
 *     kind    one of ACTIVITY_KINDS (a fixed list of actions)      index audit_events(action, id)
 *     period  day | week | month | quarter (a window back from now)  index audit_events(created_at)
 *     who     part of the name of the person who did it (≤ 20 people) index audit_events(actor_user_id, id)
 *     before  keyset: the last id of the previous page
 */

type Env = {Variables: {db: PrismaClient; viewer: Viewer}};

const PAGE = 25;
/** The most people a "who" search narrows to: more means the words are too broad. */
const WHO_MAX = 20;

type Query = {before: bigint | null; kind: ActivityKind | null; period: ActivityPeriod | null; who: string};

/** Who may read the names of each kind of target: holders of ANY of these, over every record ('own' is not enough). */
const SETUP = [P.SETUP_READ, P.APPOINTMENT_MANAGE];
const PAYMENTS = [P.PAYMENTS_VIEW, P.PAYMENTS_MANAGE];
const BOOKINGS = [P.BOOKING_READ];
const READERS: Record<string, readonly string[]> = {
  appointment: SETUP,
  meeting_poll: SETUP,
  automation: SETUP,
  routing_form: SETUP,
  event: SETUP,
  schedule: [P.SETUP_READ, P.SCHEDULE_MANAGE],
  group: [P.SETUP_READ, P.GROUP_MANAGE],
  booking: BOOKINGS,
  contact: BOOKINGS,
  contact_message: BOOKINGS,
  deal: BOOKINGS,
  quick_room: BOOKINGS,
  coupon: PAYMENTS,
  package: PAYMENTS,
  client_package: PAYMENTS,
  sale: PAYMENTS,
  pay_link: PAYMENTS,
  provider_price: PAYMENTS,
  webhook: [P.WEBHOOK_READ, P.WEBHOOK_MANAGE],
  api_key: [P.API_KEY_MANAGE],
  role: [CORE.AUDIT_READ],
};

interface Target {
  type: string;
  id: string;
}
interface Named {
  type: string;
  key: string;
  name: string | null;
  note: string | null;
}
const keyOf = (t: Target) => `${t.type}:${t.id}`;

/** What a line is about. A link for one client goes by its appointment: the link itself has no name, and may be gone. */
function targetOf(row: {targetType: string | null; targetId: string | null; meta: unknown}): Target | null {
  if (row.targetType === 'one_off_link') {
    const id = (row.meta as {appointmentId?: unknown} | null)?.appointmentId;
    return typeof id === 'number' ? {type: 'appointment', id: String(id)} : null;
  }
  return row.targetType && row.targetId ? {type: row.targetType, id: row.targetId} : null;
}

/** A webhook by its host only: the rest of its address is often a secret. An email's subject without its `{{tags}}`. */
const shown = (r: Named): string | null => {
  if (!r.name) return null;
  if (r.type !== 'webhook') return r.name.replace(/\{\{[^{}]*\}\}/g, '…');
  try {
    return new URL(r.name).host;
  } catch {
    return null;
  }
};

/** The names of a page's targets, each kind only for who may see it, in ONE statement of primary-key reads (at most a page of them). */
async function namesOf(c: Context, db: PrismaClient, targets: Target[]): Promise<Map<string, {name: string | null; note: string | null}>> {
  const kinds = [...new Set(targets.map(t => t.type))].filter(type => Object.hasOwn(READERS, type));
  const allowed = new Set((await Promise.all(kinds.map(async type => ((await Promise.all(READERS[type]!.map(p => can(c, p)))).some(Boolean) ? [type] : [])))).flat());
  // Everything but a role is known by a number.
  const wanted = [...new Map(targets.map(t => [keyOf(t), t])).values()].filter(t => allowed.has(t.type) && (t.type === 'role' || /^[1-9]\d{0,8}$/.test(t.id)));
  if (!wanted.length) return new Map();
  const rows = await db.$queryRaw<Named[]>`
    WITH t AS (
      SELECT * FROM unnest(${wanted.map(t => t.type)}::text[], ${wanted.map(t => t.id)}::text[], ${wanted.map(t => (t.type === 'role' ? 0 : Number(t.id)))}::int[]) AS t("type", "key", "id")
    )
    SELECT t."type", t."key", x."title"::text AS "name", NULL::text AS "note" FROM t JOIN "appointments" x ON x."id" = t."id" WHERE t."type" = 'appointment'
    UNION ALL SELECT t."type", t."key", a."title", NULL FROM t JOIN "meeting_polls" x ON x."id" = t."id" JOIN "appointments" a ON a."id" = x."appointment_id" WHERE t."type" = 'meeting_poll'
    UNION ALL SELECT t."type", t."key", NULLIF(x."subject", ''), COALESCE(a."title", 'Every appointment')
      FROM t JOIN "notification_rules" x ON x."id" = t."id" LEFT JOIN "appointments" a ON a."id" = x."appointment_id" WHERE t."type" = 'automation'
    UNION ALL SELECT t."type", t."key", x."title", NULL FROM t JOIN "routing_forms" x ON x."id" = t."id" WHERE t."type" = 'routing_form'
    UNION ALL SELECT t."type", t."key", x."title", NULL FROM t JOIN "events" x ON x."id" = t."id" WHERE t."type" = 'event'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "availability_schedules" x ON x."id" = t."id" WHERE t."type" = 'schedule'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "host_groups" x ON x."id" = t."id" WHERE t."type" = 'group'
    UNION ALL SELECT t."type", t."key", COALESCE(NULLIF(btrim(concat_ws(' ', x."first_name", x."last_name")), ''), u."name"), a."title"
      FROM t JOIN "bookings" x ON x."id" = t."id" JOIN "appointments" a ON a."id" = x."appointment_id" LEFT JOIN "users" u ON u."id" = x."user_id" WHERE t."type" = 'booking'
    UNION ALL SELECT t."type", t."key", COALESCE(NULLIF(btrim(concat_ws(' ', x."first_name", x."last_name")), ''), u."name"), NULL
      FROM t JOIN "contacts" x ON x."id" = t."id" LEFT JOIN "users" u ON u."id" = x."user_id" WHERE t."type" = 'contact'
    UNION ALL SELECT t."type", t."key", x."subject", NULL FROM t JOIN "contact_messages" x ON x."id" = t."id" WHERE t."type" = 'contact_message'
    UNION ALL SELECT t."type", t."key", x."title", NULL FROM t JOIN "deals" x ON x."id" = t."id" WHERE t."type" = 'deal'
    UNION ALL SELECT t."type", t."key", x."title", NULL FROM t JOIN "quick_rooms" x ON x."id" = t."id" WHERE t."type" = 'quick_room'
    UNION ALL SELECT t."type", t."key", x."code", a."title" FROM t JOIN "coupons" x ON x."id" = t."id" JOIN "appointments" a ON a."id" = x."appointment_id" WHERE t."type" = 'coupon'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "packages" x ON x."id" = t."id" WHERE t."type" = 'package'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "client_packages" x ON x."id" = t."id" WHERE t."type" = 'client_package'
    UNION ALL SELECT t."type", t."key", x."title", NULL FROM t JOIN "sales" x ON x."id" = t."id" WHERE t."type" = 'sale'
    UNION ALL SELECT t."type", t."key", x."title", NULL FROM t JOIN "pay_links" x ON x."id" = t."id" WHERE t."type" = 'pay_link'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "provider_prices" x ON x."id" = t."id" WHERE t."type" = 'provider_price'
    UNION ALL SELECT t."type", t."key", x."url", NULL FROM t JOIN "webhook_subscriptions" x ON x."id" = t."id" WHERE t."type" = 'webhook'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "api_keys" x ON x."id" = t."id" WHERE t."type" = 'api_key'
    UNION ALL SELECT t."type", t."key", x."name", NULL FROM t JOIN "roles" x ON x."slug" = t."key" WHERE t."type" = 'role'`;
  return new Map(rows.map(r => [`${r.type}:${r.key}`, {name: shown(r), note: r.note}]));
}

export const activityRoutes = new Hono<Env>().get(
  '/',
  validator('query', (value, c) => {
    const before = typeof value.before === 'string' && /^\d{1,19}$/.test(value.before) ? BigInt(value.before) : null;
    const kind = value.kind === undefined || value.kind === '' ? null : isActivityKind(value.kind) ? value.kind : undefined;
    const period = value.period === undefined || value.period === '' ? null : isActivityPeriod(value.period) ? value.period : undefined;
    const who = typeof value.who === 'string' ? value.who.trim() : '';
    if (kind === undefined || period === undefined || who.length > ACTIVITY_SEARCH_MAX)
      return c.json(problem('invalid_input', 'Pick the filters from the lists, and keep the name under 80 characters.'), 422);
    return {before, kind, period, who} satisfies Query;
  }),
  withViewer,
  requireAuth,
  requirePermission(CORE.AUDIT_READ),
  withDb,
  async c => {
    const {before, kind, period, who} = c.req.valid('query');
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');

    // The two lookups the filter needs, at once: who matches the name, where the window starts.
    const since = period ? new Date(Date.now() - ACTIVITY_PERIODS[period] * 86_400_000) : null;
    const [people, first] = await Promise.all([
      who
        ? db.user.findMany({where: {name: {contains: who, mode: 'insensitive'}}, select: {id: true}, orderBy: {id: 'asc'}, take: WHO_MAX})
        : null,
      since ? db.auditEvent.findFirst({where: {createdAt: {gte: since}}, select: {id: true}, orderBy: {createdAt: 'asc'}}) : null,
    ]);
    const empty = () => c.json({events: [] as ActivityRow[], nextBefore: null});
    if (people && people.length === 0) return empty();
    if (since && !first) return empty();

    const rows = await db.auditEvent.findMany({
      select: {id: true, actorUserId: true, action: true, targetType: true, targetId: true, meta: true, createdAt: true},
      where: {
        // Ids grow with time: the window is an id range, so the newest-first scan stops there.
        ...(before || first ? {id: {...(before ? {lt: before} : {}), ...(first ? {gte: first.id} : {})}} : {}),
        ...(kind ? {action: {in: [...ACTIVITY_KINDS[kind]]}} : {}),
        ...(people ? {actorUserId: {in: people.map(p => p.id)}} : {}),
      },
      orderBy: {id: 'desc'},
      take: PAGE + 1,
    });
    const page = rows.slice(0, PAGE);

    // The actors and the people acted on, in ONE bounded lookup, and the records, in another (names only, never emails).
    const targetIds = page.filter(r => r.targetType === 'user').map(r => Number(r.targetId)).filter(id => Number.isSafeInteger(id) && id > 0);
    const ids = [...new Set([...page.map(r => r.actorUserId).filter((id): id is number => id !== null), ...targetIds])];
    const targets = page.map(targetOf);
    const [users, records] = await Promise.all([
      ids.length ? db.user.findMany({where: {id: {in: ids}}, select: {id: true, name: true}, take: PAGE * 2}) : [],
      namesOf(c, db, targets.flatMap(t => t ?? [])),
    ]);
    const names = new Map(users.map(u => [u.id, u.name]));
    const events: ActivityRow[] = page.map((row, at) => {
      const target = targets[at];
      const record = target ? records.get(keyOf(target)) : undefined;
      return {
        id: row.id.toString(),
        actor: row.actorUserId === null ? null : {id: row.actorUserId, name: names.get(row.actorUserId) ?? 'Someone who left'},
        action: row.action,
        target: row.targetType ? `${row.targetType}:${row.targetId ?? ''}` : null,
        targetName: row.targetType === 'user' ? (names.get(Number(row.targetId)) ?? null) : (record?.name ?? null),
        targetNote: record?.note ?? null,
        meta: (row.meta as Record<string, unknown> | null) ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
    return c.json({events, nextBefore: rows.length > PAGE ? events.at(-1)!.id : null});
  }
);
