import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Limits in minutes and a year (K21) and one limit over several services (K22), against a real Postgres: the page, staff
 * and the locked booking statement agree, two people at once can't pass one, and nobody touches another host's.
 */

const today = () => new Date().toISOString().slice(0, 10);
const allWeek = (start: string, end: string) => Array.from({length: 7}, (_, weekday) => ({weekday, start, end}));
const at = (date: string, time: string) => `${date}T${time}:00.000Z`;
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 365, status: 'LIVE', weeklyHours: allWeek('09:00', '17:00'), questions: [], ...over,
});
const HOST = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

async function giveRole(email: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'host'}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

let n = 1;
const visitor = () => new Browser(app, `198.51.100.${(n = (n % 250) + 1)}`);
const slotsOn = async (slug: string, day: string, duration?: number): Promise<string[]> => {
  const res = await visitor().get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC${duration ? `&duration=${duration}` : ''}`);
  expect(res.status).toBe(200);
  return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
};
const book = (slug: string, start: string, over: Record<string, unknown> = {}) =>
  visitor().post('/site-api/bookings', {appointment: slug, start, timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `guest${n}-${Math.random().toString(36).slice(2, 8)}@example.test`, answers: {}, ...over});

describe.skipIf(!DATABASE_URL)('more limits (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let other: Browser;
  let member: Browser;
  const day = addDays(today(), 3);
  const create = async (who: Browser, over: Record<string, unknown> = {}) => {
    const res = await who.post('/site-api/appointments/manage', service(over));
    expect([res.status, res.json]).toEqual([201, expect.anything()]);
    return res.json.appointment as {id: number; slug: string; maxMinutesPerDay: number | null; maxPerYear: number | null};
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.6');
    await owner.get('/site-api/me');
    await giveRole('host@example.test', HOST);
    await giveRole('other@example.test', HOST);
  });

  it('minutes a day on a service: a longer meeting that no longer fits is not offered, a shorter one is', async () => {
    const a = await create(host, {durationMin: 30, durationOptions: [30, 60], bufferAfterMin: 15, maxMinutesPerDay: 90});
    expect(a.maxMinutesPerDay).toBe(90);
    expect((await book(a.slug, at(day, '09:00'), {duration: 60})).status).toBe(201);
    // 60 of 90 used, buffers not counted.
    expect(await slotsOn(a.slug, day, 60)).toEqual([]);
    expect((await slotsOn(a.slug, day)).length).toBeGreaterThan(0);
    expect((await book(a.slug, at(day, '11:00'), {duration: 60})).status).toBe(409);
    const race = await Promise.all(['12:00', '13:00', '14:00'].map(t => book(a.slug, at(day, t))));
    expect(race.map(r => r.status).sort()).toEqual([201, 409, 409]);
    expect(await slotsOn(a.slug, day)).toEqual([]);
    expect((await slotsOn(a.slug, addDays(day, 1))).length).toBeGreaterThan(0);
  });

  it('a group session’s minutes count once, however many people come', async () => {
    const a = await create(host, {capacity: 5, maxMinutesPerDay: 60});
    expect((await book(a.slug, at(day, '09:00'))).status).toBe(201);
    expect((await book(a.slug, at(day, '09:00'))).status).toBe(201);
    expect(await slotsOn(a.slug, day)).toEqual([at(day, '09:00')]);
    expect((await book(a.slug, at(day, '10:00'))).status).toBe(409);
  });

  it('minutes a week and meetings a year over everything a host does', async () => {
    const [a, b] = [await create(host), await create(host, {title: 'Demo', slug: 'demo'})];
    const saved = await host.request('PUT', '/site-api/appointments/host-limits', {maxMinutesPerWeek: 60});
    expect(saved.json.limits).toMatchObject({maxMinutesPerWeek: 60, maxPerDay: null, maxPerYear: null});
    expect((await book(a.slug, at(day, '09:00'))).status).toBe(201);
    expect(await slotsOn(b.slug, day)).toEqual([]);
    expect((await book(b.slug, at(day, '12:00'))).status).toBe(409);
    const nextWeek = addDays(day, 7);
    expect((await slotsOn(b.slug, nextWeek)).length).toBe(8);

    // The year of that first meeting is full after two; the next year is open.
    expect((await host.request('PUT', '/site-api/appointments/host-limits', {maxPerYear: 1})).status).toBe(200);
    const year = Number(day.slice(0, 4));
    const same = [addDays(day, 1), addDays(day, 2)].find(d => d.startsWith(String(year)));
    if (same) {
      expect(await slotsOn(b.slug, same)).toEqual([]);
      expect((await book(b.slug, at(same, '09:00'))).status).toBe(409);
    }
    // Nothing is bookable more than 365 days ahead, so early in a year the next one can't be reached yet.
    const next = `${year + 1}-02-10`;
    const later = `${year + 1}-03-10`;
    if (later < addDays(today(), 365)) {
      expect((await slotsOn(b.slug, next)).length).toBe(8);
      expect((await book(b.slug, at(next, '09:00'))).status).toBe(201);
      expect((await book(a.slug, at(next, '12:00'))).status).toBe(409);
      expect(await slotsOn(a.slug, later)).toEqual([]);
    }
  });

  it('a year on a service counts that service only', async () => {
    // Three days of one year, all within the 365 days that can be booked, whatever today is.
    const start = Number(day.slice(5, 7)) <= 6 ? day : `${Number(day.slice(0, 4)) + 1}-02-01`;
    const [first, second, third] = [start, addDays(start, 9), addDays(start, 98)];
    const [a, b] = [await create(host, {maxPerYear: 1}), await create(host, {title: 'Demo', slug: 'demo'})];
    expect((await book(b.slug, at(first, '09:00'))).status).toBe(201);
    expect((await book(a.slug, at(second, '09:00'))).status).toBe(201);
    expect(await slotsOn(a.slug, third)).toEqual([]);
    expect((await slotsOn(b.slug, third)).length).toBe(8);
  });

  it('bounds are checked on both', async () => {
    for (const bad of [{maxMinutesPerDay: 1441}, {maxMinutesPerWeek: 4}, {maxPerYear: 0}, {maxMinutesPerMonth: 1.5}]) {
      expect((await host.post('/site-api/appointments/manage', service(bad))).status).toBe(422);
      expect((await host.request('PUT', '/site-api/appointments/host-limits', bad)).status).toBe(422);
    }
  });

  describe('one limit over several services', () => {
    it('counts those services together, for visitors, staff and at the moment of booking', async () => {
      const [a, b, c] = [await create(host), await create(host, {title: 'Demo', slug: 'demo'}), await create(host, {title: 'Other', slug: 'other'})];
      // Read (and cache) the page before the limit exists.
      expect((await slotsOn(b.slug, day)).length).toBe(8);
      const made = await host.post('/site-api/limit-groups', {services: [a.id, b.id], maxPerDay: 2});
      expect(made.status).toBe(201);
      const group = made.json.group as {id: number; services: {title: string}[]};
      expect(group.services.map(s => s.title)).toEqual(['Intro call', 'Demo']);
      expect((await book(c.slug, at(day, '09:00'))).status).toBe(201);
      expect((await book(a.slug, at(day, '10:00'))).status).toBe(201);
      expect((await slotsOn(b.slug, day)).length).toBe(6);
      // Two people, two services, the last place.
      const race = await Promise.all([book(a.slug, at(day, '12:00')), book(b.slug, at(day, '14:00'))]);
      expect(race.map(r => r.status).sort()).toEqual([201, 409]);
      expect(await slotsOn(a.slug, day)).toEqual([]);
      expect(await slotsOn(b.slug, day)).toEqual([]);
      const staff = await host.get(`/site-api/bookings/admin/services/${b.id}/slots?from=${day}&to=${day}&tz=UTC`);
      expect(staff.json.days).toEqual([]);
      expect((await slotsOn(c.slug, day)).length).toBeGreaterThan(0);

      expect((await host.request('PUT', `/site-api/limit-groups/${group.id}`, {services: [a.id, c.id], maxPerWeek: 50})).status).toBe(200);
      expect((await slotsOn(b.slug, day)).length).toBeGreaterThan(0);
      expect((await host.request('DELETE', `/site-api/limit-groups/${group.id}`)).status).toBe(200);
      expect((await host.get('/site-api/limit-groups')).json.items).toEqual([]);
    });

    it('holds for a pool host too', async () => {
      const hostId = await userId('host@example.test');
      const team = await create(owner, {title: 'Team', slug: 'team', assignment: 'ROUND_ROBIN', hosts: [{userId: hostId}]});
      const a = await create(host);
      expect((await host.post('/site-api/limit-groups', {services: [team.id, a.id], maxPerDay: 1})).status).toBe(201);
      expect((await book(a.slug, at(day, '09:00'))).status).toBe(201);
      expect(await slotsOn(team.slug, day)).toEqual([]);
      expect((await book(team.slug, at(day, '12:00'))).status).toBe(409);
    });

    it('is refused for others’ services and hosts, nonsense, and past the most', async () => {
      const [a, b] = [await create(host), await create(host, {title: 'Demo', slug: 'demo'})];
      const theirs = await create(other, {title: 'Theirs', slug: 'theirs'});
      const body = {services: [a.id, b.id], maxPerDay: 1};
      expect((await host.post('/site-api/limit-groups', {...body, services: [a.id, theirs.id]})).status).toBe(422);
      expect((await host.post('/site-api/limit-groups', {...body, services: [a.id]})).status).toBe(422);
      expect((await host.post('/site-api/limit-groups', {services: [a.id, b.id]})).status).toBe(422);
      expect((await host.post('/site-api/limit-groups', {...body, hostId: await userId('other@example.test')})).status).toBe(404);
      expect((await member.post('/site-api/limit-groups', body)).status).toBe(403);
      expect((await member.get('/site-api/limit-groups')).status).toBe(403);
      const id = ((await host.post('/site-api/limit-groups', body)).json.group as {id: number}).id;
      expect((await other.request('PUT', `/site-api/limit-groups/${id}`, body)).status).toBe(404);
      expect((await other.request('DELETE', `/site-api/limit-groups/${id}`)).status).toBe(404);
      const more = await Promise.all(Array.from({length: 11}, () => host.post('/site-api/limit-groups', body)));
      expect(more.filter(r => r.status === 201)).toHaveLength(9);
      expect(await db.limitGroup.count()).toBe(10);
    });
  });
});
