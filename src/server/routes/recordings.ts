import {type Context, Hono} from 'hono';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import type {KeptState, RecordingAnswer, RecordingState} from '../../lib/recordings';
import {audit} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {type MeetingRecording, meetingRecording, type MeetingResult, saveMeetingRecording} from '../../platform/meetings';
import {isVideoId, playback, viewerIp} from '../../platform/video';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PLATFORM_MEETING} from '../booking-notices';
import {answerIn} from '../client-language';
import {refuseDemo} from '../demo-guard';
import type {PrismaClient} from '../../platform/db';
import {mineWhere} from '../my-bookings';
import {PERMISSIONS} from '../permissions';
import {mayStillCome, noteRecording} from '../recordings';
import {idOf, overLimit, staffWhere, tokenParam, tooMany} from './bookings';

/**
 * A booking's recorded meeting, asked for when somebody presses "Watch":
 *   POST /site-api/recordings/by-token/:token   its client, by their own link (never a guest's)
 *   POST /site-api/recordings/mine/:id          its client, signed in
 *   POST /site-api/recordings/admin/:id         staff who may read the booking
 *   POST /site-api/recordings/admin/:id/save    staff who may manage it: keep it as a video (the owner's hours)
 *   POST /site-api/recordings/admin/:id/client  the same staff: whether this booking's client may watch it
 * Who may watch is in the query, before anything is asked of the platform. The platform keeps the recording 30 days and
 * says where it stands each time; where it stood last is kept on the booking (`src/server/recordings.ts`), never a link: one is
 * made per press.
 */

const ROOM = {target: PLATFORM_MEETING, status: 'active', externalId: {not: null}} as const;
const roomSelect = (recordingFor: Prisma.BookingSyncWhereInput['recordingFor']) => ({id: true, endsAt: true, syncs: {where: {...ROOM, recordingFor}, select: {externalId: true, recordingState: true}, take: 1}}) satisfies Prisma.BookingSelect;

/** A client's booking whose recording is theirs to watch: confirmed, over, and its room was made for them to watch. */
const forClient = () => ({status: 'CONFIRMED', endsAt: {lte: new Date()}, erasedAt: null, syncs: {some: {...ROOM, recordingFor: 'CLIENT'}}}) satisfies Prisma.BookingWhereInput;

const STATES: Record<MeetingRecording['status'], RecordingState> = {
  none: 'none',
  processing: 'not_ready',
  ready: 'ready',
  saving: 'saving',
  saved: 'play',
  deleted: 'gone',
  failed: 'failed',
  expired: 'gone',
};
/** A refusal that says where the recording stands; any other means nobody can tell now. */
const REFUSED: Record<string, RecordingState> = {
  E_MEETING_NO_RECORDING: 'none',
  E_MEETING_NOT_FOUND: 'none',
  E_MEETING_RECORDING_NOT_READY: 'not_ready',
  E_MEETING_RECORDING_EXPIRED: 'gone',
  E_VIDEO_PROCESSING: 'not_ready',
  E_VIDEO_NOT_READY: 'not_ready',
  E_VIDEO_NOT_FOUND: 'gone',
};

type Viewer = {viewerId: string; guest?: boolean};

type Room = {id: string; endsAt: Date};

/** Null: the platform doesn't answer, or can't play it now. */
async function standing(c: Context, asked: Promise<MeetingResult<{recording: MeetingRecording}>>, viewer: Viewer, room: Room): Promise<RecordingAnswer | null> {
  try {
    const r = await asked;
    if (!r.ok) return REFUSED[r.code] ? {state: REFUSED[r.code]!} : null;
    const {status, videoId, deletesAfter} = r.data.recording;
    const state = STATES[status];
    if (!state) return null;
    // It runs over its time, or only just ended: not "nothing was recorded".
    if (state === 'none' && (await mayStillCome(c.req.url, room.id, room.endsAt))) return {state: 'not_ready'};
    if (state !== 'play') return {state, ...(state === 'ready' || state === 'failed' ? {deletesAfter} : {})};
    if (!isVideoId(videoId)) return null;
    const link = await playback(c.req.url, videoId, {...viewer, ip: viewerIp(c.req.raw)});
    if (link.ok) return {state, link: link.data};
    return REFUSED[link.code] ? {state: REFUSED[link.code]!} : null;
  } catch {
    // No Site Key on this machine.
    return null;
  }
}

const unavailable = (c: Context) => c.json(problem('recording_unavailable', 'The recording can’t open right now. Try again in a minute.'), 503);
const noStore = (c: Context) => c.header('Cache-Control', 'private, no-store');

/** What a client is told: whether staff still have to save it is not their business. */
async function clientAnswer(c: Context, room: Room, viewer: Viewer) {
  const answer = await standing(c, meetingRecording(c.req.url, room.id), viewer, room);
  if (!answer) return unavailable(c);
  const waits = answer.state === 'ready' || answer.state === 'saving' || answer.state === 'failed';
  return c.json(waits ? ({state: 'not_ready'} satisfies RecordingAnswer) : answer);
}

/** What staff just saw is what the list says, and the job asks again when something is still to come. */
async function keep(db: PrismaClient, room: {externalId: string | null; recordingState: string | null}, answer: RecordingAnswer) {
  const soon = new Date(Date.now() + 10 * 60_000);
  const state = ({play: 'saved', saving: 'saving', gone: 'gone'} as Partial<Record<RecordingState, KeptState>>)[answer.state];
  // `ready` and `failed` are the job's: it tells the host. Saved: it tells the client.
  if (state && state !== room.recordingState) await noteRecording(db, room.externalId!, state, null, state === 'gone' ? null : soon);
}

