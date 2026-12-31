import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Reusable schedules and host time off against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md
 * step 1.2): a schedule LINKED by several appointments (editing it changes every one, cached views
 * included), time off blocking every appointment of its host (slots, booking and rescheduling), who
 * may see and change whose (another host gets 404), and a schedule in use that can't be deleted.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = (start: string, end: string) => Array.from({length: 7}, (_, weekday) => ({weekday, start, end}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek('00:00', '24:00'),
  questions: [],
  ...over,
});
const schedule = (over: Record<string, unknown> = {}) => ({name: 'Mornings', timezone: 'UTC', weeklyHours: allWeek('09:00', '12:00'), dateOverrides: [], ...over});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

/** The free starts of an appointment on one day (UTC), as a visitor sees them. */
async function startsOn(slug: string, day: string): Promise<string[]> {
  const res = await new Browser(app, '192.0.2.200').get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`);
  expect(res.status).toBe(200);
  return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
}

const manageToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  const token = mail?.path?.split('/')[3];
  if (!token) throw new Error(`no confirmation email to ${to}`);
  return token;
};

const HOST_CODENAMES = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

describe.skipIf(!DATABASE_URL)('schedules and time off (integration, real Postgres)', () => {
  let admin: Browser;
  let member: Browser;
  let host: Browser;
  let other: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('host@example.test', 'host', HOST_CODENAMES);
    await giveRole('other@example.test', 'host', HOST_CODENAMES);
  });

  it('a schedule shared by two appointments: editing it changes both, cached views included', async () => {
    const created = await host.post('/site-api/schedules', schedule());
    expect(created.status).toBe(201);
    const s = created.json.schedule as {id: number; isDefault: boolean; appointmentCount: number};
    expect(s).toMatchObject({isDefault: true, appointmentCount: 0});
    const a = await host.post('/site-api/appointments/manage', appointment({title: 'Intro call', scheduleId: s.id, weeklyHours: undefined}));
    const b = await host.post('/site-api/appointments/manage', appointment({title: 'Deep dive', scheduleId: s.id, weeklyHours: undefined}));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.json.appointment).toMatchObject({scheduleId: s.id});

    const day = addDays(today(), 2);
    // Read (and cache) both public views: the schedule's mornings, not the appointments' own hours.
    for (const slug of ['intro-call', 'deep-dive']) {
      const starts = await startsOn(slug, day);
      expect(starts).toContain(slot(9));
      expect(starts).not.toContain(slot(14));
    }
    expect(((await host.get('/site-api/schedules')).json.items as {appointmentCount: number}[])[0]!.appointmentCount).toBe(2);

    const edited = await host.request('PATCH', `/site-api/schedules/${s.id}`, {weeklyHours: allWeek('14:00', '17:00'), timezone: 'UTC'});
    expect(edited.status).toBe(200);
    for (const slug of ['intro-call', 'deep-dive']) {
      const starts = await startsOn(slug, day);
      expect(starts).toContain(slot(14));
      expect(starts).not.toContain(slot(9));
    }
    // The booking checks the new hours too: off the schedule's grid is refused, on it is taken.
    const off = await new Browser(app, '198.51.100.10').post('/site-api/bookings', guest({start: slot(9)}));
    expect(off.status).toBe(409);
    expect(off.json.error).toBe('slot_unavailable');
    expect((await new Browser(app, '198.51.100.11').post('/site-api/bookings', guest({start: slot(14)}))).status).toBe(201);

    // A schedule's zone applies to every appointment using it: 14:00 in Dhaka is 08:00 UTC.
    expect((await host.request('PATCH', `/site-api/schedules/${s.id}`, {timezone: 'Asia/Dhaka'})).status).toBe(200);
    expect(await startsOn('deep-dive', day)).toContain(slot(8));

    // Unlinked, an appointment is back on its own hours (kept as they were).
    const id = (b.json.appointment as {id: number}).id;
    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {scheduleId: null})).status).toBe(200);
    expect(await startsOn('deep-dive', day)).toEqual([]);
    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {weeklyHours: allWeek('00:00', '24:00')})).status).toBe(200);
    expect(await startsOn('deep-dive', day)).toContain(slot(9));
  });

  it("time off blocks every appointment of that host, for booking and rescheduling; other hosts' stay open", async () => {
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Intro call'}))).status).toBe(201);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Deep dive', durationMin: 30}))).status).toBe(201);
    expect((await admin.post('/site-api/appointments/manage', appointment({title: 'Admin call'}))).status).toBe(201);
    const visitor = new Browser(app, '198.51.100.20');
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);
    const token = manageToken('maria@example.test');

    const offDay = addDays(today(), 3);
    const added = await host.post('/site-api/time-off', {startsAt: `${offDay}T00:00:00Z`, endsAt: `${addDays(offDay, 1)}T00:00:00Z`, note: 'Holiday'});
    expect(added.status).toBe(201);
    const block = added.json.timeOff as {id: number; hostId: number; note: string};
    expect(block).toMatchObject({hostId: await userId('host@example.test'), note: 'Holiday'});

    expect(await startsOn('intro-call', offDay)).toEqual([]);
    expect(await startsOn('deep-dive', offDay)).toEqual([]);
    expect((await startsOn('admin-call', offDay)).length).toBeGreaterThan(0);
    expect(await startsOn('intro-call', addDays(today(), 2))).toContain(slot(14));

    const booked = await new Browser(app, '198.51.100.21').post('/site-api/bookings', guest({appointment: 'deep-dive', start: slot(10, 3), email: 'b@example.test'}));
    expect(booked.status).toBe(409);
    expect(booked.json.error).toBe('slot_unavailable');
    const moved = await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(10, 3)});
    expect(moved.status).toBe(409);
    expect(moved.json.error).toBe('slot_unavailable');
    // A booking that ENDS where the time off starts is fine; one that reaches into it isn't.
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(23, 2)})).status).toBe(200);
    expect((await new Browser(app, '198.51.100.22').post('/site-api/bookings', guest({appointment: 'admin-call', start: slot(10, 3), email: 'c@example.test'}))).status).toBe(201);

    // Listed for its host, moved, then deleted: the day opens again.
    const list = await host.get('/site-api/time-off');
    expect(list.status).toBe(200);
    expect((list.json.items as {id: number}[]).map(t => t.id)).toEqual([block.id]);
    const shorter = await host.request('PATCH', `/site-api/time-off/${block.id}`, {endsAt: `${offDay}T12:00:00Z`});
    expect(shorter.status).toBe(200);
    expect(await startsOn('intro-call', offDay)).toContain(`${offDay}T12:00:00.000Z`);
    expect((await host.request('PATCH', `/site-api/time-off/${block.id}`, {endsAt: `${offDay}T00:00:00Z`})).status).toBe(422);
    expect((await host.delete(`/site-api/time-off/${block.id}`)).status).toBe(200);
    expect(await startsOn('intro-call', offDay)).toContain(`${offDay}T10:00:00.000Z`);
  });

  it('another host gets 404 for a schedule or time off that is not theirs; staff with manage see every host', async () => {
    const s = (await host.post('/site-api/schedules', schedule())).json.schedule as {id: number};
    const t = (await host.post('/site-api/time-off', {startsAt: slot(9, 5), endsAt: slot(17, 5)})).json.timeOff as {id: number};
    const hostId = await userId('host@example.test');

    expect((await other.get(`/site-api/schedules/${s.id}`)).status).toBe(404);
    expect((await other.request('PATCH', `/site-api/schedules/${s.id}`, {name: 'Mine now'})).status).toBe(404);
    expect((await other.delete(`/site-api/schedules/${s.id}`)).status).toBe(404);
    expect((await other.get(`/site-api/schedules?ownerId=${hostId}`)).status).toBe(404);
    expect((await other.post('/site-api/schedules', {...schedule(), ownerId: hostId})).status).toBe(404);
    expect((await other.get(`/site-api/time-off?hostId=${hostId}`)).status).toBe(404);
    expect((await other.request('PATCH', `/site-api/time-off/${t.id}`, {note: 'x'})).status).toBe(404);
    expect((await other.delete(`/site-api/time-off/${t.id}`)).status).toBe(404);
    expect((await other.post('/site-api/time-off', {hostId, startsAt: slot(9, 6), endsAt: slot(17, 6)})).status).toBe(404);
    // Their own lists are empty; nothing of the host's leaks.
    expect((await other.get('/site-api/schedules')).json.items).toEqual([]);
    expect((await other.get('/site-api/time-off')).json.items).toEqual([]);
    // Nor can they link the host's schedule to their own appointment.
    const linked = await other.post('/site-api/appointments/manage', appointment({title: 'Theirs', scheduleId: s.id}));
    expect(linked.status).toBe(422);
    expect(Object.keys(linked.json.fields as object)).toEqual(['scheduleId']);
    // No schedule permission at all: refused outright.
    expect((await member.get('/site-api/schedules')).status).toBe(403);
    expect((await member.post('/site-api/time-off', {startsAt: slot(9, 5), endsAt: slot(17, 5)})).status).toBe(403);
    // Nothing changed.
    expect(await db.availabilitySchedule.findUniqueOrThrow({where: {id: s.id}, select: {name: true}})).toEqual({name: 'Mornings'});
    expect(await db.busyBlock.count()).toBe(1);

    // Staff (`site:schedule:manage`) see and change any host's.
    expect((await admin.get(`/site-api/schedules?ownerId=${hostId}`)).json.items).toHaveLength(1);
    expect((await admin.get(`/site-api/time-off?hostId=${hostId}`)).json.items).toHaveLength(1);
    expect((await admin.request('PATCH', `/site-api/schedules/${s.id}`, {name: 'Set by staff'})).status).toBe(200);
    const forHost = await admin.post('/site-api/schedules', {...schedule({name: 'Afternoons'}), ownerId: hostId});
    expect(forHost.status).toBe(201);
    expect(forHost.json.schedule).toMatchObject({ownerId: hostId, isDefault: false});
  });

  it('a schedule in use cannot be deleted (409); unused it can, and the default passes to the next', async () => {
    const first = (await host.post('/site-api/schedules', schedule({name: 'First'}))).json.schedule as {id: number; isDefault: boolean};
    const second = (await host.post('/site-api/schedules', schedule({name: 'Second'}))).json.schedule as {id: number; isDefault: boolean};
    expect([first.isDefault, second.isDefault]).toEqual([true, false]);
    const a = await host.post('/site-api/appointments/manage', appointment({scheduleId: first.id}));
    const id = (a.json.appointment as {id: number}).id;

    const refused = await host.delete(`/site-api/schedules/${first.id}`);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('schedule_in_use');
    expect(await db.availabilitySchedule.count()).toBe(2);

    // The default can't be switched off; another one is made the default instead.
    expect((await host.request('PATCH', `/site-api/schedules/${first.id}`, {isDefault: false})).status).toBe(422);
    expect((await host.request('PATCH', `/site-api/schedules/${second.id}`, {isDefault: true})).status).toBe(200);
    const defaults = await db.availabilitySchedule.findMany({where: {isDefault: true}, select: {id: true}});
    expect(defaults).toEqual([{id: second.id}]);

    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {scheduleId: second.id})).status).toBe(200);
    expect((await host.delete(`/site-api/schedules/${first.id}`)).status).toBe(200);
    expect((await host.delete(`/site-api/schedules/${second.id}`)).status).toBe(409);
    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {scheduleId: null})).status).toBe(200);
    const third = (await host.post('/site-api/schedules', schedule({name: 'Third'}))).json.schedule as {id: number; isDefault: boolean};
    expect(third.isDefault).toBe(false);
    // Deleting the default hands it on.
    expect((await host.delete(`/site-api/schedules/${second.id}`)).status).toBe(200);
    expect(await db.availabilitySchedule.findUniqueOrThrow({where: {id: third.id}, select: {isDefault: true}})).toEqual({isDefault: true});
    // A schedule's hours go with it; the appointment keeps its own.
    expect(await db.weeklyHours.count({where: {scheduleId: second.id}})).toBe(0);
    expect(await db.weeklyHours.count({where: {appointmentId: id}})).toBe(7);
  });

  it('the default deleted while others are saved: nobody waits for ever, and one default is left', async () => {
    for (let round = 0; round < 5; round++) {
      const made: number[] = [];
      for (const name of ['A', 'B', 'C']) made.push(((await host.post('/site-api/schedules', schedule({name: `${name}${round}`}))).json.schedule as {id: number}).id);
      const last = made[2]!;
      expect((await host.request('PATCH', `/site-api/schedules/${last}`, {isDefault: true})).status).toBe(200);
      const answers = await Promise.all([host.delete(`/site-api/schedules/${last}`), ...made.slice(0, 2).map(id => host.request('PATCH', `/site-api/schedules/${id}`, {timezone: 'UTC', isDefault: true}))]);
      expect(answers[0]!.status).toBe(200);
      // 409: the other one took the default in the same moment. Never a 500, a deadlock.
      for (const saved of answers.slice(1)) expect([200, 409]).toContain(saved.status);
      expect(await db.availabilitySchedule.count({where: {isDefault: true}})).toBe(1);
    }
  });

  it('one host never has two schedules of the same name; another host may', async () => {
    const usual = (await host.post('/site-api/schedules', schedule({name: 'Usual'}))).json.schedule as {id: number};
    const again = await host.post('/site-api/schedules', schedule({name: ' usual '}));
    expect([again.status, again.json.fields]).toEqual([422, {name: expect.any(String)}]);
    const second = (await host.post('/site-api/schedules', schedule({name: 'Second'}))).json.schedule as {id: number};
    expect((await host.request('PATCH', `/site-api/schedules/${second.id}`, {name: 'USUAL'})).status).toBe(422);
    expect((await host.request('PATCH', `/site-api/schedules/${usual.id}`, {name: 'USUAL'})).status).toBe(200);
    expect((await other.post('/site-api/schedules', schedule({name: 'Usual'}))).status).toBe(201);
  });

  it('a save made on an older copy is refused, whatever of it changed since; without `seen` nothing is checked', async () => {
    type Read = {id: number; updatedAt: string; dateOverrides: {date: string}[]; trips: unknown[]};
    const {id} = (await host.post('/site-api/schedules', schedule())).json.schedule as Read;
    const read = async () => (await host.get(`/site-api/schedules/${id}`)).json.schedule as Read;
    const patch = (body: object) => host.request('PATCH', `/site-api/schedules/${id}`, body);
    const closed = (days: number) => ({date: addDays(today(), days), closed: true});
    const changes: [string, () => Promise<{status: number}>][] = [
      ['hours', () => patch({weeklyHours: allWeek('10:00', '12:00')})],
      ['dates', () => patch({dateOverrides: [closed(20)]})],
      ['trips', () => patch({trips: [{from: addDays(today(), 5), until: addDays(today(), 6), timezone: 'Asia/Dhaka'}]})],
      ['holidays', () => host.post(`/site-api/schedules/${id}/holidays`, {dates: [addDays(today(), 30)]})],
    ];
    for (const [what, change] of changes) {
      const seen = (await read()).updatedAt;
      expect((await change()).status, what).toBe(200);
      const now = await read();
      const stale = await patch({name: 'Older copy', dateOverrides: [], seen});
      expect([what, stale.status, stale.json.error]).toEqual([what, 409, 'changed']);
      expect(await read()).toEqual(now);
    }
    // Two at once on the same copy: one is kept, the other is told.
    const {updatedAt: seen} = await read();
    const both = await Promise.all([patch({dateOverrides: [closed(40)], seen}), patch({dateOverrides: [closed(41)], seen})]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    // One after the other, each on what the last one answered.
    const mine = both.find(r => r.status === 200)!.json.schedule as Read;
    const next = await patch({name: 'Again', seen: mine.updatedAt});
    expect(next.status).toBe(200);
    expect((await patch({name: 'And again', seen: (next.json.schedule as Read).updatedAt})).status).toBe(200);
    // An API client, or a page from before.
    expect((await patch({name: 'Unchecked'})).status).toBe(200);
  });

  it('checks input: bad hours, zones and times are 422; the time off read and check use the GiST index', async () => {
    expect((await host.post('/site-api/schedules', schedule({name: ''}))).status).toBe(422);
    expect((await host.post('/site-api/schedules', schedule({timezone: 'Mars/Base'}))).status).toBe(422);
    const overlapping = await host.post('/site-api/schedules', schedule({weeklyHours: [{weekday: 1, start: '09:00', end: '12:00'}, {weekday: 1, start: '11:00', end: '13:00'}]}));
    expect(overlapping.status).toBe(422);
    expect(Object.keys(overlapping.json.fields as object)).toEqual(['weeklyHours']);
    expect((await host.post('/site-api/time-off', {startsAt: slot(12, 5), endsAt: slot(9, 5)})).status).toBe(422);
    expect((await host.post('/site-api/time-off', {startsAt: '2020-01-01T00:00:00Z', endsAt: '2020-01-02T00:00:00Z'})).status).toBe(422);
    expect((await host.post('/site-api/time-off', {startsAt: 'tomorrow', endsAt: slot(9, 5)})).status).toBe(422);
    expect((await host.post('/site-api/time-off', {startsAt: slot(9, 5), endsAt: slot(17, 5), note: 'x'.repeat(81)})).status).toBe(422);

    await db.$executeRaw`
      INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "updated_at")
      SELECT g % 300, 1, now() + g * interval '1 hour', now() + g * interval '1 hour' + interval '30 minutes', now()
      FROM generate_series(1, 6000) g`;
    await db.$executeRaw`ANALYZE "busy_blocks"`;
    const from = new Date();
    const to = new Date(Date.now() + 42 * 86_400_000);
    const plan = await db.$queryRaw<{'QUERY PLAN': string}[]>`
      EXPLAIN SELECT "starts_at", "ends_at" FROM "busy_blocks"
      WHERE "host_id" = ${7} AND tstzrange("starts_at", "ends_at") && tstzrange(${from}::timestamptz, ${to}::timestamptz)`;
    const text = plan.map(p => p['QUERY PLAN']).join('\n');
    expect(text).toMatch(/busy_blocks_host_range_idx/);
    expect(text).not.toMatch(/Seq Scan/);
  });
});
