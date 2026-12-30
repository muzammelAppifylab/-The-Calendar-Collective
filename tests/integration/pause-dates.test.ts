import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {isPaused, pauseColumns} from '../../src/server/paused';
import {addDays, zonedToUtc} from '../../src/server/slots';
import {offerTimes, waitlistCleanup} from '../../src/server/waitlist';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {resetMoney} from './support/money';

/** A pause with a day to resume ends by itself, everywhere at once; and what else a paused service touches. */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

describe('paused now (pure)', () => {
  it('is over when its day comes; pausing again starts without the old day', () => {
    const past = new Date(Date.now() - 1000);
    const later = new Date(Date.now() + 86_400_000);
    expect([isPaused({paused: false, pausedUntil: later}), isPaused({paused: true}), isPaused({paused: true, pausedUntil: later.toISOString()}), isPaused({paused: true, pausedUntil: past})]).toEqual([false, true, true, false]);
    expect(pauseColumns({paused: true, pausedUntil: past}, {})).toEqual({});
    expect(pauseColumns({paused: true, pausedUntil: past}, {paused: true})).toEqual({paused: true, pausedUntil: null});
    expect(pauseColumns({paused: true, pausedUntil: later}, {paused: true})).toEqual({paused: true});
    expect(pauseColumns({paused: true, pausedUntil: later}, {until: null})).toEqual({paused: true, pausedUntil: null});
    expect(pauseColumns({paused: true, pausedUntil: later}, {paused: false, until: later})).toEqual({paused: false, pausedUntil: null});
    expect(pauseColumns(null, {until: later})).toEqual({paused: false, pausedUntil: null});
  });
});

