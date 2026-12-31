import {readFileSync} from 'node:fs';

import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {JobRejected, runsJobsLocally, sendJob} from '../../src/platform/background';
import {createDb} from '../../src/platform/db';
import {app} from '../../src/server/app';
import {background} from '../../src/server/background';
import {drainEffects, kickDeps, runEffectsJob, scheduleNextRun} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {
  Browser,
  configureEnv,
  DATABASE_URL,
  db,
  emails,
  meetingCalls,
  appEmailMode,
  meetingCap,
  meetingMode,
  meetings,
  ownerSignedIn,
  resetDatabase,
  signedIn,
  userId,
} from './support/harness';

/**
 * The booking outbox against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 1.3): effects queued
 * in the booking's own statement and drained (meeting, emails, reminder), the calendar file by token,
 * platform meetings and who may join or start them, a refused kick, and two drains at once.
 */

const PLATFORM = 'https://platform.example.test';
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
/** ONLINE with no link of the host's own: it meets on the platform. */
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'Europe/London',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});

const confirmation = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  if (!mail) throw new Error(`no confirmation email to ${to}`);
  return {token: mail.path!.split('/')[3]!, text: mail.text ?? ''};
};
const bookingOf = (email: string) =>
  db.booking.findFirstOrThrow({where: {email}, select: {id: true, version: true, effectsVersion: true, status: true}});
