import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {offerTimes} from '../../src/server/waitlist';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Pausing: every way a client books is refused, staff and existing bookings go on. Many services at once: the rules of one. */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

describe.skipIf(!DATABASE_URL)('pausing, and many services at once (integration, real Postgres)', () => {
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
  const keyed = (key = crypto.randomUUID()) => ({'idempotency-key': key});
  const book = (over: Json = {}, key?: string, who = guest()) =>
    who.request('POST', '/site-api/bookings', {appointment: 'intro-call', start: at(10), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: [], ...over}, keyed(key));
  const bulk = (ids: unknown, action: string, by = host) => by.post('/site-api/appointments/manage/bulk', {ids, action});
  const page = async (slug = 'intro-call') => (await guest().get(`/site-api/appointments/${slug}`)).json.appointment as Json;
  const slots = async () => (await guest().get(`/site-api/appointments/intro-call/slots?from=${day()}&to=${day()}&tz=UTC`)).json as Json;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await hosting('host@example.test', '203.0.113.4');
  });

  it('is off to begin with; paused, the page stays and says so, without times', async () => {
    const id = await service();
    expect(await page()).toMatchObject({paused: false, pausedText: ''});
    expect((await slots()).days.length).toBeGreaterThan(0);
    expect((await edit(id, {paused: true, pausedText: 'x'.repeat(301)})).json.fields).toHaveProperty('pausedText');
    expect((await edit(id, {paused: 'yes'})).status).toBe(422);
    const saved = await edit(id, {paused: true, pausedText: 'Back on 3 June.'});
    expect(saved.json.appointment).toMatchObject({status: 'LIVE', paused: true, pausedText: 'Back on 3 June.'});
    expect(await page()).toMatchObject({paused: true, pausedText: 'Back on 3 June.'});
    expect(await slots()).toMatchObject({paused: true, days: []});
    expect((await host.get('/site-api/appointments/manage')).json.items).toMatchObject([{id, paused: true}]);
    expect((await edit(id, {paused: false})).status).toBe(200);
    // The words are kept for next time, and nobody reads them meanwhile.
    expect(await page()).toMatchObject({paused: false, pausedText: ''});
    expect((await slots()).days.length).toBeGreaterThan(0);
    expect(await db.auditEvent.count({where: {action: {in: ['appointment_paused', 'appointment_resumed']}}})).toBe(2);
  });

  it('refuses every way a client books', async () => {
    const other = await service({title: 'Massage'});
    const id = await service({holdMin: 10, waitMin: 30, connectNow: true, seriesMax: 4});
    const link = await host.post(`/site-api/one-off-links`, {appointmentId: id});
    await edit(id, {paused: true});
    const refused = (r: {status: number; json: Json}) => expect([r.status, r.json.error], JSON.stringify(r.json)).toEqual([409, 'paused']);
    refused(await book());
    refused(await book({start: at(11), repeat: {every: 'WEEK', starts: [at(11), at(11, 10)]}}));
    expect(link.status, JSON.stringify(link.json)).toBe(201);
    refused(await book({link: String(link.json.path).split('#')[1]}));
    refused(await guest().request('POST', '/site-api/embed-bookings', {appointment: 'intro-call', start: at(10), timezone: 'UTC', firstName: 'A', lastName: 'B', email: 'a@example.test', answers: []}, keyed()));
    refused(await guest().post('/site-api/bookings/hold', {appointment: 'intro-call', start: at(10)}));
    refused(await guest().post('/site-api/waiting-list', {appointment: 'intro-call', name: 'Maria', email: 'maria@example.test', timezone: 'UTC', from: day(), until: day()}));
    refused(await guest().post('/site-api/connect/requests', {appointment: 'intro-call', name: 'Maria Lopez', email: 'maria@example.test', timezone: 'UTC'}));
    // Back to back: not offered with the other one, and refused when asked for.
    await edit(other, {combos: [id]});
    expect((await page('massage')).combos).toEqual([]);
    const both = await book({appointment: 'massage', email: 'c@example.test', extras: ['intro-call']});
    expect(both).toMatchObject({status: 422, json: {fields: {extras: expect.any(String)}}});
    expect(await db.booking.count()).toBe(0);
    expect(await db.slotHold.count()).toBe(0);
  });

  it('is decided in the database, whatever the cached service says', async () => {
    const id = await service();
    await page();
    // Two at the same moment: either the booking was first, or it was refused as paused.
    const [answer] = await Promise.all([book(), db.appointment.update({where: {id}, data: {paused: true}})]);
    expect(answer.status === 201 || answer.json.error === 'paused', JSON.stringify(answer.json)).toBe(true);
    expect((await book({start: at(12), email: 'b@example.test'})).json.error).toBe('paused');
  });

  it('leaves bookings already made alone, repeats an attempt made before, and lets staff book', async () => {
    const id = await service();
    const key = crypto.randomUUID();
    const first = await book({}, key);
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    await edit(id, {paused: true});
    const again = await book({}, key);
    expect(again.status, JSON.stringify(again.json)).toBe(201);
    expect(await db.booking.count()).toBe(1);
    const b = await db.booking.findFirstOrThrow();
    const moved = await host.post(`/site-api/bookings/admin/${b.id}/move`, {start: at(14)});
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    const made = await host.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: at(16), timezone: 'UTC', firstName: 'Ann', lastName: 'Lee', email: 'ann@example.test', answers: []}, keyed());
    expect(made.status, JSON.stringify(made.json)).toBe(201);
  });

  it('a client moves their own booking while it is paused', async () => {
    const id = await service();
    const ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.9');
    expect((await book({}, undefined, ann)).status).toBe(201);
    await edit(id, {paused: true});
    const [b] = (await ann.get('/site-api/bookings/mine')).json.items as Json[];
    const free = (await ann.get(`/site-api/bookings/mine/${b!.id}/slots?from=${day()}&to=${day()}&tz=UTC`)).json as Json;
    expect(free.days.length).toBeGreaterThan(0);
    expect((await ann.post(`/site-api/bookings/mine/${b!.id}/reschedule`, {start: at(18)})).status).toBe(200);
    expect((await ann.post(`/site-api/bookings/mine/${b!.id}/cancel`, {})).status).toBe(200);
  });

  it('offers nobody on the waiting list a time until it is resumed', async () => {
    const id = await service({waitMin: 30});
    await db.waitlistEntry.create({data: {appointmentId: id, name: 'Maria', email: 'maria@example.test', timezone: 'UTC', fromDate: new Date(day()), untilDate: new Date(day())}});
    await edit(id, {paused: true});
    expect(await offerTimes(db, id)).toBe(0);
    await edit(id, {paused: false});
    expect(await offerTimes(db, id)).toBe(1);
  });

  it('publishes, drafts, pauses, resumes and deletes many at once, and names the ones it can’t', async () => {
    const [a, b] = [await service(), await service({title: 'Massage', status: 'DRAFT'})];
    const theirs = await service({title: 'Other'}, owner);
    expect((await bulk([a, b, theirs], 'publish')).json).toEqual({done: [a, b], skipped: [{id: theirs, reason: 'No such appointment.'}]});
    expect((await page('massage')).title).toBe('Massage');
    expect((await bulk([a, b], 'pause')).json.done).toEqual([a, b]);
    expect(await page()).toMatchObject({paused: true});
    expect((await bulk([a, b], 'resume')).json.done).toEqual([a, b]);
    expect(await page()).toMatchObject({paused: false});
    expect((await book()).status).toBe(201);
    const deleted = (await bulk([a, b, theirs], 'delete')).json as Json;
    expect(deleted.done).toEqual([b]);
    const one = await host.request('DELETE', `/site-api/appointments/manage/${a}`);
    expect(deleted.skipped).toEqual([{id: a, reason: one.json.message}, {id: theirs, reason: 'No such appointment.'}]);
    expect((await guest().get('/site-api/appointments/massage')).status).toBe(404);
    expect((await bulk([a], 'draft')).json.done).toEqual([a]);
    expect((await guest().get('/site-api/appointments/intro-call')).status).toBe(404);
    expect(await db.appointment.findUniqueOrThrow({where: {id: theirs}})).toMatchObject({status: 'LIVE', paused: false});
    expect(await db.auditEvent.count({where: {action: {startsWith: 'appointments_'}}})).toBe(5);
  });

  it('refuses what it can’t read, and who may not manage services; a template is left alone', async () => {
    const id = await service();
    expect((await bulk([], 'pause')).status).toBe(422);
    expect((await bulk(Array.from({length: 51}, (_, i) => i + 1), 'pause')).status).toBe(422);
    expect((await bulk([id], 'explode')).status).toBe(422);
    expect((await bulk(['1'], 'pause')).status).toBe(422);
    expect((await bulk([id], 'pause', guest())).status).toBe(401);
    expect((await bulk([id], 'pause', await signedIn(app, 'ann@example.test', undefined, '203.0.113.9'))).status).toBe(403);
    const template = await service({title: 'Template', isTemplate: true, status: undefined}, owner);
    for (const action of ['publish', 'pause', 'delete']) expect((await bulk([template], action, owner)).json, action).toMatchObject({done: [], skipped: [{id: template}]});
  });
});
