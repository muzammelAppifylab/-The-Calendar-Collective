import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, meetingCalls, meetingMode, meetingRecordings, ownerSignedIn, playbacks, resetDatabase, signedIn, userId} from './support/harness';

/** A service whose room on this site is recorded: what the platform is asked, what clients are told, and who may watch. */

const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
const HOUR = 3_600_000;
const creates = () => meetingCalls.filter(c => c.method === 'POST' && c.path === '');
let ip = 0;
const visitor = () => {
  const b = new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  return b;
};

describe.skipIf(!DATABASE_URL)('recorded meetings (integration, real Postgres)', () => {
  let admin: Browser;
  let sara: Browser;
  let bob: Browser;
  let id: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    sara = await signedIn(app, 'sara@example.test', undefined, '203.0.113.3');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: OWN}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    for (const email of ['sara@example.test', 'bob@example.test']) await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Lesson', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], hostId: await userId('sara@example.test'), ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    id = (made.json.appointment as {id: number}).id;
    return made.json.appointment as Record<string, unknown>;
  };
  const edit = (body: Record<string, unknown>, who = admin) => who.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const book = async (n = 1, hour = 10, over: Record<string, unknown> = {}) => {
    const email = `p${n}@example.test`;
    const res = await visitor().post('/site-api/bookings', {appointment: 'lesson', start: slot(hour), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email, answers: {}, ...over});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const row = await db.booking.findFirstOrThrow({where: {email}, orderBy: {id: 'desc'}, select: {id: true, syncs: {where: {target: 'platform_meeting'}, select: {externalId: true, recordingFor: true}}}});
    const mail = [...emails].reverse().find(e => e.to === email && e.path?.startsWith('/book/manage/'))!;
    return {id: row.id, token: mail.path!.split('/')[3]!, room: Number(row.syncs[0]?.externalId), recordingFor: row.syncs[0]?.recordingFor, text: mail.text ?? ''};
  };
  const over = (bookingId: number) => db.booking.update({where: {id: bookingId}, data: {startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR)}});
  const watch = (token: string) => visitor().post(`/site-api/recordings/by-token/${token}`, {});

  it('is off unless turned on: nothing is asked of the platform, nothing is said', async () => {
    expect(await make()).toMatchObject({recordMeeting: false, recordingFor: 'STAFF', roomPeople: null});
    expect((await visitor().get('/site-api/appointments/lesson')).json.appointment).toMatchObject({recorded: false});
    const b = await book();
    expect(creates()[0]!.body).toMatchObject({maxParticipants: 4});
    expect(creates()[0]!.body).not.toHaveProperty('recording');
    expect([b.recordingFor, b.text.includes('recorded')]).toEqual([null, false]);
    await over(b.id);
    expect((await watch(b.token)).status).toBe(404);
    expect((await sara.post(`/site-api/recordings/admin/${b.id}`, {})).status).toBe(404);
  });

  it('checks what is saved, and only its own host or staff change it', async () => {
    await make({capacity: 5});
    for (const [field, value] of [['recordMeeting', 'yes'], ['recordingFor', 'EVERYONE'], ['roomPeople', 1], ['roomPeople', 301], ['roomPeople', 5]] as const) {
      const bad = await edit({[field]: value});
      expect([bad.status, Object.keys(bad.json.fields as object)], `${field} ${value}`).toEqual([422, [field]]);
    }
    expect((await edit({roomPeople: 6, recordMeeting: true})).status).toBe(200);
    // More seats than the room it has a limit for.
    expect(Object.keys((await edit({capacity: 10})).json.fields as object)).toEqual(['roomPeople']);
    expect((await edit({recordMeeting: false}, bob)).status).toBe(404);
    expect((await visitor().get('/site-api/appointments/lesson')).json.appointment).toMatchObject({recorded: true});
  });

  it('records the rooms made while it is on, and tells the client; a later change is for later rooms', async () => {
    await make({recordMeeting: true, recordingFor: 'CLIENT', roomPeople: 3});
    const first = await book();
    expect(creates()[0]!.body).toMatchObject({recording: true, maxParticipants: 3});
    expect(first.recordingFor).toBe('CLIENT');
    expect(first.text).toContain('This meeting is recorded.');
    expect((await visitor().get(`/site-api/bookings/by-token/${first.token}`)).json.booking).toMatchObject({recorded: true, canWatch: false});

    expect((await edit({recordMeeting: false, roomPeople: null})).status).toBe(200);
    const second = await book(2, 14);
    expect(creates()[1]!.body).not.toHaveProperty('recording');
    expect([second.recordingFor, creates()[1]!.body!.maxParticipants]).toEqual([null, 4]);
    expect((await visitor().get(`/site-api/bookings/by-token/${second.token}`)).json.booking).not.toHaveProperty('recorded');
    expect((await db.bookingSync.findFirstOrThrow({where: {bookingId: first.id, target: 'platform_meeting'}})).recordingFor).toBe('CLIENT');
  });

  it('a group shares one room and what was said about it, whatever the setting says by then', async () => {
    await make({capacity: 5, recordMeeting: true, recordingFor: 'CLIENT'});
    const a = await book(1);
    await edit({recordMeeting: false});
    const b = await book(2);
    expect(creates()).toHaveLength(1);
    expect([b.room, b.recordingFor]).toEqual([a.room, 'CLIENT']);
  });

  it('plays for staff once saved, and only for the booking’s own people', async () => {
    await make({recordMeeting: true});
    const b = await book();
    await over(b.id);
    const ask = (who: Browser, path = '') => who.post(`/site-api/recordings/admin/${b.id}${path}`, {});
    expect((await ask(sara)).json).toEqual({state: 'none'});
    expect((await ask(sara, '/save')).status).toBe(409);
    meetingRecordings.set(b.room, {status: 'processing'});
    expect((await ask(sara)).json).toEqual({state: 'not_ready'});
    const deletesAfter = new Date(Date.now() + 29 * 24 * HOUR).toISOString();
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter});
    expect((await ask(sara)).json).toEqual({state: 'ready', deletesAfter});

    for (const path of ['', '/save']) {
      expect((await ask(bob, path)).status).toBe(404);
      expect((await ask(visitor(), path)).status).toBe(401);
    }
    expect(meetingRecordings.get(b.room)!.status).toBe('ready');

    expect((await ask(sara, '/save')).json).toEqual({state: 'saving'});
    meetingRecordings.set(b.room, {status: 'saved', videoId: 'vid_abcdefgh'});
    const played = await ask(admin);
    expect(played.json).toMatchObject({state: 'play', link: {kind: 'hls'}});
    expect(playbacks.at(-1)).toMatchObject({videoId: 'vid_abcdefgh', viewer: {id: `user:${await userId('admin@example.test')}`}});
    // A link of their own each time, kept nowhere.
    expect((await ask(admin)).json.link).not.toEqual(played.json.link);

    // Staff only: the client is not told where it stands.
    expect((await watch(b.token)).status).toBe(404);
    meetingRecordings.set(b.room, {status: 'expired'});
    expect((await ask(sara)).json).toEqual({state: 'gone'});
    meetingMode.current = 'down';
    expect((await ask(sara)).status).toBe(503);
  });

  it('lets the client watch when the service says so: their own link, after the meeting, never a guest’s', async () => {
    await make({recordMeeting: true, recordingFor: 'CLIENT'});
    const b = await book(1, 10, {guests: ['friend@example.test']});
    meetingRecordings.set(b.room, {status: 'saved', videoId: 'vid_abcdefgh'});
    // Not over yet.
    expect((await watch(b.token)).status).toBe(404);
    await over(b.id);
    // Kept on the booking once somebody (or the job) has seen it is saved.
    expect((await admin.post(`/site-api/recordings/admin/${b.id}`, {})).json).toMatchObject({state: 'play'});
    expect((await visitor().get(`/site-api/bookings/by-token/${b.token}`)).json.booking).toMatchObject({canWatch: true});
    const seen = await watch(b.token);
    expect(seen.json).toMatchObject({state: 'play', link: {kind: 'hls'}});
    expect(playbacks.at(-1)!.viewer).toMatchObject({id: `booking:${b.id}`, guest: true});
    expect((await watch('x'.repeat(43))).status).toBe(404);
    const guest = /\/b\/([\w-]{43})\/join/g;
    const guestToken = [...b.text.matchAll(guest)].map(m => m[1]!).find(t => t !== b.token)!;
    expect(guestToken).toBeTruthy();
    expect((await watch(guestToken)).status).toBe(404);

    // Staff still have to save it: only "not yet" for them.
    for (const status of ['ready', 'saving', 'failed', 'processing']) {
      meetingRecordings.set(b.room, {status});
      expect((await watch(b.token)).json, status).toEqual({state: 'not_ready'});
    }
    for (const status of ['expired', 'deleted']) {
      meetingRecordings.set(b.room, {status});
      expect((await watch(b.token)).json, status).toEqual({state: 'gone'});
    }
    // Somebody who did not come has no meeting to watch.
    await db.booking.update({where: {id: b.id}, data: {status: 'NO_SHOW'}});
    expect((await watch(b.token)).status).toBe(404);
  });

  it('is there for a signed-in client among their own bookings, and nobody else', async () => {
    await make({recordMeeting: true, recordingFor: 'CLIENT'});
    const b = await book();
    await over(b.id);
    await db.booking.update({where: {id: b.id}, data: {userId: await userId('bob@example.test')}});
    meetingRecordings.set(b.room, {status: 'saved', videoId: 'vid_abcdefgh'});
    expect((await bob.get('/site-api/bookings/mine?when=past')).json.items).toMatchObject([{id: b.id, canWatch: false, watch: 'later'}]);
    await sara.post(`/site-api/recordings/admin/${b.id}`, {});
    expect((await bob.get('/site-api/bookings/mine?when=past')).json.items).toMatchObject([{id: b.id, canWatch: true, watch: 'ready'}]);
    expect((await bob.post(`/site-api/recordings/mine/${b.id}`, {})).json).toMatchObject({state: 'play'});
    expect((await sara.post(`/site-api/recordings/mine/${b.id}`, {})).status).toBe(404);
  });
});
