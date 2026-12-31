import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Round robin and collective against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.1): the
 * pool, who gets each meeting, races over many hosts with no deadlock, a collective meeting holding
 * every host, the counts, and who may see and change what.
 */

const today = () => new Date().toISOString().slice(0, 10);
const day = (days = 2) => addDays(today(), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Team call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'team-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const book = (over: Record<string, unknown> = {}) => visitor().post('/site-api/bookings', guest({email: `g${ip}@example.test`, ...over}));

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

/** The free starts of an appointment on one day (UTC). */
async function startsOn(slug: string, on = day()): Promise<string[]> {
  const res = await new Browser(app, '192.0.2.200').get(`/site-api/appointments/${slug}/slots?from=${on}&to=${on}&tz=UTC`);
  expect(res.status).toBe(200);
  return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
}

const manageToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  const token = mail?.path?.split('/')[3];
  if (!token) throw new Error(`no confirmation email to ${to}`);
  return token;
};

async function deadlocks(): Promise<number> {
  await db.$executeRaw`SELECT pg_stat_clear_snapshot()`;
  const [row] = await db.$queryRaw<{n: bigint}[]>`SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()`;
  return Number(row!.n);
}

const standings = async (appointmentId: number) =>
  new Map(
    (await db.appointmentHost.findMany({where: {appointmentId}, select: {userId: true, rrCount: true}})).map(h => [h.userId, h.rrCount])
  );

