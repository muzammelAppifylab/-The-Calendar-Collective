import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Which days and hours can be booked, against a real Postgres: public holidays as days off (C22), a colleague during
 * time off (K17), trips to another zone (K18), extra hours of a team service (K19) and start times close to other
 * meetings (K20). For each: what a visitor is offered, what staff are offered and what a booking accepts agree.
 */

const today = () => new Date().toISOString().slice(0, 10);
const allWeek = (start: string, end: string) => Array.from({length: 7}, (_, weekday) => ({weekday, start, end}));
const at = (date: string, time: string) => `${date}T${time}:00.000Z`;
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek('09:00', '17:00'),
  questions: [],
  ...over,
});
const HOST = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

let ip = 1;
const visitor = () => new Browser(app, `198.51.100.${(ip = (ip % 250) + 1)}`);
async function slotsOn(slug: string, day: string): Promise<string[]> {
  const res = await visitor().get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`);
  expect(res.status).toBe(200);
  return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
}
const book = (slug: string, start: string, email = `guest${ip}@example.test`) =>
  visitor().post('/site-api/bookings', {appointment: slug, start, timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email, answers: {}});

describe.skipIf(!DATABASE_URL)('days and hours (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let other: Browser;
  let member: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.6');
    await owner.get('/site-api/me');
    await giveRole('host@example.test', 'host', HOST);
    await giveRole('other@example.test', 'host', HOST);
  });

  describe('public holidays', () => {
    const makeSchedule = async (dateOverrides: unknown[] = []) => {
      const res = await host.post('/site-api/schedules', {name: 'Usual', timezone: 'UTC', weeklyHours: allWeek('09:00', '12:00'), dateOverrides});
      expect(res.status).toBe(201);
      return (res.json.schedule as {id: number}).id;
    };

    it('lists a country’s holidays by date, and says where one is only regional', async () => {
      const about = await host.get('/site-api/schedules/holidays');
      expect(about.status).toBe(200);
      expect(about.json.countries).toEqual(expect.arrayContaining(['GB', 'BD', 'US']));
      const gb = await host.get('/site-api/schedules/holidays?country=GB&years=2027,2028');
      expect(gb.status).toBe(200);
      const items = gb.json.items as {date: string; name: string; regions: string[]}[];
      expect(items).toContainEqual({date: '2027-12-25', name: 'Christmas Day', regions: []});
      expect(items.find(h => h.name === "Saint Patrick's Day")?.regions).toEqual(['Northern Ireland']);
      expect(items.map(h => h.date)).toEqual([...items.map(h => h.date)].sort());
      expect((await host.get('/site-api/schedules/holidays?country=ZZ&years=2027')).status).toBe(404);
      expect((await host.get('/site-api/schedules/holidays?country=GB&years=1999')).status).toBe(404);
      expect((await host.get('/site-api/schedules/holidays?country=gb&years=2027')).status).toBe(422);
      expect((await member.get('/site-api/schedules/holidays')).status).toBe(403);
    });

    it('closes the days for every service of the schedule, and never adds a date it already has', async () => {
      const [a, b] = [addDays(today(), 3), addDays(today(), 4)];
      const id = await makeSchedule([{date: a, closed: false, start: '10:00', end: '11:00'}]);
      expect((await host.post('/site-api/appointments/manage', service({scheduleId: id, weeklyHours: undefined}))).status).toBe(201);
      expect(await slotsOn('intro-call', b)).toHaveLength(3);
      const added = await host.post(`/site-api/schedules/${id}/holidays`, {dates: [a, b, b]});
      expect(added.json).toEqual({added: 1, skipped: 1});
      expect(await slotsOn('intro-call', b)).toEqual([]);
      // The day with hours of its own keeps them.
      expect(await slotsOn('intro-call', a)).toEqual([at(a, '10:00')]);
      expect((await host.post(`/site-api/schedules/${id}/holidays`, {dates: [b]})).json).toEqual({added: 0, skipped: 1});
      expect(await db.dateOverride.count({where: {scheduleId: id}})).toBe(2);
    });

    it('a double press adds each day once; the cap holds', async () => {
      const id = await makeSchedule();
      const dates = [addDays(today(), 5), addDays(today(), 6)];
      await Promise.all([1, 2, 3].map(() => host.post(`/site-api/schedules/${id}/holidays`, {dates})));
      expect(await db.dateOverride.count({where: {scheduleId: id}})).toBe(2);
      const many = Array.from({length: 199}, (_, i) => addDays(today(), 20 + i));
      expect((await host.post(`/site-api/schedules/${id}/holidays`, {dates: many})).status).toBe(409);
      expect(await db.dateOverride.count({where: {scheduleId: id}})).toBe(2);
    });

    it('another host’s schedule is a 404, no permission a 403, and nonsense a 422', async () => {
      const id = await makeSchedule();
      const dates = [addDays(today(), 5)];
      expect((await other.post(`/site-api/schedules/${id}/holidays`, {dates})).status).toBe(404);
      expect((await member.post(`/site-api/schedules/${id}/holidays`, {dates})).status).toBe(403);
      expect((await visitor().post(`/site-api/schedules/${id}/holidays`, {dates})).status).toBe(401);
      expect((await host.post(`/site-api/schedules/${id}/holidays`, {dates: ['2027-02-30']})).status).toBe(422);
      expect((await host.post(`/site-api/schedules/${id}/holidays`, {dates: []})).status).toBe(422);
      expect((await owner.post(`/site-api/schedules/${id}/holidays`, {dates})).json).toEqual({added: 1, skipped: 0});
    });
  });

  const create = async (who: Browser, over: Record<string, unknown> = {}) => {
    const res = await who.post('/site-api/appointments/manage', service(over));
    expect([res.status, res.json]).toEqual([201, expect.anything()]);
    return res.json.appointment as {id: number; slug: string; startTimes: string; extraHours: unknown[]};
  };
  const staffSlots = async (who: Browser, id: number, day: string) => {
    const res = await who.get(`/site-api/bookings/admin/services/${id}/slots?from=${day}&to=${day}&tz=UTC`);
    expect(res.status).toBe(200);
    return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
  };

  describe('a colleague during time off', () => {
    const away = (day: string, days = 1) => ({startsAt: `${day}T00:00:00Z`, endsAt: `${addDays(day, days)}T00:00:00Z`});
    const notice = async (slug: string, day: string) => (await visitor().get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`)).json.away;

    it('the booking page links to the colleague’s service of the same name, only while they can be booked', async () => {
      const day = addDays(today(), 3);
      await create(host, {});
      const theirs = await create(other, {title: 'intro CALL', slug: 'other-intro', weeklyHours: allWeek('09:00', '10:00')});
      const otherId = await userId('other@example.test');
      const colleagues = await host.get('/site-api/time-off/colleagues');
      expect(colleagues.json).toMatchObject({services: ['Intro call'], items: [{id: otherId, same: ['Intro call'], page: false}]});

      // Without a colleague the answer has nothing new in it.
      const plain = await host.post('/site-api/time-off', away(day));
      expect(plain.json.timeOff).toMatchObject({cover: null});
      expect(await notice('intro-call', day)).toBeUndefined();

      const id = (plain.json.timeOff as {id: number}).id;
      const named = await host.request('PATCH', `/site-api/time-off/${id}`, {coverId: otherId});
      expect(named.json.timeOff).toMatchObject({cover: {id: otherId}, note: null});
      expect(await notice('intro-call', day)).toMatchObject({from: day, until: day, started: false, service: 'other-intro', page: null});
      expect(await slotsOn('intro-call', day)).toEqual([]);
      // Another day: nobody is away.
      expect(await notice('intro-call', addDays(day, 2))).toBeUndefined();

      // Their one time that day is taken: the page no longer sends anybody there.
      expect((await book('other-intro', at(day, '09:00'))).status).toBe(201);
      expect(await notice('intro-call', day)).toBeUndefined();
      expect((await other.request('PATCH', `/site-api/appointments/manage/${theirs.id}`, {weeklyHours: allWeek('09:00', '12:00')})).status).toBe(200);
      expect(await notice('intro-call', day)).toMatchObject({service: 'other-intro'});
      // By link only: never named on somebody else's page.
      expect((await other.request('PATCH', `/site-api/appointments/manage/${theirs.id}`, {visibility: 'UNLISTED'})).status).toBe(200);
      expect(await notice('intro-call', day)).toBeUndefined();
    });

    it('without a service of that name it links to their page', async () => {
      const day = addDays(today(), 3);
      await create(host);
      await create(other, {title: 'Something else', slug: 'something-else'});
      const otherId = await userId('other@example.test');
      expect((await host.post('/site-api/time-off', {...away(day), coverId: otherId})).status).toBe(201);
      const before = await notice('intro-call', day);
      await db.hostProfile.upsert({where: {userId: otherId}, create: {userId: otherId, slug: 'ben-page'}, update: {slug: 'ben-page'}});
      expect(before ?? null).toBeNull();
      expect((await host.get('/site-api/time-off/colleagues')).json).toMatchObject({services: ['Intro call'], items: [{id: otherId, same: [], page: true}]});
      expect(await notice('intro-call', day)).toMatchObject({service: null, page: 'ben-page'});
    });

    it('only somebody with a public service of their own can be named, never oneself, a client or a stranger’s time off', async () => {
      const day = addDays(today(), 3);
      await create(host);
      for (const coverId of [await userId('member@example.test'), await userId('host@example.test'), 999_999, 'x', 1.5]) {
        expect((await host.post('/site-api/time-off', {...away(day), coverId})).status).toBe(422);
      }
      await create(other, {slug: 'other-intro'});
      const mine = await host.post('/site-api/time-off', away(day));
      const id = (mine.json.timeOff as {id: number}).id;
      expect((await other.request('PATCH', `/site-api/time-off/${id}`, {coverId: null})).status).toBe(404);
      expect((await member.get('/site-api/time-off/colleagues')).status).toBe(403);
      expect((await host.get(`/site-api/time-off/colleagues?hostId=${await userId('other@example.test')}`)).status).toBe(404);
    });
  });

  describe('a trip to another time zone', () => {
    it('visitors, staff and the booking itself read those days in the zone there', async () => {
      const [day, home] = [addDays(today(), 3), addDays(today(), 5)];
      const made = await host.post('/site-api/schedules', {name: 'Usual', timezone: 'UTC', weeklyHours: allWeek('09:00', '11:00'), dateOverrides: [], trips: [{from: day, until: day, timezone: 'Asia/Dhaka'}]});
      expect(made.status).toBe(201);
      const schedule = made.json.schedule as {id: number; trips: unknown[]};
      expect(schedule.trips).toEqual([{from: day, until: day, timezone: 'Asia/Dhaka'}]);
      const a = await create(host, {scheduleId: schedule.id, weeklyHours: undefined});
      // 09:00 in Dhaka is 03:00 UTC, all year.
      expect(await slotsOn(a.slug, day)).toEqual([at(day, '03:00'), at(day, '04:00')]);
      expect(await staffSlots(host, a.id, day)).toEqual([at(day, '03:00'), at(day, '04:00')]);
      expect(await slotsOn(a.slug, home)).toEqual([at(home, '09:00'), at(home, '10:00')]);
      expect((await book(a.slug, at(day, '09:00'))).status).toBe(409);
      expect((await book(a.slug, at(day, '03:00'))).status).toBe(201);
      // A save without `trips` keeps them; an empty list takes them away, on the cached page too.
      expect(((await host.request('PATCH', `/site-api/schedules/${schedule.id}`, {name: 'Mine'})).json.schedule as {trips: unknown[]}).trips).toHaveLength(1);
      expect((await host.request('PATCH', `/site-api/schedules/${schedule.id}`, {trips: []})).status).toBe(200);
      expect(await slotsOn(a.slug, day)).toEqual([at(day, '09:00'), at(day, '10:00')]);
    });

    it('refuses trips that cross, run backwards or go nowhere', async () => {
      const [a, b, c] = [addDays(today(), 3), addDays(today(), 5), addDays(today(), 8)];
      const zone = 'Europe/Paris';
      for (const trips of [
        [{from: b, until: a, timezone: zone}],
        [{from: a, until: b, timezone: zone}, {from: b, until: c, timezone: zone}],
        [{from: a, until: b, timezone: 'Mars/Base'}],
        [{from: '2027-02-30', until: '2027-03-01', timezone: zone}],
        Array.from({length: 11}, (_, i) => ({from: addDays(a, i * 2), until: addDays(a, i * 2), timezone: zone})),
        'soon',
      ]) {
        const res = await host.post('/site-api/schedules', {name: 'X', timezone: 'UTC', weeklyHours: [], dateOverrides: [], trips});
        expect(res.status).toBe(422);
        expect(res.json.fields).toHaveProperty('trips');
      }
    });
  });

  describe('hours over midnight', () => {
    it('visitors, staff, the hold, the booking and a move agree on a meeting that crosses it', async () => {
      const [day, next] = [addDays(today(), 3), addDays(today(), 4)];
      const weeklyHours = [...allWeek('00:00', '02:00'), ...allWeek('22:00', '24:00')];
      const a = await create(host, {durationMin: 90, slotStepMin: 30, weeklyHours, allowRepeat: true, dateOverrides: [{date: addDays(day, 2), closed: true}]});
      const late = ['22:00', '22:30', '23:00', '23:30'].map(t => at(day, t));
      expect(await slotsOn(a.slug, day)).toEqual([at(day, '00:00'), at(day, '00:30'), ...late]);
      expect(await staffSlots(host, a.id, day)).toEqual([at(day, '00:00'), at(day, '00:30'), ...late]);
      // The date after this one is closed.
      expect((await slotsOn(a.slug, next)).at(-1)).toBe(at(next, '22:30'));
      expect((await book(a.slug, at(next, '23:00'))).status).toBe(409);
      expect((await visitor().post('/site-api/bookings/hold', {appointment: a.slug, start: at(day, '23:00')})).status).toBeLessThan(300);
      expect((await book(a.slug, at(day, '23:30'))).status).toBe(201);
      expect(await slotsOn(a.slug, day)).toEqual([at(day, '00:00'), at(day, '00:30'), at(day, '22:00')]);
      expect(await slotsOn(a.slug, next)).toEqual([at(next, '22:00'), at(next, '22:30')]);
      const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
      expect((await host.post(`/site-api/bookings/admin/${id}/move`, {start: at(day, '23:00')})).status).toBe(200);
      const why = (start: string) => host.get(`/site-api/why-not?service=${a.id}&start=${start}`);
      expect((await why(at(addDays(day, 5), '23:30'))).json).toMatchObject({offered: true, reasons: []});
      expect((await why(at(next, '23:30'))).json).toMatchObject({offered: false, reasons: [{kind: 'hours'}]});
    });
  });

  describe('extra hours of a team service', () => {
    it('open a time for every host of the pool, and go when it has one host again', async () => {
      const day = addDays(today(), 3);
      const ids = [await userId('host@example.test'), await userId('other@example.test')];
      const a = await create(owner, {
        title: 'Team call',
        assignment: 'ROUND_ROBIN',
        hosts: ids.map(id => ({userId: id})),
        weeklyHours: allWeek('09:00', '10:00'),
        dateOverrides: [{date: day, closed: true}],
        extraHours: [{date: day, start: '18:00', end: '19:00'}],
      });
      expect(await slotsOn(a.slug, day)).toEqual([at(day, '18:00')]);
      expect(await staffSlots(owner, a.id, day)).toEqual([at(day, '18:00')]);
      // One seat a host: two bookings, never a third. Time off still counts.
      const got = await Promise.all([1, 2, 3].map(i => book(a.slug, at(day, '18:00'), `racer${i}@example.test`)));
      expect(got.map(r => r.status).sort()).toEqual([201, 201, 409]);
      expect(await slotsOn(a.slug, day)).toEqual([]);

      const later = addDays(day, 1);
      const edit = await owner.request('PATCH', `/site-api/appointments/manage/${a.id}`, {extraHours: [{date: later, start: '18:00', end: '19:00'}]});
      expect(edit.status).toBe(200);
      await host.post('/site-api/time-off', {startsAt: at(later, '18:00'), endsAt: at(later, '19:00')});
      await other.post('/site-api/time-off', {startsAt: at(later, '18:00'), endsAt: at(later, '19:00')});
      expect(await slotsOn(a.slug, later)).toEqual([at(later, '09:00')]);

      expect((await owner.request('PATCH', `/site-api/appointments/manage/${a.id}`, {assignment: 'SINGLE', hosts: []})).status).toBe(200);
      expect(await db.extraHours.count()).toBe(0);
    });

    it('are checked, and a one-host service keeps none', async () => {
      const day = addDays(today(), 3);
      for (const extraHours of [[{date: day, start: '10:00', end: '09:00'}], [{date: 'x', start: '09:00', end: '10:00'}], [{date: day, start: '09:00', end: '11:00'}, {date: day, start: '10:00', end: '12:00'}], [null], Array.from({length: 51}, (_, i) => ({date: addDays(day, i), start: '09:00', end: '10:00'}))]) {
        const res = await host.post('/site-api/appointments/manage', service({extraHours}));
        expect(res.status).toBe(422);
        expect(res.json.fields).toHaveProperty('extraHours');
      }
      expect((await create(host, {extraHours: [{date: day, start: '18:00', end: '19:00'}]})).extraHours).toEqual([]);
    });
  });

  describe('start times close to other meetings', () => {
    it('visitors, staff, the booking, the hold and a move agree', async () => {
      const day = addDays(today(), 3);
      const a = await create(host, {durationMin: 30, slotStepMin: 30, startTimes: 'FIT', holdMin: 5, allowRepeat: true});
      expect(a.startTimes).toBe('FIT');
      // Empty: as today.
      expect(await slotsOn(a.slug, day)).toHaveLength(16);
      expect((await book(a.slug, at(day, '12:00'), 'first@example.test')).status).toBe(201);
      const fitting = ['09:00', '11:30', '12:30', '16:30'].map(t => at(day, t));
      expect(await slotsOn(a.slug, day)).toEqual(fitting);
      expect(await staffSlots(host, a.id, day)).toEqual(fitting);
      // Another day is untouched.
      expect(await slotsOn(a.slug, addDays(day, 1))).toHaveLength(16);
      expect((await book(a.slug, at(day, '14:00'))).status).toBe(409);
      const hold = (time: string) => visitor().post('/site-api/bookings/hold', {appointment: a.slug, start: at(day, time)});
      expect((await hold('14:00')).status).toBe(409);
      const kept = await hold('12:30');
      expect(kept.json.hold).toEqual(expect.any(String));
      // A time being held only blocks: it starts no new place to fit next to.
      expect(await slotsOn(a.slug, day)).toEqual(['09:00', '11:30', '16:30'].map(t => at(day, t)));
      expect((await book(a.slug, at(day, '11:30'))).status).toBe(201);

      // Staff move the first one: its own time isn't in the way of the new one.
      const row = await db.booking.findFirstOrThrow({where: {email: 'first@example.test'}, select: {id: true}});
      const targets = await host.get(`/site-api/bookings/admin/${row.id}/slots?from=${day}&to=${day}&tz=UTC`);
      const offered = (targets.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
      expect(offered).toEqual(['09:00', '11:00', '12:00', '16:30'].map(t => at(day, t)));
      expect((await host.post(`/site-api/bookings/admin/${row.id}/move`, {start: at(day, '15:00')})).status).toBe(409);
      expect((await host.post(`/site-api/bookings/admin/${row.id}/move`, {start: at(day, '11:00')})).status).toBe(200);
    });

    it('round robin books a time that fits one of its hosts', async () => {
      const day = addDays(today(), 3);
      const ids = [await userId('host@example.test'), await userId('other@example.test')];
      const a = await create(owner, {title: 'Team call', durationMin: 30, slotStepMin: 60, startTimes: 'FIT', assignment: 'ROUND_ROBIN', hosts: ids.map(id => ({userId: id}))});
      const mine = await create(host, {title: 'Solo', slug: 'solo', durationMin: 30, slotStepMin: 30, weeklyHours: allWeek('09:00', '17:00')});
      expect((await book(mine.slug, at(day, '12:00'))).status).toBe(201);
      const offered = await slotsOn(a.slug, day);
      expect(offered).toContain(at(day, '11:30'));
      expect(offered).toContain(at(day, '14:00'));
      expect((await book(a.slug, at(day, '11:30'), 'fit@example.test')).status).toBe(201);
      const got = await db.booking.findFirstOrThrow({where: {email: 'fit@example.test'}, select: {hostId: true}});
      expect(got.hostId).toBe(ids[0]);
    });

    it('refuses a choice it does not know', async () => {
      expect((await host.post('/site-api/appointments/manage', service({startTimes: 'SOMETIMES'}))).status).toBe(422);
    });
  });
});
