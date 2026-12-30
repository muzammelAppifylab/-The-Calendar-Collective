import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {offerTimes, waitPath} from '../../src/server/waitlist';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** What staff see of a waiting list: who waits, a time kept for somebody else, and a list that is switched off. */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const twoTimes = Array.from({length: 7}, (_, weekday) => ({weekday, start: '10:00', end: '12:00'}));
const key = () => ({'idempotency-key': `wait-${crypto.randomUUID()}`});

describe.skipIf(!DATABASE_URL)('the waiting list for staff (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let id: number;
  const staff = async (email: string, address: string, codenames: string[]) => {
    const browser = await signedIn(app, email, undefined, address);
    const slug = email.split('@')[0]!;
    const role = await db.role.create({data: {slug, name: slug}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
    return browser;
  };
  const service = async (over: Json = {}) => {
    const made = await host.post('/site-api/appointments/manage', {title: 'Yoga', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: twoTimes, questions: [], waitMin: 30, ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as Json).id as number;
  };
  const waits = async (name: string, over: Json = {}) =>
    (await db.waitlistEntry.create({data: {appointmentId: id, name, email: `${name.toLowerCase()}@example.test`, timezone: 'UTC', fromDate: new Date(day()), untilDate: new Date(day()), ...over}, select: {id: true}})).id;
  const book = (body: Json, by = host) => by.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: at(10), firstName: 'Ana', ...body}, key());
  const slots = async (query = '', by = host) => (await by.get(`/site-api/bookings/admin/services/${id}/slots?from=${day()}&to=${day()}&tz=UTC${query}`)).json as Json;
  const page = async (entry: number) => (await new Browser(app, '198.51.100.9').get(`/site-api/waiting-list/by-link/${(await waitPath(entry))!.split('/')[2]}`)).json as Json;
  const attention = async (by: Browser) => ((await by.get('/site-api/bookings/admin/attention')).json as Json).waiting;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    expect((await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, clientLanguage: 'en'})).status).toBe(200);
    host = await staff('host@example.test', '203.0.113.4', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']);
    id = await service();
    emails.length = 0;
  });

  it('who waits is counted for whoever sees those bookings; the front desk needs no right over appointments', async () => {
    await waits('Ben');
    await waits('Old', {fromDate: new Date(day(-3)), untilDate: new Date(day(-2))});
    const desk = await staff('desk@example.test', '203.0.113.7', ['site:booking:read', 'site:booking:manage']);
    const other = await staff('other@example.test', '203.0.113.8', ['site:booking:read_own', 'site:booking:manage_own']);
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
    expect([await attention(host), await attention(desk), await attention(other)]).toEqual([1, 1, 0]);
    expect((await desk.get('/site-api/waiting-list/services')).json).toEqual({items: [{id, title: 'Yoga', people: 1}]});
    expect((await host.get('/site-api/waiting-list/services')).json.items).toHaveLength(1);
    expect((await other.get('/site-api/waiting-list/services')).json).toEqual({items: []});
    expect((await member.get('/site-api/waiting-list/services')).status).toBe(403);
    expect((await other.get(`/site-api/waiting-list?appointmentId=${id}`)).status).toBe(404);
    expect((await desk.get(`/site-api/waiting-list?appointmentId=${id}`)).json).toMatchObject({state: 'on', timezone: 'UTC'});
  });

  it('a time kept for somebody else is marked, and taken only once asked; their page is truthful and the next offer reaches them', async () => {
    const [ben, cleo] = [await waits('Ben'), await waits('Cleo', {fromDate: new Date(day(9)), untilDate: new Date(day(9))})];
    await offerTimes(db, id);
    expect(emails.filter(e => e.to === 'ben@example.test')).toHaveLength(1);
    expect((await page(ben)).offer.start).toBe(at(10));
    expect((await slots()).kept).toMatchObject([{start: at(10), name: 'Ben'}]);
    // His own time isn't in his way.
    expect((await slots(`&waiting=${ben}`)).kept).toBeUndefined();
    expect((await slots(`&waiting=${cleo}`)).kept).toHaveLength(1);

    for (const body of [{}, {waiting: cleo}]) {
      const refused = await book(body);
      expect(refused.status).toBe(409);
      expect(refused.json).toMatchObject({error: 'time_kept', fields: {kept: 'Ben'}});
    }
    expect(await db.booking.count()).toBe(0);
    // The other time is nobody's.
    const free = await book({start: at(11), email: 'x@example.test'});
    expect(free.status).toBe(201);

    expect((await book({waiting: cleo, takeKept: true})).status).toBe(201);
    expect(await db.waitlistEntry.findMany()).toMatchObject([{id: ben, offers: 0, offerStart: null, offerUntil: null}]);
    expect(await db.slotHold.count()).toBe(0);
    expect(await page(ben)).toMatchObject({offer: null});
    expect((await page(ben)).closed).toBeUndefined();

    await host.post(`/site-api/bookings/admin/${free.json.id}/cancel`, {});
    await runEffectsJob(db, {});
    expect((await page(ben)).offer.start).toBe(at(11));
    // Offered, told it was taken, offered the next one.
    expect(emails.filter(e => e.to === 'ben@example.test').map(e => e.subject)).toEqual(['A time opened: Yoga', 'That time is taken: Yoga', 'A time opened: Yoga']);
  });

  it('somebody who reaches the calendar but not the waiting service sees that it is kept, not for whom', async () => {
    await waits('Ben');
    await offerTimes(db, id);
    const first = id;
    id = ((await owner.post('/site-api/appointments/manage', {title: 'Talk', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: twoTimes, questions: [], hostId: await userId('host@example.test')})).json as Json).appointment.id;
    expect((await slots()).kept).toMatchObject([{start: at(10), name: 'Ben'}]);
    await db.appointment.update({where: {id: first}, data: {hostId: await userId('owner@example.test').catch(() => null)}});
    expect((await slots()).kept).toMatchObject([{start: at(10), name: null}]);
    expect(JSON.stringify((await book({})).json)).not.toContain('Ben');
  });

  it('a move asks too', async () => {
    const made = (await book({start: at(10, 4), email: 'x@example.test'})).json.id as number;
    const ben = await waits('Ben');
    await offerTimes(db, id);
    expect((await host.get(`/site-api/bookings/admin/${made}/slots?from=${day()}&to=${day()}&tz=UTC`)).json.kept).toHaveLength(1);
    expect((await host.post(`/site-api/bookings/admin/${made}/move`, {start: at(10)})).json.error).toBe('time_kept');
    expect((await host.post(`/site-api/bookings/admin/${made}/move`, {start: at(10), takeKept: true})).status).toBe(200);
    // Their offer ended; the other time that day may be offered to them already.
    const after = await db.waitlistEntry.findUniqueOrThrow({where: {id: ben}});
    expect(after.offers).toBeLessThanOrEqual(1);
    expect(after.offerStart?.toISOString()).not.toBe(at(10));
  });

  it('approving one of several offered times, or moving services booked back to back, asks too', async () => {
    const other = await service({title: 'Wash', waitMin: 0});
    const ids = [] as number[];
    for (const [appointmentId, hour] of [[id, 10], [other, 11]] as const) ids.push((await book({appointmentId, start: at(hour, 4), email: 'x@example.test'})).json.id as number);
    const request = (await book({start: at(11, 5), email: 'z@example.test'})).json.id as number;
    const times = [at(10), at(10, 6)];
    await db.booking.update({where: {id: request}, data: {status: 'PENDING_APPROVAL', holdExpiresAt: new Date(at(9)), hosts: {updateMany: {where: {}, data: {active: false}}}, offers: {create: times.map((startsAt, position) => ({position, startsAt}))}}});
    const set = await db.bookingSeries.create({data: {kind: 'CHAIN', size: 2}});
    for (const [seriesPosition, made] of ids.entries()) await db.booking.update({where: {id: made}, data: {seriesId: set.id, seriesPosition}});
    await waits('Ben');
    await offerTimes(db, id);

    const approve = (more: Json = {}) => host.post(`/site-api/bookings/admin/${request}/approve`, {start: at(10), ...more});
    expect((await approve()).json).toMatchObject({error: 'time_kept', fields: {kept: 'Ben'}});
    const seen = (await host.get(`/site-api/bookings/admin/${ids[0]}/slots?from=${day()}&to=${day()}&tz=UTC`)).json as Json;
    expect(seen).toMatchObject({together: 2, kept: [{start: at(10), name: 'Ben'}]});
    expect((await host.post(`/site-api/bookings/admin/${ids[1]}/move`, {start: at(11)})).json.error).toBe('time_kept');
    expect((await host.post(`/site-api/bookings/admin/${ids[1]}/move`, {start: at(11), takeKept: true})).status).toBe(200);
    expect((await db.booking.findUniqueOrThrow({where: {id: ids[0]!}})).startsAt.toISOString()).toBe(at(10));
    expect(await db.slotHold.count()).toBe(0);
    expect((await approve({takeKept: true})).json.error).toBe('slot_unavailable');
  });

  it('a group: a seat to spare is nobody’s, the last one is kept', async () => {
    id = await service({title: 'Class', capacity: 2});
    const ben = await waits('Ben');
    await offerTimes(db, id);
    expect((await slots()).kept).toBeUndefined();
    expect((await book({email: 'x@example.test'})).status).toBe(201);
    expect((await slots()).kept).toMatchObject([{start: at(10), name: 'Ben'}]);
    expect((await book({email: 'y@example.test'})).json.error).toBe('time_kept');
    expect((await book({email: 'y@example.test', takeKept: true})).status).toBe(201);
    // Their offer ended; the other time that day may be offered to them already.
    const after = await db.waitlistEntry.findUniqueOrThrow({where: {id: ben}});
    expect(after.offers).toBeLessThanOrEqual(1);
    expect(after.offerStart?.toISOString()).not.toBe(at(10));
  });

  it('round robin: another free host is booked, and the kept time stays kept', async () => {
    await signedIn(app, 'two@example.test', undefined, '203.0.113.12');
    const users = [await userId('host@example.test'), await userId('two@example.test')];
    for (const email of ['two@example.test']) await db.userRole.create({data: {userId: await userId(email), roleId: (await db.role.findFirstOrThrow({where: {slug: 'host'}})).id}});
    const made = await owner.post('/site-api/appointments/manage', {title: 'Turns', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: twoTimes, questions: [], waitMin: 30, assignment: 'ROUND_ROBIN', hostId: users[0], hosts: users.map(userId => ({userId}))});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    id = (made.json as Json).appointment.id;
    const ben = await waits('Ben');
    await offerTimes(db, id);
    const held = (await db.slotHold.findFirstOrThrow()).hostId;
    expect((await slots('', owner)).kept).toBeUndefined();
    const one = await book({email: 'x@example.test'}, owner);
    expect(one.status, JSON.stringify(one.json)).toBe(201);
    expect((await db.booking.findUniqueOrThrow({where: {id: (one.json as Json).id}})).hostId).not.toBe(held);
    expect((await db.waitlistEntry.findUniqueOrThrow({where: {id: ben}})).offerUntil).not.toBeNull();
    expect((await book({email: 'y@example.test'}, owner)).json.error).toBe('time_kept');
  });

  it('switched off with somebody on it: staff still see them and give them a time, and their page says it is closed', async () => {
    const ben = await waits('Ben');
    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {waitMin: 0})).status).toBe(200);
    expect((await host.get(`/site-api/waiting-list?appointmentId=${id}`)).json).toMatchObject({state: 'off', items: [{name: 'Ben', timezone: 'UTC'}]});
    expect((await host.get('/site-api/waiting-list/services')).json.items).toHaveLength(1);
    expect(await page(ben)).toMatchObject({closed: true, offer: null, book: expect.stringMatching(/^\/book\//)});
    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {waitMin: 30})).status).toBe(200);
    expect((await page(ben)).closed).toBeUndefined();
    await db.appointment.update({where: {id}, data: {waitMin: 0}});
    expect((await book({waiting: ben})).status).toBe(201);
  });

  it('the confirmation of a time staff gave says so, no other does', async () => {
    const ben = await waits('Ben');
    expect((await book({waiting: ben})).status).toBe(201);
    expect((await book({start: at(11), email: 'x@example.test'})).status).toBe(201);
    await runEffectsJob(db, {});
    const text = (to: string) => emails.filter(e => e.to === to).map(e => JSON.stringify(e)).join();
    expect(text('ben@example.test')).toContain('from the waiting list');
    expect(text('x@example.test')).toContain('confirmed');
    expect(text('x@example.test')).not.toContain('waiting list');
  });
});
