import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** What a team service may set per host: their own place (K13), and being in every booking (C5). */

const day = (days = 2) => addDays(new Date().toISOString().slice(0, 10), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const book = (over: Record<string, unknown> = {}) =>
  visitor().post('/site-api/bookings', {appointment: 'team-call', start: slot(), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `g${ip}@example.test`, answers: {}, ...over});
const mailTo = (to: string, subject: string) => [...emails].reverse().find(e => e.to === to && e.subject?.startsWith(subject));

describe.skipIf(!DATABASE_URL)('per-host rules of a team service (integration, real Postgres)', () => {
  let admin: Browser;
  /** Ana, Ben and Cem. */
  let pool: number[];

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await db.user.createMany({data: ['Ana', 'Ben', 'Cem'].map(name => ({email: `${name.toLowerCase()}@example.test`, passwordHash: 'x', name}))});
    pool = await Promise.all(['ana', 'ben', 'cem'].map(n => userId(`${n}@example.test`)));
  });

  const service = async (over: Record<string, unknown>) => {
    const made = await admin.post('/site-api/appointments/manage', {
      title: 'Team call',
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      questions: [],
      ...over,
    });
    expect(made.json).toMatchObject({appointment: {}});
    return (made.json.appointment as {id: number}).id;
  };

  describe('a rotating host’s own place', () => {
    const LINKS = {service: 'https://meet.example.com/team', ana: 'https://meet.example.com/ana', cem: 'https://meet.example.com/cem'};
    const make = () =>
      service({
        assignment: 'ROUND_ROBIN',
        locations: [{kind: 'LINK', value: LINKS.service}, {kind: 'IN_PERSON', value: '1 High Street'}],
        hosts: [
          {userId: pool[0], priority: 5, place: {link: LINKS.ana, address: '2 Low Road'}},
          {userId: pool[1], priority: 3},
          {userId: pool[2], priority: 1, place: {link: LINKS.cem}},
        ],
      });

    it('is used when they get the booking, moves with a handover, and never reaches the public page', async () => {
      const id = await make();
      const page = await new Browser(app, '192.0.2.9').get('/site-api/appointments/team-call');
      expect(JSON.stringify(page.json)).not.toMatch(/meet\.example\.com|Low Road|High Street/);
      expect((page.json.appointment as {locations: object[]}).locations).toEqual([{position: 0, kind: 'LINK', value: null}, {position: 1, kind: 'IN_PERSON', value: null, later: true}]);

      const first = await book({location: 0, email: 'first@example.test'});
      expect(first.status).toBe(201);
      // Where it is depends on whose turn it was: a visitor reads it in their email only.
      expect((first.json.booking as {location: object}).location).toEqual({kind: 'LINK', value: null});
      expect(mailTo('first@example.test', 'Booking confirmed')?.text ?? mailTo('first@example.test', '')?.text).toContain(LINKS.ana);
      // Ana is taken: Ben has no place of his own.
      const second = await book({location: 0, email: 'second@example.test'});
      expect(second.status).toBe(201);
      expect(await db.booking.findFirstOrThrow({where: {email: 'second@example.test'}})).toMatchObject({locationKind: 'LINK', locationValue: LINKS.service});
      const inPerson = await book({location: 1, start: slot(14), email: 'there@example.test'});
      expect(inPerson.status).toBe(201);
      expect(await db.booking.findFirstOrThrow({where: {email: 'there@example.test'}})).toMatchObject({locationKind: 'IN_PERSON', locationValue: '2 Low Road'});

      const booking = await db.booking.findFirstOrThrow({where: {email: 'first@example.test'}, select: {id: true}});
      const placeOf = async () => (await db.booking.findUniqueOrThrow({where: {id: booking.id}, select: {locationValue: true}})).locationValue;
      // To Cem (his own link), to Ben (none: back to the service's), and a move in time alone keeps it.
      expect((await admin.post(`/site-api/bookings/admin/${booking.id}/move`, {hostId: pool[2]})).status).toBe(200);
      expect(await placeOf()).toBe(LINKS.cem);
      expect(mailTo('first@example.test', 'Your host has changed')?.text).toContain(LINKS.cem);
      expect((await admin.post(`/site-api/bookings/admin/${booking.id}/move`, {hostId: pool[1], start: slot(12)})).status).toBe(200);
      expect(await placeOf()).toBe(LINKS.service);
      await db.booking.update({where: {id: booking.id}, data: {locationValue: 'https://meet.example.com/just-this-one'}});
      expect((await admin.post(`/site-api/bookings/admin/${booking.id}/move`, {start: slot(13)})).status).toBe(200);
      expect(await placeOf()).toBe('https://meet.example.com/just-this-one');

      const saved = await admin.get(`/site-api/appointments/manage/${id}`);
      expect((saved.json.appointment as {hosts: {place: object}[]}).hosts.map(h => h.place)).toEqual([
        {link: LINKS.ana, phone: null, address: '2 Low Road'},
        {link: null, phone: null, address: null},
        {link: LINKS.cem, phone: null, address: null},
      ]);
    });

    it('is checked as a service’s place is, and does nothing where everybody comes', async () => {
      const id = await make();
      for (const place of [{link: 'http://meet.example.com/x'}, {phone: '12'}, {address: 'x'.repeat(301)}]) {
        const res = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts: [{userId: pool[0], place}]});
        expect([res.status, Object.keys(res.json.fields as object)]).toEqual([422, ['hosts']]);
      }
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {assignment: 'COLLECTIVE'})).status).toBe(200);
      const booked = await book({location: 0});
      expect((booked.json.booking as {location: object}).location).toEqual({kind: 'LINK', value: LINKS.service});
    });
  });

  describe('one fixed host and one who takes turns', () => {
    const make = (over: Record<string, unknown> = {}) =>
      service({assignment: 'FIXED_ROTATING', hosts: [{userId: pool[0], fixed: true}, {userId: pool[1], priority: 5}, {userId: pool[2]}], ...over});
    const hostsOf = async (email: string) => {
      const b = await db.booking.findFirstOrThrow({where: {email}, select: {id: true, hostId: true, hosts: {select: {hostId: true, countedAt: true, active: true}, orderBy: {hostId: 'asc'}}}});
      return {id: b.id, host: b.hostId, all: b.hosts.filter(h => h.active).map(h => h.hostId), counted: b.hosts.filter(h => h.countedAt).map(h => h.hostId)};
    };
    const counts = async (id: number) => (await db.appointmentHost.findMany({where: {appointmentId: id}, orderBy: {userId: 'asc'}, select: {rrCount: true}})).map(h => h.rrCount);
    const starts = async () => {
      const res = await new Browser(app, '192.0.2.200').get(`/site-api/appointments/team-call/slots?from=${day()}&to=${day()}&tz=UTC`);
      return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
    };

    it('books both, counts only the one whose turn it is, and tells everybody', async () => {
      const id = await make();
      const page = await new Browser(app, '192.0.2.9').get('/site-api/appointments/team-call');
      expect(page.json.appointment).toMatchObject({assignment: 'FIXED_ROTATING', host: {name: 'Ana'}});
      const made = await book({email: 'a@example.test'});
      expect(made.status).toBe(201);
      expect((made.json.booking as {host: string | null}).host).toBeNull();
      expect(await hostsOf('a@example.test')).toMatchObject({host: pool[1], all: [pool[0], pool[1]], counted: [pool[1]]});
      expect(await counts(id)).toEqual([0, 1, 0]);
      expect(new Set(emails.filter(e => e.subject?.startsWith('New booking')).map(e => e.to))).toEqual(new Set(['ana@example.test', 'ben@example.test']));
      // Ana is taken: Cem being free is not enough.
      expect(await starts()).not.toContain(slot());
      expect((await book({email: 'b@example.test'})).status).toBe(409);
      // Ben away: Cem's turn.
      await db.busyBlock.create({data: {hostId: pool[1]!, startsAt: new Date(slot(12)), endsAt: new Date(slot(13))}});
      expect((await book({email: 'c@example.test', start: slot(12)})).status).toBe(201);
      expect(await hostsOf('c@example.test')).toMatchObject({host: pool[2], all: [pool[0], pool[2]]});
    });

    it('a time kept while the form is filled in is kept with the fixed host too', async () => {
      const id = await make();
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {holdMin: 5})).status).toBe(200);
      const kept = await visitor().post('/site-api/bookings/hold', {appointment: 'team-call', start: slot()});
      expect(kept.json.hold).toEqual(expect.any(String));
      expect((await db.slotHold.findMany({orderBy: {hostId: 'asc'}, select: {hostId: true}})).map(h => h.hostId)).toEqual([pool[0], pool[1]]);
      expect((await book({email: 'late@example.test'})).status).toBe(409);
      expect((await book({email: 'mine@example.test', hold: kept.json.hold})).status).toBe(201);
      expect(await db.slotHold.count()).toBe(0);
    });

    it('moves and is handed over with its fixed host; a cancel gives the turn back', async () => {
      const id = await make();
      expect((await book({email: 'a@example.test'})).status).toBe(201);
      const {id: booking} = await hostsOf('a@example.test');
      const choices = await admin.get(`/site-api/bookings/admin/${booking}/hosts`);
      expect((choices.json.hosts as {name: string}[]).map(h => h.name)).toEqual(['Ben', 'Cem']);
      expect((await admin.post(`/site-api/bookings/admin/${booking}/move`, {hostId: pool[0]})).status).toBe(422);
      expect((await admin.post(`/site-api/bookings/admin/${booking}/move`, {hostId: pool[2]})).status).toBe(200);
      expect(await hostsOf('a@example.test')).toMatchObject({host: pool[2], all: [pool[0], pool[2]], counted: [pool[2]]});
      expect(await counts(id)).toEqual([0, 0, 1]);
      // The client moves it to a time Cem has something else: Ben takes over, Ana stays.
      await db.busyBlock.create({data: {hostId: pool[2]!, startsAt: new Date(slot(15)), endsAt: new Date(slot(16))}});
      const token = mailTo('a@example.test', 'Confirmed')?.path?.split('/')[3] ?? emails.find(e => e.to === 'a@example.test' && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3];
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(15)})).status).toBe(200);
      expect(await hostsOf('a@example.test')).toMatchObject({host: pool[1], all: [pool[0], pool[1]]});
      expect(await counts(id)).toEqual([0, 1, 0]);
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);
      expect(await counts(id)).toEqual([0, 0, 0]);
      expect(await db.bookingHost.count({where: {active: true}})).toBe(0);
    });

    it('30 people at once for one time, beside a collective and a round robin over the same hosts: nobody twice, no deadlock', async () => {
      await make();
      await service({title: 'Panel', assignment: 'COLLECTIVE', hosts: [{userId: pool[2]}, {userId: pool[0]}]});
      await service({title: 'Any', assignment: 'ROUND_ROBIN', hosts: pool.map(userId => ({userId}))});
      const results = await Promise.all(Array.from({length: 30}, (_, i) => book({appointment: ['team-call', 'panel', 'any'][i % 3], start: slot(i % 2 ? 10 : 11), email: `r${i}@example.test`})));
      expect(results.filter(r => r.status !== 201 && r.status !== 409).map(r => r.json)).toEqual([]);
      const rows = await db.bookingHost.findMany({where: {active: true}, select: {hostId: true, blockedFrom: true}});
      expect(new Set(rows.map(r => `${r.hostId}@${r.blockedFrom.toISOString()}`)).size).toBe(rows.length);
      for (const b of await db.booking.findMany({where: {appointment: {slug: 'team-call'}}, select: {hosts: {select: {hostId: true}}}})) {
        expect(b.hosts).toHaveLength(2);
        expect(b.hosts.map(h => h.hostId)).toContain(pool[0]);
      }
    });

    it('needs one of each, and a member who takes turns books for a client only with themselves', async () => {
      const id = await make();
      for (const hosts of [[{userId: pool[0], fixed: true}], [{userId: pool[0]}, {userId: pool[1]}]]) {
        const res = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts});
        expect([res.status, Object.keys(res.json.fields as object)]).toEqual([422, ['hosts']]);
      }
      // As a round robin again nobody is always there.
      const plain = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {assignment: 'ROUND_ROBIN'});
      expect((plain.json.appointment as {hosts: {fixed: boolean}[]}).hosts.some(h => h.fixed)).toBe(false);
    });
  });

  describe('clients choose who joins', () => {
    const make = (over: Record<string, unknown> = {}) => service({assignment: 'COLLECTIVE', hosts: pool.map(userId => ({userId})), chooseMin: 1, chooseMax: 2, ...over});
    const keys = async () => {
      const page = await new Browser(app, '192.0.2.9').get('/site-api/appointments/team-call');
      return (page.json.appointment as {choose: {hosts: {key: string}[]}}).choose.hosts.map(h => h.key);
    };
    const starts = async (hosts?: string[]) => {
      const res = await new Browser(app, '192.0.2.200').get(`/site-api/appointments/team-call/slots?from=${day()}&to=${day()}&tz=UTC${hosts ? `&hosts=${hosts.join(',')}` : ''}`);
      return res.status === 200 ? (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start)) : res.status;
    };
    const hostsOf = async (email: string) => (await db.bookingHost.findMany({where: {booking: {email}, active: true}, orderBy: {hostId: 'asc'}, select: {hostId: true}})).map(h => h.hostId);

    it('off by default; on, the page names them by a code, never by who they are', async () => {
      const id = await make({chooseMin: null, chooseMax: null});
      const off = await new Browser(app, '192.0.2.9').get('/site-api/appointments/team-call');
      expect((off.json.appointment as {choose: unknown}).choose).toBeNull();
      const all = await book({email: 'all@example.test'});
      expect(all.status).toBe(201);
      expect(await hostsOf('all@example.test')).toEqual(pool);
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {chooseMin: 1, chooseMax: 2})).status).toBe(200);
      const on = await new Browser(app, '192.0.2.8').get('/site-api/appointments/team-call');
      expect(on.json.appointment).toMatchObject({host: null, choose: {min: 1, max: 2, hosts: [{name: 'Ana'}, {name: 'Ben'}, {name: 'Cem'}]}});
      expect(JSON.stringify(on.json)).not.toContain('@example.test');
      // A waiting list would keep a time of hosts nobody has chosen yet.
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {waitMin: 30})).status).toBe(200);
      expect((await new Browser(app, '192.0.2.7').get('/site-api/appointments/team-call')).json.appointment).toMatchObject({waitMin: 0});
      expect((await visitor().post('/site-api/waiting-list', {appointment: 'team-call', name: 'Maria', email: 'wait@example.test', timezone: 'UTC', from: day(), until: day()})).status).toBe(404);
      for (const bad of [{chooseMin: 2, chooseMax: 1}, {chooseMin: 1, chooseMax: null}, {chooseMin: 0, chooseMax: 2}]) expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, bad)).status).toBe(422);
    });

    it('shows the times those are all free, and books exactly them; the others stay free', async () => {
      await make();
      const [ana, ben, cem] = (await keys()) as [string, string, string];
      await db.busyBlock.create({data: {hostId: pool[1]!, startsAt: new Date(slot(10)), endsAt: new Date(slot(11))}});
      expect(await starts([ana, cem])).toContain(slot(10));
      expect(await starts([ana, ben])).not.toContain(slot(10));
      expect(await starts([ana, ben, cem])).toBe(422);
      expect(await starts(['nobody-by-this-x'])).toBe(422);
      expect((await book({hosts: [ana, ben]})).status).toBe(409);
      expect((await book({hosts: [ana, ben, cem]})).status).toBe(422);
      expect((await book({hosts: 'x'})).status).toBe(422);
      const made = await book({hosts: [cem, ana], email: 'two@example.test'});
      expect(made.status).toBe(201);
      expect((made.json.booking as {host: string}).host).toBe('Ana and Cem');
      expect(await hostsOf('two@example.test')).toEqual([pool[0], pool[2]]);
      // Moved: still those two. Ben being busy then says nothing about it.
      await db.busyBlock.create({data: {hostId: pool[1]!, startsAt: new Date(slot(15)), endsAt: new Date(slot(16))}});
      const token = emails.find(e => e.to === 'two@example.test' && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3];
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(15)})).status).toBe(200);
      expect(await hostsOf('two@example.test')).toEqual([pool[0], pool[2]]);
    });

    it('staff name them, and two clients at once never share a host', async () => {
      const id = await make();
      const [ana, ben, cem] = (await keys()) as [string, string, string];
      const staff = {appointmentId: id, start: slot(9), timezone: 'UTC', firstName: 'Sam', lastName: 'Tan', email: 'staff@example.test', answers: {}, hostIds: [pool[1], pool[2]]};
      const made = await admin.request('POST', '/site-api/bookings/admin', staff, {'idempotency-key': 'staff-chooses-hosts-1'});
      expect([made.status, made.json.error]).toEqual([201, undefined]);
      expect(await hostsOf('staff@example.test')).toEqual([pool[1], pool[2]]);
      const pairs = [[ana, ben], [ben, cem], [cem, ana]];
      const results = await Promise.all(Array.from({length: 18}, (_, i) => book({hosts: pairs[i % 3], email: `p${i}@example.test`})));
      expect(results.filter(r => r.status === 201)).toHaveLength(1);
      expect(results.every(r => r.status === 201 || r.status === 409)).toBe(true);
    });
  });
});
