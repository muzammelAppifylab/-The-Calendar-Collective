import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {WhyNot, WhyReason, WhyServices} from '../../src/lib/booking';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * "Why can't people book this time?" (K23), against a real Postgres: the reasons are the ones the page and the booking act
 * on, a service, schedule or client of somebody else is never told, and the owner sees all of it.
 */

const today = () => new Date().toISOString().slice(0, 10);
const allWeek = (start: string, end: string) => Array.from({length: 7}, (_, weekday) => ({weekday, start, end}));
const at = (date: string, time: string) => `${date}T${time}:00.000Z`;
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek('09:00', '17:00'), questions: [], ...over,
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
const book = (slug: string, start: string) =>
  visitor().post('/site-api/bookings', {appointment: slug, start, timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `guest${n}@example.test`, answers: {}});
const slotsOn = async (slug: string, day: string): Promise<string[]> => {
  const res = await visitor().get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`);
  return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
};

describe.skipIf(!DATABASE_URL)('why a time can’t be booked (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let other: Browser;
  let member: Browser;
  const day = addDays(today(), 3);
  const create = async (who: Browser, over: Record<string, unknown> = {}) => {
    const res = await who.post('/site-api/appointments/manage', service(over));
    expect([res.status, res.json]).toEqual([201, expect.anything()]);
    return res.json.appointment as {id: number; slug: string};
  };
  const ask = async (who: Browser, id: number, start: string, more = '') => {
    const res = await who.get(`/site-api/why-not?service=${id}&start=${encodeURIComponent(start)}${more}`);
    expect([res.status, res.json]).toEqual([200, expect.anything()]);
    return res.json as unknown as WhyNot;
  };
  const kinds = (list: WhyReason[]) => list.map(r => r.kind);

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

  it('a free time is offered; outside the hours, off the start times and too far ahead are said', async () => {
    const a = await create(host, {bookingWindowDays: 30});
    expect(await ask(host, a.id, at(day, '10:00'))).toMatchObject({offered: true, reasons: [], hosts: [{reasons: []}], schedule: null});
    expect(await ask(host, a.id, at(day, '16:30'))).toMatchObject({offered: false, reasons: [{kind: 'hours'}]});
    expect(await ask(host, a.id, at(day, '10:07'))).toMatchObject({offered: false, reasons: [{kind: 'start_times', fit: false}]});
    expect(kinds((await ask(host, a.id, at(addDays(day, 60), '10:00'))).reasons)).toEqual(['too_late']);
    expect(kinds((await ask(host, a.id, new Date(Date.now() - 86_400_000).toISOString())).reasons)[0]).toBe('past');
    // An offset is the same moment.
    expect((await ask(host, a.id, `${day}T12:00:00+02:00`)).offered).toBe(true);
  });

  it('a draft, notice, a closed day of a named schedule', async () => {
    const made = await host.post('/site-api/schedules', {name: 'Usual', timezone: 'UTC', weeklyHours: allWeek('09:00', '12:00'), dateOverrides: [{date: day, closed: true, ranges: []}]});
    expect([made.status, made.json]).toEqual([201, expect.anything()]);
    const scheduleId = (made.json.schedule as {id: number}).id;
    const a = await create(host, {status: 'DRAFT', scheduleId, minNoticeMin: 5 * 1440});
    const answer = await ask(host, a.id, at(day, '10:00'));
    expect(answer.offered).toBe(false);
    expect(answer.schedule).toEqual({id: scheduleId, name: 'Usual', open: true});
    expect(answer.reasons).toEqual([{kind: 'draft'}, {kind: 'too_soon', opens: expect.any(String)}, {kind: 'day_off', closed: true}]);
  });

  it('a booking in the way: the client is named only to whoever may read that booking', async () => {
    const [a, b] = [await create(host), await create(host, {title: 'Demo', slug: 'demo'})];
    expect((await book(a.slug, at(day, '10:00'))).status).toBe(201);
    const full = await ask(host, a.id, at(day, '10:00'));
    expect(kinds(full.hosts[0]!.reasons)).toEqual(['full']);
    const clash = await ask(host, b.id, at(day, '10:30'));
    expect(clash.offered).toBe(false);
    expect(clash.hosts[0]!.reasons).toEqual([{kind: 'clash', things: [{kind: 'booking', title: 'Intro call', name: 'Maria Lopez', startsAt: at(day, '10:00'), endsAt: at(day, '11:00')}]}]);

    // Somebody who looks after schedules but may not read bookings.
    const role = await db.role.create({data: {slug: 'planner', name: 'planner'}, select: {id: true}});
    const perm = await db.permission.findFirstOrThrow({where: {codename: 'site:schedule:manage'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    await db.userRole.create({data: {userId: await userId('member@example.test'), roleId: role.id}});
    const seen = await ask(member, b.id, at(day, '10:30'));
    expect(seen.hosts[0]!.reasons).toMatchObject([{kind: 'clash', things: [{kind: 'booking', name: null}]}]);
    expect(JSON.stringify(seen)).not.toContain('Maria');
  });

  it('time off and a limit, both at once, as the page has it', async () => {
    const a = await create(host, {maxPerDay: 1});
    expect((await book(a.slug, at(day, '09:00'))).status).toBe(201);
    expect((await host.post('/site-api/time-off', {startsAt: at(day, '13:00'), endsAt: at(day, '15:00'), note: 'Dentist'})).status).toBeLessThan(300);
    const answer = await ask(host, a.id, at(day, '14:00'));
    expect(answer.hosts[0]!.reasons).toMatchObject([
      {kind: 'clash', things: [{kind: 'time_off', title: 'Dentist', name: null}]},
      {kind: 'limit', hits: [{who: 'service', period: 'day', unit: 'meetings', max: 1}]},
    ]);
    expect(await slotsOn(a.slug, day)).toEqual([]);
  });

  it('says what the page says, for every quarter of an hour of a day', async () => {
    const a = await create(host, {bufferAfterMin: 15, startTimes: 'FIT'});
    expect((await book(a.slug, at(day, '11:00'))).status).toBe(201);
    const offered = new Set(await slotsOn(a.slug, day));
    expect(offered.size).toBeGreaterThan(0);
    for (let m = 8 * 60; m < 18 * 60; m += 15) {
      const start = at(day, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
      const answer = await ask(host, a.id, start);
      expect([start, answer.offered]).toEqual([start, offered.has(start)]);
      expect(answer.offered).toBe(!answer.reasons.length && !answer.hosts.some(h => h.reasons.length));
    }
  });

  it('a team: one free host is enough for round robin; a teammate’s reasons stay theirs', async () => {
    const [h, o] = [await userId('host@example.test'), await userId('other@example.test')];
    const a = await create(owner, {assignment: 'COLLECTIVE', hosts: [{userId: h}, {userId: o}]});
    const solo = await create(other, {title: 'Private', slug: 'private'});
    expect((await book(solo.slug, at(day, '10:00'))).status).toBe(201);
    const all = await ask(owner, a.id, at(day, '10:00'));
    expect(all.offered).toBe(false);
    expect(all.hosts.find(x => x.id === o)!.reasons).toMatchObject([{kind: 'clash', things: [{name: 'Maria Lopez', title: 'Private'}]}]);
    const mine = await ask(host, a.id, at(day, '10:00'));
    expect(mine.hosts.find(x => x.id === o)!.reasons).toEqual([{kind: 'busy'}]);
    expect(JSON.stringify(mine)).not.toMatch(/Maria|Private/);
    expect((await owner.request('PATCH', `/site-api/appointments/manage/${a.id}`, {assignment: 'ROUND_ROBIN'})).status).toBe(200);
    expect((await ask(owner, a.id, at(day, '10:00'))).offered).toBe(true);
  });

  it('somebody else’s service is not there; no permission is 403, signed out 401, nonsense 422', async () => {
    const a = await create(host);
    const start = encodeURIComponent(at(day, '10:00'));
    expect((await other.get(`/site-api/why-not?service=${a.id}&start=${start}`)).status).toBe(404);
    expect((await member.get(`/site-api/why-not?service=${a.id}&start=${start}`)).status).toBe(403);
    expect((await member.get('/site-api/why-not/services')).status).toBe(403);
    expect((await visitor().get(`/site-api/why-not?service=${a.id}&start=${start}`)).status).toBe(401);
    for (const bad of ['tomorrow', `${day}T10:00:00`, '2099-01-01T10:00:00Z']) expect((await host.get(`/site-api/why-not?service=${a.id}&start=${encodeURIComponent(bad)}`)).status).toBe(422);
    expect((await host.get(`/site-api/why-not?service=${a.id}&start=${start}&duration=45`)).status).toBe(422);
    expect((await host.get(`/site-api/why-not?service=${a.id}&start=${start}&hostId=999999`)).status).toBe(404);
    const list = async (who: Browser) => ((await who.get('/site-api/why-not/services')).json as unknown as WhyServices).items.map(i => i.id);
    expect(await list(host)).toEqual([a.id]);
    expect(await list(other)).toEqual([]);
    expect(await list(owner)).toEqual([a.id]);
  });
});