describe.skipIf(!DATABASE_URL)('a pause that ends by itself (integration, real Postgres)', () => {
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
  const edit = (id: number, body: Json, by = host) => by.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const pause = async (id: number, over: Json = {}, by = host) => {
    const saved = await edit(id, {paused: true, ...over}, by);
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    return saved.json.appointment as Json;
  };
  /** The day it resumes has come: only the clock moved, so nothing is cleared. */
  const dayComes = (id: number) => db.appointment.update({where: {id}, data: {pausedUntil: new Date(Date.now() - 1000)}, select: {id: true}});
  const book = (over: Json = {}) =>
    guest().request('POST', '/site-api/bookings', {appointment: 'intro-call', start: at(10), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: [], ...over}, {'idempotency-key': crypto.randomUUID()});
  const page = async (slug = 'intro-call') => (await guest().get(`/site-api/appointments/${slug}`)).json.appointment as Json;
  const slots = async () => (await guest().get(`/site-api/appointments/intro-call/slots?from=${day()}&to=${day()}&tz=UTC`)).json as Json;
  const listed = async (by = host) => (await by.get('/site-api/appointments/manage')).json.items as Json[];

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await hosting('host@example.test', '203.0.113.4');
  });

  it('takes a day after today, in the service’s zone, and says it to everybody', async () => {
    const id = await service({timezone: 'America/New_York'});
    expect((await page()).pausedUntil).toBeNull();
    for (const pausedUntil of ['3 June', '2026-02-30', day(-1), day(900), 5]) expect((await edit(id, {paused: true, pausedUntil})).json.fields, String(pausedUntil)).toHaveProperty('pausedUntil');
    expect(await pause(id, {pausedUntil: day(5)})).toMatchObject({paused: true, pausedUntil: day(5), pausedText: ''});
    expect((await db.appointment.findUniqueOrThrow({where: {id}})).pausedUntil).toEqual(zonedToUtc(day(5), 0, 'America/New_York'));
    expect(await page()).toMatchObject({paused: true, pausedUntil: day(5)});
    expect(await listed()).toMatchObject([{id, paused: true, pausedUntil: day(5)}]);
    // Another edit leaves it; a day alone moves it; resuming takes it away; pausing again starts without one.
    expect((await edit(id, {title: 'Intro call'})).json.appointment).toMatchObject({paused: true, pausedUntil: day(5)});
    expect((await edit(id, {pausedUntil: day(6)})).json.appointment).toMatchObject({paused: true, pausedUntil: day(6)});
    expect((await edit(id, {paused: false})).json.appointment).toMatchObject({paused: false, pausedUntil: null});
    expect(await pause(id)).toMatchObject({paused: true, pausedUntil: null});
    // Somebody else's service.
    const other = await hosting('other@example.test', '203.0.113.5');
    expect((await edit(id, {paused: true, pausedUntil: day(4)}, other)).status).toBe(404);
  });

  it('counts the day from the zone of the schedule its hours come from, on a new service too', async () => {
    const made = await owner.post('/site-api/schedules', {name: 'Tokyo', timezone: 'Asia/Tokyo', weeklyHours: allWeek});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const id = await service({scheduleId: (made.json.schedule as Json).id, paused: true, pausedUntil: day(4)}, owner);
    expect((await db.appointment.findUniqueOrThrow({where: {id}})).pausedUntil).toEqual(zonedToUtc(day(4), 0, 'Asia/Tokyo'));
    expect(await page()).toMatchObject({paused: true, pausedUntil: day(4)});
  });

  it('takes bookings again when its day comes, though the page was cached and nothing ran', async () => {
    const id = await service({holdMin: 10, waitMin: 30, movePastDays: 3});
    await pause(id, {pausedUntil: day(2), pausedText: 'Closed.'});
    expect(await slots()).toMatchObject({paused: true, days: []});
    expect((await book()).json.error).toBe('paused');
    await db.waitlistEntry.create({data: {appointmentId: id, name: 'Ann', email: 'ann@example.test', timezone: 'UTC', fromDate: new Date(day()), untilDate: new Date(day())}});
    await waitlistCleanup(db);
    expect(await db.slotHold.count()).toBe(0);
    // Cached with the old day: the entry itself is over then. (The service's own row says the same.)
    await db.appointment.update({where: {id}, data: {pausedUntil: new Date(Date.now() + 1500)}});
    await edit(id, {title: 'Intro call'});
    expect(await page()).toMatchObject({paused: true});
    await new Promise(done => setTimeout(done, 1600));
    expect(await page()).toMatchObject({paused: false, pausedText: '', pausedUntil: null});
    expect((await slots()).days.length).toBeGreaterThan(0);
    expect(await listed()).toMatchObject([{paused: false, pausedUntil: null}]);
    expect((await guest().post('/site-api/bookings/hold', {appointment: 'intro-call', start: at(9)})).json.hold).toBeTruthy();
    const booked = await book();
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    await offerTimes(db, id);
    expect(await db.waitlistEntry.findFirstOrThrow()).toMatchObject({offers: 1});
    // Paused again: not until the day that has passed.
    expect(await pause(id)).toMatchObject({paused: true, pausedUntil: null});
    expect((await book({start: at(15), email: 'b@example.test'})).json.error).toBe('paused');
  });

  it('is decided by the booking statement, whatever was read before', async () => {
    const id = await service();
    await page();
    await db.appointment.update({where: {id}, data: {paused: true, pausedUntil: new Date(Date.now() + 86_400_000)}});
    expect((await book()).json.error).toBe('paused');
    await dayComes(id);
    expect((await book()).status).toBe(201);
  });

  it('many at once: words and a day from an earlier pause are gone, one paused already keeps its own', async () => {
    const [a, b] = [await service(), await service({title: 'Massage'})];
    await pause(a, {pausedText: 'Back on 3 June.', pausedUntil: day(5), texts: {pausedText: {es: 'Volvemos el 3 de junio.'}}});
    await edit(a, {paused: false});
    await pause(b, {pausedText: 'Call us.', pausedUntil: day(6)});
    expect((await host.post('/site-api/appointments/manage/bulk', {ids: [a, b], action: 'pause'})).json.done).toEqual([a, b]);
    expect(await db.appointment.findUniqueOrThrow({where: {id: a}})).toMatchObject({paused: true, pausedText: '', pausedUntil: null, texts: {}});
    expect(await page('massage')).toMatchObject({paused: true, pausedText: 'Call us.', pausedUntil: day(6)});
    expect((await host.post('/site-api/appointments/manage/bulk', {ids: [b], action: 'resume'})).json.done).toEqual([b]);
    expect(await db.appointment.findUniqueOrThrow({where: {id: b}})).toMatchObject({paused: false, pausedUntil: null});
  });

  it('a copy has nothing of the pause; the dashboard clears words in other languages with new ones', async () => {
    const id = await service();
    await pause(id, {pausedText: 'Back on 3 June.', pausedUntil: day(5), texts: {pausedText: {es: 'Volvemos.'}, title: {es: 'Llamada'}}});
    const copy = (await host.request('POST', `/site-api/appointments/manage/${id}/duplicate`, {}, {'idempotency-key': crypto.randomUUID()})).json as Json;
    const made = await db.appointment.findUniqueOrThrow({where: {id: copy.id}});
    expect(made).toMatchObject({paused: false, pausedText: '', pausedUntil: null});
    // Its title says “(copy)” now: the translated one would not.
    expect(made.texts).toEqual({});
    await pause(id, {pausedText: 'Call us.', texts: {pausedText: {}}});
    expect((await db.appointment.findUniqueOrThrow({where: {id}})).texts).toEqual({title: {es: 'Llamada'}});
  });

  it('a package is sold only while one of its services takes bookings', async () => {
    const [a, b] = [await service({priceKeys: ['short-20']}, owner), await service({title: 'Massage', priceKeys: ['short-20']}, owner)];
    const made = await owner.post('/site-api/packages/admin', {name: '3 visits', description: '', visits: 3, priceKey: 'long-50', validFor: 6, validUnit: 'MONTHS', serviceIds: [a, b], onSale: true});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const pack = (made.json.package as Json).id as number;
    const items = async () => (await guest().get('/site-api/packages')).json.items as Json[];
    const closed = async () => ((await owner.get('/site-api/packages/admin')).json.items as Json[])[0]!.closed;
    const ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.9');
    const buy = () => ann.post(`/site-api/packages/${pack}/checkout`, {});
    await pause(a, {}, owner);
    expect((await items())[0]!.services).toMatchObject([{title: 'Intro call', paused: true}, {title: 'Massage', paused: false}]);
    expect(await closed()).toBe(false);
    await pause(b, {pausedUntil: day(5)}, owner);
    expect([await items(), await closed(), (await buy()).status]).toEqual([[], true, 404]);
    await dayComes(b);
    expect([(await items()).length, await closed(), (await buy()).status]).toEqual([1, false, 201]);
  });

  it('a form leads elsewhere while its service is paused', async () => {
    const id = await service({}, owner);
    const to = (over: Json) => ({name: '', matchAll: true, conditions: [], to: 'MESSAGE', toId: null, toText: 'We will write.', tags: [], nobody: 'ANYONE', nobodyText: '', ...over});
    const saved = await owner.post('/site-api/routing', {title: 'Start', slug: 'begin', intro: '', live: true, questions: [{label: 'Topic', kind: 'select', required: true, options: ['Tax', 'Law'], showIf: null}], rules: [to({conditions: [{question: 0, op: 'is', values: ['Tax']}], to: 'SERVICE', toId: id, toText: ''})], last: to({})});
    expect(saved.status, JSON.stringify(saved.json)).toBe(201);
    const question = (await db.routingQuestion.findFirstOrThrow({select: {id: true}})).id;
    const send = async () => ((await guest().post('/site-api/start', {form: 'begin', answers: {[question]: 'Tax'}})).json.answer as Json).to;
    const choice = async () => ((await owner.get('/site-api/routing/choices')).json.services as Json[])[0];
    expect([await send(), (await choice())!.paused]).toEqual(['SERVICE', false]);
    await pause(id, {}, owner);
    expect([await send(), (await choice())!.paused]).toEqual(['MESSAGE', true]);
  });

  it('staff are told: the overview’s count, New booking, talk now', async () => {
    const id = await service({connectNow: true});
    await service({title: 'Theirs', paused: true}, owner);
    await service({title: 'Draft', status: 'DRAFT', paused: true});
    const count = async (by = host) => (await by.get('/site-api/appointments/manage/paused')).json.services;
    const mine = async () => (await host.get('/site-api/connect/mine')).json.services;
    const booking = async () => ((await host.get('/site-api/bookings/admin/services')).json.items as Json[])[0]!.paused;
    expect([await count(), await mine(), await booking()]).toEqual([0, 1, false]);
    await pause(id, {pausedUntil: day(5)});
    expect([await count(), await count(owner), await mine(), await booking()]).toEqual([1, 2, 0, true]);
    await dayComes(id);
    expect([await count(), await mine(), await booking()]).toEqual([0, 1, false]);
    expect((await guest().get('/site-api/appointments/manage/paused')).status).toBe(401);
    expect((await (await signedIn(app, 'ann@example.test', undefined, '203.0.113.9')).get('/site-api/appointments/manage/paused')).status).toBe(403);
  });
});
