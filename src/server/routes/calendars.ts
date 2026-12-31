import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L, type CalendarConnection, type HostCalendar} from '../../lib/booking';
import {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {forbidden, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {cleanLink} from '../calendar-links';
import {type AnyProblem, behindOf, calendarRow, forgetCalendar, syncCalendar, upcomingOf} from '../calendar-sync';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {enqueueEffects, kickEffects} from '../effects';
import {maskEmail} from '../booking-queries';
import {calendarKey, CALENDAR_SECRET, listEvents, problemOf} from '../google-calendar';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {overLimit, tooMany} from './bookings';
import {servicesWhere} from './limit-groups';
import {peopleOf, type Reach, reachOf, readReachOf, servicesOfHostSeen} from '../reach';
import {ownerFor, ownerQuery} from './schedules';

/**
 * A host's calendars (src/server/calendar-sync.ts), for holders of `site:schedule:manage` (every host's) or
 * `site:schedule:manage_own` (their own); the GET also `site:setup:read`, as time off is. Every change answers the list:
 *   GET    /site-api/calendars?hostId=    is Google possible here, the address to share with, the calendars connected
 *   PUT    /site-api/calendars            {hostId?, calendarId}: a Google one, checked with Google and read. The first takes the bookings
 *   POST   /site-api/calendars/links      {hostId?, link, label}: an `.ics` link of a known provider, read
 *   POST   /site-api/calendars/:id/read   reads it now
 *   PATCH  /site-api/calendars/:id        {label?, blocks?, addsBookings?, cancelOnDelete?, skips?}
 *   DELETE /site-api/calendars/:id        lets it go
 * Another host's (without `manage`) is a 404. A calendar somebody else connected, or that is another person's own
 * address here, is answered exactly like one that isn't shared: nothing is said about whose it is. Anybody can type a
 * colleague's address, so without `site:schedule:manage` a host connects only the Google calendar of the address they sign
 * in with; any other one is connected for them by who holds it. A link is a secret of its own, and is never sent
 * back, to anybody. `cancelOnDelete` lets a deletion in Google cancel bookings, so it also takes `site:booking:manage`
 * (or `_own`, for their own calendar).
 */

/** A Google address, or a calendar's own id (`…@group.calendar.google.com`). */
const CALENDAR_ID = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,128}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** Bookings still to come that are written again when a calendar's part changes. */
const REWRITE_MAX = 1000;

type Fields = Record<string, string>;
const invalid = (c: Context, fields: Fields) => c.json({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields}, 422);
const bodyOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? n : undefined;
};
function hostOf(v: Record<string, unknown>, fields: Fields): number | undefined {
  if (v.hostId === undefined || v.hostId === null) return undefined;
  if (typeof v.hostId !== 'number' || !idOf(v.hostId)) fields.hostId = 'Choose a host.';
  return v.hostId as number;
}
function labelOf(v: Record<string, unknown>, fields: Fields): string {
  // eslint-disable-next-line no-control-regex
  const label = typeof v.label === 'string' ? v.label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  if (label.length > L.calendarLabel) fields.label = `Keep the name under ${L.calendarLabel} characters.`;
  return label;
}

const connectBody = validator('json', (value, c) => {
  const v = bodyOf(value);
  const calendarId = typeof v.calendarId === 'string' ? v.calendarId.trim().toLowerCase() : '';
  const fields: Fields = {};
  if (calendarId.length > 254 || !CALENDAR_ID.test(calendarId)) fields.calendarId = 'Enter your Google address, like name@gmail.com, or the calendar’s ID from its settings.';
  const hostId = hostOf(v, fields);
  return Object.keys(fields).length ? invalid(c, fields) : {calendarId, hostId};
});

const linkBody = validator('json', (value, c) => {
  const v = bodyOf(value);
  const fields: Fields = {};
  const link = typeof v.link === 'string' ? cleanLink(v.link) : null;
  if (!link) fields.link = 'Paste the calendar link (it ends in .ics, or starts with webcal) from Google, iCloud, Outlook, Fastmail or Proton.';
  const label = labelOf(v, fields);
  const hostId = hostOf(v, fields);
  return Object.keys(fields).length || !link ? invalid(c, fields) : {link, label, hostId};
});

