import {Prisma} from '../generated/prisma/client';
import type {KeptState, VideoRoom} from '../lib/recordings';
import {DontRetry} from '../platform/background';
import {cache} from '../platform/cache';
import type {PrismaClient} from '../platform/db';
import {getMeeting, type MeetingRecording, meetingRecording} from '../platform/meetings';
import {getVideo, isVideoId, videoUsage} from '../platform/video';
import {baseUrl, bookingPath, formatWhen, hiLine, loadForEmail, manageLinkToken, sendNotice, whenTag} from './booking-notices';

/**
 * Nobody misses a recording. The platform deletes one 30 days after the meeting unless staff save it, so `booking-cleanup`
 * (every 15 minutes) asks where each recorded room stands and keeps the answer on its rows (`booking_syncs.recording_*`):
 *   the host gets one email when it can be saved, and one about three days before it is deleted;
 *   the client, where they may watch, gets one email once it is saved and plays.
 * Each is marked once it went, and its key is the room's or the booking's, so a run that stops halfway sends nothing twice.
 * It never saves by itself: a saved recording uses the owner's video hours, so that stays somebody's choice.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Rooms asked about, and clients emailed, per run. */
const ROOMS = 20;
const CLIENTS = 60;
const AT_ONCE = 5;
/** The last warning, before the platform deletes it. */
const WARN = 3 * DAY;

/** A room's recording is asked about for the first time so long after its booking ends. */
export const firstLook = (endsAt: Date) => new Date(endsAt.getTime() + 10 * MINUTE);

/** A room just made: whatever was known is about another one. */
export const freshRecording = (recorded: boolean, endsAt: Date) => ({
  recordingState: null,
  recordingDeletesAt: null,
  recordingToldAt: null,
  recordingWarnedAt: null,
  recordingSharedAt: null,
  recordingCheckAt: recorded ? firstLook(endsAt) : null,
});

/** Where it stands, on every booking of its room (a group shares one). `next`: when the job asks again; null = never. */
export async function noteRecording(db: PrismaClient, room: string, state: KeptState, deletesAt: Date | null, next: Date | null): Promise<void> {
  await db.bookingSync.updateMany({
    where: {externalId: room, recordingFor: {not: null}},
    data: {recordingState: state, recordingDeletesAt: state === 'ready' || state === 'failed' ? deletesAt : null, recordingCheckAt: next},
  });
}

/**
 * The platform says `none` for a meeting that still runs as well as for one that was never recorded. True: something may
 * still come, so nobody is told "nothing was recorded" (it runs over its time, it only just ended, or nobody can tell).
 */
export async function mayStillCome(url: string | URL, room: string, endsAt: Date): Promise<boolean> {
  const past = Date.now() - endsAt.getTime();
  if (past > DAY) return false;
  const meeting = await getMeeting(url, room).catch(() => null);
  if (!meeting?.ok) return meeting?.code !== 'E_MEETING_NOT_FOUND';
  const {status} = meeting.data.meeting;
  // Never opened, and its time is over: it can't be started any more.
  return status === 'live' || (status === 'ended' ? past < 3 * HOUR : status === 'scheduled' && past < 0);
}

type Row = {booking_id: number; room: string; status: string; erased: boolean; ends_at: Date; told: boolean; warned: boolean};
type Told = {id: bigint; bookingId: number};

/** From `booking-cleanup`: see the top of this file. */
export async function recordingNotices(db: PrismaClient): Promise<void> {
  const now = new Date();
  // Taken for 20 minutes: a second run at the same time finds nothing, and one that stops halfway is made up for.
  const rows = await db.$queryRaw<Row[]>`
    UPDATE "booking_syncs" s SET "recording_check_at" = ${new Date(now.getTime() + 20 * MINUTE)}
    FROM "bookings" b
    WHERE b."id" = s."booking_id" AND s."recording_check_at" <= ${now} AND s."external_id" IN (
      SELECT "external_id" FROM "booking_syncs" WHERE "recording_check_at" <= ${now} GROUP BY "external_id" ORDER BY min("recording_check_at") LIMIT ${ROOMS})
    RETURNING s."booking_id", s."external_id" AS "room", b."status", (b."erased_at" IS NOT NULL) AS "erased", b."ends_at",
      (s."recording_told_at" IS NOT NULL) AS "told", (s."recording_warned_at" IS NOT NULL) AS "warned"`;
  const rooms = new Map<string, Row[]>();
  for (const row of rows) rooms.set(row.room, [...(rooms.get(row.room) ?? []), row]);
  const all = [...rooms.entries()];
  const clients: Told[] = [];
  for (let i = 0; i < all.length; i += AT_ONCE) {
    const answers = await Promise.all(
      all.slice(i, i + AT_ONCE).map(([room, booked]) =>
        look(db, room, booked, now).catch((error: Error) => {
          console.warn(`[recordings] room ${room}: ${error.message}`.slice(0, 200));
          return [];
        })
      )
    );
    clients.push(...answers.flat());
  }
  for (let i = 0; i < Math.min(clients.length, CLIENTS); i += AT_ONCE) {
    await Promise.all(clients.slice(i, Math.min(i + AT_ONCE, CLIENTS)).map(row => tellClient(db, row).catch((error: Error) => console.warn(`[recordings] booking ${row.bookingId}: ${error.message}`.slice(0, 200)))));
  }
}

