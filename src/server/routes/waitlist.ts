import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {emailRefusal} from '../../lib/booking-page';
import {CONNECT_LIMITS, WAIT_LIMITS as L} from '../../lib/instant';
import {audit, normalizeEmail} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {isBlocked} from '../blocked';
import {can} from '../can';
import {answerIn, localeOf} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {PERMISSIONS} from '../permissions';
import {reachOf, readReachOf, servicesOfWho} from '../reach';
import {requireReadOr} from '../read-access';
import {refHolds, refId} from '../signed-ref';
import {dateIn, daysBetween, isCalendarDate, isTimeZone} from '../slots';
import {joinList, leaveList, offerTimes, openTimes, tellJoined, waitingPage, waitingRows, waitMessage, waitPath} from '../waitlist';
import {guestMayBook, loadBookableAppointment, waitOf} from './appointments';
import {loadBookingSettings} from './booking-settings';
import {idOf, invalid, overLimit, tooMany} from './bookings';

/**
 * The waiting list of a service (src/server/waitlist.ts, docs/API.md).
 *
 *   POST /site-api/waiting-list                      {appointment, name?, email?, timezone, from, until} → {path}: their page; null without
 *                                                    an account, whose page is emailed: anybody can type somebody else's address
 *   GET  /site-api/waiting-list/by-link/:ref         their place, and the time kept for them now
 *   POST /site-api/waiting-list/by-link/:ref/leave   off the list
 *
 * Staff (`site:booking:read` or `_own` see, `site:booking:manage` or `_own` remove):
 *   GET    /site-api/waiting-list?appointmentId=
 *   DELETE /site-api/waiting-list/:id
 */
const joinBody = validator('json', (value, c) => {
  const t = answerIn(c);
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  if (!isCalendarDate(v.from)) fields.from = t('wait.first');
  if (!isCalendarDate(v.until)) fields.until = t('wait.last');
  else if (!fields.from && daysBetween(v.from as string, v.until as string) < 0) fields.until = t('wait.order');
  else if (!fields.from && daysBetween(v.from as string, v.until as string) >= L.days) fields.until = t('wait.max', {max: L.days});
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {
    appointment: typeof v.appointment === 'string' ? v.appointment : '',
    name: typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ').slice(0, CONNECT_LIMITS.name) : '',
    email: normalizeEmail(v.email),
    timezone: isTimeZone(v.timezone) ? (v.timezone as string) : 'UTC',
    from: v.from as string,
    until: v.until as string,
  };
});
const entryId = async (ref: string): Promise<number | null> => {
  const id = refId(ref);
  return id && (await refHolds(ref, waitMessage(id))) ? id : null;
};

export const waitlistRoutes = new Hono()
  .post('/', joinBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    const {viewer} = c.var;
    c.header('Cache-Control', 'private, no-store');
    const input = c.req.valid('json');
    const signedIn = viewer.id !== null && viewer.id !== undefined;
    // A guest types any address, and each may get an email: so many an hour, whoever asks. A budget of its own, so
    // waiting for a time never stops them booking the one that opens.
    const [over, a, settings] = await Promise.all([
      overLimit(c, db, {kind: 'book'}, ...(!signedIn && input.email ? [{kind: 'findEmail' as const, key: `waiting:${input.email}`}] : [])),
      loadBookableAppointment(db, input.appointment),
      loadBookingSettings(db),
    ]);
    if (over) return tooMany(c);
    const t = answerIn(c, settings);
    if (!a || !waitOf(a)) return c.json(problem('not_found', t('err.noList')), 404);
    if (!signedIn && !guestMayBook(a, settings)) return c.json(problem('sign_in_required', t('err.signInList')), 401);
    // An account's own address and name; a guest's as they type them.
    const email = signedIn ? normalizeEmail(viewer.email) : input.email;
    const name = (signedIn && !input.name ? (viewer.name ?? '') : input.name).slice(0, CONNECT_LIMITS.name);
    const fields: Record<string, string> = {};
    if (!name) fields.name = t('form.name');
    const refused = email ? emailRefusal(a.emailRule, a.emailDomains, email, t) : t('form.anyEmail');
    if (refused) fields.email = refused;
    if (daysBetween(dateIn(new Date(), a.timezone), input.until) < 0) fields.until = t('err.dayPassed');
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    if (await isBlocked(db, email)) return c.json(problem('not_allowed', t('err.blocked')), 403);
    const [free] = await openTimes(db, a, input.from, input.until);
    if (free) return c.json({...problem('times_free', t('err.timesFree')), start: free.start}, 409);
    const id = await joinList(db, {appointmentId: a.id, name, email: email!, timezone: input.timezone, from: input.from, until: input.until, locale: localeOf(c, settings)}, signedIn);
    if (!id) return c.json(problem('list_full', t('err.listFull')), 409);
    if (signedIn) return c.json({path: await waitPath(id)}, 201);
    background(c, tellJoined(db, id, input));
    return c.json({path: null}, 201);
  })

  .get('/by-link/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const id = await entryId(c.req.param('ref'));
    const page = id && (await waitingPage(c.var.db, id));
    return page ? c.json(page) : c.json(problem('not_found', answerIn(c)('err.wait.gone')), 404);
  })

  .post('/by-link/:ref/leave', withDb, async c => {
    const db = c.var.db;
    const id = await entryId(c.req.param('ref'));
    if (!id) return c.json(problem('not_found', answerIn(c)('err.wait.gone')), 404);
    const services = await leaveList(db, {id});
    // The time kept for them goes to the next one now.
    background(c, Promise.all(services.map(s => offerTimes(db, s))).then(() => undefined));
    return c.json({ok: true});
  })

  .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_READ_OWN), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.query('appointmentId'));
    const service = id ? await db.appointment.findFirst({where: {AND: [{id}, servicesOfWho(await readReachOf(c, PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_READ))]}, select: {id: true}}) : null;
    if (!service) return c.json(problem('not_found', 'No such service.'), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: await waitingRows(db, service.id, await can(c, PERMISSIONS.BOOKING_EMAILS))});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const services = id ? await leaveList(db, {id, appointment: servicesOfWho(await reachOf(c, PERMISSIONS.BOOKING_MANAGE))}) : [];
    if (!services.length) return c.json(problem('not_found', 'Nobody like that is waiting.'), 404);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'waiting_removed', target: ['appointment', services[0]!]});
    background(c, offerTimes(db, services[0]!).then(() => undefined));
    return c.json({ok: true});
  });