const changeBody = validator('json', (value, c) => {
  const v = bodyOf(value);
  const fields: Fields = {};
  const flag = (key: 'blocks' | 'addsBookings' | 'cancelOnDelete') => {
    if (v[key] !== undefined && typeof v[key] !== 'boolean') fields[key] = 'Choose on or off.';
    return v[key] as boolean | undefined;
  };
  const out = {label: v.label === undefined ? undefined : labelOf(v, fields), blocks: flag('blocks'), addsBookings: flag('addsBookings'), cancelOnDelete: flag('cancelOnDelete'), skips: undefined as number[] | undefined};
  if (v.skips !== undefined) {
    const skips = Array.isArray(v.skips) ? [...new Set(v.skips as unknown[])] : null;
    if (!skips || skips.length > 200 || !skips.every(s => typeof s === 'number' && idOf(s))) fields.skips = 'Choose services this host takes bookings for.';
    else out.skips = skips as number[];
  }
  if (out.addsBookings === false && out.cancelOnDelete) fields.cancelOnDelete = 'Only the calendar bookings are added to can do this.';
  return Object.keys(fields).length ? invalid(c, fields) : out;
});

const calendarSelect = {
  id: true,
  kind: true,
  calendarId: true,
  link: true,
  label: true,
  blocks: true,
  addsBookings: true,
  cancelOnDelete: true,
  vanished: true,
  canWrite: true,
  problem: true,
  unread: true,
  syncedAt: true,
  skips: {select: {appointmentId: true}, orderBy: {appointmentId: 'asc'}, take: 200},
} satisfies Prisma.ConnectedCalendarSelect;

/** `full`: the calendar's address in full (its own host, and who manages every host's hours); masked for who only looks. */
async function connectionOf(db: PrismaClient, hostId: number, full: boolean, anyAddress: boolean, who: Reach): Promise<CalendarConnection> {
  const key = calendarKey();
  const seen = {...servicesWhere(hostId), ...servicesOfHostSeen(who, hostId)};
  const [rows, services] = await Promise.all([
    db.connectedCalendar.findMany({where: {hostId}, select: calendarSelect, orderBy: {id: 'asc'}, take: L.calendars}),
    db.appointment.findMany({where: seen, select: {id: true, title: true}, orderBy: [{title: 'asc'}, {id: 'asc'}], take: 200}),
  ]);
  // Of somebody in their team, not which of another team's services a calendar leaves alone.
  const partly = !who.all && who.me !== hostId;
  const known = new Set(services.map(s => s.id));
  return {
    state: key.state,
    shareWith: key.state === 'ready' ? key.shareWith : null,
    secretName: CALENDAR_SECRET,
    anyAddress,
    services,
    calendars: rows.map(r => ({
      id: r.id,
      kind: r.kind as HostCalendar['kind'],
      calendarId: r.calendarId && (full ? r.calendarId : maskEmail(r.calendarId)),
      label: r.label,
      // Which provider; never the link.
      provider: r.link ? (cleanLink(r.link)?.provider ?? null) : null,
      blocks: r.blocks,
      skips: r.skips.map(s => s.appointmentId).filter(id => !partly || known.has(id)),
      addsBookings: r.addsBookings,
      cancelOnDelete: r.cancelOnDelete,
      vanished: r.vanished,
      canWrite: r.canWrite,
      // The key was taken away: said even before the next read finds out.
      problem: r.kind === 'GOOGLE' && key.state !== 'ready' ? 'key' : (r.problem as HostCalendar['problem']),
      unread: r.unread,
      syncedAt: r.syncedAt?.toISOString() ?? null,
    })),
  };
}

const notFound = (c: Context) => c.json(problem('not_found', 'No such host.'), 404);
const noCalendar = (c: Context) => c.json(problem('not_found', 'No such calendar.'), 404);
const notShared = (c: Context) =>
  c.json({...problem('calendar_not_shared', 'Google won’t show us this calendar. Check the address, and that it is shared with the address above.'), fields: {calendarId: 'Not shared with us yet, or not the right address.'}}, 409);
