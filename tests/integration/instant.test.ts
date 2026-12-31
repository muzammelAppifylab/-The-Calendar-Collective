import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {connectCleanup} from '../../src/server/connect';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {offerTimes, waitlistCleanup, waitPath} from '../../src/server/waitlist';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, meetingMode, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Talk now" (K5): the first host to answer gets it, once. The waiting list (K15): one time, one person, one email, in order. */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const twoTimes = Array.from({length: 7}, (_, weekday) => ({weekday, start: '10:00', end: '12:00'}));

describe.skipIf(!DATABASE_URL)('talk now and the waiting list (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  const hosting = async (email: string, address: string) => {
    const browser = await signedIn(app, email, undefined, address);
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'Host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
    return browser;
  };
  const service = async (over: Json = {}, by = host) => {
    const made = await by.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as Json).id as number;
  };
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await hosting('host@example.test', '203.0.113.4');
    emails.length = 0;
  });

  describe('talk now', () => {
    const available = async () => (await guest().get('/site-api/connect/available?appointment=intro-call')).json.available;
    const on = (by = host, value = true) => by.post('/site-api/connect/mine', {on: value});
    const ask = (over: Json = {}) => guest().post('/site-api/connect/requests', {appointment: 'intro-call', name: 'Maria Lopez', email: 'maria@example.test', timezone: 'Europe/London', ...over});
    const pageOf = async (path: string) => (await guest().get(`/site-api/connect/by-link/${path.replace(/^\/connect\/|\/$/g, '')}`)).json as Json;
    const mine = async (by = host) => (await by.get('/site-api/connect/mine')).json as Json;

    it('is offered only while a host is there; the first answer makes one booking that starts now', async () => {
      await service({connectNow: true});
      expect(await available()).toBe(false);
      expect((await ask()).json.error).toBe('nobody_free');
      expect(await mine()).toMatchObject({services: 1, until: null, requests: []});
      expect((await on()).json.until).toBeTruthy();
      expect(await available()).toBe(true);
      const path = (await ask()).json.path as string;
      expect(await pageOf(path)).toMatchObject({title: 'Intro call', state: 'waiting', joinPath: null});
      const [request] = (await mine()).requests;
      expect(request).toMatchObject({name: 'Maria Lopez', title: 'Intro call'});
      expect(JSON.stringify(request)).not.toContain('@');
      const both = await Promise.all([host.post(`/site-api/connect/requests/${request.id}/accept`), host.post(`/site-api/connect/requests/${request.id}/accept`)]);
      expect(both.map(r => r.status).sort(), JSON.stringify(both.map(r => r.json))).toEqual([201, 409]);
      const b = await db.booking.findFirstOrThrow();
      expect(await db.booking.count()).toBe(1);
      expect(b).toMatchObject({status: 'CONFIRMED', email: 'maria@example.test', firstName: 'Maria', lastName: 'Lopez'});
      expect(Math.abs(b.startsAt.getTime() - Date.now())).toBeLessThan(120_000);
      expect(await pageOf(path)).toMatchObject({state: 'taken', joinPath: expect.stringMatching(/^\/b\/.+\/join$/)});
      // In a meeting now: nobody is there for the next one.
      expect(await mine()).toMatchObject({until: null});
      expect(await available()).toBe(false);
      expect((await host.post(`/site-api/bookings/admin/${b.id}/meeting/start`)).status).toBe(200);
    });

    it('without a meetings package nobody can be available, and nobody is booked or emailed', async () => {
      await service({connectNow: true});
      await on();
      await ask();
      const id = (await mine()).requests[0].id;
      meetingMode.current = 'needs_package';
      try {
        const refused = await host.post(`/site-api/connect/requests/${id}/accept`);
        expect([refused.status, refused.json.error]).toEqual([409, 'needs_package']);
        expect([await db.booking.count(), emails.length]).toEqual([0, 0]);
        // Still asking: the next host with a room can answer.
        expect((await mine()).requests).toHaveLength(1);
        await on(host, false);
        expect((await on()).json.error).toBe('needs_package');
        expect(await db.hostPresence.count()).toBe(0);
      } finally {
        meetingMode.current = 'ok';
      }
    });

    it('ends when the dashboard is closed, the client leaves or nobody answers in time', async () => {
      await service({connectNow: true});
      await on();
      const path = (await ask()).json.path as string;
      const id = (await mine()).requests[0].id;
      // Anybody can type an address: a second request never ends the one that waits.
      expect(await ask({name: 'Not Maria'})).toMatchObject({status: 409, json: {error: 'try_again'}});
      expect((await mine()).requests).toEqual([expect.objectContaining({id, name: 'Maria Lopez'})]);
      expect(await pageOf(path)).toMatchObject({state: 'waiting'});
      // Its page gone, the newer one waits; the older page never leads into the newer one's meeting.
      await db.$executeRaw`UPDATE "connect_requests" SET "seen_at" = now() - interval '1 minute'`;
      const newer = (await ask({name: 'Maria L'})).json.path as string;
      expect((await mine()).requests).toHaveLength(1);
      expect(newer).not.toBe(path);
      expect(await pageOf(path)).toMatchObject({state: 'nobody', joinPath: null});
      expect(await pageOf(newer)).toMatchObject({state: 'waiting'});
      expect((await guest().post(`/site-api/connect/by-link/${newer.replace(/^\/connect\/|\/$/g, '')}/leave`)).status).toBe(200);
      expect((await mine()).requests).toEqual([]);
      expect((await host.post(`/site-api/connect/requests/${id}/accept`)).json.error).toBe('gone');
      const again = (await ask()).json.path as string;
      await db.$executeRaw`UPDATE "connect_requests" SET "created_at" = now() - interval '4 minutes'`;
      expect(await pageOf(again)).toMatchObject({state: 'nobody'});
      expect((await mine()).requests).toEqual([]);
      await db.$executeRaw`UPDATE "host_presence" SET "seen_at" = now() - interval '5 minutes'`;
      expect(await available()).toBe(false);
      await on(host, false);
      expect(await db.hostPresence.count()).toBe(0);
      await db.$executeRaw`UPDATE "connect_requests" SET "created_at" = now() - interval '2 days'`;
      await connectCleanup(db);
      expect(await db.connectRequest.count()).toBe(0);
    });

    it('never for a service that is off, paid with an account, or somebody else’s; blocked people and busy hosts are refused', async () => {
      const id = await service();
      await on();
      expect(await available()).toBe(false);
      expect((await ask()).status).toBe(404);
      expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {connectNow: true})).status).toBe(200);
      expect(await available()).toBe(true);
      const other = await hosting('other@example.test', '203.0.113.7');
      expect(await mine(other)).toMatchObject({services: 0});
      await ask();
      const request = (await mine()).requests[0].id;
      await on(other);
      expect((await other.post(`/site-api/connect/requests/${request}/accept`)).json.error).toBe('gone');
      const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.8');
      expect((await client.get('/site-api/connect/mine')).status).toBe(403);
      expect((await ask({email: 'no'})).json.fields).toHaveProperty('email');
      // Something else in the next hour: not booked twice.
      const next = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000);
      expect((await guest().post('/site-api/bookings', {appointment: 'intro-call', start: next.toISOString(), timezone: 'UTC', firstName: 'Ben', lastName: 'Ode', email: 'ben@example.test', answers: {}})).status).toBe(201);
      const refused = await host.post(`/site-api/connect/requests/${request}/accept`);
      expect([refused.status, refused.json.error]).toEqual([409, 'slot_unavailable']);
      expect(await db.booking.count()).toBe(1);
      expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {requireAccount: true})).status).toBe(200);
      expect(await available()).toBe(false);
    });
  });

  describe('the waiting list', () => {
    const book = (hour: number, email: string, over: Json = {}) =>
      guest().post('/site-api/bookings', {appointment: 'intro-call', start: at(hour), timezone: 'UTC', firstName: 'A', lastName: 'B', email, answers: {}, ...over});
    const join = (name: string, over: Json = {}) =>
      guest().post('/site-api/waiting-list', {appointment: 'intro-call', name, email: `${name.toLowerCase()}@example.test`, timezone: 'UTC', from: day(), until: day(), ...over});
    /** A guest's page comes by email only. */
    const joined = async (name: string, over: Json = {}) => {
      const res = await join(name, over);
      expect([res.status, res.json]).toEqual([201, {path: null}]);
      const {id} = await db.waitlistEntry.findFirstOrThrow({where: {email: `${name.toLowerCase()}@example.test`}, select: {id: true}});
      return (await waitPath(id))!;
    };
    const refOf = (path: string) => path.replace(/^\/waiting\/|\/$/g, '');
    const pageOf = async (path: string) => (await guest().get(`/site-api/waiting-list/by-link/${refOf(path)}`)).json as Json;
    const heldOf = (page: Json) => /#held=([^.]+)\./.exec(page.offer.path)![1]!;
    const told = () => emails.filter(e => e.subject?.startsWith('A time opened')).map(e => e.to);
    const cancel = async (email: string) => {
      const b = await db.booking.findFirstOrThrow({where: {email, status: 'CONFIRMED'}, select: {id: true}});
      expect((await host.post(`/site-api/bookings/admin/${b.id}/cancel`, {})).status).toBe(200);
      await runEffectsJob(db, {});
    };
    const full = async (over: Json = {}) => {
      const id = await service({weeklyHours: twoTimes, waitMin: 30, ...over});
      for (const [h, e] of [[10, 'one@example.test'], [11, 'two@example.test']] as const) expect((await book(h, e)).status).toBe(201);
      await runEffectsJob(db, {});
      emails.length = 0;
      return id;
    };

    it('is for full days only, and only where the host has one', async () => {
      const id = await service({weeklyHours: twoTimes});
      expect((await join('Maria')).status).toBe(404);
      expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {waitMin: 30})).status).toBe(200);
      expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {waitMin: 7})).json.fields).toHaveProperty('waitMin');
      expect((await join('Maria')).json).toMatchObject({error: 'times_free', start: at(10)});
      expect((await join('Maria', {from: day(4), until: day(3)})).json.fields).toHaveProperty('until');
      expect((await join('Maria', {until: day(90)})).json.fields).toHaveProperty('until');
      expect((await join('', {email: 'x'})).json.fields).toEqual({name: expect.any(String), email: expect.any(String)});
      expect(await db.waitlistEntry.count()).toBe(0);
    });

    it('a cancelled time is kept for the first one, who gets one email and books it; nobody else can', async () => {
      await full();
      const maria = await joined('Maria');
      const ben = await joined('Ben');
      expect(await pageOf(maria)).toMatchObject({title: 'Intro call', offer: null});
      // Their page is only in their own email; the same days again send nothing more.
      await joined('Maria');
      await vi.waitFor(() => expect(emails.filter(e => e.subject === 'You are on the waiting list: Intro call').map(e => e.to).sort()).toEqual(['ben@example.test', 'maria@example.test']));
      expect(emails.find(e => e.to === 'maria@example.test')!.text).toContain(maria);
      await cancel('one@example.test');
      expect(told()).toEqual(['maria@example.test']);
      const page = await pageOf(maria);
      expect(page.offer).toMatchObject({start: at(10)});
      expect((await pageOf(ben)).offer).toBeNull();
      expect((await book(10, 'thief@example.test')).status).toBe(409);
      expect((await book(10, 'maria@example.test', {hold: heldOf(page)})).status).toBe(201);
      await runEffectsJob(db, {});
      expect((await guest().get(`/site-api/waiting-list/by-link/${refOf(maria)}`)).status).toBe(404);
      expect(await db.waitlistEntry.findMany({select: {email: true}})).toEqual([{email: 'ben@example.test'}]);
      expect(told()).toEqual(['maria@example.test']);
    });

    it('not taken in time, or left: the next person; after three times nobody is asked again; run twice, one offer', async () => {
      const id = await full();
      const maria = await joined('Maria');
      const ben = await joined('Ben');
      await cancel('two@example.test');
      expect((await pageOf(maria)).offer).toMatchObject({start: at(11)});
      const late = async () => {
        await db.$executeRaw`UPDATE "waitlist_entries" SET "offer_until" = now() - interval '1 second' WHERE "offer_until" IS NOT NULL`;
        await db.$executeRaw`UPDATE "slot_holds" SET "expires_at" = now() - interval '1 second'`;
        emails.length = 0;
      };
      await late();
      await Promise.all([offerTimes(db, id), offerTimes(db, id)]);
      expect(told()).toEqual(['ben@example.test']);
      expect((await pageOf(maria)).offer).toBeNull();
      expect((await guest().post(`/site-api/waiting-list/by-link/${refOf(ben)}/leave`)).status).toBe(200);
      emails.length = 0;
      await offerTimes(db, id);
      expect((await pageOf(maria)).offer).toMatchObject({start: at(11)});
      await late();
      await waitlistCleanup(db);
      await late();
      await waitlistCleanup(db);
      expect(await db.waitlistEntry.count()).toBe(0);
      // Nobody waits: the time is anybody's.
      expect((await book(11, 'free@example.test')).status).toBe(201);
    });

    it('an email that fails is sent by the next run; past days are deleted; staff see and remove their own', async () => {
      const id = await full();
      await join('Maria');
      appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
      await cancel('one@example.test').catch(() => {});
      appEmailMode.current = 'ok';
      expect(told()).toEqual([]);
      await waitlistCleanup(db);
      expect(told()).toEqual(['maria@example.test']);
      const list = (await host.get(`/site-api/waiting-list?appointmentId=${id}`)).json.items as Json[];
      expect(list).toMatchObject([{name: 'Maria', from: day(), until: day(), offerStart: at(10)}]);
      const other = await hosting('other@example.test', '203.0.113.7');
      expect((await other.get(`/site-api/waiting-list?appointmentId=${id}`)).status).toBe(404);
      expect((await other.request('DELETE', `/site-api/waiting-list/${list[0]!.id}`)).status).toBe(404);
      expect(((await owner.get(`/site-api/waiting-list?appointmentId=${id}`)).json.items as Json[])[0]!.email).toBe('maria@example.test');
      expect((await host.request('DELETE', `/site-api/waiting-list/${list[0]!.id}`)).status).toBe(200);
      expect(await db.slotHold.count()).toBe(0);
      await join('Ben');
      await db.$executeRaw`UPDATE "waitlist_entries" SET "from_date" = now()::date - 9, "until_date" = now()::date - 5`;
      await waitlistCleanup(db);
      expect(await db.waitlistEntry.count()).toBe(0);
    });
  });
});