const watchBody = validator('json', (value: unknown, c) => {
  const watch = (value as {watch?: unknown} | null)?.watch;
  if (typeof watch !== 'boolean') return c.json({...problem('invalid_input', 'Say yes or no.'), fields: {watch: 'Say yes or no.'}}, 422);
  return {watch};
});

export const recordingRoutes = new Hono()
  .post('/by-token/:token', tokenParam, withDb, async c => {
    const db = c.var.db;
    noStore(c);
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    // The client's own token only: a guest's link joins, it never opens the recording.
    const row = await db.booking.findFirst({where: {manageTokenHash: await sha256Hex(c.req.valid('param').token), ...forClient()}, select: roomSelect('CLIENT')});
    const meeting = row?.syncs[0]?.externalId;
    if (!row || !meeting) return c.json(problem('not_found', answerIn(c)('err.linkDead')), 404);
    return clientAnswer(c, {id: meeting, endsAt: row.endsAt}, {viewerId: `booking:${row.id}`, guest: true});
  })

  .post('/mine/:id', withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    noStore(c);
    const me = c.var.viewer.id!;
    if (await overLimit(c, db, {kind: 'manage', account: me})) return tooMany(c);
    const id = idOf(c.req.param('id'));
    const row = id ? await db.booking.findFirst({where: {id, ...mineWhere(c.var.viewer), ...forClient()}, select: roomSelect('CLIENT')}) : null;
    const meeting = row?.syncs[0]?.externalId;
    if (!row || !meeting) return c.json(problem('not_found', 'No such recording.'), 404);
    return clientAnswer(c, {id: meeting, endsAt: row.endsAt}, {viewerId: `user:${me}`});
  })

  .post('/admin/:id', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    noStore(c);
    const id = idOf(c.req.param('id'));
    const row = id ? await c.var.db.booking.findFirst({where: {AND: [await staffWhere(c, PERMISSIONS.BOOKING_READ, id), {erasedAt: null}]}, select: roomSelect({not: null})}) : null;
    const meeting = row?.syncs[0]?.externalId;
    if (!row || !meeting) return c.json(problem('not_found', 'No such recording.'), 404);
    const answer = await standing(c, meetingRecording(c.req.url, meeting), {viewerId: `user:${c.var.viewer.id}`}, {id: meeting, endsAt: row.endsAt});
    if (answer) await keep(c.var.db, row.syncs[0]!, answer);
    return answer ? c.json(answer) : unavailable(c);
  })

  // Pressed twice is the same save: the platform answers the one it has.
  .post('/admin/:id/save', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    noStore(c);
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const row = id
      ? await db.booking.findFirst({where: {AND: [await staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id), {erasedAt: null}]}, select: {...roomSelect({not: null}), startsAt: true, appointment: {select: {title: true}}}})
      : null;
    const meeting = row?.syncs[0]?.externalId;
    if (!row || !meeting) return c.json(problem('not_found', 'No such recording.'), 404);
    // Never the client's name: the owner sees the title among their videos.
    const title = `${row.appointment.title.slice(0, 100)}, ${row.startsAt.toISOString().slice(0, 10)}`;
    const saved = await saveMeetingRecording(c.req.url, meeting, {title}).catch(() => null);
    if (!saved) return unavailable(c);
    if (saved.ok) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_recording_saved', target: ['booking', row.id]});
    } else {
      if (saved.code === 'E_VIDEO_NEEDS_PLAN' || saved.code === 'E_VIDEO_KEPT_LIMIT' || saved.code === 'E_VIDEO_TRIAL' || saved.code === 'E_VIDEO_NOT_INCLUDED') {
        return c.json(problem('video_plan', 'There is no room for this video. The site owner adds video or hours on the dashboard’s Storage page.'), 409);
      }
      if (saved.code === 'E_VIDEO_TOO_MANY_UPLOADS') return c.json(problem('busy', 'Other videos are being saved. Try again in a few minutes.'), 409);
      if (REFUSED[saved.code] === 'gone') return c.json(problem('gone', 'This recording was deleted 30 days after the meeting.'), 410);
      if (REFUSED[saved.code]) return c.json(problem('not_ready', 'There is no recording to save yet.'), 409);
    }
    const answer = await standing(c, Promise.resolve(saved), {viewerId: `user:${c.var.viewer.id}`}, {id: meeting, endsAt: row.endsAt});
    if (answer) await keep(db, row.syncs[0]!, answer);
    return answer ? c.json(answer) : unavailable(c);
  })

  // Whether this booking's client may watch it. Taken back, their page and their player stop getting links at once.
  .post('/admin/:id/client', watchBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    noStore(c);
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const recordingFor = c.req.valid('json').watch ? 'CLIENT' : 'STAFF';
    const mine = id ? {...ROOM, recordingFor: {not: null}, booking: {AND: [await staffWhere(c, PERMISSIONS.BOOKING_MANAGE, id), {erasedAt: null}]}} : null;
    const {count} = mine ? await db.bookingSync.updateMany({where: mine, data: {recordingFor, recordingByHand: true}}) : {count: 0};
    if (!count) return c.json(problem('not_found', 'No such recording.'), 404);
    // Saved already: the client is told in the next run, once.
    if (recordingFor === 'CLIENT') await db.bookingSync.updateMany({where: {...mine!, recordingFor, recordingState: 'saved', recordingSharedAt: null}, data: {recordingCheckAt: new Date()}});
    await audit(db, {actorUserId: c.var.viewer.id, action: recordingFor === 'CLIENT' ? 'booking_recording_shared' : 'booking_recording_unshared', target: ['booking', id!]});
    return c.json({recordingFor});
  });
