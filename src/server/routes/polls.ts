import {type Context, Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {BOOKING_LIMITS as L} from '../../lib/booking';
import {POLL_LIMITS as P, POLL_PLACES} from '../../lib/polls';
import {audit, normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import type {Viewer} from '../../platform/types';
import {isBlocked} from '../blocked';
import {can} from '../can';
import {answerIn, answerWith, localeOf} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {kickEffects} from '../effects';
import {PERMISSIONS} from '../permissions';
import {bookedOf, holdName, hostHours, letGo, pollDetail, pollList, pollMessage, pollPage, pollSelect, stateOf, voteMessage} from '../polls';
import {type Reach, reachesHost, reachOf, readReachOf, servicesOfWho} from '../reach';
import {requireReadOr} from '../read-access';
import {refHolds, refId, signedRef} from '../signed-ref';
import {addDays, daysBetween, isCalendarDate, isTimeZone} from '../slots';
import {forStaff, outsideHours} from '../staff-bookings';
import {childData, loadBookableAppointment, parseAppointment, scalarData, scheduleOf, slugify} from './appointments';
import {loadBookingSettings} from './booking-settings';
import {checkCalendars, holdSeat, idOf, insertIfFree, invalid, overLimit, Refused, staffSlots, tooMany} from './bookings';

/**
 * Meeting polls (src/server/polls.ts, docs/API.md).
 *
 * With the poll's link (`/poll/<ref>/`), nobody signs in:
 *   GET  /site-api/polls/by-link/:ref            what is asked, and how many can come at each time
 *   POST /site-api/polls/by-link/:ref/mine       {vote}: the same, with the answer this person's own link is for
 *   POST /site-api/polls/by-link/:ref/votes      {name, email, timezone, timeIds, vote?} + Idempotency-Key → {vote, page}
 *
 * Staff (`site:appointment:manage`, `_own` for their own; `site:setup:read` reads):
 *   GET    /site-api/polls?before=               newest first
 *   GET    /site-api/polls/free?from=&to=&tz=&durationMin=&hostId=   the host's free times, to offer
 *   GET    /site-api/polls/:id
 *   POST   /site-api/polls                       {title, durationMin, location, hostId?, timezone, times, closesOn?, showNames, keepFree} + Idempotency-Key
 *   POST   /site-api/polls/:id/choose            {timeId}: books it (`site:booking:manage`, or `_own`)
 *   POST   /site-api/polls/:id/close             {closed}
 *   DELETE /site-api/polls/:id                   while it isn't booked
 *   DELETE /site-api/polls/:id/votes/:voteId     one person's answer
 */
const NO_POLL = 'No such poll.';
const DAY = 86_400_000;

type Body = Record<string, unknown>;
const bodyOf = (value: unknown): Body => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Body) : {});

/** The poll a link is for, or null: checked before the database is asked anything. */
async function pollIdOf(ref: string): Promise<number | null> {
  const id = refId(ref);
  return id && (await refHolds(ref, pollMessage(id))) ? id : null;
}
async function voteIdOf(ref: unknown): Promise<number | null> {
  if (typeof ref !== 'string' || ref.length > 60) return null;
  const id = refId(ref);
  return id && (await refHolds(ref, voteMessage(id))) ? id : null;
}

const mineBody = validator('json', value => ({vote: bodyOf(value).vote}));

const voteBody = validator('json', (value, c) => {
  const t = answerIn(c);
  const v = bodyOf(value);
  const fields: Record<string, string> = {};
  const name = typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > P.name) fields.name = t('form.name');
  const email = normalizeEmail(v.email);
  if (!email) fields.email = t('form.anyEmail');
  const timeIds = Array.isArray(v.timeIds) && v.timeIds.length <= P.times && v.timeIds.every((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0) ? [...new Set(v.timeIds)] : null;
  if (!timeIds) fields.timeIds = t('err.poll.times');
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {name, email: email!, timezone: isTimeZone(v.timezone) ? (v.timezone as string) : 'UTC', timeIds: timeIds!.sort((a, b) => a - b), vote: v.vote};
});

const freeQuery = validator('query', (value, c) => {
  const [from, to, tz] = [value.from, value.to, value.tz].map(x => (typeof x === 'string' ? x : ''));
  const durationMin = Number(value.durationMin);
  const fields: Record<string, string> = {};
  if (!isTimeZone(tz)) fields.tz = 'Give a time zone like Europe/London.';
  if (!isCalendarDate(from)) fields.from = 'Give a start date like 2026-11-02.';
  else if (!isCalendarDate(to) || daysBetween(from, to) < 0 || daysBetween(from, to) > 31) fields.to = 'Choose at most 32 days.';
  if (!Number.isInteger(durationMin) || durationMin < L.durationMin.min || durationMin > L.durationMin.max) fields.durationMin = `Choose ${L.durationMin.min} to ${L.durationMin.max} minutes.`;
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {from: from!, to: to!, tz: tz!, durationMin, hostId: idOf(value.hostId)};
});

