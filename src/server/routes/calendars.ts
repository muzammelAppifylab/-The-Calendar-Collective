import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {CalendarConnection} from '../../lib/booking';
import {audit} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {behindOf, forgetCalendar, syncCalendar, upcomingOf} from '../calendar-sync';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {enqueueEffects, kickEffects} from '../effects';
import {maskEmail} from '../booking-queries';
import {calendarKey, CALENDAR_SECRET, listEvents, problemOf} from '../google-calendar';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {overLimit, tooMany} from './bookings';
import {ownerFor, ownerQuery} from './schedules';

/**
 * A host's Google calendar (src/server/calendar-sync.ts), for holders of `site:schedule:manage` (every host's) or
 * `site:schedule:manage_own` (their own); the GET also `site:setup:read`, as time off is:
 *   GET    /site-api/calendars?hostId=    is it possible here, the address to share with, and the calendar connected
 *   PUT    /site-api/calendars            {hostId?, calendarId}: checks it with Google, reads it, writes the bookings to come
 *   DELETE /site-api/calendars?hostId=    lets it go
 * Another host's (without `manage`) is a 404. A calendar somebody else connected, or that is another person's own
 * address here, is answered exactly like one that isn't shared: nothing is said about whose it is.
 */

/** A Google address, or a calendar's own id (`…@group.calendar.google.com`). */
const CALENDAR_ID = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,128}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

const connectBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const calendarId = typeof v.calendarId === 'string' ? v.calendarId.trim().toLowerCase() : '';
  const fields: Record<string, string> = {};
  if (calendarId.length > 254 || !CALENDAR_ID.test(calendarId)) fields.calendarId = 'Enter your Google address, like name@gmail.com, or the calendar’s ID from its settings.';
  const hostId = v.hostId === undefined || v.hostId === null ? undefined : v.hostId;
  if (hostId !== undefined && (typeof hostId !== 'number' || !Number.isSafeInteger(hostId) || hostId < 1)) fields.hostId = 'Choose a host.';
  const first = Object.values(fields)[0];
  return first ? c.json({...problem('invalid_input', first), fields}, 422) : {calendarId, hostId: hostId as number | undefined};
});

/** `full`: the calendar's address in full (its own host, and who manages every host's hours); masked for who only looks. */
async function connectionOf(db: PrismaClient, hostId: number, full = true): Promise<CalendarConnection> {
  const key = calendarKey();
  const row = await db.hostCalendar.findUnique({where: {hostId}, select: {calendarId: true, canWrite: true, problem: true, syncedAt: true}});
  // The key was taken away: said even before the next read finds out.
  const keyProblem = key.state === 'ready' ? null : 'key';
  return {
    state: key.state,
    shareWith: key.state === 'ready' ? key.shareWith : null,
    secretName: CALENDAR_SECRET,
    calendar: row && {
      calendarId: full ? row.calendarId : maskEmail(row.calendarId),
      canWrite: row.canWrite,
      problem: keyProblem ?? (row.problem as NonNullable<CalendarConnection['calendar']>['problem']),
      syncedAt: row.syncedAt?.toISOString() ?? null,
    },
  };
}

const notFound = (c: Context) => c.json(problem('not_found', 'No such host.'), 404);
const notShared = (c: Context) =>
  c.json({...problem('calendar_not_shared', 'Google won’t show us this calendar. Check the address, and that it is shared with the address above.'), fields: {calendarId: 'Not shared with us yet, or not the right address.'}}, 409);

const isTaken = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';

export const calendarRoutes = new Hono()
  .get('/', ownerQuery('hostId'), withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const host = await ownerFor(c, c.var.db, c.req.valid('query').owner, true);
    if (!host) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    const full = host === c.var.viewer.id || (await can(c, PERMISSIONS.SCHEDULE_MANAGE));
    return c.json(await connectionOf(c.var.db, host, full));
  })

  .put('/', connectBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const {calendarId, hostId} = c.req.valid('json');
    const db = c.var.db;
    const host = await ownerFor(c, db, hostId);
    if (!host) return notFound(c);
    if (await overLimit(c, db, {kind: 'calendar', account: c.var.viewer.id!})) return tooMany(c);
    if (calendarKey().state !== 'ready') return c.json(problem('calendar_not_set_up', 'Google Calendar isn’t turned on for this site yet.'), 409);

    // Theirs only: never one a colleague connected, nor a colleague's own address.
    const [taken, other, before] = await Promise.all([
      db.hostCalendar.findFirst({where: {calendarId, hostId: {not: host}}, select: {hostId: true}}),
      db.user.findFirst({where: {email: calendarId, id: {not: host}}, select: {id: true}}),
      db.hostCalendar.findUnique({where: {hostId: host}, select: {calendarId: true, syncedAt: true}}),
    ]);
    if (taken || other) return notShared(c);
    const now = new Date();
    const read = await listEvents(calendarId, now, new Date(now.getTime() + 60_000));
    if (!read.ok) {
      const why = problemOf(read);
      if (why === 'not_shared') return notShared(c);
      if (why === 'api_off') return c.json(problem('calendar_api_off', 'The Google Calendar API isn’t turned on in the Google project this site’s key is from. The site’s owner can turn it on there.'), 409);
      if (why === 'key') return c.json(problem('calendar_key_refused', 'Google refuses this site’s key. The site’s owner needs to add a new one.'), 409);
      return c.json(problem('calendar_unreachable', 'Google Calendar didn’t answer. Try again in a minute.'), 503);
    }
    try {
      await db.$transaction(async tx => {
        // Another calendar than before: the old one's times and events are let go first.
        if (before && before.calendarId !== calendarId) await forgetCalendar(tx, host);
        await tx.hostCalendar.upsert({
          where: {hostId: host},
          create: {hostId: host, calendarId, canWrite: read.data.canWrite},
          update: {calendarId, canWrite: read.data.canWrite, problem: null},
        });
      });
    } catch (error) {
      if (isTaken(error)) return notShared(c);
      throw error;
    }
    await syncCalendar(db, {hostId: host, calendarId});
    if (read.data.canWrite) {
      const same = before?.calendarId === calendarId;
      await enqueueEffects(db, [...new Set([...(await upcomingOf(db, host)), ...(same ? await behindOf(db, host, before.syncedAt) : [])])]);
      background(c, kickEffects(c.req.url));
    }
    if (before?.calendarId !== calendarId) await audit(db, {actorUserId: c.var.viewer.id, action: 'calendar_connected', target: ['user', host]});
    return c.json(await connectionOf(db, host));
  })

  .delete('/', ownerQuery('hostId'), withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const host = await ownerFor(c, db, c.req.valid('query').owner);
    if (!host) return notFound(c);
    if (await db.$transaction(tx => forgetCalendar(tx, host))) await audit(db, {actorUserId: c.var.viewer.id, action: 'calendar_disconnected', target: ['user', host]});
    return c.json(await connectionOf(db, host));
  });
