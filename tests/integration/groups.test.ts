import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Teams and their admins (src/server/reach.ts), against a real Postgres. Lena is the admin of Sales, with a host's role;
 * Sara is in Sales and in Support; Bob is only in Support. Each area is tried for what Lena reaches, and for what she must not.
 */

const today = () => new Date().toISOString().slice(0, 10);
const day = (days = 2) => addDays(today(), days);
const slot = (hour: number, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Record<string, unknown> = {}) => ({title: 'Service', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 30, status: 'LIVE', weeklyHours: allWeek, ...over});
const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own', 'site:booking:export_own'];
const key = () => ({'idempotency-key': `groups-${crypto.randomUUID()}`});

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('teams and their admins (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let lena: Browser;
  let sara: Browser;
  let bob: Browser;
  let id: Record<'admin' | 'lena' | 'sara' | 'bob', number>;
  let sales: number;
  let support: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    const people: Browser[] = [];
    for (const [i, name] of ['admin', 'lena', 'sara', 'bob'].entries()) people.push(await signedIn(app, `${name}@example.test`, undefined, `203.0.113.${i + 2}`));
    [admin, lena, sara, bob] = people as [Browser, Browser, Browser, Browser];
    await owner.get('/site-api/me');
    id = {admin: await userId('admin@example.test'), lena: await userId('lena@example.test'), sara: await userId('sara@example.test'), bob: await userId('bob@example.test')};
    expect((await owner.request('PUT', `/site-api/admin/users/${id.admin}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    for (const name of ['lena', 'sara', 'bob']) await giveRole(`${name}@example.test`, 'host', OWN);
    sales = await group('Sales', [[id.lena, true], [id.sara, false]]);
    support = await group('Support', [[id.bob, true], [id.sara, false]]);
    emails.length = 0;
  }, 60_000);

  async function group(name: string, members: [number, boolean][], over: Record<string, unknown> = {}) {
    const made = await admin.post('/site-api/groups', {name, members: members.map(([user, isAdmin]) => ({userId: user, isAdmin})), ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.group as {id: number}).id;
  }
  const make = async (title: string, over: Record<string, unknown> = {}, who = admin) => {
    const made = await who.post('/site-api/appointments/manage', service({title, ...over}));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const book = (who: Browser, appointmentId: number, hour: number, over: Record<string, unknown> = {}) =>
    who.request('POST', '/site-api/bookings/admin', {appointmentId, start: slot(hour), timezone: 'UTC', firstName: `Client${hour}`, lastName: 'Lopez', email: `client${hour}@example.test`, ...over}, key());
  const booked = async (who: Browser, appointmentId: number, hour: number, over: Record<string, unknown> = {}) => {
    const res = await book(who, appointmentId, hour, over);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.id as number;
  };
  const statusOf = async (who: Browser, method: string, path: string, body?: unknown) => (await who.request(method, `/site-api${path}`, body, key())).status;

  /** Everything there is to leak, one booking each. `yes` is Lena's; `no` is not. */
  async function world() {
    const services = {
      // Hers: the team's own, and a member's that is in no team.
      team: await make('Team call', {hostId: id.sara, groupId: sales}),
      loose: await make('Loose call', {hostId: id.sara}),
      // Not hers: a member's work for another team, and other people's.
      other: await make('Support call', {hostId: id.sara, groupId: support}),
      bobs: await make('Bob call', {hostId: id.bob}),
      bobTeam: await make('Bob support', {hostId: id.bob, groupId: support}),
      house: await make('House call'),
    };
    const bookings = {
      team: await booked(admin, services.team, 8),
      loose: await booked(admin, services.loose, 9),
      other: await booked(admin, services.other, 10),
      bobs: await booked(admin, services.bobs, 11),
      bobTeam: await booked(admin, services.bobTeam, 12),
      house: await booked(admin, services.house, 13),
    };
    // Its host has left since: a service with nobody.
    await db.appointment.update({where: {id: services.house}, data: {hostId: null}, select: {id: true}});
    return {services, bookings, yes: ['team', 'loose'] as const, no: ['other', 'bobs', 'bobTeam', 'house'] as const};
  }

  describe('the teams themselves', () => {
    it('only somebody who manages everything makes one; an admin of a team changes nothing about it', async () => {
      expect(await db.auditEvent.count({where: {action: 'group_created'}})).toBe(2);
      for (const who of [lena, sara]) {
        expect(await statusOf(who, 'GET', '/groups')).toBe(403);
        expect(await statusOf(who, 'GET', `/groups/${sales}`)).toBe(403);
        expect(await statusOf(who, 'POST', '/groups', {name: 'Mine', members: [{userId: id.lena, isAdmin: true}]})).toBe(403);
        expect(await statusOf(who, 'PUT', `/groups/${sales}`, {name: 'Sales', members: [{userId: id.lena, isAdmin: true}, {userId: id.bob, isAdmin: false}]})).toBe(403);
        expect(await statusOf(who, 'DELETE', `/groups/${sales}`)).toBe(403);
      }
      // The permission alone is not enough: a team gives its admin bookings, so whoever makes one reaches them all.
      await giveRole('bob@example.test', 'groups-only', ['site:group:manage']);
      expect(await statusOf(bob, 'GET', '/groups')).toBe(200);
      expect(await statusOf(bob, 'POST', '/groups', {name: 'Bobs', members: [{userId: id.bob, isAdmin: true}]})).toBe(403);
      expect(await statusOf(new Browser(app), 'GET', '/groups')).toBe(401);
    });

    it('names its mistakes, keeps addresses apart, and gives its services back when deleted', async () => {
      expect((await admin.post('/site-api/groups', {name: '', slug: 'A', text: 'x'.repeat(501), members: [{userId: 1}, {userId: 1}]})).json.fields).toMatchObject({name: expect.any(String), slug: expect.any(String), text: expect.any(String), members: expect.any(String)});
      expect((await admin.post('/site-api/groups', {name: 'X', members: [{userId: 999_999, isAdmin: false}]})).json.fields).toHaveProperty('members');
      expect((await admin.post('/site-api/groups', {name: 'Sales two', slug: 'sales'})).status).toBe(409);
      const second = await admin.post('/site-api/groups', {name: 'Sales'});
      expect((second.json.group as {slug: string}).slug).toMatch(/^sales-/);
      const service1 = await make('Team call', {hostId: id.sara, groupId: sales});
      expect((await admin.delete(`/site-api/groups/${sales}`)).status).toBe(200);
      expect((await admin.delete(`/site-api/groups/${sales}`)).status).toBe(404);
      expect(await db.appointment.findUniqueOrThrow({where: {id: service1}, select: {groupId: true, status: true, hostId: true}})).toEqual({groupId: null, status: 'LIVE', hostId: id.sara});
      expect((await lena.get('/site-api/groups/mine')).json.items).toEqual([]);
    });

    it('two at once keep one address, and a change is whole', async () => {
      const both = await Promise.all([0, 1].map(() => admin.post('/site-api/groups', {name: 'Night', slug: 'night'})));
      expect(both.map(r => r.status).sort()).toEqual([201, 409]);
      const changed = await admin.request('PUT', `/site-api/groups/${sales}`, {name: 'Sales team', slug: 'sales', text: 'Hello', pageOn: true, members: [{userId: id.sara, isAdmin: false}, {userId: id.lena, isAdmin: true}, {userId: id.bob, isAdmin: false}]});
      expect(changed.json.group).toMatchObject({name: 'Sales team', text: 'Hello', pageOn: true, members: [{userId: id.sara, isAdmin: false, canHost: true}, {userId: id.lena, isAdmin: true}, {userId: id.bob}]});
      expect((await lena.get('/site-api/groups/mine')).json.items).toEqual([{id: sales, name: 'Sales team', members: [{id: id.bob, name: 'bob'}, {id: id.lena, name: 'lena'}, {id: id.sara, name: 'sara'}]}]);
      expect((await sara.get('/site-api/groups/mine')).json.items).toEqual([]);
    });
  });

  describe('what a team’s admin reaches, and what not', () => {
    it('bookings: the list, the calendar, the numbers to look at, and one booking', async () => {
      const w = await world();
      const mine = w.yes.map(k => w.bookings[k]).sort();
      const list = (await lena.get('/site-api/bookings/admin')).json.items as {id: number}[];
      expect(list.map(b => b.id).sort()).toEqual(mine);
      const calendar = JSON.stringify((await lena.get(`/site-api/bookings/admin/calendar?from=${day(0)}&to=${day(6)}&tz=UTC`)).json);
      for (const word of ['Client8', 'Client9']) expect(calendar).toContain(word);
      for (const word of ['Client10', 'Client11', 'Client12', 'Client13', 'Support call', 'Bob']) expect(calendar).not.toContain(word);
      for (const k of w.yes) expect(await statusOf(lena, 'GET', `/bookings/admin/${w.bookings[k]}`)).toBe(200);
      for (const k of w.no) expect(await statusOf(lena, 'GET', `/bookings/admin/${w.bookings[k]}`), k).toBe(404);
      // Asked for by another host or service, the list still holds only hers.
      for (const q of [`hostId=${id.bob}`, `hostId=${id.sara}`, `appointmentId=${w.services.other}`, 'q=client10']) {
        const rows = ((await lena.get(`/site-api/bookings/admin?${q}`)).json.items as {id: number}[] | undefined) ?? [];
        expect(rows.every(r => mine.includes(r.id)), q).toBe(true);
      }
      const seen = (await lena.get(`/site-api/bookings/admin/${w.bookings.team}`)).json.booking;
      expect(seen).toMatchObject({invitee: {email: expect.stringContaining('•')}, canHandOver: true});
      // Sara, no admin, sees what she always saw: all she hosts.
      expect(((await sara.get('/site-api/bookings/admin')).json.items as unknown[]).length).toBe(3);
      expect(((await admin.get('/site-api/bookings/admin')).json.items as unknown[]).length).toBe(6);
    });

    it('booking actions: every one of them is 404 outside the team and changes nothing', async () => {
      const w = await world();
      const before = await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true, status: true, startsAt: true, version: true, hostNote: true, moveAskedAt: true}});
      const actions: [string, string, unknown?][] = [
        ['POST', 'cancel', {}],
        ['POST', 'move', {start: slot(15), version: 0}],
        ['POST', 'approve', {}],
        ['POST', 'decline', {}],
        ['PUT', 'email', {email: 'x@example.test', version: 0}],
        ['POST', 'resend', {}],
        ['POST', 'message', {subject: 'Hi', message: 'Hello there'}],
        ['PUT', 'place', {place: 'https://example.com/x', version: 0}],
        ['POST', 'refunded', {}],
        ['PUT', 'note', {note: 'mine now'}],
        ['POST', 'no-show', {}],
        ['POST', 'attended', {}],
        ['POST', 'cancel-session', {}],
        ['POST', 'meeting/start', {}],
        ['POST', 'ask-move', {message: ''}],
        ['POST', 'guests', {add: ['friend@example.test'], remove: []}],
        ['POST', 'guests/0/no-show', {missed: true}],
        ['GET', 'hosts'],
        ['GET', `slots?from=${day()}&to=${day()}&tz=UTC`],
      ];
      for (const k of w.no) {
        // Past the limit is a 429 for everybody, whatever they ask for: not what is looked at here.
        await db.bookingAttempt.deleteMany();
        for (const [method, path, body] of actions) {
          const status = await statusOf(lena, method, `/bookings/admin/${w.bookings[k]}/${path}`, body);
          // A body that isn't right may be refused first; never carried out, never 403 (which would say it exists).
          expect([404, 422], `${k} ${method} ${path} ${status}`).toContain(status);
        }
      }
      const bulk = await lena.post('/site-api/bookings/admin/bulk', {ids: w.no.map(k => w.bookings[k]), action: 'cancel'});
      expect(bulk.json, JSON.stringify(bulk.json)).toMatchObject({done: 0});
      expect(await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true, status: true, startsAt: true, version: true, hostNote: true, moveAskedAt: true}})).toEqual(before);

      // Hers she can change.
      expect(await statusOf(lena, 'PUT', `/bookings/admin/${w.bookings.loose}/note`, {note: 'Ask about Friday'})).toBe(200);
      expect(await statusOf(lena, 'POST', `/bookings/admin/${w.bookings.team}/cancel`, {})).toBe(200);
      expect((await db.booking.findUniqueOrThrow({where: {id: w.bookings.team}})).status).toBe('CANCELLED');
    });

    it('booking for a client and handing over: her team’s services, to her team’s people', async () => {
      const w = await world();
      const offered = (await lena.get('/site-api/bookings/admin/services')).json;
      const words = JSON.stringify(offered);
      expect(words).toContain('Team call');
      for (const word of ['Support call', 'Bob', 'House']) expect(words).not.toContain(word);
      expect(await statusOf(lena, 'GET', `/bookings/admin/services/${w.services.team}/slots?from=${day()}&to=${day()}&tz=UTC`)).toBe(200);
      for (const k of w.no) {
        expect(await statusOf(lena, 'GET', `/bookings/admin/services/${w.services[k]}/slots?from=${day()}&to=${day()}&tz=UTC`), k).toBe(404);
        expect((await book(lena, w.services[k], 20)).status, k).toBeGreaterThanOrEqual(404);
      }
      await booked(lena, w.services.team, 16);
      // Bob hosts here, but not in her team.
      expect((await book(lena, w.services.team, 17, {hostId: id.bob})).status).toBeGreaterThanOrEqual(400);
      const hosts = (await lena.get(`/site-api/bookings/admin/${w.bookings.team}/hosts`)).json.hosts as {id: number}[];
      expect(hosts.length).toBeGreaterThan(0);
      expect(hosts.some(h => h.id === id.bob)).toBe(false);
      const version = (await db.booking.findUniqueOrThrow({where: {id: w.bookings.team}})).version;
      expect(await statusOf(lena, 'POST', `/bookings/admin/${w.bookings.team}/move`, {start: slot(8), hostId: id.bob, version})).not.toBe(200);
      expect(await statusOf(sara, 'GET', `/bookings/admin/${w.bookings.team}/hosts`)).toBe(403);
      expect((await db.booking.findUniqueOrThrow({where: {id: w.bookings.team}, select: {hosts: true}})).hosts.every(h => h.hostId === id.sara)).toBe(true);
    });

    it('services: the list, one, a change and a delete', async () => {
      const w = await world();
      const list = (await lena.get('/site-api/appointments/manage')).json.items as {id: number}[];
      expect(list.map(a => a.id).sort()).toEqual(w.yes.map(k => w.services[k]).sort());
      for (const k of w.no) {
        const path = `/appointments/manage/${w.services[k]}`;
        expect(await statusOf(lena, 'GET', path), k).toBe(404);
        expect(await statusOf(lena, 'PATCH', path, {title: 'Taken'}), k).toBe(404);
        expect(await statusOf(lena, 'GET', `${path}/upcoming`), k).toBe(404);
        expect([404, 422], k).toContain(await statusOf(lena, 'POST', `${path}/places`, {}));
        expect(await statusOf(lena, 'DELETE', path), k).toBe(404);
      }
      expect(await db.appointment.count({where: {title: 'Taken'}})).toBe(0);
      expect(await db.appointment.count()).toBe(6);
      expect(await statusOf(lena, 'GET', `/appointments/host-limits?hostId=${id.bob}`)).toBe(404);
      expect(await statusOf(lena, 'GET', `/appointments/host-limits?hostId=${id.sara}`)).toBe(200);
      expect(await statusOf(lena, 'PATCH', `/appointments/manage/${w.services.team}`, {title: 'Team chat'})).toBe(200);
      expect(await statusOf(lena, 'PATCH', `/appointments/manage/${w.services.loose}`, {durationMin: 45})).toBe(200);
    });

    it('no more rights: not another team, not another host, not a service with nobody, not somebody else’s hours', async () => {
      const w = await world();
      const path = `/appointments/manage/${w.services.team}`;
      for (const body of [{hostId: id.bob}, {hostId: null}, {groupId: support}, {assignment: 'ROUND_ROBIN', hosts: [{userId: id.sara}, {userId: id.bob}]}]) {
        expect(await statusOf(lena, 'PATCH', path, body), JSON.stringify(body)).toBeGreaterThanOrEqual(400);
      }
      for (const over of [{hostId: id.bob}, {hostId: id.sara, groupId: support}, {hostId: id.bob, groupId: sales}, {hostId: null}, {assignment: 'ROUND_ROBIN', hosts: [{userId: id.bob}]}]) {
        const made = await lena.post('/site-api/appointments/manage', service({title: 'Grab', ...over}));
        // Without a host it may only ever be her own.
        if (made.status === 201) expect(made.json.appointment, JSON.stringify(over)).toMatchObject({host: {id: id.lena}});
        else expect(made.status, JSON.stringify(made.json)).toBeGreaterThanOrEqual(400);
      }
      const bobsHours = (await bob.post('/site-api/schedules', {name: 'Bob', timezone: 'UTC', weeklyHours: allWeek})).json.schedule as {id: number};
      expect(await statusOf(lena, 'PATCH', path, {scheduleId: bobsHours.id})).toBeGreaterThanOrEqual(400);
      expect(await db.appointment.findUniqueOrThrow({where: {id: w.services.team}, select: {hostId: true, groupId: true, scheduleId: true, assignment: true}})).toEqual({hostId: id.sara, groupId: sales, scheduleId: null, assignment: 'SINGLE'});
      // For her own team she may.
      const own = await make('New team call', {hostId: id.sara, groupId: sales}, lena);
      expect(await db.appointment.findUniqueOrThrow({where: {id: own}, select: {hostId: true, groupId: true}})).toEqual({hostId: id.sara, groupId: sales});
      const pool = await make('Shared call', {groupId: sales, assignment: 'ROUND_ROBIN', hosts: [{userId: id.sara}, {userId: id.lena}]}, lena);
      expect(await db.appointmentHost.count({where: {appointmentId: pool}})).toBe(2);
      // Nor any site-wide screen.
      for (const p of ['/admin/users', '/admin/roles', '/api-keys', '/webhooks', '/groups']) expect(await statusOf(lena, 'GET', p), p).toBe(403);
      expect(await statusOf(lena, 'PUT', `/admin/users/${id.lena}/roles`, {roles: ['member', 'admin']})).toBe(403);
      expect(await statusOf(lena, 'POST', `/bookings/admin/${w.bookings.team}/host-no-show`, {missed: true})).toBe(403);
      expect(await statusOf(lena, 'GET', `/bookings/admin/leaving/${id.sara}`)).toBe(403);
    });

    it('hours, time off, calendars and limits: her people’s, nobody else’s', async () => {
      const w = await world();
      const made = async (who: Browser, name: string) => ((await who.post('/site-api/schedules', {name, timezone: 'UTC', weeklyHours: allWeek})).json.schedule as {id: number}).id;
      const [saras, bobs] = [await made(sara, 'Sara'), await made(bob, 'Bob')];
      expect(await statusOf(lena, 'GET', `/schedules?ownerId=${id.sara}`)).toBe(200);
      expect(await statusOf(lena, 'GET', `/schedules/${saras}`)).toBe(200);
      expect(await statusOf(lena, 'PATCH', `/schedules/${saras}`, {name: 'Mornings'})).toBe(200);
      for (const [method, path, body] of [['GET', `/schedules?ownerId=${id.bob}`], ['GET', `/schedules/${bobs}`], ['PATCH', `/schedules/${bobs}`, {name: 'Taken'}], ['DELETE', `/schedules/${bobs}`], ['POST', '/schedules', {name: 'X', timezone: 'UTC', weeklyHours: allWeek, ownerId: id.bob}]] as [string, string, unknown?][]) {
        expect(await statusOf(lena, method, path, body), `${method} ${path}`).toBe(404);
      }

      const off = {startsAt: slot(18), endsAt: slot(19)};
      const bobOff = ((await bob.post('/site-api/time-off', off)).json.timeOff ?? {}) as {id?: number};
      expect(await statusOf(lena, 'POST', '/time-off', {hostId: id.sara, ...off})).toBe(201);
      expect(await statusOf(lena, 'POST', '/time-off', {hostId: id.bob, ...off})).toBe(404);
      expect(await statusOf(lena, 'GET', `/time-off?hostId=${id.bob}`)).toBe(404);
      const bobBlock = await db.busyBlock.findFirstOrThrow({where: {hostId: id.bob}, select: {id: true}});
      expect(bobOff).toBeDefined();
      expect(await statusOf(lena, 'DELETE', `/time-off/${bobBlock.id}`)).toBe(404);
      expect(await statusOf(lena, 'GET', `/calendars?hostId=${id.bob}`)).toBe(404);
      expect(await statusOf(lena, 'GET', `/calendars?hostId=${id.sara}`)).toBe(200);
      // Which bookings a time off would sit on: that Sara has one for another team, never whose.
      const over = JSON.stringify((await lena.get(`/site-api/time-off/bookings?hostId=${id.sara}&startsAt=${encodeURIComponent(slot(0))}&endsAt=${encodeURIComponent(slot(0, 3))}`)).json);
      expect(over).toContain('Client8');
      expect(over).not.toContain('Client10');
      expect(over).not.toContain('Support call');

      expect(await statusOf(lena, 'GET', `/limit-groups?hostId=${id.bob}`)).toBe(404);
      const limits = JSON.stringify((await lena.get(`/site-api/limit-groups?hostId=${id.sara}`)).json);
      expect(limits).toContain('Team call');
      expect(limits).not.toContain('Support call');
      const limit = {services: [w.services.team, w.services.other], maxPerDay: 3};
      expect(await statusOf(lena, 'POST', '/limit-groups', {hostId: id.sara, ...limit})).toBe(422);
      expect(await statusOf(lena, 'POST', '/limit-groups', {hostId: id.sara, services: [w.services.team, w.services.loose], maxPerDay: 3})).toBe(201);
      // One that takes in another team's service is not hers to see or change.
      expect(await statusOf(sara, 'POST', '/limit-groups', limit)).toBe(201);
      const both = await db.limitGroup.findFirstOrThrow({where: {services: {some: {appointmentId: w.services.other}}}, select: {id: true}});
      expect(((await lena.get(`/site-api/limit-groups?hostId=${id.sara}`)).json.items as unknown[]).length).toBe(1);
      expect(await statusOf(lena, 'DELETE', `/limit-groups/${both.id}`)).toBe(404);
      const calendars = JSON.stringify((await lena.get(`/site-api/calendars?hostId=${id.sara}`)).json);
      expect(calendars).not.toContain('Support call');
    });

    it('clients, numbers and files: only from bookings she reaches', async () => {
      const w = await world();
      const people = JSON.stringify((await lena.get('/site-api/contacts')).json);
      for (const word of ['Client8', 'Client9']) expect(people).toContain(word);
      for (const word of ['Client10', 'Client11', 'Client12', 'Client13']) expect(people).not.toContain(word);
      const all = (await admin.get('/site-api/contacts')).json.items as {id: string; name: string}[];
      const handle = (name: string) => encodeURIComponent(all.find(p => JSON.stringify(p).includes(name))!.id);
      for (const name of ['Client10', 'Client11', 'Client12', 'Client13']) {
        expect(await statusOf(lena, 'GET', `/contacts/${handle(name)}`), name).toBe(404);
        expect(await statusOf(lena, 'GET', `/contacts/${handle(name)}/card`), name).toBe(404);
        expect(await statusOf(lena, 'POST', `/contacts/${handle(name)}/notes`, {body: 'x'}), name).toBe(404);
      }
      expect(await statusOf(lena, 'GET', `/contacts/${handle('Client8')}`)).toBe(200);
      expect(await statusOf(lena, 'POST', `/contacts/${handle('Client8')}/erase`)).toBe(403);

      // The numbers: a stranger's host is no host; the team's is.
      expect(await statusOf(lena, 'GET', `/analytics?hostId=${id.bob}`)).toBe(404);
      expect(await statusOf(lena, 'GET', `/analytics?hostId=${id.sara}`)).toBe(200);
      for (const path of ['/analytics', '/analytics/popular-times']) {
        const seen = await lena.get(`/site-api${path}`);
        expect(seen.status, path).toBe(200);
        const text = JSON.stringify(seen.json);
        if (path === '/analytics') expect(text).toContain('Team call');
        for (const word of ['Support call', 'Bob', 'bob', 'House call']) expect(text, `${path} ${word}`).not.toContain(word);
      }

      // What clients said: the visits of the team's services and people, nobody else's.
      for (const [i, name] of [...w.yes, ...w.no].entries()) {
        const visit = {bookingId: w.bookings[name], appointmentId: w.services[name], stars: (w.yes as readonly string[]).includes(name) ? 5 : 1};
        await db.$executeRaw`UPDATE "bookings" SET "starts_at" = now() - make_interval(hours => ${30 + i}), "ends_at" = now() - make_interval(hours => ${30 + i}) + interval '30 minutes' WHERE "id" = ${visit.bookingId}`;
        await db.bookingRating.create({data: visit});
      }
      const said = await lena.get('/site-api/analytics/ratings');
      expect(said.status, JSON.stringify(said.json)).toBe(200);
      expect(said.json.ratings).toMatchObject({average: 5, count: 2, low: 0, hosts: [{id: id.sara, average: 5, count: 2}]});
      expect((said.json.ratings as {services: {name: string}[]}).services.map(s => s.name).sort()).toEqual(['Loose call', 'Team call']);
      expect((await admin.get('/site-api/analytics/ratings')).json.ratings).toMatchObject({count: 6});

      // The file, as built, holds what the list holds, and closes when the team changes.
      const file = await lena.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
      expect(file.status, JSON.stringify(file.json)).toBe(202);
      const made = file.json.export as {id: number; rows: number; status: string};
      expect(made).toMatchObject({status: 'ready', rows: 2});
      expect(await statusOf(lena, 'GET', `/exports/${made.id}/download`)).toBe(200);
      expect((await admin.request('PUT', `/site-api/groups/${sales}`, {name: 'Sales', members: [{userId: id.lena, isAdmin: false}, {userId: id.sara, isAdmin: false}]})).status).toBe(200);
      expect(await statusOf(lena, 'GET', `/exports/${made.id}/download`)).not.toBe(200);
      expect(w.bookings.team).toBeGreaterThan(0);
    });

    it('why a time isn’t offered, automations, single-use links and one-off meetings', async () => {
      const w = await world();
      const why = JSON.stringify((await lena.get('/site-api/why-not/services')).json);
      expect(why).toContain('Team call');
      for (const word of ['Support call', 'Bob', 'House']) expect(why).not.toContain(word);
      const ask = (a: number) => `/why-not?service=${a}&start=${encodeURIComponent(slot(10))}`;
      for (const k of w.no) expect(await statusOf(lena, 'GET', ask(w.services[k])), k).not.toBe(200);
      const answer = await lena.get(`/site-api${ask(w.services.team)}`);
      // Sara is busy at ten with another team's client: said, without the name or the title.
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
      expect(answer.json).toMatchObject({offered: false, hosts: [{id: id.sara, reasons: [{kind: 'clash', things: [{kind: 'booking', title: null, name: null}]}]}]});
      expect(JSON.stringify(answer.json)).not.toContain('Client10');
      expect(JSON.stringify(answer.json)).not.toContain('Support call');

      const rule = (appointmentId: number | null) => ({appointmentId, trigger: 'before_start', offsetMin: 60, recipient: 'guest', subject: 'Soon', body: 'See you'});
      for (const target of [...w.no.map(k => w.services[k]), null]) expect(await statusOf(lena, 'POST', '/automations', rule(target)), String(target)).toBeGreaterThanOrEqual(400);
      expect(await statusOf(lena, 'POST', '/automations', rule(w.services.team))).toBe(201);
      const rules = JSON.stringify((await lena.get('/site-api/automations')).json);
      expect(rules).not.toContain('Support call');

      for (const k of w.no) {
        expect(await statusOf(lena, 'POST', '/one-off-links', {appointmentId: w.services[k]}), k).toBe(404);
        const link = await admin.post('/site-api/one-off-links', {appointmentId: w.services[k]});
        expect(await statusOf(lena, 'DELETE', `/one-off-links/${(link.json.link as {id: number}).id}`), k).toBe(404);
        expect(await statusOf(lena, 'GET', `/one-off-links?appointmentId=${w.services[k]}`), k).toBe(404);
      }
      expect(await statusOf(lena, 'POST', '/one-off-links', {appointmentId: w.services.team})).toBe(201);
      const meeting = (hostId: number) => ({title: 'Catch up', durationMin: 30, location: {kind: 'PHONE_HOST', value: '+442079460000'}, hostId, timezone: 'UTC', lastDay: day(10)});
      expect(await statusOf(lena, 'POST', '/one-off-meetings', meeting(id.bob))).toBe(403);
      expect(await db.appointment.count({where: {title: 'Catch up'}})).toBe(0);
      expect(await statusOf(lena, 'POST', '/one-off-meetings', meeting(id.sara))).toBe(201);
    });

    it('waiting lists, polls and visits booked together: her team’s, and nothing of anybody else’s', async () => {
      const w = await world();
      await db.appointment.updateMany({data: {waitMin: 30}});
      const waits = async (appointmentId: number) =>
        (await db.waitlistEntry.create({data: {appointmentId, name: 'Wim', email: `w${appointmentId}@example.test`, timezone: 'UTC', fromDate: new Date(day(3)), untilDate: new Date(day(5))}, select: {id: true}})).id;
      for (const k of w.no) {
        const entry = await waits(w.services[k]);
        expect(await statusOf(lena, 'GET', `/waiting-list?appointmentId=${w.services[k]}`), k).toBe(404);
        expect(await statusOf(lena, 'DELETE', `/waiting-list/${entry}`), k).toBe(404);
      }
      for (const k of w.yes) {
        const entry = await waits(w.services[k]);
        expect(await statusOf(lena, 'GET', `/waiting-list?appointmentId=${w.services[k]}`), k).toBe(200);
        expect(await statusOf(lena, 'DELETE', `/waiting-list/${entry}`), k).toBe(200);
      }

      const poll = (hostId: number) => ({title: 'When shall we meet', durationMin: 30, location: {kind: 'PHONE_HOST', value: '+442079460000'}, hostId, timezone: 'UTC', times: [slot(15), slot(16)]});
      expect(await statusOf(lena, 'POST', '/polls', poll(id.bob))).toBe(403);
      expect(await statusOf(lena, 'GET', `/polls/free?from=${day()}&to=${day()}&tz=UTC&durationMin=30&hostId=${id.bob}`)).toBe(403);
      expect(await statusOf(lena, 'POST', '/polls', poll(id.sara))).toBe(201);
      expect(await statusOf(bob, 'POST', '/polls', poll(id.bob))).toBe(201);
      const [saras, bobs] = await db.meetingPoll.findMany({orderBy: {id: 'asc'}, select: {id: true}});
      expect(((await lena.get('/site-api/polls')).json.items as {id: number}[]).map(p => p.id)).toEqual([saras!.id]);
      expect(await statusOf(lena, 'GET', `/polls/${bobs!.id}`)).toBe(404);
      expect(await statusOf(lena, 'DELETE', `/polls/${bobs!.id}`)).toBe(404);

      // Two visits in one go, one with each of two people: only the one she looks after is shown, and cancelled.
      const series = (await db.bookingSeries.create({data: {kind: 'CHAIN', size: 2}, select: {id: true}})).id;
      for (const [position, k] of (['team', 'bobs'] as const).entries()) await db.booking.update({where: {id: w.bookings[k]}, data: {seriesId: series, seriesPosition: position}, select: {id: true}});
      expect((await lena.get(`/site-api/visits/admin/${w.bookings.team}`)).json).toMatchObject({visits: [{id: w.bookings.team}], left: 1});
      expect(await statusOf(lena, 'GET', `/visits/admin/${w.bookings.bobs}`)).toBe(404);
      await lena.post(`/site-api/visits/admin/${w.bookings.team}/cancel`, {reason: ''});
      expect(await db.booking.findUniqueOrThrow({where: {id: w.bookings.bobs}, select: {status: true}})).toEqual({status: 'CONFIRMED'});
      expect(await db.booking.findUniqueOrThrow({where: {id: w.bookings.team}, select: {status: true}})).toEqual({status: 'CANCELLED'});
    });
  });

  it('no longer an admin: back to her own, at once; no permission: a team gives nothing', async () => {
    const w = await world();
    expect(await statusOf(lena, 'GET', `/bookings/admin/${w.bookings.team}`)).toBe(200);
    const members = (isAdmin: boolean) => ({name: 'Sales', members: [{userId: id.lena, isAdmin}, {userId: id.sara, isAdmin: false}]});
    await admin.request('PUT', `/site-api/groups/${sales}`, members(false));
    expect(await statusOf(lena, 'GET', `/bookings/admin/${w.bookings.team}`)).toBe(404);
    expect((await lena.get('/site-api/bookings/admin')).json.items).toEqual([]);
    await admin.request('PUT', `/site-api/groups/${sales}`, members(true));
    // The team is no permission of its own: without a host's role she reaches nothing.
    await db.userRole.deleteMany({where: {userId: id.lena, role: {slug: 'host'}}});
    for (const path of ['/bookings/admin', `/bookings/admin/${w.bookings.team}`, '/appointments/manage', '/contacts', `/schedules?ownerId=${id.sara}`, '/analytics']) expect(await statusOf(lena, 'GET', path), path).toBe(403);
  });

  describe('a team’s page', () => {
    const page = (slug: string) => new Browser(app).get(`/site-api/groups/page/${slug}`);

    it('is not there until it is on, then shows its people and its public services in order', async () => {
      const first = await make('Second call', {hostId: id.sara, groupId: sales, position: 2});
      await make('Hidden call', {hostId: id.sara, groupId: sales, visibility: 'UNLISTED'});
      await make('Draft call', {hostId: id.sara, groupId: sales, status: 'DRAFT'});
      await make('Other call', {hostId: id.sara});
      expect((await page('sales')).status).toBe(404);
      expect((await page('nobody')).status).toBe(404);
      expect((await admin.request('PUT', `/site-api/groups/${sales}`, {name: 'Sales', slug: 'sales', text: 'Talk to us', pageOn: true, members: [{userId: id.sara, isAdmin: false}, {userId: id.lena, isAdmin: true}]})).status).toBe(200);
      const res = await page('sales');
      expect(res.status).toBe(200);
      const team = res.json.team as {members: {name: string}[]; appointments: {title: string}[]};
      expect(team).toMatchObject({slug: 'sales', name: 'Sales', text: 'Talk to us'});
      expect(team.members.map(m => m.name)).toEqual(['sara', 'lena']);
      expect(team.appointments.map(a => a.title)).toEqual(['Second call']);
      expect(first).toBeGreaterThan(0);
      // Nobody's address, id or role.
      expect(JSON.stringify(res.json)).not.toMatch(/example\.test|isAdmin|userId/);
      // Somebody who has left is not on it.
      await db.user.update({where: {id: id.lena}, data: {status: 'suspended'}});
      expect(((await page('sales')).json.team as {members: unknown[]}).members).toHaveLength(1);
    });
  });
});