/** Said before anything is looked up, so it tells nothing about the address. */
const ownOnly = (c: Context) => {
  const words = 'You can connect only the calendar of the address this host signs in with. The site’s owner or an admin can connect another one.';
  return c.json({...problem('calendar_own_only', words), fields: {calendarId: words}}, 409);
};
const full = (c: Context) => c.json(problem('too_many_calendars', `A host connects at most ${L.calendars} calendars. Disconnect one first.`), 409);

const LINK_SAYS: Record<string, string> = {
  link_gone: 'This link doesn’t open a calendar any more. Copy it again from your calendar’s settings.',
  link_bad: 'This link didn’t give a calendar. Copy the link that ends in .ics.',
  link_big: 'This calendar is too big to read. Use a smaller one, or remove old events from it.',
};

const isTaken = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];
/** One change to a host's list at a time, so two at once can't pass the most, or both take the bookings. */
const lockHost = (tx: Tx, host: number) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('host_calendars'), ${host}::int)`;

/** The calendar in the address when this person may change it: theirs, their team's (`reach.ts`), or anyone's with `site:schedule:manage`. */
async function mine(c: Context, db: PrismaClient) {
  const id = idOf(c.req.param('id'));
  const reach = await reachOf(c, PERMISSIONS.SCHEDULE_MANAGE);
  return id ? db.connectedCalendar.findFirst({where: {id, ...(reach.all ? {} : {hostId: {in: peopleOf(reach)}})}, select: {...calendarSelect, hostId: true}}) : null;
}

/** The answer to who changed something, as the GET shows it to them. */
async function shown(c: Context, db: PrismaClient, host: number): Promise<CalendarConnection> {
  const [every, reach] = await Promise.all([
    can(c, PERMISSIONS.SCHEDULE_MANAGE),
    readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE),
  ]);
  return connectionOf(db, host, every || host === (c.var as {viewer: Viewer}).viewer.id, every, reach);
}

const read = async (db: PrismaClient, id: number): Promise<AnyProblem | 'later' | null> => {
  const row = await calendarRow(db, id);
  return row && syncCalendar(db, row);
};

export const calendarRoutes = new Hono()
  .get('/', ownerQuery('hostId'), withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const host = await ownerFor(c, c.var.db, c.req.valid('query').owner, true);
    if (!host) return notFound(c);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await shown(c, c.var.db, host));
  })

  .put('/', connectBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const {calendarId, hostId} = c.req.valid('json');
    const db = c.var.db;
    const host = await ownerFor(c, db, hostId);
    if (!host) return notFound(c);
    if (await overLimit(c, db, {kind: 'calendar', account: c.var.viewer.id!})) return tooMany(c);
    if (calendarKey().state !== 'ready') return c.json(problem('calendar_not_set_up', 'Google Calendar isn’t turned on for this site yet.'), 409);

    // Theirs only: the address they sign in with (or any, by who manages every host's hours), never one a colleague
    // connected, nor a colleague's own address.
    const [every, own, taken, other, before] = await Promise.all([
      can(c, PERMISSIONS.SCHEDULE_MANAGE),
      db.user.findFirst({where: {id: host, email: calendarId, emailVerifiedAt: {not: null}}, select: {id: true}}),
      db.connectedCalendar.findFirst({where: {calendarId, hostId: {not: host}}, select: {id: true}}),
      db.user.findFirst({where: {email: calendarId, id: {not: host}}, select: {id: true}}),
      db.connectedCalendar.findFirst({where: {calendarId, hostId: host}, select: {id: true, syncedAt: true}}),
    ]);
    if (!every && !own && !before) return ownOnly(c);
    if (taken || other) return notShared(c);
    const now = new Date();
    const answer = await listEvents(calendarId, now, new Date(now.getTime() + 60_000));
    if (!answer.ok) {
      const why = problemOf(answer);
      if (why === 'not_shared') return notShared(c);
      if (why === 'api_off') return c.json(problem('calendar_api_off', 'The Google Calendar API isn’t turned on in the Google project this site’s key is from. The site’s owner can turn it on there.'), 409);
      if (why === 'key') return c.json(problem('calendar_key_refused', 'Google refuses this site’s key. The site’s owner needs to add a new one.'), 409);
      return c.json(problem('calendar_unreachable', 'Google Calendar didn’t answer. Try again in a minute.'), 503);
    }
    const canWrite = answer.data.canWrite;
    let row: {id: number; addsBookings: boolean} | null;
    try {
      row = await db.$transaction(async tx => {
        await lockHost(tx, host);
        const all = await tx.connectedCalendar.findMany({where: {hostId: host}, select: {id: true, calendarId: true, addsBookings: true}, take: L.calendars});
        const same = all.find(r => r.calendarId === calendarId);
        if (same) return tx.connectedCalendar.update({where: {id: same.id}, data: {canWrite, problem: null}, select: {id: true, addsBookings: true}});
        if (all.length >= L.calendars) return null;
        // The first one takes the bookings, as it did when there was one. Later ones only when somebody says so.
        const first = !all.some(r => r.calendarId);
        return tx.connectedCalendar.create({data: {hostId: host, kind: 'GOOGLE', calendarId, canWrite, addsBookings: first}, select: {id: true, addsBookings: true}});
      });
    } catch (error) {
      if (isTaken(error)) return notShared(c);
      throw error;
    }
    if (!row) return full(c);
    await read(db, row.id);
    if (canWrite && row.addsBookings) {
      await enqueueEffects(db, [...new Set([...(await upcomingOf(db, host)), ...(before ? await behindOf(db, host, before.syncedAt) : [])])]);
      background(c, kickEffects(c.req.url));
    }
    if (!before) await audit(db, {actorUserId: c.var.viewer.id, action: 'calendar_connected', target: ['user', host], meta: {kind: 'GOOGLE'}});
    return c.json(await shown(c, db, host));
  })

  .post('/links', linkBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const {link, label, hostId} = c.req.valid('json');
    const db = c.var.db;
    const host = await ownerFor(c, db, hostId);
    if (!host) return notFound(c);
    if (await overLimit(c, db, {kind: 'calendar', account: c.var.viewer.id!})) return tooMany(c);
    const made = await db.$transaction(async tx => {
      await lockHost(tx, host);
      const all = await tx.connectedCalendar.findMany({where: {hostId: host}, select: {link: true}, take: L.calendars});
      if (all.some(r => r.link === link.url)) return 'same' as const;
      if (all.length >= L.calendars) return null;
      return tx.connectedCalendar.create({data: {hostId: host, kind: 'LINK', link: link.url, label}, select: {id: true}});
    });
    if (!made) return full(c);
    if (made === 'same') return c.json({...problem('calendar_connected', 'This calendar is connected already.'), fields: {link: 'This calendar is connected already.'}}, 409);
    const why = await read(db, made.id);
    if (why) {
      // Never read once: it isn't kept, so what is in the list has worked.
      await db.$transaction(tx => forgetCalendar(tx, host, made.id));
      if (why === 'later') return c.json(problem('calendar_unreachable', 'That calendar didn’t answer. Try again in a minute.'), 503);
      return c.json({...problem('calendar_link_refused', LINK_SAYS[why] ?? LINK_SAYS.link_bad!), fields: {link: LINK_SAYS[why] ?? LINK_SAYS.link_bad!}}, 409);
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'calendar_connected', target: ['user', host], meta: {kind: 'LINK'}});
    return c.json(await shown(c, db, host), 201);
  })

  .post('/:id/read', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const found = await mine(c, db);
    if (!found) return noCalendar(c);
    if (await overLimit(c, db, {kind: 'calendar', account: c.var.viewer.id!})) return tooMany(c);
    if ((await read(db, found.id)) === 'later') return c.json(problem('calendar_unreachable', 'That calendar didn’t answer. The times read last still count. Try again in a minute.'), 503);
    background(c, kickEffects(c.req.url));
    return c.json(await shown(c, db, found.hostId));
  })

  .patch('/:id', changeBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const v = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const found = await mine(c, db);
    if (!found) return noCalendar(c);
    const host = found.hostId;
    const takes = v.addsBookings === true && !found.addsBookings;
    // These two read the calendar again or rewrite its bookings.
    if ((takes || (v.blocks === true && !found.blocks)) && (await overLimit(c, db, {kind: 'calendar', account: me}))) return tooMany(c);
    if (takes && (found.kind !== 'GOOGLE' || !found.canWrite || found.problem)) {
      return c.json(problem('calendar_read_only', 'Bookings can’t be added to this calendar. Share it with “Make changes and see event details” first.'), 409);
    }
    if (v.cancelOnDelete) {
      const scope = await permissionScope(c, PERMISSIONS.BOOKING_MANAGE);
      if (scope !== 'all' && !(scope === 'own' && host === me)) return forbidden(c);
      if (!found.canWrite || !(found.addsBookings || v.addsBookings)) return c.json(problem('calendar_read_only', 'Only the calendar bookings are added to can do this.'), 409);
    }
    const reach = await reachOf(c, PERMISSIONS.SCHEDULE_MANAGE);
    const seen = {...servicesWhere(host), ...servicesOfHostSeen(reach, host)};
    if (v.skips?.length && (await db.appointment.count({where: {id: {in: v.skips}, ...seen}})) !== v.skips.length) {
      return invalid(c, {skips: 'Choose services this host takes bookings for.'});
    }
    // Bookings go with "takes": a calendar that no longer takes them can't cancel them either.
    const adds = v.addsBookings ?? found.addsBookings;
    const cancels = adds && (v.cancelOnDelete ?? (v.addsBookings === undefined || found.addsBookings ? found.cancelOnDelete : false));
    const rewrites = cancels !== found.cancelOnDelete;
    const changed = await db.$transaction(async tx => {
      await lockHost(tx, host);
      if (takes) await tx.connectedCalendar.updateMany({where: {hostId: host, addsBookings: true, id: {not: found.id}}, data: {addsBookings: false, cancelOnDelete: false}});
      const {count} = await tx.connectedCalendar.updateMany({
        where: {id: found.id, hostId: host},
        data: {
          ...(v.label === undefined ? {} : {label: v.label}),
          ...(v.blocks === undefined ? {} : {blocks: v.blocks}),
          addsBookings: adds,
          cancelOnDelete: cancels,
          ...(v.cancelOnDelete === undefined ? {} : {vanished: null}),
        },
      });
      if (!count) return false;
      if (v.blocks === false) await tx.busyBlock.deleteMany({where: {hostId: host, kind: 2, calendarRef: found.id}});
      if (v.skips) {
        // Another team's services stay as they were.
        await tx.calendarSkip.deleteMany({where: {calendarRef: found.id, appointmentId: {notIn: v.skips}, ...(reach.all || host === me ? {} : {appointment: seen})}});
        await tx.calendarSkip.createMany({data: v.skips.map(appointmentId => ({calendarRef: found.id, appointmentId})), skipDuplicates: true});
      }
      // Every entry is written again first, one the host deleted before too: until then none of them can cancel a booking.
      if (rewrites) {
        await tx.$executeRaw`
          UPDATE "booking_syncs" s SET "applied_version" = 0 FROM "bookings" b
          WHERE b."id" = s."booking_id" AND s."target" = 'google_event' AND s."host_id" = ${host} AND s."calendar_id" = ${found.id} AND s."status" = 'active'
            AND b."status" = 'CONFIRMED' AND b."ends_at" > now()`;
      }
      return true;
    });
    if (!changed) return noCalendar(c);
    if (takes || rewrites) {
      await enqueueEffects(db, await upcomingOf(db, host, REWRITE_MAX));
      background(c, kickEffects(c.req.url));
    }
    if (v.blocks && !found.blocks) await read(db, found.id);
    await audit(db, {
      actorUserId: me,
      action: 'calendar_changed',
      target: ['user', host],
      meta: {calendar: found.id, blocks: v.blocks ?? found.blocks, addsBookings: adds, cancelOnDelete: cancels, ...(v.skips ? {skips: v.skips.length} : {})},
    });
    return c.json(await shown(c, db, host));
  })

  .delete('/:id', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const found = await mine(c, db);
    if (!found) return noCalendar(c);
    if (await db.$transaction(tx => forgetCalendar(tx, found.hostId, found.id))) await audit(db, {actorUserId: c.var.viewer.id, action: 'calendar_disconnected', target: ['user', found.hostId], meta: {kind: found.kind}});
    return c.json(await shown(c, db, found.hostId));
  });
