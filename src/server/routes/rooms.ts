import {type Context, Hono} from 'hono';
import {validator} from 'hono/validator';

import {ROOM_LIMITS as L, type QuickRoom, type RoomPage} from '../../lib/rooms';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import {createMeeting, endMeeting, meetingLink, type MeetingResult, meetingUsage, startMeeting} from '../../platform/meetings';
import {answerIn} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {hostNameFor} from '../owner-address';
import {PERMISSIONS} from '../permissions';
import {refHolds, refId, signedRef} from '../signed-ref';
import {idOf, invalid, overLimit, tooMany} from './bookings';

/**
 * A room without a booking (docs/API.md, docs/agent/meetings.md): staff start a meeting now and share one link.
 *
 *   GET  /site-api/rooms                      mine, open now; `ready`: online meetings work here (null: the platform didn't say)
 *   POST /site-api/rooms                      {title, durationMin} + Idempotency-Key: starts it
 *   POST /site-api/rooms/:id/open             the host's own fresh link
 *   POST /site-api/rooms/:id/end              ends it for everybody
 *   GET  /site-api/rooms/by-link/:ref         PUBLIC (the signed link): its name, and whether it is open
 *   POST /site-api/rooms/by-link/:ref/join    {name}: a fresh link of this person's own, only while it is open
 *
 * Who may book for clients may start one (`site:booking:manage`, or `_own`); each person sees and ends only their own. The
 * minutes are the owner's meetings package's, so a person has at most `L.open` open at once, each for as long as they chose.
 */
const message = (id: number) => `room:${id}`;
const live = {endedAt: null, meetingId: {not: null}} as const;

const view = async (r: {id: number; title: string; endsAt: Date}): Promise<QuickRoom> => {
  const ref = await signedRef(r.id, message(r.id));
  return {id: r.id, title: r.title, path: ref && `/room-invite/${ref}/`, endsAt: r.endsAt.toISOString()};
};

/** A meetings call whose platform can't be reached at all, as an ordinary answer. */
const ask = async <T>(call: () => Promise<MeetingResult<T>>): Promise<MeetingResult<T>> => {
  try {
    return await call();
  } catch {
    return {ok: false, status: 503, code: 'E_PLATFORM_UNREACHABLE', message: ''};
  }
};
/** Why there is no room, for the staff member who asked. */
function refusal(c: Context, code: string) {
  if (code === 'E_MEETING_MINUTES_OUT') return c.json(problem('minutes_out', 'This month’s meeting minutes are used up. Add minutes on the dashboard’s Plugins → Meetings page.'), 409);
  if (code === 'E_MEETING_NEEDS_PACKAGE') return c.json(problem('needs_package', 'Add a meetings package on the dashboard’s Plugins → Meetings page.'), 409);
  if (code === 'E_MEETING_OVER') return c.json(problem('meeting_over', 'This room has ended.'), 410);
  return c.json(problem('meetings_unavailable', 'Meetings aren’t answering. Try again in a minute.'), 503);
}

const roomBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const title = typeof v.title === 'string' ? v.title.trim().replace(/\s+/g, ' ') : '';
  if (!title || title.length > L.title) fields.title = 'Give the room a name.';
  const durationMin = L.durations.find(d => d === v.durationMin);
  if (!durationMin) fields.durationMin = 'Choose how long it may last.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {title, durationMin: durationMin!};
});
const joinBody = validator('json', (value, c) => {
  const raw = (value as {name?: unknown} | null)?.name;
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  return name && name.length <= L.name ? {name} : c.json(invalid({name: answerIn(c)('form.name')}), 422);
});

const me = (c: Context) => {
  const {viewer} = c.var as {viewer: {id: number | null; name: string | null}};
  return {id: viewer.id!, person: {id: `user-${viewer.id}`, name: (viewer.name || 'Host').slice(0, 80)}};
};
const roomOf = async (ref: string): Promise<number | null> => {
  const id = refId(ref);
  return id && (await refHolds(ref, message(id))) ? id : null;
};

