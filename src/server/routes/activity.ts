import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {ACTIVITY_KINDS, ACTIVITY_PERIODS, ACTIVITY_SEARCH_MAX, type ActivityKind, type ActivityPeriod, isActivityKind, isActivityPeriod} from '../../lib/activity';
import {CORE} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {AuditRow, Viewer} from '../../platform/types';

/**
 * `/site-api/activity` (site:audit:read): the audit log with filters, for the dashboard's
 * Activity screen. The unfiltered feed is the managed `GET /admin/audit`; this is the same rows
 * and the same shape, narrowed by:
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
    const empty = () => c.json({events: [] as AuditRow[], nextBefore: null});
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

    // The actors and the people acted on, in ONE bounded lookup (names only, never emails).
    const targetIds = page.filter(r => r.targetType === 'user').map(r => Number(r.targetId)).filter(id => Number.isSafeInteger(id) && id > 0);
    const ids = [...new Set([...page.map(r => r.actorUserId).filter((id): id is number => id !== null), ...targetIds])];
    const names = new Map(
      (ids.length ? await db.user.findMany({where: {id: {in: ids}}, select: {id: true, name: true}, take: PAGE * 2}) : []).map(u => [u.id, u.name])
    );
    const events: AuditRow[] = page.map(row => ({
      id: row.id.toString(),
      actor: row.actorUserId === null ? null : {id: row.actorUserId, name: names.get(row.actorUserId) ?? `User ${row.actorUserId}`},
      action: row.action,
      target: row.targetType ? `${row.targetType}:${row.targetId ?? ''}` : null,
      targetName: row.targetType === 'user' ? (names.get(Number(row.targetId)) ?? null) : null,
      meta: (row.meta as Record<string, unknown> | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
    return c.json({events, nextBefore: rows.length > PAGE ? events.at(-1)!.id : null});
  }
);