const closeBody = validator('json', (value, c) => {
  const {closed} = bodyOf(value);
  return typeof closed === 'boolean' ? {closed} : c.json(invalid({closed: 'Say whether it is closed.'}), 422);
});
const chooseBody = validator('json', (value, c) => {
  const {timeId} = bodyOf(value);
  return typeof timeId === 'number' && Number.isSafeInteger(timeId) && timeId > 0 ? {timeId} : c.json(invalid({timeId: 'Choose one of the times.'}), 422);
});

const viewerOf = (c: Context) => (c.var as {viewer: Viewer}).viewer;
/** The polls somebody may see or change: every one, or those they (or their team, `reach.ts`) host or they made. */
const pollsOfWho = (r: Reach): Prisma.MeetingPollWhereInput => (r.all ? {} : {OR: [{appointment: servicesOfWho(r)}, {createdById: r.me}]});
const manageable = async (c: Context, id: number): Promise<Prisma.MeetingPollWhereInput> => ({AND: [{id}, pollsOfWho(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE))]});

const findPoll = (db: Pick<PrismaClient, 'meetingPoll'>, where: Prisma.MeetingPollWhereInput) => db.meetingPoll.findFirst({where, select: pollSelect});
/** The poll as it is now, for staff who changed it. */
const answerOf = async (c: Context, db: PrismaClient, id: number) => {
  const [row, full] = await Promise.all([findPoll(db, {id}), can(c, PERMISSIONS.BOOKING_EMAILS)]);
  return row && {poll: await pollDetail(db, row, full)};
};

/** Thrown inside a transaction: it is rolled back, and this is the answer. */
class Stop extends Error {
  constructor(readonly code: string, message: string, readonly status: 409 | 410 | 422 = 409) {
    super(message);
  }
}
const stopped = (c: Context, error: Stop) => c.json(problem(error.code, error.message), error.status);

