import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {ANALYTICS_LIMITS as L} from '../../lib/analytics';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {type AnalyticsScope, rangeLength, readAnalytics, statsToday} from '../analytics';
import {readCampaigns} from '../campaign-report';
import {PERMISSIONS} from '../permissions';
import {readPopularTimes} from '../popular-times';
import {readRatings} from '../ratings';
import {reachesHost, reachOf} from '../reach';
import {addDays, isCalendarDate} from '../slots';

/**
 * Analytics (docs/CALENDLY-PARITY-DESIGN.md step 2.7; docs/API.md has the request and the answer; how the
 * numbers are made: src/server/analytics.ts).
 *
 *   GET /site-api/analytics?from=&to=&appointmentId=&hostId=
 *       totals, one row per day, by appointment and by host, for the days `from`..`to` (`YYYY-MM-DD` in the
 *       analytics zone, both included; default: the last 30 days to today; at most 366 days, never after today)
 *
 *   GET /site-api/analytics/popular-times   the same query: when meetings take place, by weekday and hour
 *       (src/server/popular-times.ts)
 *
 *   GET /site-api/analytics/campaigns   the same query: bookings made through a link with campaign tags, by source and
 *       campaign (src/server/campaign-report.ts)
 *
 *   GET /site-api/analytics/ratings   the same query: what clients gave the visits of these days, by service and by host
 *       (src/server/ratings.ts)
 *
 * Holders of `site:booking:read` see every booking; `site:booking:read_own` only the bookings of appointments
 * they host or were booked with (as the bookings list), and only themselves in the per-host table; an admin of a team
 * sees that team's too (`reach.ts`). With `_own`, `hostId` may only be somebody they reach (another host: 404, no oracle).
 * One database statement (the rollup's past days and today counted live, together); private, never cached
 * on the server (it is per viewer, read rarely, and today changes by the minute): the dashboard keeps it 30 s.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the dates.'), fields});

const idOf = (value: unknown) => {
  const n = typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

/** Checks the query: the range (real dates, from ≤ to ≤ today, at most `rangeDays`) and the filters. Pure. */
export function parseAnalyticsQuery(
  value: Record<string, unknown>,
  today: string
): {from: string; to: string; appointmentId: number | null; hostId: number | null} | {fields: Fields} {
  const fields: Fields = {};
  const given = (key: string) => typeof value[key] === 'string' && value[key] !== '';
  const to = given('to') ? (value.to as string) : today;
  const from = given('from') ? (value.from as string) : addDays(isCalendarDate(to) ? to : today, -29);
  if (!isCalendarDate(to)) fields.to = 'Give a date like 2026-12-31.';
  else if (to > today) fields.to = 'The range can’t end after today.';
  if (!isCalendarDate(from)) fields.from = 'Give a date like 2026-12-01.';
  else if (isCalendarDate(to) && from > to) fields.from = 'The start must be on or before the end.';
  else if (isCalendarDate(to) && rangeLength(from, to) > L.rangeDays) fields.from = `Choose at most ${L.rangeDays} days.`;
  const appointmentId = given('appointmentId') ? idOf(value.appointmentId) : null;
  if (appointmentId === undefined) fields.appointmentId = 'Choose an appointment.';
  const hostId = given('hostId') ? idOf(value.hostId) : null;
  if (hostId === undefined) fields.hostId = 'Choose a host.';
  if (Object.keys(fields).length) return {fields};
  return {from, to, appointmentId: appointmentId ?? null, hostId: hostId ?? null};
}

const analyticsQuery = validator('query', (value, c) => {
  const parsed = parseAnalyticsQuery(value, statsToday());
  if ('fields' in parsed) return c.json(invalid(parsed.fields), 422);
  return parsed;
});

/** What the viewer may count: every booking, or their own; null: they asked for another host's. */
async function scopeOf(c: Context, hostId: number | null): Promise<AnalyticsScope | null> {
  const reach = await reachOf(c, PERMISSIONS.BOOKING_READ);
  if (reach.all) return {all: true};
  return hostId === null || reachesHost(reach, hostId) ? {all: false, me: reach} : null;
}
const noHost = (c: Context) => c.json(problem('not_found', 'No such host.'), 404);

export const analyticsRoutes = new Hono()
  .get('/', analyticsQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const scope = await scopeOf(c, q.hostId);
    if (!scope) return noHost(c);
    const report = await readAnalytics(c.var.db, {...q, today: statsToday(), scope});
    c.header('Cache-Control', 'private, no-store');
    return c.json({report});
  })

  .get('/popular-times', analyticsQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const scope = await scopeOf(c, q.hostId);
    if (!scope) return noHost(c);
    const popular = await readPopularTimes(c.var.db, {...q, scope});
    c.header('Cache-Control', 'private, no-store');
    return c.json({popular});
  })

  .get('/campaigns', analyticsQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const scope = await scopeOf(c, q.hostId);
    if (!scope) return noHost(c);
    const campaigns = await readCampaigns(c.var.db, {...q, scope});
    c.header('Cache-Control', 'private, no-store');
    return c.json({campaigns});
  })

  .get('/ratings', analyticsQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const scope = await scopeOf(c, q.hostId);
    if (!scope) return noHost(c);
    const ratings = await readRatings(c.var.db, {...q, scope});
    c.header('Cache-Control', 'private, no-store');
    return c.json({ratings});
  });