export const roomRoutes = new Hono()
  .get('/by-link/:ref', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const id = await roomOf(c.req.param('ref'));
    const room = id && (await db.quickRoom.findUnique({where: {id}, select: {title: true, hostId: true, endsAt: true, endedAt: true, meetingId: true}}));
    if (!room) return c.json(problem('not_found', answerIn(c)('err.room.gone')), 404);
    const host = await db.user.findUnique({where: {id: room.hostId}, select: {name: true}});
    return c.json({title: room.title, host: hostNameFor(host?.name), open: Boolean(room.meetingId) && !room.endedAt && room.endsAt > new Date()} satisfies RoomPage);
  })

  .post('/by-link/:ref/join', joinBody, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const id = await roomOf(c.req.param('ref'));
    const room = id && (await db.quickRoom.findUnique({where: {id}, select: {meetingId: true, endsAt: true, endedAt: true}}));
    if (!room) return c.json(problem('not_found', answerIn(c)('err.room.gone')), 404);
    const over = () => c.json(problem('meeting_over', answerIn(c)('room.ended')), 410);
    if (!room.meetingId || room.endedAt || room.endsAt <= new Date()) return over();
    // Nobody signs in: each click is a person of its own.
    const link = await ask(() => meetingLink(c.req.url, room.meetingId!, {id: `visitor-${crypto.randomUUID()}`, name: c.req.valid('json').name}, 'attendee'));
    if (link.ok) return c.json({url: link.data.url});
    // Visitors never hear about packages or minutes.
    return link.code === 'E_MEETING_OVER' ? over() : c.json(problem('meetings_unavailable', answerIn(c)('err.room.down')), 503);
  })

  .get('/', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const [rows, usage] = await Promise.all([
      c.var.db.quickRoom.findMany({where: {hostId: c.var.viewer.id!, endsAt: {gt: new Date()}, ...live}, orderBy: {id: 'desc'}, take: L.open}),
      ask(() => meetingUsage(c.req.url)),
    ]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({rooms: await Promise.all(rows.map(view)), ready: usage.ok ? usage.data.available && !usage.data.blocked : null});
  })

  .post('/', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), roomBody, withDb, async c => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const {id: hostId, person} = me(c);
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each new room.'), 400);
    if ((await db.quickRoom.count({where: {hostId, endsAt: {gt: new Date()}, ...live}})) >= L.open) return c.json(problem('too_many_rooms', `You have ${L.open} rooms open. End one first.`), 409);
    let id: number;
    try {
      id = (
        await idempotent(db, {scope: `room:${hostId}`, key, request: input}, tx =>
          tx.quickRoom.create({data: {...input, hostId, endsAt: new Date(Date.now() + input.durationMin * 60_000)}, select: {id: true}})
        )
      ).value.id;
    } catch (error) {
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different room.'), 409);
      throw error;
    }
    // Pressed twice, or tried again: the same reference is the same meeting, and starting it again answers the same room.
    const made = await ask(() => createMeeting(c.req.url, {title: input.title, kind: 'meeting', startsAt: new Date().toISOString(), durationMinutes: input.durationMin, externalRef: `room-${id}`}));
    if (!made.ok) return refusal(c, made.code);
    const started = await ask(() => startMeeting(c.req.url, made.data.meeting.id, person));
    if (!started.ok) return refusal(c, started.code);
    const row = await db.quickRoom.update({where: {id}, data: {meetingId: String(made.data.meeting.id)}});
    await audit(db, {actorUserId: hostId, action: 'room_started', target: ['quick_room', id], meta: {minutes: input.durationMin}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({room: await view(row)}, 201);
  })

  .post('/:id/open', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const {id: hostId, person} = me(c);
    const room = id ? await c.var.db.quickRoom.findFirst({where: {id, hostId, endsAt: {gt: new Date()}, ...live}, select: {meetingId: true}}) : null;
    if (!room) return c.json(problem('not_found', 'This room has ended.'), 404);
    const started = await ask(() => startMeeting(c.req.url, room.meetingId!, person));
    c.header('Cache-Control', 'private, no-store');
    return started.ok ? c.json({url: started.data.link.url}) : refusal(c, started.code);
  })

  .post('/:id/end', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const {id: hostId} = me(c);
    const room = id ? await db.quickRoom.findFirst({where: {id, hostId}, select: {meetingId: true, endedAt: true}}) : null;
    if (!room) return c.json(problem('not_found', 'No such room.'), 404);
    if (!room.endedAt) {
      const ended = room.meetingId ? await ask(() => endMeeting(c.req.url, room.meetingId!)) : null;
      // Over already on the platform is over here too; anything else is tried again by the person.
      if (ended && !ended.ok && ended.code !== 'E_MEETING_OVER' && ended.code !== 'E_MEETING_NOT_FOUND') return refusal(c, ended.code);
      await db.quickRoom.updateMany({where: {id: id!, endedAt: null}, data: {endedAt: new Date()}});
      await audit(db, {actorUserId: hostId, action: 'room_ended', target: ['quick_room', id!]});
    }
    return c.json({ok: true});
  });