export const pollRoutes = new Hono()
  .get('/by-link/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const id = await pollIdOf(c.req.param('ref'));
    const page = id && (await pollPage(c.var.db, id));
    return page ? c.json(page) : c.json(problem('not_found', answerIn(c)('err.poll.gone')), 404);
  })

  .post('/by-link/:ref/mine', mineBody, withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const [id, voteId] = await Promise.all([pollIdOf(c.req.param('ref')), voteIdOf(c.req.valid('json').vote)]);
    const page = id && (await pollPage(c.var.db, id, voteId));
    return page ? c.json(page) : c.json(problem('not_found', answerIn(c)('err.poll.gone')), 404);
  })

  .post('/by-link/:ref/votes', voteBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const input = c.req.valid('json');
    const [id, own] = await Promise.all([pollIdOf(c.req.param('ref')), voteIdOf(input.vote)]);
    if (!id) return c.json(problem('not_found', answerIn(c)('err.poll.gone')), 404);
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each answer.'), 400);
    if (await isBlocked(db, input.email)) return c.json(problem('forbidden', (await answerWith(c, () => loadBookingSettings(db)))('err.poll.blocked')), 403);
    const {vote: _, ...answer} = input;
    const t = answerIn(c);
    const locale = localeOf(c, await loadBookingSettings(db));
    try {
      const {value} = await idempotent(db, {scope: `poll-vote:${id}`, key, request: {...answer, own}}, async tx => {
        // One answer at a time: the count of people, one per address, and a time being chosen in this moment.
        await tx.$queryRaw`SELECT "id" FROM "meeting_polls" WHERE "id" = ${id} FOR UPDATE`;
        const poll = await findPoll(tx, {id});
        if (!poll) throw new Stop('not_found', t('err.poll.gone'), 410);
        const state = stateOf(poll, await bookedOf(tx, [poll]));
        if (state !== 'open') throw new Stop('poll_closed', state === 'booked' ? t('err.poll.chosen') : t('err.poll.over'));
        if (!answer.timeIds.every(id => poll.times.some(x => x.id === id))) throw new Stop('invalid_input', t('err.poll.changed'), 422);
        const mine = own === null ? undefined : poll.votes.find(v => v.id === own);
        const same = poll.votes.find(v => v.email === answer.email);
        if (same && same.id !== mine?.id) throw new Stop('already_answered', t('err.poll.other'));
        if (!mine && poll.votes.length >= P.voters) throw new Stop('poll_full', t('err.poll.full', {max: P.voters}));
        const data = {name: answer.name, email: answer.email, timezone: answer.timezone, locale};
        const times = {create: answer.timeIds.map(timeId => ({timeId}))};
        if (!mine) return tx.pollVote.create({data: {...data, pollId: id, times}, select: {id: true}});
        await tx.pollVoteTime.deleteMany({where: {voteId: mine.id}});
        return tx.pollVote.update({where: {id: mine.id}, data: {...data, times}, select: {id: true}});
      });
      const [vote, page] = await Promise.all([signedRef(value.id, voteMessage(value.id)), pollPage(db, id, value.id)]);
      return c.json({vote, page});
    } catch (error) {
      if (error instanceof Stop) return stopped(c, error);
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', t('err.poll.again')), 409);
      throw error;
    }
  })

  /* --------------------------------- staff --------------------------------- */

  .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await pollList(c.var.db, pollsOfWho(reach), idOf(c.req.query('before')) ?? null));
  })

  .get('/free', freeQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {durationMin, hostId, ...range} = c.req.valid('query');
    const me = c.var.viewer.id!;
    if (hostId && !reachesHost(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), hostId)) return forbidden(c);
    const a = await hostHours(c.var.db, hostId ?? me, durationMin, range.tz);
    if (!a) return c.json(problem('not_found', 'No such host.'), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json(await staffSlots(c.var.db, a, range, durationMin));
  })

  .get('/:id', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const reach = await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE);
    const [row, full] = await Promise.all([id ? findPoll(c.var.db, {AND: [{id}, pollsOfWho(reach)]}) : null, can(c, PERMISSIONS.BOOKING_EMAILS)]);
    if (!row) return c.json(problem('not_found', NO_POLL), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json({poll: await pollDetail(c.var.db, row, full)});
  })

  .post('/', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each new poll.'), 400);
    const v = bodyOf(await c.req.json().catch(() => null));
    const {input, fields} = parseAppointment(
      {title: v.title, durationMin: v.durationMin, locations: [v.location], ...(v.hostId === undefined || v.hostId === null ? {} : {hostId: v.hostId}), timezone: v.timezone, weeklyHours: [], status: 'LIVE', visibility: 'UNLISTED'},
      false
    );
    if (!fields.location && !fields.locations && !(POLL_PLACES as readonly string[]).includes(input.locations?.[0]?.kind ?? '')) fields.location = 'Choose a place where nobody has to give their number.';
    const now = Date.now();
    const given = Array.isArray(v.times) ? v.times.map(t => (typeof t === 'string' && t.length <= 40 ? new Date(t).getTime() : NaN)) : [];
    const times = [...new Set(given)].sort((a, b) => a - b);
    if (times.length < 2 || given.length > P.times) fields.times = `Offer 2 to ${P.times} times.`;
    else if (times.some(t => !(t > now && t < now + L.bookingWindowDays.max * DAY))) fields.times = 'Choose times from now on, at most a year away.';
    const closesOn = v.closesOn === undefined || v.closesOn === null || v.closesOn === '' ? null : v.closesOn;
    // The end of that day where the person who chose it is: sent as an instant.
    const closesAt = closesOn === null ? null : new Date(typeof closesOn === 'string' && closesOn.length <= 40 ? closesOn : NaN);
    if (closesAt && !(closesAt.getTime() > now && closesAt.getTime() < now + L.bookingWindowDays.max * DAY)) fields.closesOn = 'Choose a day from today on.';
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);

    const hostId = input.hostId ?? me;
    if (!reachesHost(await reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), hostId)) return forbidden(c);
    const [hours, schedule] = await Promise.all([
      hostHours(db, hostId, input.durationMin!, input.timezone!),
      db.availabilitySchedule.findFirst({where: {ownerId: hostId, isDefault: true}, select: {id: true}}),
      scheduleOf(db, hostId, null),
    ]);
    if (!hours) return c.json(invalid({hostId: 'Choose an active user as the host.'}), 422);
    const showNames = v.showNames === true;
    const keepFree = v.keepFree === true;
    try {
      const {value, replayed} = await idempotent(
        db,
        {scope: `poll:${me}`, key, request: {title: input.title, durationMin: input.durationMin, locations: input.locations, hostId, timezone: input.timezone, times, closesAt: closesAt?.toISOString() ?? null, showNames, keepFree}},
        async tx => {
          const service = await tx.appointment.create({
            data: {
              ...scalarData(input),
              ...childData(input),
              title: input.title!,
              durationMin: input.durationMin!,
              slug: `${slugify(input.title!).slice(0, 60).replace(/-+$/, '')}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
              hostId,
              createdBy: me,
              oneOff: true,
              // Staff may add people to the meeting afterwards.
              allowGuests: true,
              scheduleId: schedule?.id ?? null,
              timezone: hours.timezone,
            },
            select: {id: true},
          });
          const poll = await tx.meetingPoll.create({
            data: {appointmentId: service.id, durationMin: input.durationMin!, closesAt, showNames, keepFree, createdById: me, times: {create: times.map(t => ({startsAt: new Date(t)}))}},
            select: {id: true},
          });
          if (keepFree) {
            for (const t of times) {
              const start = new Date(t);
              // Kept until the time itself, so staff can still choose it after the last answer.
              const kept = await holdSeat(tx, {...hours, id: service.id}, [hostId], {start, end: new Date(t + input.durationMin! * 60_000), hash: await sha256Hex(holdName(poll.id, start)), until: start});
              if (!kept) throw new Refused('slot');
            }
          }
          return {id: poll.id};
        }
      );
      if (!replayed) await audit(db, {actorUserId: me, action: 'poll_created', target: ['meeting_poll', value.id], meta: {times: times.length, keepFree}});
      return c.json((await answerOf(c, db, value.id))!, 201);
    } catch (error) {
      if (error instanceof Refused) return c.json(problem('slot_unavailable', 'One of these times can’t be kept free: something else is booked then, or a meeting limit is reached. Load the times again.'), 409);
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different poll.'), 409);
      throw error;
    }
  })

  .post('/:id/choose', chooseBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const {timeId} = c.req.valid('json');
    const found = id ? await findPoll(db, {id, appointment: servicesOfWho(await reachOf(c, PERMISSIONS.BOOKING_MANAGE))}) : null;
    if (!found) return c.json(problem('not_found', NO_POLL), 404);
    const time = found.times.find(t => t.id === timeId);
    if (!time) return c.json(invalid({timeId: 'Choose one of the times.'}), 422);
    if (time.startsAt.getTime() <= Date.now()) return c.json(problem('slot_unavailable', 'That time has passed. Choose another.'), 409);
    const live = await loadBookableAppointment(db, found.appointment.slug);
    if (!live) return c.json(problem('not_bookable', 'The host of this poll can’t take bookings right now.'), 409);
    const a = outsideHours(forStaff(live), time.startsAt);
    const end = new Date(time.startsAt.getTime() + found.durationMin * 60_000);
    await checkCalendars(db, a, time.startsAt, end);
    let made: {bookingId: number; again: boolean};
    try {
      made = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT "id" FROM "meeting_polls" WHERE "id" = ${found.id} FOR UPDATE`;
        const poll = await findPoll(tx, {id: found.id});
        if (!poll) throw new Stop('not_found', NO_POLL, 410);
        const booked = await bookedOf(tx, [poll]);
        const state = stateOf(poll, booked);
        // Pressed twice, or by two people at once: one meeting.
        if (state === 'booked') {
          if (booked.get(poll.bookingId!)?.startsAt.getTime() === time.startsAt.getTime()) return {bookingId: poll.bookingId!, again: true};
          throw new Stop('already_booked', 'A time was chosen already. Move that booking instead.');
        }
        const can = poll.votes.filter(v => v.times.some(t => t.timeId === timeId));
        if (!can.length) throw new Stop('nobody', 'Nobody can come at that time. Choose another, or book it yourself in Bookings.', 422);
        await letGo(tx, poll.appointmentId);
        const [first, ...rest] = can as [(typeof can)[number], ...typeof can];
        const [firstName, ...lastName] = first.name.split(' ');
        const bookingId = await insertIfFree(tx, a, {
          start: time.startsAt,
          end,
          userId: null,
          // Several people: nobody is "the client", so nobody is emailed the others' addresses or can cancel for all.
          email: rest.length ? null : first.email,
          firstName: (rest.length ? first.name : firstName!).slice(0, L.firstName),
          lastName: (rest.length ? `and ${rest.length} more` : lastName.join(' ')).slice(0, L.lastName),
          status: 'CONFIRMED',
          timezone: poll.appointment.timezone,
          locale: rest.length ? null : first.locale,
          answers: [],
          priceKey: null,
          holdExpiresAt: null,
          linkHash: null,
          location: live.locations[0]!,
          guests: rest.length ? can.slice(0, L.guests).map(v => v.email) : [],
          utm: null,
          staff: {createdById: me, note: null},
        });
        await tx.meetingPoll.update({where: {id: poll.id}, data: {bookingId}, select: {id: true}});
        // More people than a booking has places for: they are told too, without a link of their own.
        const extra = rest.length ? can.slice(L.guests).map(v => v.id) : [];
        await tx.pollVote.updateMany({where: {pollId: poll.id, extra: true, id: {notIn: extra}}, data: {extra: false}});
        if (extra.length) await tx.pollVote.updateMany({where: {id: {in: extra}}, data: {extra: true}});
        return {bookingId, again: false};
      });
    } catch (error) {
      if (error instanceof Stop) return stopped(c, error);
      if (error instanceof Refused) return c.json(problem('slot_unavailable', error.reason === 'limit' ? 'The meeting limit for that period is reached. Choose another time.' : 'The host has something else at that time now. Choose another.'), 409);
      throw error;
    }
    if (!made.again) {
      await audit(db, {actorUserId: me, action: 'poll_chosen', target: ['meeting_poll', found.id], meta: {bookingId: made.bookingId}});
      background(c, kickEffects(c.req.url));
    }
    return c.json((await answerOf(c, db, found.id))!);
  })

  .post('/:id/close', closeBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const {closed} = c.req.valid('json');
    const row = id ? await findPoll(db, await manageable(c, id)) : null;
    if (!row) return c.json(problem('not_found', NO_POLL), 404);
    const again = !closed && row.keepFree && !row.bookingId ? await hostHours(db, row.appointment.hostId!, row.durationMin, row.appointment.timezone) : null;
    const taken: string[] = [];
    const done = await db.$transaction(async tx => {
      const changed = await tx.meetingPoll.updateMany({where: {id: row.id, closedAt: closed ? null : {not: null}}, data: {closedAt: closed ? new Date() : null}});
      if (!changed.count) return changed;
      if (closed) await letGo(tx, row.appointmentId);
      // Closing let its times go: they are kept again, except what was booked meanwhile. Staff are told which.
      for (const {startsAt} of again ? row.times : []) {
        if (startsAt.getTime() <= Date.now()) continue;
        const end = new Date(startsAt.getTime() + row.durationMin * 60_000);
        const kept = await holdSeat(tx, {...again!, id: row.appointmentId}, [row.appointment.hostId!], {start: startsAt, end, hash: await sha256Hex(holdName(row.id, startsAt)), until: startsAt});
        if (!kept) taken.push(startsAt.toISOString());
      }
      return changed;
    });
    if (done.count) {
      await audit(db, {actorUserId: c.var.viewer.id, action: closed ? 'poll_closed' : 'poll_opened', target: ['meeting_poll', row.id]});
    }
    return c.json({...(await answerOf(c, db, row.id))!, ...(taken.length ? {taken} : {})});
  })

  .delete('/:id/votes/:voteId', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const [id, voteId] = [idOf(c.req.param('id')), idOf(c.req.param('voteId'))];
    const row = id && voteId ? await findPoll(db, await manageable(c, id)) : null;
    if (!row) return c.json(problem('not_found', NO_POLL), 404);
    const gone = await db.pollVote.deleteMany({where: {id: voteId!, pollId: row.id}});
    if (gone.count) await audit(db, {actorUserId: c.var.viewer.id, action: 'poll_answer_removed', target: ['meeting_poll', row.id]});
    return c.json((await answerOf(c, db, row.id))!);
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const row = id ? await findPoll(db, await manageable(c, id)) : null;
    if (!row) return c.json(problem('not_found', NO_POLL), 404);
    // Its service goes with it, unless a meeting was made of it: the booking needs it.
    const gone = await db.$transaction(async tx => {
      const [locked] = await tx.$queryRaw<{booking_id: number | null}[]>`SELECT "booking_id" FROM "meeting_polls" WHERE "id" = ${row.id} FOR UPDATE`;
      if (!locked || locked.booking_id !== null) return false;
      await letGo(tx, row.appointmentId);
      await tx.appointment.delete({where: {id: row.appointmentId}, select: {id: true}});
      return true;
    });
    if (!gone) return c.json(problem('not_allowed', 'This poll became a meeting, so it stays. Cancel the meeting in Bookings if it is off.'), 409);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'poll_deleted', target: ['meeting_poll', row.id]});
    return c.json({ok: true});
  });
