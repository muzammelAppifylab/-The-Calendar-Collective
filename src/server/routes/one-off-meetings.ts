import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';

import {BOOKING_LIMITS as L, type OneOffMeeting} from '../../lib/booking';
import {audit} from '../../platform/auth';
import {forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {idempotencyKeyOf, IdempotencyConflict, idempotent} from '../../platform/idempotency';
import {signedToken} from '../booking-notices';
import {bookableHosts, CANT_HOST} from '../host-people';
import {PERMISSIONS} from '../permissions';
import {reachesHost, reachOf} from '../reach';
import {addDays, dateIn, daysBetween, isCalendarDate, zonedToUtc} from '../slots';
import {childData, NOT_HOSTS_SCHEDULE, parseAppointment, scalarData, scheduleOf, slugify, startingReminders} from './appointments';
import {linkPath} from './one-off-links';

/**
 * A meeting for one person: a LIVE, unlisted service made for it, and the single-use link that books it, in one go.
 *
 *   POST /site-api/one-off-meetings   {title, durationMin, location: {kind, value}, hostId?, scheduleId?, timezone, lastDay}
 *                                     + Idempotency-Key → 201 {id, slug, title, path, expiresAt}
 *
 * Who may make a service may make one (`site:appointment:manage`, or `_own` for themselves and their team). `scheduleId` left out: the
 * host's default schedule; `null`, or a host without one: Monday to Friday, 9 to 5, in `timezone`. The service books only
 * through its link (`one-off-access.ts`), until the end of `lastDay`.
 */
/** The hours of a meeting whose host has no schedule of their own. */
export const NINE_TO_FIVE = [1, 2, 3, 4, 5].map(weekday => ({weekday, start: '09:00', end: '17:00'}));
/** The reminder a new service starts with, too. */
const REMINDER_MIN = 60;

const invalid = (fields: Record<string, string>) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

export const oneOffMeetingRoutes = new Hono().post(
  '/',
  bodyLimit({maxSize: 16 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)}),
  withViewer,
  requireAuth,
  requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}),
  withDb,
  async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each new meeting.'), 400);
    const raw = (await c.req.json().catch(() => null)) as unknown;
    const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    // Checked as a service is, from the few things asked for here.
    const {input, fields} = parseAppointment(
      {
        title: v.title,
        durationMin: v.durationMin,
        locations: [v.location],
        ...(v.hostId === undefined || v.hostId === null ? {} : {hostId: v.hostId}),
        ...(v.scheduleId === undefined ? {} : {scheduleId: v.scheduleId}),
        timezone: v.timezone,
        weeklyHours: NINE_TO_FIVE,
        reminderMin: REMINDER_MIN,
        status: 'LIVE',
        visibility: 'UNLISTED',
      },
      false
    );
    if (!isCalendarDate(v.lastDay)) fields.lastDay = 'Choose the last day they can book.';
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);

    const hostId = input.hostId ?? me;
    if (hostId !== me && !reachesHost(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), hostId)) return forbidden(c);
    const [host, usual, scheduleOk] = await Promise.all([
      hostId === me ? {id: me} : bookableHosts(db, [hostId]).then(found => found[0]),
      db.availabilitySchedule.findFirst({
        where: input.scheduleId ? {id: input.scheduleId, ownerId: hostId} : {ownerId: hostId, isDefault: true},
        select: {id: true, timezone: true},
      }),
      scheduleOf(db, hostId, input.scheduleId),
    ]);
    if (!host) return c.json(invalid({hostId: `Choose somebody who can host. ${CANT_HOST}`}), 422);
    if (!scheduleOk) return c.json(invalid({scheduleId: NOT_HOSTS_SCHEDULE}), 422);
    const schedule = input.scheduleId === null ? null : usual;
    const timezone = schedule?.timezone ?? input.timezone!;
    const now = new Date();
    const today = dateIn(now, timezone);
    const lastDay = v.lastDay as string;
    if (lastDay < today) return c.json(invalid({lastDay: 'That day has passed. Choose a later one.'}), 422);
    if (daysBetween(today, lastDay) >= L.linkDays.max) return c.json(invalid({lastDay: `Choose a day within ${L.linkDays.max} days.`}), 422);
    const expiresAt = zonedToUtc(addDays(lastDay, 1), 0, timezone);
    // The same token on a retry: only its hash is kept, so a repeated answer has to make it again.
    const {token, hash} = await signedToken(`one-off-link:${me}:${key}`);

    let done: {value: {id: number; slug: string; link: number}; replayed: boolean};
    try {
      done = await idempotent(
        db,
        {scope: `one-off-meeting:${me}`, key, request: {title: input.title, durationMin: input.durationMin, locations: input.locations, hostId, scheduleId: input.scheduleId ?? null, timezone: input.timezone, lastDay}},
        async tx => {
          const row = await tx.appointment.create({
            data: {
              ...scalarData(input),
              ...childData(input),
              title: input.title!,
              durationMin: input.durationMin!,
              // Nobody can guess the address: the service is as private as its link.
              slug: `${slugify(input.title!).slice(0, 60).replace(/-+$/, '')}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
              hostId,
              createdBy: me,
              oneOff: true,
              scheduleId: schedule?.id ?? null,
              timezone,
              bookingFrom: new Date(`${today}T00:00:00Z`),
              bookingUntil: new Date(`${lastDay}T00:00:00Z`),
              automations: {create: startingReminders(input)},
            },
            select: {id: true, slug: true},
          });
          const link = await tx.oneOffLink.create({data: {appointmentId: row.id, tokenHash: hash, maxUses: 1, expiresAt, createdBy: me}, select: {id: true}});
          return {id: row.id, slug: row.slug, link: link.id};
        }
      );
    } catch (error) {
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different meeting.'), 409);
      throw error;
    }
    const {id, slug, link} = done.value;
    if (!done.replayed) {
      await audit(db, {actorUserId: me, action: 'appointment_created', target: ['appointment', id], meta: {assignment: 'SINGLE', oneOff: true, linkId: link}});
    }
    c.header('Cache-Control', 'private, no-store');
    const answer: OneOffMeeting = {id, slug, title: input.title!, path: linkPath(slug, token), expiresAt: expiresAt.toISOString()};
    return c.json(answer, 201);
  }
);
