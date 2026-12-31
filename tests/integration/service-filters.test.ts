import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {type Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** The services list's filters (host, length, place) against a real Postgres: alone, together, page by page, and never past the viewer's own scope. */

const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own'];
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '09:00', end: '17:00'}));

async function giveRole(email: string) {
  const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'host'}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: OWN}}, select: {id: true}});
  expect(perms).toHaveLength(OWN.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('the services list filters (integration, real Postgres)', () => {
  let admin: Browser;
  let sara: Browser;
  let bob: Browser;
  let id: Record<'admin' | 'sara' | 'bob', number>;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    [admin, sara, bob] = [await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'), await signedIn(app, 'sara@example.test', undefined, '203.0.113.3'), await signedIn(app, 'bob@example.test', undefined, '203.0.113.4')];
    await owner.get('/site-api/me');
    id = {admin: await userId('admin@example.test'), sara: await userId('sara@example.test'), bob: await userId('bob@example.test')};
    expect((await owner.request('PUT', `/site-api/admin/users/${id.admin}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    for (const name of ['sara', 'bob']) await giveRole(`${name}@example.test`);
    await letHost(id.sara, id.bob);
  }, 60_000);

  const make = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title, durationMin: 30, timezone: 'UTC', status: 'LIVE', weeklyHours: allWeek, ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const list = async (query: string, who = admin) => {
    const res = await who.get(`/site-api/appointments/manage?${query}`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json as {items: {id: number; title: string}[]; nextBefore: number | null};
  };
  const titles = async (query: string, who = admin) => (await list(query, who)).items.map(i => i.title).sort();

  it('by length: any length a service offers counts, and the ends of each range are in one range only', async () => {
    await make('Thirty');
    await make('Thirty-one', {durationMin: 31});
    await make('Sixty', {durationMin: 60});
    await make('Sixty-one', {durationMin: 61});
    await make('Many', {durationMin: 15, durationOptions: [15, 45, 20, 90]});
    expect(await titles('length=SHORT')).toEqual(['Many', 'Thirty']);
    expect(await titles('length=MEDIUM')).toEqual(['Many', 'Sixty', 'Thirty-one']);
    expect(await titles('length=LONG')).toEqual(['Many', 'Sixty-one']);
    // Nothing chosen, or a word nobody knows: the whole list, as before.
    for (const query of ['', 'length=', 'length=HUGE&place=MOON', 'length=toString']) expect(await titles(query)).toHaveLength(5);
  });

  it('by place: any place a service offers counts, and one from before places had rows is read by its old columns', async () => {
    await make('Office', {locations: [{kind: 'IN_PERSON', value: '1 Example Street'}]});
    await make('You call', {locations: [{kind: 'PHONE_INVITEE'}]});
    await make('They call', {locations: [{kind: 'PHONE_HOST', value: '+44 20 7946 0001'}]});
    await make('Room', {locations: [{kind: 'PLATFORM_MEETING'}]});
    await make('Link', {locations: [{kind: 'LINK', value: 'https://meet.example.test/room'}]});
    await make('Both', {locations: [{kind: 'PLATFORM_MEETING'}, {kind: 'IN_PERSON', value: '1 Example Street'}]});
    const old = async (title: string, data: {locationKind: string; meetingUrl: string | null}) => {
      const service = await make(title);
      await db.appointmentLocation.deleteMany({where: {appointmentId: service}});
      await db.appointment.update({where: {id: service}, data, select: {id: true}});
    };
    await old('Old office', {locationKind: 'IN_PERSON', meetingUrl: null});
    await old('Old room', {locationKind: 'ONLINE', meetingUrl: null});
    await old('Old link', {locationKind: 'ONLINE', meetingUrl: 'https://meet.example.test/old'});
    expect(await titles('place=IN_PERSON')).toEqual(['Both', 'Office', 'Old office']);
    expect(await titles('place=PHONE')).toEqual(['They call', 'You call']);
    expect(await titles('place=ROOM')).toEqual(['Both', 'Old room', 'Room']);
    expect(await titles('place=LINK')).toEqual(['Link', 'Old link']);
  });

  it('by host: their own and the ones they share; somebody else than theirs is a 404 for a host', async () => {
    await make('Of Sara', {hostId: id.sara});
    await make('Of Bob', {hostId: id.bob});
    await make('Shared', {hostId: id.admin, assignment: 'ROUND_ROBIN', hosts: [{userId: id.sara}, {userId: id.bob}]});
    expect(await titles(`hostId=${id.sara}`)).toEqual(['Of Sara', 'Shared']);
    expect(await titles(`hostId=${id.bob}`)).toEqual(['Of Bob', 'Shared']);
    // Sara sees her own only, whatever she asks for.
    expect(await titles('', sara)).toEqual(['Of Sara']);
    expect(await titles(`hostId=${id.sara}`, sara)).toEqual(['Of Sara']);
    expect(await titles('length=SHORT', sara)).toEqual(['Of Sara']);
    expect((await sara.get(`/site-api/appointments/manage?hostId=${id.bob}`)).status).toBe(404);
    for (const bad of ['0', '-1', 'abc', '1.5']) expect((await admin.get(`/site-api/appointments/manage?hostId=${bad}`)).status, bad).toBe(404);
    // An admin of a team: its people, and still nobody else.
    const team = await admin.post('/site-api/groups', {name: 'Sales', members: [{userId: id.bob, isAdmin: true}, {userId: id.sara, isAdmin: false}]});
    expect(team.status, JSON.stringify(team.json)).toBe(201);
    expect(await titles(`hostId=${id.sara}`, bob)).toEqual(['Of Sara']);
    expect((await bob.get(`/site-api/appointments/manage?hostId=${id.admin}`)).status).toBe(404);
  });

  it('all together, with the older filters, and page by page', async () => {
    const office = {locations: [{kind: 'IN_PERSON', value: '1 Example Street'}], hostId: id.sara, durationMin: 45};
    await make('Haircut', office);
    await make('Haircut draft', {...office, status: 'DRAFT'});
    await make('Haircut of Bob', {...office, hostId: id.bob});
    await make('Haircut short', {...office, durationMin: 20});
    await make('Haircut online', {...office, locations: [{kind: 'PLATFORM_MEETING'}]});
    await make('Colour', office);
    const all = `hostId=${id.sara}&length=MEDIUM&place=IN_PERSON`;
    expect(await titles(`${all}&status=LIVE&search=hair`)).toEqual(['Haircut']);
    expect(await titles(`${all}&type=ONE_OFF`)).toEqual([]);

    // 22 more that match, each followed by one that doesn't.
    const {createdBy} = await db.appointment.findFirstOrThrow({where: {title: 'Haircut'}, select: {createdBy: true}});
    for (let i = 0; i < 22; i++) {
      await db.appointment.create({data: {title: `Page ${i}`, slug: `page-${i}`, durationMin: 45, hostId: id.sara, createdBy, locations: {create: {position: 0, kind: 'IN_PERSON', value: 'Here'}}}, select: {id: true}});
      await db.appointment.create({data: {title: `Not ${i}`, slug: `not-${i}`, durationMin: 90, hostId: id.sara, createdBy, locations: {create: {position: 0, kind: 'IN_PERSON', value: 'Here'}}}, select: {id: true}});
    }
    const first = await list(`${all}&search=page`);
    expect(first.items).toHaveLength(20);
    const second = await list(`${all}&search=page&before=${first.nextBefore}`);
    expect(second.items).toHaveLength(2);
    expect(second.nextBefore).toBeNull();
    expect(new Set([...first.items, ...second.items].map(i => i.id)).size).toBe(22);
  });
});