const queued = () => db.bookingFxQueue.findMany({select: {bookingId: true, version: true, attempts: true, nextAt: true}, orderBy: {bookingId: 'asc'}});
const syncOf = (bookingId: number) =>
  db.bookingSync.findFirst({where: {bookingId, target: 'platform_meeting'}, select: {externalId: true, appliedVersion: true, status: true, lastError: true}});

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('booking effects (integration, real Postgres)', () => {
  let admin: Browser;
  let member: Browser;
  let host: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => {
    kickDeps.send = sendJob;
    kickDeps.local = runsJobsLocally;
  });
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('host@example.test', 'host', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']);
    expect((await host.post('/site-api/appointments/manage', appointment())).status).toBe(201);
  });

  it('a booking queues its effects with it; the drain makes the meeting, sends the confirmation with calendar links, empties the queue', async () => {
    expect((await new Browser(app, '198.51.100.1').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    expect(booking).toMatchObject({version: 1, effectsVersion: 1, status: 'CONFIRMED'});
    expect(await queued()).toEqual([]);
    // One meeting for this booking version, kept by id (never a join link).
    const creates = meetingCalls.filter(c => c.method === 'POST' && c.path === '');
    expect(creates).toHaveLength(1);
    expect(creates[0]!.body).toMatchObject({externalRef: `booking-${booking.id}-v1`, durationMinutes: 60, kind: 'meeting'});
    expect(await syncOf(booking.id)).toEqual({externalId: '1001', appliedVersion: 1, status: 'active', lastError: null});
    const {token, text} = confirmation('maria@example.test');
    expect(text).toContain(`Join: ${PLATFORM}/b/${token}/join`);
    expect(text).toContain(`${PLATFORM}/site-api/bookings/by-token/${token}/invite.ics`);
    expect(text).toContain('https://calendar.google.com/calendar/render?action=TEMPLATE');
    // The Google link carries no token.
    expect(text.split('\n').find(line => line.includes('calendar.google.com'))).not.toContain(token);
    // The host's lead notice went too.
    expect(emails.some(e => e.to === 'host@example.test' && e.subject === 'New booking: Intro call')).toBe(true);
  });

  it('the calendar file by token: PUBLISH, SEQUENCE = version through a reschedule, CANCEL; a bad token 404', async () => {
    const visitor = new Browser(app, '198.51.100.2');
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);
    const {id} = await bookingOf('maria@example.test');
    const {token} = confirmation('maria@example.test');
    const ics = async () => {
      const res = await visitor.get(`/site-api/bookings/by-token/${token}/invite.ics`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^text\/calendar/);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      return String(res.json.text);
    };
    const first = await ics();
    expect(first).toContain('METHOD:PUBLISH\r\n');
    expect(first).toContain('SEQUENCE:1\r\n');
    expect(first).toContain(`UID:booking-${id}@platform.example.test\r\n`);
    expect(first).toContain('X-WR-TIMEZONE:Europe/London\r\n');
    expect(first).toContain(`DTSTART:${slot().replace(/[-:]/g, '').replace('.000', '')}\r\n`);

    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    const moved = await ics();
    expect(moved).toContain('SEQUENCE:2\r\n');
    expect(moved).toContain(`DTSTART:${slot(14).replace(/[-:]/g, '').replace('.000', '')}\r\n`);
    expect(moved).toContain(`UID:booking-${id}@platform.example.test\r\n`);
    // The meeting moved with it: the old one cancelled, one made for version 2.
    expect(meetingCalls.some(c => c.path === '/1001/cancel')).toBe(true);
    expect(meetingCalls.filter(c => c.method === 'POST' && c.path === '').map(c => c.body?.externalRef)).toEqual([`booking-${id}-v1`, `booking-${id}-v2`]);
    expect(await syncOf(id)).toMatchObject({externalId: '1002', appliedVersion: 2, status: 'active'});
    expect(emails.filter(e => e.to === 'maria@example.test' && e.subject === 'Rescheduled: Intro call')).toHaveLength(1);

    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);
    const cancelled = await ics();
    expect(cancelled).toContain('METHOD:CANCEL\r\n');
    expect(cancelled).toContain('STATUS:CANCELLED\r\n');
    expect(cancelled).toContain('SEQUENCE:3\r\n');
    expect(await syncOf(id)).toMatchObject({status: 'cancelled', appliedVersion: 3});
    expect(meetings.get(1002)?.status).toBe('cancelled');
    expect(await bookingOf('maria@example.test')).toMatchObject({version: 3, effectsVersion: 3});

    expect((await visitor.get(`/site-api/bookings/by-token/${'x'.repeat(43)}/invite.ics`)).status).toBe(404);
    expect((await visitor.get('/site-api/bookings/by-token/not-a-token/invite.ics')).status).toBe(404);
  });

  it('a refused kick loses nothing: the rows wait, collapse to the newest version, and the schedule drains them', async () => {
    const refused: string[] = [];
    kickDeps.send = (async (_url: string | URL, list: string) => {
      refused.push(list);
      throw new JobRejected('Too many jobs this minute.', 'E_JOBS_RATE_LIMITED', 429);
    }) as typeof sendJob;

    expect((await new Browser(app, '198.51.100.3').post('/site-api/bookings', guest())).status).toBe(201);
    // The member books and cancels before any run: one row, at the newest version.
    expect((await member.post('/site-api/bookings', guest({start: slot(15), email: undefined, firstName: undefined, lastName: undefined}))).status).toBe(201);
    const mine = await db.booking.findFirstOrThrow({where: {userId: await userId('member@example.test')}, select: {id: true}});
    expect((await member.post(`/site-api/bookings/mine/${mine.id}/cancel`)).status).toBe(200);
    expect(refused).toEqual(['booking-effects', 'booking-effects', 'booking-effects']);

    const maria = await bookingOf('maria@example.test');
    expect(await queued()).toEqual([
      {bookingId: maria.id, version: 1, attempts: 0, nextAt: expect.any(Date)},
      {bookingId: mine.id, version: 2, attempts: 0, nextAt: expect.any(Date)},
    ]);
    expect(emails.filter(e => e.kind === 'app')).toHaveLength(0);
    expect(meetingCalls).toHaveLength(0);

    // The every-minute schedule's run.
    kickDeps.send = sendJob;
    const run = await runEffectsJob(db, {});
    expect(run).toMatchObject({done: 2, failed: 0, more: false});
    expect(await queued()).toEqual([]);
    expect(confirmation('maria@example.test').text).toContain('Your booking is confirmed.');
    expect(await bookingOf('maria@example.test')).toMatchObject({effectsVersion: 1});
    // The cancelled one: no meeting was ever made for it, and its booker hears it is cancelled.
    expect(meetingCalls.filter(c => c.method === 'POST' && c.path === '').map(c => c.body?.externalRef)).toEqual([`booking-${maria.id}-v1`]);
    expect(emails.filter(e => e.to === 'member@example.test' && e.subject === 'Cancelled: Intro call')).toHaveLength(1);
    expect((await db.booking.findUniqueOrThrow({where: {id: mine.id}, select: {effectsVersion: true}})).effectsVersion).toBe(2);
  });

  it('two drains at once never take the same row; a row another run holds is skipped', async () => {
    const {id: appointmentId} = await db.appointment.findFirstOrThrow({select: {id: true}});
    // What 30 booking statements leave behind.
    await db.$executeRaw`
      INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "email", "first_name", "last_name", "status", "timezone", "updated_at")
      SELECT ${appointmentId}, now() + make_interval(days => i), now() + make_interval(days => i, mins => 30), 'g' || i || '@example.test', 'G', 'X', 'CONFIRMED', 'UTC', now()
      FROM generate_series(1, 30) i`;
    await db.$executeRaw`INSERT INTO "booking_fx_queue" ("booking_id", "version") SELECT "id", "version" FROM "bookings"`;
    const ids = (await queued()).map(r => r.bookingId);
    expect(ids).toHaveLength(30);

    const one = createDb(DATABASE_URL);
    const two = createDb(DATABASE_URL);
    const holder = createDb(DATABASE_URL);
    try {
      // A third connection holds the first row's lock (as a run mid-claim would): both drains pass it by.
      const held = ids[0]!;
      const taken: number[] = [];
      const work = async (bookingId: number) => {
        taken.push(bookingId);
        await new Promise(resolve => setTimeout(resolve, 25));
        return 1;
      };
      let release!: () => void;
      const releasing = new Promise<void>(resolve => (release = resolve));
      let locked!: () => void;
      const lockedNow = new Promise<void>(resolve => (locked = resolve));
      const holding = holder.$transaction(
        async tx => {
          await tx.$queryRaw`SELECT "booking_id" FROM "booking_fx_queue" WHERE "booking_id" = ${held} FOR UPDATE`;
          locked();
          await releasing;
        },
        {timeout: 20_000}
      );
      await lockedNow;
      const [a, b] = await Promise.all([
        drainEffects(one, PLATFORM, {work, batch: 4, concurrency: 3}),
        drainEffects(two, PLATFORM, {work, batch: 4, concurrency: 3}),
      ]);
      release();
      await holding;

      expect(taken).toHaveLength(29);
      expect(new Set(taken).size).toBe(29);
      expect(taken).not.toContain(held);
      expect(a.done + b.done).toBe(29);
      expect(a.done).toBeGreaterThan(0);
      expect(b.done).toBeGreaterThan(0);
      expect((await queued()).map(r => r.bookingId)).toEqual([held]);
      expect(await db.booking.count({where: {effectsVersion: 1}})).toBe(29);
    } finally {
      await Promise.all([one.$disconnect(), two.$disconnect(), holder.$disconnect()]);
    }
  });

  it('no schedule polls the outbox: a run asks for one job at the minute the next row is due', async () => {
    // background-jobs.md › Never: "a queue table you poll: send a job".
    const manifest = JSON.parse(readFileSync(new URL('../../background.json', import.meta.url), 'utf8')) as {schedules: Record<string, {every?: string}>};
    expect(manifest.schedules['booking-effects']).toBeUndefined();
    expect(Object.values(manifest.schedules).filter(x => x.every === 'minute')).toEqual([]);

    // As the live site: the jobs the drain asks for are seen here, nothing runs locally.
    const sent: {list: string; at?: Date; key?: string}[] = [];
    kickDeps.local = () => false;
    kickDeps.send = (async (_url: string | URL, list: string, _data: unknown, opts: {at?: Date; key?: string} = {}) => {
      sent.push({list, at: opts.at, key: opts.key});
      return {id: `job_${sent.length}`, deduplicated: false};
    }) as unknown as typeof sendJob;

    // Nothing waiting: nothing asked for.
    expect(await scheduleNextRun(db, PLATFORM)).toBeNull();
    expect(sent).toEqual([]);

    // The platform isn't answering: the meeting fails, the row backs off 2 minutes, and the run asks
    // for the minute it is due again (no every-minute schedule would ever pick it up).
    meetingMode.current = 'down';
    expect((await new Browser(app, '198.51.100.7').post('/site-api/bookings', guest())).status).toBe(201);
    sent.length = 0;
    await db.bookingFxQueue.updateMany({data: {nextAt: new Date(Date.now() - 1000)}});
    expect(await runEffectsJob(db, {})).toMatchObject({done: 0, failed: 1});
    const [row] = await queued();
    expect(row!.attempts).toBe(1);
    const due = Math.ceil(row!.nextAt.getTime() / 60_000);
    expect(sent).toEqual([{list: 'booking-effects', at: new Date(due * 60_000), key: `fx-${due}`}]);

    // A row long overdue (every ask was refused): the 15-minute cleanup asks for a run over a minute ahead (sooner would run at once, and use up its key).
    sent.length = 0;
    await db.bookingFxQueue.updateMany({data: {nextAt: new Date(Date.now() - 3_600_000)}});
    await background.handlers['booking-cleanup']!({}, {id: 'job', list: 'booking-cleanup', attempt: 1, maxAttempts: 2, scheduledFor: new Date().toISOString(), group: null, local: false} as never);
    const next = Math.ceil((Date.now() + 75_000) / 60_000);
    // The run for that very minute may be asked for already (above): then it isn't asked for twice.
    expect(sent).toEqual(next === due ? [] : [{list: 'booking-effects', at: new Date(next * 60_000), key: `fx-${next}`}]);
  });

  it('email not set up: the owner is told on the dashboard (never a visitor), and the notice goes once an email goes', async () => {
    appEmailMode.current = 'E_EMAIL_NOT_SET_UP';
    expect((await new Browser(app, '198.51.100.8').post('/site-api/bookings', guest())).status).toBe(201);
    // The booking stands; its confirmation couldn't go.
    expect((await bookingOf('maria@example.test')).status).toBe('CONFIRMED');
    const told = await admin.get('/site-api/booking-settings/email');
    expect(told.status).toBe(200);
    expect(told.json.problem).toMatchObject({code: 'not_set_up', message: expect.stringContaining("Plugins tab")});
    // Our own words only, and only for whoever runs the booking settings.
    expect(JSON.stringify(told.json)).not.toContain('E_EMAIL');
    expect((await member.get('/site-api/booking-settings/email')).status).toBe(403);
    expect((await new Browser(app, '198.51.100.9').get('/site-api/booking-settings/email')).status).toBe(401);

    // The owner sets email up: the next email that goes clears the notice.
    appEmailMode.current = 'ok';
    expect((await new Browser(app, '198.51.100.10').post('/site-api/bookings', guest({start: slot(15), email: 'sam@example.test', firstName: 'Sam'}))).status).toBe(201);
    expect((await admin.get('/site-api/booking-settings/email')).json.problem).toBeNull();
  });

  it('a package that holds fewer people than asked: the meeting is made at the package size, never skipped', async () => {
    meetingCap.current = 3;
    expect((await new Browser(app, '198.51.100.6').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    expect(await syncOf(booking.id)).toMatchObject({status: 'active', lastError: null});
    const creates = meetingCalls.filter(c => c.method === 'POST' && c.path === '');
    expect(creates).toHaveLength(2);
    expect(creates[0]!.body?.maxParticipants).toBe(4);
    // The second create leaves the size to the platform (its package's cap).
    expect(creates[1]!.body).not.toHaveProperty('maxParticipants');
  });

  it('meetings not set up: the booking stands, the meeting is skipped once, the confirmation says so, no retry loop', async () => {
    meetingMode.current = 'needs_package';
    expect((await new Browser(app, '198.51.100.4').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    expect(booking.effectsVersion).toBe(1);
    expect(await queued()).toEqual([]);
    expect(await syncOf(booking.id)).toEqual({externalId: null, appliedVersion: 1, status: 'skipped', lastError: 'E_MEETING_NEEDS_PACKAGE'});
    expect(meetingCalls).toHaveLength(1);
    const {token, text} = confirmation('maria@example.test');
    expect(text).toContain('The host will send the joining link');
    expect(text).not.toContain('/join');
    const file = await new Browser(app).get(`/site-api/bookings/by-token/${token}/invite.ics`);
    expect(String(file.json.text)).not.toContain('/join');
  });

  it('meetings not answering: the confirmation still goes (with the join page), the row is tried again for the meeting', async () => {
    meetingMode.current = 'down';
    expect((await new Browser(app, '198.51.100.5').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    const {token, text} = confirmation('maria@example.test');
    expect(text).toContain(`${PLATFORM}/b/${token}/join`);
    expect(await syncOf(booking.id)).toMatchObject({status: 'failed', lastError: 'E_PLATFORM_UNREACHABLE'});
    const [row] = await queued();
    expect(row).toMatchObject({bookingId: booking.id, attempts: 1});
    expect(row!.nextAt.getTime()).toBeGreaterThan(Date.now() + 60_000); // its 2-minute back-off
    expect(booking.effectsVersion).toBe(0);

    // The back-off passes; the platform answers again.
    meetingMode.current = 'ok';
    await db.bookingFxQueue.updateMany({data: {nextAt: new Date(Date.now() - 1000)}});
    expect(await runEffectsJob(db, {})).toMatchObject({done: 1, failed: 0});
    expect(await syncOf(booking.id)).toMatchObject({status: 'active', externalId: '1001', lastError: null});
    expect(await queued()).toEqual([]);
    // Still one confirmation.
    expect(emails.filter(e => e.to === 'maria@example.test' && e.subject === 'Confirmed: Intro call')).toHaveLength(1);
  });

  it('joining: a token opens only its own booking’s meeting, only while live and confirmed; another token or a bad one is refused', async () => {
    expect((await new Browser(app, '198.51.100.6').post('/site-api/bookings', guest())).status).toBe(201);
    expect((await new Browser(app, '198.51.100.7').post('/site-api/bookings', guest({start: slot(13), email: 'lee@example.test', firstName: 'Lee'}))).status).toBe(201);
    const maria = {...(await bookingOf('maria@example.test')), ...confirmation('maria@example.test')};
    const lee = {...(await bookingOf('lee@example.test')), ...confirmation('lee@example.test')};
    const mariaMeeting = (await syncOf(maria.id))!.externalId!;
    const leeMeeting = (await syncOf(lee.id))!.externalId!;
    expect(mariaMeeting).not.toBe(leeMeeting);
    const visitor = new Browser(app, '198.51.100.8');
    const join = (token: string) => visitor.get(`/site-api/bookings/by-token/${token}/join`);

    const early = await join(lee.token);
    expect(early.status).toBe(409);
    expect(early.json).toMatchObject({error: 'not_live', startsAt: slot(13), timezone: 'Europe/London'});

    for (const meeting of meetings.values()) meeting.status = 'live';
    const leeIn = await join(lee.token);
    expect(leeIn.status).toBe(200);
    expect(leeIn.json.url).toBe(`${PLATFORM}/room/${leeMeeting}?as=booking-${lee.id}`);
    expect(leeIn.headers.get('cache-control')).toBe('private, no-store');
    const mariaIn = await join(maria.token);
    expect(mariaIn.json.url).toBe(`${PLATFORM}/room/${mariaMeeting}?as=booking-${maria.id}`);
    // Every link asked for went to the meeting of the token's own booking.
    const links = meetingCalls.filter(c => c.path.endsWith('/links'));
    expect(links.map(c => [c.path, (c.body?.user as {id: string}).id])).toEqual([
      [`/${leeMeeting}/links`, `booking-${lee.id}`],
      [`/${leeMeeting}/links`, `booking-${lee.id}`],
      [`/${mariaMeeting}/links`, `booking-${maria.id}`],
    ]);
    expect(links.every(c => c.body?.role === 'attendee')).toBe(true);

    // Cancelled: its token opens nothing (not even the meeting, which is live).
    meetings.get(Number(mariaMeeting))!.status = 'scheduled';
    expect((await new Browser(app, '198.51.100.9').post(`/site-api/bookings/by-token/${maria.token}/cancel`)).status).toBe(200);
    const refused = await join(maria.token);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('not_active');
    expect((await join('x'.repeat(43))).status).toBe(404);
    expect((await join('not-a-token')).status).toBe(404);
    expect(meetingCalls.filter(c => c.path.endsWith('/links'))).toHaveLength(3);
  });

  it('joining after the end: “This session has ended”, never “not started” or “try again”, whatever the platform answers', async () => {
    expect((await new Browser(app, '198.51.100.31').post('/site-api/bookings', guest())).status).toBe(201);
    const {id} = await bookingOf('maria@example.test');
    const {token} = confirmation('maria@example.test');
    const visitor = new Browser(app, '198.51.100.32');
    const join = () => visitor.get(`/site-api/bookings/by-token/${token}/join`);
    const now = Date.now();
    await db.booking.update({where: {id}, data: {startsAt: new Date(now - 60 * 60_000), endsAt: new Date(now - 30 * 60_000)}});
    // The platform answers an ended meeting as "not live"; one it still holds as live can't be opened any more.
    const ended = await join();
    expect(ended.status).toBe(410);
    expect(ended.json.error).toBe('meeting_over');
    meetingMode.current = 'down';
    const down = await join();
    expect(down.status).toBe(410);
    expect(down.json.error).toBe('meeting_over');
    // Not over yet: a platform that doesn't answer is said as it is.
    await db.booking.update({where: {id}, data: {endsAt: new Date(now + 30 * 60_000)}});
    expect((await join()).status).toBe(503);
  });

  it('starting a meeting: its host only (another staff member 403, a member 403), the host’s own link', async () => {
    expect((await new Browser(app, '198.51.100.10').post('/site-api/bookings', guest())).status).toBe(201);
    const {id} = await bookingOf('maria@example.test');
    const meeting = (await syncOf(id))!.externalId!;
    expect((await member.post(`/site-api/bookings/admin/${id}/meeting/start`)).status).toBe(403);
    const notHost = await admin.post(`/site-api/bookings/admin/${id}/meeting/start`);
    expect(notHost.status).toBe(403);
    expect(notHost.json.error).toBe('not_host');
    const started = await host.post(`/site-api/bookings/admin/${id}/meeting/start`);
    expect(started.status).toBe(200);
    expect(started.json.url).toBe(`${PLATFORM}/room/${meeting}?host=user-${await userId('host@example.test')}`);
    expect(meetings.get(Number(meeting))?.status).toBe('live');
    // The staff list shows it has one (for the Start meeting action).
    const list = await host.get('/site-api/bookings/admin?when=upcoming');
    expect((list.json.items as {id: number; platformMeeting: boolean}[]).find(b => b.id === id)?.platformMeeting).toBe(true);
    // A booking of an appointment the host doesn't host: 404, as every other by-id staff route.
    expect((await admin.post('/site-api/appointments/manage', appointment({title: 'Admin call'}))).status).toBe(201);
    expect((await new Browser(app, '198.51.100.11').post('/site-api/bookings', guest({appointment: 'admin-call', email: 'kim@example.test'}))).status).toBe(201);
    const other = await bookingOf('kim@example.test');
    expect((await host.post(`/site-api/bookings/admin/${other.id}/meeting/start`)).status).toBe(404);
  });
});
