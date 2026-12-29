import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Give a time": staff book somebody on the waiting list, who leaves it in the same step (`waiting` of POST /bookings/admin). */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const twoTimes = Array.from({length: 7}, (_, weekday) => ({weekday, start: '10:00', end: '12:00'}));
const key = () => ({'idempotency-key': `wait-${crypto.randomUUID()}`});

describe.skipIf(!DATABASE_URL)('a time for somebody on the waiting list (integration, real Postgres)', () => {
  let host: Browser;
  let id: number;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  const hosting = async (email: string, address: string, codenames = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']) => {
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
    (await db.waitlistEntry.create({data: {appointmentId: id, name, email: `${name.split(' ')[0]!.toLowerCase()}@example.test`, timezone: 'Europe/Madrid', locale: 'es', fromDate: new Date(day()), untilDate: new Date(day()), ...over}, select: {id: true}})).id;
  const give = (waiting: unknown, over: Json = {}, headers = key(), by = host) => by.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: at(10), waiting, ...over}, headers);
  const taken = (hour: number, email: string) => host.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: at(hour), firstName: 'A', email}, key());

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    expect((await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, clientLanguage: 'en', clientLanguages: ['es']})).status).toBe(200);
    host = await hosting('host@example.test', '203.0.113.4');
    id = await service();
    emails.length = 0;
  });

  it('books them as the list has them, in their language, and takes them off it', async () => {
    const maria = await waits('Maria Lopez Ruiz');
    const res = await give(maria, {firstName: 'Else', email: 'else@example.test', timezone: 'UTC'});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(JSON.stringify(res.json)).not.toContain('@');
    expect(await db.booking.findMany()).toMatchObject([{status: 'CONFIRMED', firstName: 'Maria', lastName: 'Lopez Ruiz', email: 'maria@example.test', timezone: 'Europe/Madrid', locale: 'es', createdById: await userId('host@example.test')}]);
    expect(await db.waitlistEntry.count()).toBe(0);
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.to === 'maria@example.test').map(e => e.subject)).toEqual(['Confirmada: Yoga']);
    expect(emails.filter(e => e.to === 'else@example.test')).toEqual([]);
  });

  it('pressed twice, together or later, is one booking; another try after it is a 404', async () => {
    const maria = await waits('Maria');
    const same = key();
    const both = await Promise.all([give(maria, {}, same), give(maria, {}, same)]);
    const later = await give(maria, {}, same);
    expect(later.status).toBe(201);
    for (const r of both.filter(r => r.status === 201)) expect(r.json.id).toBe(later.json.id);
    expect(both.some(r => r.status === 201)).toBe(true);
    expect((await give(maria, {start: at(11)})).status).toBe(404);
    expect(await db.booking.count()).toBe(1);
    expect(await db.auditEvent.count({where: {action: 'booking_made'}})).toBe(1);
  });

  it('two staff at once, each with their own time: one booking', async () => {
    const maria = await waits('Maria');
    const both = await Promise.all([give(maria), give(maria, {start: at(11)})]);
    expect(both.map(r => r.status).sort(), JSON.stringify(both.map(r => r.json))).toEqual([201, 404]);
    expect(await db.booking.count()).toBe(1);
  });

  it('a time that went meanwhile, or a race for one: refused, and they keep their place', async () => {
    expect((await taken(10, 'one@example.test')).status).toBe(201);
    const [maria, ben] = [await waits('Maria'), await waits('Ben')];
    expect((await give(maria)).json.error).toBe('slot_unavailable');
    expect(await db.waitlistEntry.count()).toBe(2);
    const race = await Promise.all([give(maria, {start: at(11)}), give(ben, {start: at(11)})]);
    expect(race.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await db.waitlistEntry.count()).toBe(1);
    expect(await db.booking.count()).toBe(2);
  });

  it('a group: the last seat, never one more', async () => {
    id = await service({title: 'Class', capacity: 2});
    expect((await taken(10, 'one@example.test')).status).toBe(201);
    const people = [await waits('Maria'), await waits('Ben'), await waits('Cleo')];
    const race = await Promise.all(people.map(p => give(p)));
    expect(race.map(r => r.status).sort()).toEqual([201, 409, 409]);
    expect(await db.booking.count({where: {appointmentId: id, status: 'CONFIRMED'}})).toBe(2);
    expect(await db.waitlistEntry.count()).toBe(2);
  });

  it('a time kept for them is let go, and goes to the next one; refused, it stays kept', async () => {
    const one = (await taken(10, 'one@example.test')).json.id;
    await taken(11, 'two@example.test');
    const [maria, ben] = [await waits('Maria'), await waits('Ben')];
    expect((await host.post(`/site-api/bookings/admin/${one}/cancel`, {})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(await db.waitlistEntry.findUnique({where: {id: maria}})).toMatchObject({offerStart: new Date(at(10))});
    expect((await give(maria, {start: at(11)})).status).toBe(409);
    expect(await db.slotHold.count()).toBe(1);
    expect((await give(maria, {start: at(10, 4)})).status).toBe(201);
    await runEffectsJob(db, {});
    expect(await db.waitlistEntry.findMany()).toMatchObject([{id: ben, offerStart: new Date(at(10))}]);
    expect(await db.slotHold.count()).toBe(1);
  });

  it('a paid service: as any staff booking, the price is owed', async () => {
    await db.appointmentPrice.createMany({data: ['cut', 'wash'].map((priceKey, position) => ({appointmentId: id, priceKey, position}))});
    const maria = await waits('Maria');
    expect((await give(maria)).json.fields).toHaveProperty('priceKey');
    expect((await give(maria, {priceKey: 'cut'})).status).toBe(201);
    expect(await db.booking.findFirst()).toMatchObject({status: 'CONFIRMED', priceKey: 'cut', checkoutId: null});
  });

  it('another host, another service, no right to book, or a wrong id: nothing happens', async () => {
    const maria = await waits('Maria');
    const other = await hosting('other@example.test', '203.0.113.7');
    const reader = await hosting('reader@example.test', '203.0.113.8', ['site:booking:read']);
    expect((await give(maria, {}, key(), other)).status).toBe(404);
    expect((await give(maria, {}, key(), reader)).status).toBe(403);
    const second = await service({title: 'Second'});
    expect((await give(maria, {appointmentId: second})).status).toBe(404);
    expect((await give(maria + 999)).status).toBe(404);
    expect((await give('x')).json.fields).toHaveProperty('waiting');
    // Without `waiting` a name is still needed.
    expect((await give(undefined)).json.fields).toHaveProperty('firstName');
    expect((await host.get(`/site-api/bookings/admin/services?id=${second}`)).json.items).toMatchObject([{id: second}]);
    expect((await other.get(`/site-api/bookings/admin/services?id=${second}`)).json.items).toEqual([]);
    expect(await db.booking.count()).toBe(0);
    expect(await db.waitlistEntry.count()).toBe(1);
  });
});
