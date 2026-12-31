import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {emailRefusal} from '../../lib/booking-page';
import {dateTag} from '../../lib/i18n/dates';
import {CONNECT_LIMITS, WAIT_LIMITS as L} from '../../lib/instant';
import {audit, normalizeEmail} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {isBlocked} from '../blocked';
import {can} from '../can';
import {answerIn, localeOf} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {joinTo, membershipFor} from '../member-booking';
import {PERMISSIONS} from '../permissions';
import {reachOf, readReachOf, servicesOfWho} from '../reach';
import {requireReadOr} from '../read-access';
import {refHolds, refId} from '../signed-ref';
import {dateIn, daysBetween, isCalendarDate, isTimeZone} from '../slots';
import {joinList, leaveList, listState, offerTimes, openTimes, tellJoined, waitingPage, waitingRows, waitingServices, waitMessage, waitPath} from '../waitlist';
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
 *   GET    /site-api/waiting-list/services          their services somebody waits for, with how many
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
    const [over, a, settings] = await Promise.all([overLimit(c, db, {kind: 'book'}), loadBookableAppointment(db, input.appointment), loadBookingSettings(db)]);
    if (over) return tooMany(c);
    const t = answerIn(c, settings);
    if (a?.paused) return c.json(problem('paused', t('err.paused')), 409);
    if (!a || !waitOf(a)) return c.json(problem('not_found', t('err.noList')), 404);
    const signedIn = viewer.id !== null && viewer.id !== undefined;
    if (!signedIn && !guestMayBook(a, settings)) return c.json(problem('sign_in_required', t(a.members?.only ? 'err.member.signIn' : 'err.signInList')), 401);
    if (a.members?.only && !(await membershipFor(db, viewer, a.id))) return c.json({...problem('members_only', t('err.member.only')), join: joinTo(a)}, 403);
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
    const free = await openTimes(db, a, input.from, input.until);
    if (free.length) {
      // Which days, so they can ask for the full ones: a few are enough.
      const days = [...new Set(free.map(s => dateIn(new Date(s.start), a.timezone)))];
      const said = days.slice(0, 5).map(d => new Date(`${d}T00:00:00Z`).toLocaleDateString(dateTag(t), {weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'}));
      return c.json({...problem('times_free', t('err.timesFree', {days: `${said.join(t('comma'))}${days.length > 5 ? '…' : ''}`})), start: free[0]!.start}, 409);
    }
    const id = await joinList(db, {appointmentId: a.id, name, email: email!, timezone: input.timezone, from: input.from, until: input.until, locale: localeOf(c, settings)});
    if (!id) return c.json(problem('list_full', t('err.listFull')), 409);
    if (signedIn) return c.json({path: await waitPath(id)}, 201);
    background(c, tellJoined(db, id));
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

  .get('/services', withViewer, requireAuth, requireReadOr(PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_READ_OWN), withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: await waitingServices(c.var.db, await readReachOf(c, PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_READ))});
  })

  .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_READ_OWN), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.query('appointmentId'));
    const service = id ? await db.appointment.findFirst({where: {AND: [{id}, servicesOfWho(await readReachOf(c, PERMISSIONS.BOOKING_READ, PERMISSIONS.BOOKING_READ))]}, select: {id: true, slug: true, status: true, paused: true, pausedUntil: true, waitMin: true, timezone: true, schedule: {select: {timezone: true}}}}) : null;
    if (!service) return c.json(problem('not_found', 'No such appointment.'), 404);
    c.header('Cache-Control', 'private, no-store');
    const [items, state] = await Promise.all([waitingRows(db, service.id, await can(c, PERMISSIONS.BOOKING_EMAILS)), listState(db, service)]);
    // `timezone`: the days people asked for are days there.
    return c.json({items, state, timezone: service.schedule?.timezone ?? service.timezone});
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