describe.skipIf(!DATABASE_URL)('round robin and collective (integration, real Postgres)', () => {
  let admin: Browser;
  let host: Browser;
  let other: Browser;
  /** Five pool hosts: host@, other@ (signed in) and three more. */
  let pool: number[];

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own', 'site:host_profile:manage_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'host', own);
    await db.user.createMany({data: [3, 4, 5].map(n => ({email: `p${n}@example.test`, passwordHash: 'x', name: `Pool ${n}`}))});
    pool = [await userId('host@example.test'), await userId('other@example.test'), ...(await Promise.all([3, 4, 5].map(n => userId(`p${n}@example.test`))))];
  });

  const makePool = async (over: Record<string, unknown> = {}, hosts: {userId: number; share?: number}[] = pool.map(userId => ({userId}))) => {
    const made = await admin.post('/site-api/appointments/manage', appointment({assignment: 'ROUND_ROBIN', hosts, ...over}));
    expect(made.status).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };

  it('the activity log says the hosts changed only when they did', async () => {
    const id = await makePool();
    const lines = () => db.auditEvent.count({where: {action: 'appointment_pool_changed'}});
    const save = async (body: Record<string, unknown>) => expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, body)).status).toBe(200);
    // The form sends its hosts on every save.
    await save({title: 'New name', hosts: [...pool].reverse().map(userId => ({userId}))});
    expect(await lines()).toBe(0);
    await save({hosts: pool.map((userId, i) => ({userId, priority: i ? 3 : 5}))});
    expect(await lines()).toBe(1);
    await save({hosts: pool.slice(1).map(userId => ({userId}))});
    expect(await lines()).toBe(2);
  });

  it('50 people racing for one round-robin slot over 5 hosts: 5 bookings, one per host, no deadlock', async () => {
    const id = await makePool();
    expect(await startsOn('team-call')).toContain(slot());
    const before = await deadlocks();
    const results = await Promise.all(Array.from({length: 50}, () => book()));
    const statuses = results.map(r => r.status);
    expect(statuses.filter(s => s === 201)).toHaveLength(5);
    expect(statuses.filter(s => s === 409)).toHaveLength(45);
    const rows = await db.bookingHost.findMany({where: {active: true}, select: {hostId: true}});
    expect(rows.map(r => r.hostId).sort()).toEqual([...pool].sort());
    const booked = await db.booking.findMany({where: {status: 'CONFIRMED'}, select: {hostId: true}});
    expect(booked.map(b => b.hostId).sort()).toEqual([...pool].sort());
    expect([...(await standings(id)).values()]).toEqual([1, 1, 1, 1, 1]);
    expect(await startsOn('team-call')).not.toContain(slot());
    expect(await deadlocks()).toBe(before);
  });

  it('round robin and collective racing over the same hosts: no overlap, no deadlock', async () => {
    await makePool({title: 'Team call'});
    const both = await admin.post('/site-api/appointments/manage', appointment({title: 'Panel', assignment: 'COLLECTIVE', hosts: pool.slice(0, 3).reverse().map(userId => ({userId}))}));
    expect(both.status).toBe(201);
    const before = await deadlocks();
    const results = await Promise.all(
      Array.from({length: 50}, (_, i) => (i % 2 ? book() : book({appointment: 'panel', start: slot(i % 4 ? 10 : 11)})))
    );
    expect(results.filter(r => r.status >= 500)).toEqual([]);
    expect(await deadlocks()).toBe(before);
    const rows = await db.bookingHost.findMany({where: {active: true}, select: {hostId: true, blockedFrom: true}});
    const seen = rows.map(r => `${r.hostId}@${r.blockedFrom.toISOString()}`);
    expect(new Set(seen).size).toBe(seen.length);
    expect(results.filter(r => r.status === 201).length).toBeGreaterThanOrEqual(3);
  });

  it('a collective booking holds every host; one host away hides the time', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment({assignment: 'COLLECTIVE', hosts: pool.slice(0, 3).map(userId => ({userId}))}));
    expect(made.status).toBe(201);
    expect(made.json.appointment).toMatchObject({assignment: 'COLLECTIVE'});
    // Time off for the third host at 12:00: the meeting needs everyone.
    await db.busyBlock.create({data: {hostId: pool[2]!, startsAt: new Date(slot(12)), endsAt: new Date(slot(13))}});
    const free = await startsOn('team-call');
    expect(free).toContain(slot(10));
    expect(free).not.toContain(slot(12));
    expect((await book({start: slot(12)})).status).toBe(409);

    expect((await book({email: 'c@example.test'})).status).toBe(201);
    const rows = await db.bookingHost.findMany({where: {active: true}, select: {hostId: true}});
    expect(rows.map(r => r.hostId).sort()).toEqual(pool.slice(0, 3).sort());
    const booking = await db.booking.findFirstOrThrow({select: {id: true, hostId: true}});
    expect(booking.hostId).toBe(pool[0]); // the organizer: highest priority, then lowest id

    // Each of the three is busy at 10:00 for any other appointment: a round robin over them offers nothing.
    await admin.post('/site-api/appointments/manage', appointment({title: 'Any of three', assignment: 'ROUND_ROBIN', hosts: pool.slice(0, 3).map(userId => ({userId}))}));
    expect(await startsOn('any-of-three')).not.toContain(slot(10));
    await admin.post('/site-api/appointments/manage', appointment({title: 'Any of five', assignment: 'ROUND_ROBIN', hosts: pool.map(userId => ({userId}))}));
    expect(await startsOn('any-of-five')).toContain(slot(10));

    // Every host hears about it; every host sees it in their list; a host outside it doesn't.
    const notices = emails.filter(e => e.subject?.startsWith('New booking'));
    expect(new Set(notices.map(e => e.to))).toEqual(new Set(['host@example.test', 'other@example.test', 'p3@example.test']));
    const mine = await other.get('/site-api/bookings/admin?when=upcoming');
    expect((mine.json.items as {id: number; hosts: {id: number}[]}[]).map(b => b.id)).toEqual([booking.id]);
    expect((mine.json.items as {hosts: {id: number}[]}[])[0]!.hosts.map(h => h.id).sort()).toEqual(pool.slice(0, 3).sort());
    await db.appointmentHost.deleteMany({where: {userId: pool[1]}});
    await db.bookingHost.deleteMany({where: {hostId: pool[1]}});
    expect((await other.get(`/site-api/bookings/admin/${booking.id}`)).status).toBe(404);
  });

  it('priority first, then the host given a meeting least recently; a cancel gives the count back', async () => {
    const id = await makePool({}, pool.map((userId, i) => ({userId, priority: i === 4 ? 5 : 3})));
    expect((await book({start: slot(9)})).status).toBe(201);
    expect((await db.booking.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(pool[4]);
    // The top host again (priority beats recency), then the four others, each once.
    expect((await book({start: slot(10)})).status).toBe(201);
    await db.appointmentHost.update({where: {appointmentId_userId: {appointmentId: id, userId: pool[4]!}}, data: {active: false}});
    await db.appointmentHost.updateMany({where: {appointmentId: id}, data: {rrCount: 0, lastAssignedAt: null}});
    for (const hour of [11, 12, 13, 14]) expect((await book({start: slot(hour), email: `h${hour}@example.test`})).status).toBe(201);
    const later = await db.booking.findMany({where: {startsAt: {gte: new Date(slot(11))}}, select: {hostId: true}});
    expect(new Set(later.map(b => b.hostId))).toEqual(new Set(pool.slice(0, 4)));

    const theirs = await db.booking.findFirstOrThrow({where: {email: 'h14@example.test'}, select: {hostId: true}});
    expect((await standings(id)).get(theirs.hostId!)).toBe(1);
    expect((await visitor().post(`/site-api/bookings/by-token/${manageToken('h14@example.test')}/cancel`)).status).toBe(200);
    expect((await standings(id)).get(theirs.hostId!)).toBe(0);
  });

  it('equal distribution: a host 3 meetings ahead is skipped until the others catch up', async () => {
    const id = await makePool({rrMode: 'EQUAL'}, pool.slice(0, 2).map(userId => ({userId, priority: userId === pool[0] ? 5 : 1})));
    await db.appointmentHost.update({where: {appointmentId_userId: {appointmentId: id, userId: pool[0]!}}, data: {rrCount: 3}});
    expect((await book()).status).toBe(201);
    expect((await db.booking.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(pool[1]);
    // Now 3 vs 1: the top-priority host counts again.
    expect((await book({start: slot(12)})).status).toBe(201);
    expect((await db.booking.findFirstOrThrow({where: {startsAt: new Date(slot(12))}, select: {hostId: true}})).hostId).toBe(pool[0]);
  });

  it('by share: a host with three parts of four gets three meetings of four; a new share keeps the counts', async () => {
    const id = await makePool({rrMode: 'SHARE'}, [
      {userId: pool[0]!, share: 75},
      {userId: pool[1]!, share: 25},
    ]);
    for (const hour of [8, 9, 10, 11, 12, 13, 14, 15]) expect((await book({start: slot(hour)})).status).toBe(201);
    const counts = await standings(id);
    expect([counts.get(pool[0]!), counts.get(pool[1]!)]).toEqual([6, 2]);
    // The other one is away: their part goes to whoever is free, nobody is turned down.
    await db.busyBlock.create({data: {hostId: pool[0]!, startsAt: new Date(slot(17)), endsAt: new Date(slot(20))}});
    for (const hour of [17, 18, 19]) expect((await book({start: slot(hour)})).status).toBe(201);
    expect((await standings(id)).get(pool[1]!)).toBe(5);
    const edited = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts: [{userId: pool[0], share: 10}, {userId: pool[1], share: 90}]});
    expect((edited.json.appointment as {rrMode: string; hosts: {share: number; rrCount: number}[]}).hosts.map(h => [h.share, h.rrCount])).toEqual([[10, 6], [90, 5]]);
    // 11 meetings, 90% of them theirs: they are far behind now.
    expect((await book({start: slot(21)})).status).toBe(201);
    expect((await standings(id)).get(pool[1]!)).toBe(6);
    const wrong = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts: [{userId: pool[0], share: 0}]});
    expect([wrong.status, Object.keys(wrong.json.fields as object)]).toEqual([422, ['hosts']]);
  });

  it('a reschedule keeps the host when free, else hands the meeting (and the count) on', async () => {
    const id = await makePool({}, pool.slice(0, 2).map(userId => ({userId})));
    expect((await book({email: 'r@example.test'})).status).toBe(201);
    const first = (await db.booking.findFirstOrThrow({select: {hostId: true}})).hostId!;
    const second = pool.slice(0, 2).find(h => h !== first)!;
    const token = manageToken('r@example.test');
    expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(11)})).status).toBe(200);
    expect((await db.booking.findFirstOrThrow({where: {email: 'r@example.test'}, select: {hostId: true}})).hostId).toBe(first);

    // Its host gets time off at 14:00: the meeting moves to the other host, and so does the count.
    await db.busyBlock.create({data: {hostId: first, startsAt: new Date(slot(14)), endsAt: new Date(slot(15))}});
    expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    expect((await db.booking.findFirstOrThrow({where: {email: 'r@example.test'}, select: {hostId: true}})).hostId).toBe(second);
    const rows = await db.bookingHost.findMany({where: {active: true}, select: {hostId: true}});
    expect(rows.map(r => r.hostId)).toEqual([second]);
    const counts = await standings(id);
    expect([counts.get(first), counts.get(second)]).toEqual([0, 1]);
  });

  it('counts start over when the pool changes, not when only a priority does', async () => {
    const id = await makePool({}, pool.slice(0, 2).map(userId => ({userId})));
    expect((await book()).status).toBe(201);
    expect([...(await standings(id)).values()].sort()).toEqual([0, 1]);
    const priorities = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts: pool.slice(0, 2).map(userId => ({userId, priority: 4}))});
    expect(priorities.status).toBe(200);
    expect([...(await standings(id)).values()].sort()).toEqual([0, 1]);
    const grown = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts: pool.slice(0, 3).map(userId => ({userId}))});
    expect(grown.status).toBe(200);
    expect([...(await standings(id)).values()]).toEqual([0, 0, 0]);
    expect((grown.json.appointment as {hosts: {userId: number}[]}).hosts).toHaveLength(3);
    // A cancel of a meeting counted before the change doesn't take anyone below zero, or off the new count.
    expect((await visitor().post(`/site-api/bookings/by-token/${manageToken(`g${ip - 1}@example.test`)}/cancel`)).status).toBe(200);
    expect([...(await standings(id)).values()]).toEqual([0, 0, 0]);
  });

  it('the pool rules: one seat, an active host, someone else only with manage, the host page', async () => {
    const group = await admin.post('/site-api/appointments/manage', appointment({assignment: 'ROUND_ROBIN', capacity: 3, hosts: [{userId: pool[0]}]}));
    expect(group.status).toBe(422);
    expect(Object.keys(group.json.fields as object)).toEqual(['capacity']);
    const empty = await admin.post('/site-api/appointments/manage', appointment({assignment: 'COLLECTIVE', hosts: [{userId: pool[0], active: false}]}));
    expect(Object.keys(empty.json.fields as object)).toEqual(['hosts']);
    const single = await admin.post('/site-api/appointments/manage', appointment({hosts: [{userId: pool[0]}]}));
    expect(Object.keys(single.json.fields as object)).toEqual(['hosts']);

    // manage_own: a pool of only me is fine; anyone else needs site:appointment:manage.
    const others = await host.post('/site-api/appointments/manage', appointment({assignment: 'ROUND_ROBIN', hosts: [{userId: pool[0]}, {userId: pool[1]}]}));
    expect(others.status).toBe(403);
    const mine = await host.post('/site-api/appointments/manage', appointment({title: 'Solo pool', assignment: 'ROUND_ROBIN', hosts: [{userId: pool[0]}]}));
    expect(mine.status).toBe(201);

    // A pool member's host page lists the appointment; the public answer names no one for round robin.
    await makePool();
    expect((await other.request('PUT', '/site-api/hosts/manage', {slug: 'other-host', timezone: 'UTC'})).status).toBe(200);
    const page = await new Browser(app, '192.0.2.50').get('/site-api/hosts/other-host');
    expect((page.json.host as {appointments: {slug: string}[]}).appointments.map(a => a.slug)).toEqual(['team-call']);
    const read = await new Browser(app, '192.0.2.51').get('/site-api/appointments/team-call');
    expect(read.json.appointment).toMatchObject({assignment: 'ROUND_ROBIN', host: null});
  });
});
