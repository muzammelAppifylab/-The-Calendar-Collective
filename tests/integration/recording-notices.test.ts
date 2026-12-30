import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup, sendMyLinks} from '../../src/server/booking-notices';
import {recordingNotices} from '../../src/server/recordings';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, meetingCalls, meetingMode, meetingRecordings, meetings, ownerSignedIn, resetDatabase, signedIn, userId, videoStatus, videoUsageAnswer} from './support/harness';

/** Nobody misses a recording: the hosts hear of it, the client can watch once it is saved, and staff choose who may on the booking. */

const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let ip = 0;
const visitor = () => new Browser(app, `198.51.101.${(ip++ % 250) + 1}`);

describe.skipIf(!DATABASE_URL)('recordings to save and to watch (integration, real Postgres)', () => {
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
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    for (const email of ['sara@example.test', 'bob@example.test']) await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Lesson', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], hostId: await userId('sara@example.test'), recordMeeting: true, ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    id = (made.json.appointment as {id: number}).id;
  };
  const book = async (n = 1, hour = 10) => {
    const email = `p${n}@example.test`;
    const res = await visitor().post('/site-api/bookings', {appointment: 'lesson', start: slot(hour), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email, answers: {}});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const row = await db.booking.findFirstOrThrow({where: {email}, orderBy: {id: 'desc'}, select: {id: true, syncs: {where: {target: 'platform_meeting'}, select: {externalId: true}}}});
    const mail = [...emails].reverse().find(e => e.to === email && e.path?.startsWith('/book/manage/'))!;
    return {id: row.id, email, token: mail.path!.split('/')[3]!, room: Number(row.syncs[0]?.externalId)};
  };
  type Booked = Awaited<ReturnType<typeof book>>;
  /** The meeting is over: opened and ended, unless nobody came. */
  const over = async (b: Booked, ago = HOUR, came: string | null = 'ended') => {
    await db.booking.update({where: {id: b.id}, data: {startsAt: new Date(Date.now() - ago - HOUR), endsAt: new Date(Date.now() - ago)}});
    if (came) meetings.get(b.room)!.status = came as 'ended';
    await due(b);
  };
  const due = (b: Booked) => db.bookingSync.updateMany({where: {externalId: String(b.room)}, data: {recordingCheckAt: new Date(Date.now() - 1000)}});
  const sync = (b: Booked) => db.bookingSync.findFirstOrThrow({where: {bookingId: b.id, target: 'platform_meeting'}});
  const run = async () => {
    emails.length = 0;
    await recordingNotices(db);
    return emails.map(e => `${e.to}: ${e.subject}`).sort();
  };
  const view = async (b: Booked) => (await visitor().get(`/site-api/bookings/by-token/${b.token}`)).json.booking as Record<string, unknown>;
  const watch = (b: Booked) => visitor().post(`/site-api/recordings/by-token/${b.token}`, {});
  const attention = async (who: Browser) => (await who.get('/site-api/bookings/admin/attention')).json.recordings;
  const toSave = async (who: Browser) => ((await who.get('/site-api/bookings/admin?when=all&needs=recording')).json.items as {id: number}[]).map(b => b.id);

  it('looks at a room ten minutes after its end, and never at one that isn’t recorded', async () => {
    await make();
    const b = await book();
    const row = await sync(b);
    const {endsAt} = await db.booking.findUniqueOrThrow({where: {id: b.id}, select: {endsAt: true}});
    expect(row.recordingCheckAt).toEqual(new Date(endsAt.getTime() + 600_000));
    await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {recordMeeting: false});
    expect((await sync(await book(2, 14))).recordingCheckAt).toBeNull();
    // Cancelled: nothing to ask about.
    await admin.post(`/site-api/bookings/admin/${b.id}/cancel`, {});
    expect((await sync(b)).recordingCheckAt).toBeNull();
  });

  it('tells the host once that it can be saved, counts and lists it, and once more before it is deleted', async () => {
    await make();
    const b = await book();
    await over(b);
    expect([await attention(admin), await toSave(admin)]).toEqual([0, []]);
    const deletesAfter = new Date(Date.now() + 29 * DAY).toISOString();
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter});
    expect(await run()).toEqual(['sara@example.test: A recording to save: Lesson']);
    expect(emails[0]!.text).toContain(`/dashboard/bookings?booking=${b.id}`);
    expect([await attention(admin), await attention(sara), await attention(bob)]).toEqual([1, 1, 0]);
    expect([await toSave(admin), await toSave(sara), await toSave(bob)]).toEqual([[b.id], [b.id], []]);
    expect((await admin.get('/site-api/bookings/admin?when=past')).json.items).toMatchObject([{id: b.id, recordingState: 'ready', recordingDeletesAt: deletesAfter}]);
    // Not looked at again until shortly before that, and then never told the same thing twice.
    expect((await sync(b)).recordingCheckAt!.getTime()).toBe(Date.parse(deletesAfter) - 3 * DAY);
    await due(b);
    expect(await run()).toEqual([]);
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter: new Date(Date.now() + 2 * DAY).toISOString()});
    await due(b);
    expect(await run()).toEqual(['sara@example.test: Deleted soon: the recording of Lesson']);
    await due(b);
    expect(await run()).toEqual([]);
    meetingRecordings.set(b.room, {status: 'expired'});
    await due(b);
    expect(await run()).toEqual([]);
    expect([await attention(admin), await toSave(admin), (await sync(b)).recordingCheckAt]).toEqual([0, [], null]);
  });

  it('two runs at once send one email; a platform that is down is asked again', async () => {
    await make();
    const b = await book();
    await over(b);
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter: new Date(Date.now() + 29 * DAY).toISOString()});
    meetingMode.current = 'down';
    expect(await run()).toEqual([]);
    expect((await sync(b)).recordingCheckAt!.getTime()).toBeGreaterThan(Date.now());
    meetingMode.current = 'ok';
    await due(b);
    emails.length = 0;
    await Promise.all([recordingNotices(db), recordingNotices(db), recordingNotices(db)]);
    expect(emails).toHaveLength(1);
  });

  it('tells the client once it is saved and plays, not before; what their page says is true all along', async () => {
    await make({recordingFor: 'CLIENT'});
    const b = await book();
    expect(await view(b)).toMatchObject({canWatch: false, watch: null});
    await over(b);
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter: new Date(Date.now() + 29 * DAY).toISOString()});
    expect(await run()).toEqual(['sara@example.test: A recording to save: Lesson']);
    expect(await view(b)).toMatchObject({canWatch: false, watch: 'later'});

    expect((await sara.post(`/site-api/recordings/admin/${b.id}/save`, {})).json).toEqual({state: 'saving'});
    expect([(await sync(b)).recordingState, await attention(admin)]).toEqual(['saving', 0]);
    // Saved, and still being prepared.
    meetingRecordings.set(b.room, {status: 'saved', videoId: 'vid_abcdefgh'});
    videoStatus.set('vid_abcdefgh', 'processing');
    await due(b);
    expect(await run()).toEqual([]);
    expect(await view(b)).toMatchObject({watch: 'later'});
    videoStatus.clear();
    await due(b);
    expect(await run()).toEqual(['p1@example.test: The recording of Lesson is ready']);
    expect(emails[0]!.path).toBe(`/b/${b.token}/watch`);
    expect(await view(b)).toMatchObject({canWatch: true, watch: 'ready'});
    expect((await watch(b)).json).toMatchObject({state: 'play'});
    await due(b);
    expect(await run()).toEqual([]);

    // Their links, asked for: this one too, though it is over.
    emails.length = 0;
    await sendMyLinks(db, b.email);
    expect(emails).toHaveLength(1);
    expect(JSON.stringify(emails[0])).toContain(`/b/${b.token}/watch`);
    // Its row outlives the others (90 days): it is watched from there.
    await db.booking.update({where: {id: b.id}, data: {startsAt: new Date(Date.now() - 101 * DAY), endsAt: new Date(Date.now() - 100 * DAY)}});
    await runBookingCleanup(db);
    expect((await watch(b)).json).toMatchObject({state: 'play'});
  });

  it('staff decide on the booking itself: taken back it no longer opens, given it is told, and a move keeps it', async () => {
    await make({recordingFor: 'CLIENT'});
    const b = await book();
    const say = (who: Browser, watchIt: unknown, to = b) => who.post(`/site-api/recordings/admin/${to.id}/client`, {watch: watchIt});
    expect((await say(bob, false)).status).toBe(404);
    expect((await say(visitor(), false)).status).toBe(401);
    expect((await say(sara, 'no')).status).toBe(422);
    expect((await say(sara, false)).json).toEqual({recordingFor: 'STAFF'});
    // Moved by the client: another room, the same choice.
    expect((await visitor().post(`/site-api/bookings/by-token/${b.token}/reschedule`, {start: slot(15)})).status).toBe(200);
    const moved = {...b, room: Number((await sync(b)).externalId)};
    expect(moved.room).not.toBe(b.room);
    expect((await sync(b)).recordingFor).toBe('STAFF');

    await over(moved);
    meetingRecordings.set(moved.room, {status: 'saved', videoId: 'vid_abcdefgh'});
    expect(await run()).toEqual([]);
    expect([(await watch(b)).status, (await view(b)).watch]).toEqual([404, null]);
    expect((await say(sara, true)).json).toEqual({recordingFor: 'CLIENT'});
    expect(await run()).toEqual(['p1@example.test: The recording of Lesson is ready']);
    expect((await watch(b)).json).toMatchObject({state: 'play'});
    // Taken back after they were told: it is really gone for them, and staff still watch.
    await say(admin, false);
    expect((await watch(b)).status).toBe(404);
    expect((await sara.post(`/site-api/recordings/admin/${b.id}`, {})).json).toMatchObject({state: 'play'});
    // Not a recorded booking.
    await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {recordMeeting: false});
    expect((await say(admin, true, await book(2, 18))).status).toBe(404);
  });

  it('a group’s recording is one to save, one email to its host, and one to each client who may watch', async () => {
    await make({recordingFor: 'CLIENT', capacity: 5});
    const people = [await book(1), await book(2), await book(3)];
    expect(new Set(people.map(p => p.room)).size).toBe(1);
    await admin.post(`/site-api/recordings/admin/${people[1]!.id}/client`, {watch: false});
    for (const p of people) await over(p);
    meetingRecordings.set(people[0]!.room, {status: 'ready', deletesAfter: new Date(Date.now() + 29 * DAY).toISOString()});
    expect(await run()).toEqual(['sara@example.test: A recording to save: Lesson']);
    expect(emails[0]!.text).not.toContain('Maria');
    expect([await attention(admin), (await toSave(admin)).length]).toEqual([1, 3]);
    meetingRecordings.set(people[0]!.room, {status: 'saved', videoId: 'vid_abcdefgh'});
    await due(people[0]!);
    expect(await run()).toEqual(['p1@example.test: The recording of Lesson is ready', 'p3@example.test: The recording of Lesson is ready']);
  });

  it('a meeting that runs over is "not ready yet"; one nobody opened says nothing was recorded', async () => {
    await make({recordingFor: 'CLIENT'});
    const late = await book();
    await over(late, HOUR / 2, 'live');
    expect((await watch(late)).json).toEqual({state: 'not_ready'});
    expect((await sara.post(`/site-api/recordings/admin/${late.id}`, {})).json).toEqual({state: 'not_ready'});
    await run();
    expect([(await sync(late)).recordingState, (await view(late)).watch]).toEqual([null, 'later']);

    const missed = await book(2, 14);
    await over(missed, HOUR / 2, null);
    expect((await watch(missed)).json).toEqual({state: 'none'});
    await run();
    expect([(await sync(missed)).recordingState, (await view(missed)).watch]).toEqual(['none', null]);
  });

  it('a late move never loses a recording: refused, until it is known that there is none', async () => {
    await make({movePastDays: 7});
    const b = await book();
    await over(b, 2 * HOUR);
    const move = () => visitor().post(`/site-api/bookings/by-token/${b.token}/reschedule`, {start: slot(16)});
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter: new Date(Date.now() + 29 * DAY).toISOString()});
    expect([(await view(b)).canMove, (await move()).status]).toEqual([false, 409]);
    await run();
    expect([(await view(b)).canMove, (await move()).status, (await sync(b)).externalId]).toEqual([false, 409, String(b.room)]);
    // They never came, and nothing was recorded: another day is fine.
    await db.bookingSync.updateMany({where: {bookingId: b.id}, data: {recordingState: 'none'}});
    expect([(await view(b)).canMove, (await move()).status]).toEqual([true, 200]);
    expect(await sync(b)).toMatchObject({recordingState: null, recordingToldAt: null});
  });

  it('says beside the checkbox whether a recording could be saved, never the hours', async () => {
    const ask = async (who: Browser) => (await who.get('/site-api/booking-settings/video')).json;
    expect(await ask(sara)).toEqual({room: 'ok'});
    expect((await visitor().get('/site-api/booking-settings/video')).status).toBe(401);
  });

  it.each([
    [{available: true, full: true}, 'full'],
    [{available: false, full: null}, 'off'],
    [null, null],
  ])('video %j reads as %s', async (usage, room) => {
    const {cache} = await import('../../src/platform/cache');
    await cache.del('video:room');
    videoUsageAnswer.current = usage;
    expect((await admin.get('/site-api/booking-settings/video')).json).toEqual({room});
  });

  it('an erased client’s recording is nobody’s to save from here, and nobody is emailed', async () => {
    await make({recordingFor: 'CLIENT'});
    const b = await book();
    await over(b);
    await db.booking.update({where: {id: b.id}, data: {erasedAt: new Date()}});
    meetingRecordings.set(b.room, {status: 'ready', deletesAfter: new Date(Date.now() + 29 * DAY).toISOString()});
    expect(await run()).toEqual([]);
    expect([await attention(admin), await toSave(admin)]).toEqual([0, []]);
    expect(meetingCalls.length).toBeGreaterThan(0);
  });
});