/** One room: asks, keeps the answer, tells its hosts. The clients still to be told it can be watched. */
async function look(db: PrismaClient, room: string, booked: Row[], now: Date): Promise<Told[]> {
  const url = baseUrl();
  const endsAt = booked[0]!.ends_at;
  const at = (ms: number) => new Date(now.getTime() + ms);
  const asked = await meetingRecording(url, room);
  if (!asked.ok) {
    if (asked.code === 'E_MEETING_NOT_FOUND' || asked.code === 'E_MEETING_NO_RECORDING') await noteRecording(db, room, 'none', null, null);
    else if (asked.code === 'E_MEETING_RECORDING_EXPIRED') await noteRecording(db, room, 'gone', null, null);
    // Nobody answers: again in 20 minutes, until there is nothing left to save.
    else if (now.getTime() - endsAt.getTime() > 40 * DAY) await noteRecording(db, room, 'gone', null, null);
    return [];
  }
  const {status, deletesAfter, videoId}: MeetingRecording = asked.data.recording;
  const deletesAt = deletesAfter ? new Date(deletesAfter) : null;
  switch (status) {
    case 'none':
      if (!(await mayStillCome(url, room, endsAt))) await noteRecording(db, room, 'none', null, null);
      return [];
    case 'saving':
      await noteRecording(db, room, 'saving', null, at(20 * MINUTE));
      return [];
    case 'deleted':
    case 'expired':
      await noteRecording(db, room, 'gone', null, null);
      return [];
    case 'ready':
    case 'failed': {
      const told = booked.some(r => r.told);
      const warned = booked.some(r => r.warned);
      const soon = deletesAt !== null && deletesAt.getTime() - now.getTime() <= WARN;
      await noteRecording(db, room, status, deletesAt, at(20 * MINUTE));
      const host = booked.find(r => !r.erased && (r.status === 'CONFIRMED' || r.status === 'NO_SHOW'));
      const what = !told ? 'ready' : soon && !warned ? 'last' : null;
      if (what) {
        if (host) await tellHosts(db, host.booking_id, room, what, deletesAt);
        // The first email so late says when it is deleted: a second one would only repeat it.
        const mark = {...(what === 'ready' ? {recordingToldAt: now} : {}), ...(what === 'last' || soon ? {recordingWarnedAt: now} : {})};
        await db.bookingSync.updateMany({where: {externalId: room, recordingFor: {not: null}}, data: mark});
      }
      const warnAt = deletesAt ? deletesAt.getTime() - WARN : now.getTime() + DAY;
      await noteRecording(db, room, status, deletesAt, warnAt > now.getTime() ? new Date(warnAt) : new Date(Math.max(deletesAt!.getTime(), now.getTime()) + HOUR));
      return [];
    }
    case 'saved': {
      // Saved, and it really plays: only then is anybody told to watch it.
      const video = isVideoId(videoId) ? await getVideo(url, videoId) : null;
      if (video?.ok && video.data.status === 'ready') {
        await noteRecording(db, room, 'saved', null, null);
        // Every client of its room who may watch and wasn't told; those this run doesn't get to: the next one.
        const left = await db.bookingSync.findMany({
          where: {externalId: room, recordingFor: 'CLIENT', recordingSharedAt: null, booking: {status: 'CONFIRMED', erasedAt: null}},
          select: {id: true, bookingId: true},
          orderBy: {id: 'asc'},
          take: 300,
        });
        if (left.length) await db.bookingSync.updateMany({where: {id: {in: left.map(r => r.id)}}, data: {recordingCheckAt: at(5 * MINUTE)}});
        return left;
      }
      if (video && !video.ok && video.code === 'E_VIDEO_NOT_FOUND') await noteRecording(db, room, 'gone', null, null);
      else await noteRecording(db, room, 'saving', null, at(20 * MINUTE));
      return [];
    }
    // `processing`: written after the meeting's end; asked again in 20 minutes.
    default:
      return [];
  }
}

async function tellHosts(db: PrismaClient, bookingId: number, room: string, what: 'ready' | 'last', deletesAt: Date | null): Promise<void> {
  const loaded = await loadForEmail(db, bookingId);
  if (!loaded) return;
  const {booking: b, hosts} = loaded;
  const zone = b.appointment.timezone;
  const meeting = `${b.appointment.title}${b.appointment.capacity > 1 ? '' : ` with ${loaded.inviteeName}`}, ${formatWhen(b.startsAt, zone)}`;
  const until = deletesAt ? formatWhen(deletesAt, zone) : null;
  for (const host of hosts) {
    await sendNotice({
      to: host.email,
      subject: what === 'ready' ? `A recording to save: ${b.appointment.title}` : `Deleted soon: the recording of ${b.appointment.title}`,
      key: `recording-${room}-${what}-h${host.id}`,
      text: [
        what === 'ready' ? `The recording of ${meeting} is ready.` : `Nobody has saved the recording of ${meeting} yet.`,
        '',
        `Save it to watch it and to keep it: open the booking and press “Save the recording”.${until ? ` If nobody does, it is deleted on ${until}.` : ' If nobody does, it is deleted 30 days after the meeting.'}`,
        'A saved recording stays with the site’s videos and uses their hours.',
      ].join('\n'),
      path: bookingPath(b.id),
    }).catch(error => {
      // Email isn't set up, or was refused: trying again won't help. Anything else: the next run.
      if (!(error instanceof DontRetry)) throw error;
    });
  }
}

async function tellClient(db: PrismaClient, row: Told): Promise<void> {
  const [loaded, stored] = await Promise.all([loadForEmail(db, row.bookingId), db.booking.findUnique({where: {id: row.bookingId}, select: {manageTokenHash: true}})]);
  // Asked again just before it goes: staff may have taken it back, or the visit may have been cancelled or erased.
  if (loaded && loaded.booking.status === 'CONFIRMED' && !loaded.booking.erasedAt && loaded.booking.syncs[0]?.recordingFor === 'CLIENT' && loaded.inviteeEmail) {
    const {booking: b, language} = loaded;
    const token = await manageLinkToken(db, {id: b.id, version: b.version, manageTokenHash: stored?.manageTokenHash ?? null});
    // It changed in this moment: the next run.
    if (!token) return;
    const said = {title: loaded.title, when: formatWhen(b.startsAt, b.timezone, whenTag(language))};
    await sendNotice({
      to: loaded.inviteeEmail,
      contact: loaded.contact,
      language,
      subject: language.t('mail.recording.subject', {title: loaded.title}),
      key: `booking-${b.id}-recording`,
      text: [hiLine(loaded, loaded.inviteeName), '', language.t('mail.recording', said)].join('\n'),
      path: `/b/${token}/watch`,
      button: language.t('record.watch'),
    }).catch(error => {
      if (!(error instanceof DontRetry)) throw error;
    });
    await db.bookingSync.updateMany({where: {id: row.id}, data: {recordingSharedAt: new Date(), recordingCheckAt: null}});
    return;
  }
  await db.bookingSync.updateMany({where: {id: row.id}, data: {recordingCheckAt: null}});
}

/** Recordings waiting to be saved, on the booking aliased `b`: counted once a room (`scope`: what this person reads). */
export const toSaveSql = (scope: Prisma.Sql) => Prisma.sql`(SELECT count(*) FROM (
  SELECT DISTINCT s."external_id" FROM "booking_syncs" s JOIN "bookings" b ON b."id" = s."booking_id"
  WHERE s."recording_state" IN ('ready', 'failed') AND s."status" = 'active' AND b."erased_at" IS NULL AND ${scope} LIMIT 100) x)::int`;

/** Whether a recording could be saved now, for the service's form: never the owner's hours. Null: nobody can tell. */
export async function videoRoom(url: string | URL): Promise<VideoRoom | null> {
  return cache
    .getOrSet<VideoRoom>('video:room', 5 * 60, async () => {
      const usage = await videoUsage(url);
      if (!usage.ok) throw new Error(usage.code);
      return !usage.data.available ? 'off' : usage.data.kept.full ? 'full' : 'ok';
    })
    .catch(() => null);
}
