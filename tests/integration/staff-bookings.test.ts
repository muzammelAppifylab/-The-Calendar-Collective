import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Staff book for a client, move a booking and hand it to another host, against a real Postgres: who may,
 * what still can't overlap, who is told, and changes made at the same time.
 */

const today = () => new Date().toISOString().slice(0, 10);
const day = (days = 2) => addDays(today(), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Haircut',
  durationMin: 60,
  timezone: 'UTC',
  // Two days' notice: the client's rule, not staff's.
  minNoticeMin: 2880,
  bookingWindowDays: 5,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [{label: 'Topic', kind: 'text', required: true}],
  ...over,
});
const OWN = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const key = () => ({'idempotency-key': `staff-${crypto.randomUUID()}`});
const mailTo = (to: string, subject: string) => emails.filter(e => e.to === to && e.subject?.startsWith(subject));
const manageToken = (to: string) => mailTo(to, 'Confirmed')[0]!.path!.split('/')[3]!;

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('staff bookings (integration, real Postgres)', () => {
  let admin: Browser;
  let sara: Browser;
  let bob: Browser;
  let member: Browser;
  let saraId: number;
  let bobId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    [admin, sara, bob, member] = [
      await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'),
      await signedIn(app, 'sara@example.test', undefined, '203.0.113.3'),
      await signedIn(app, 'bob@example.test', undefined, '203.0.113.4'),
      await signedIn(app, 'member@example.test', undefined, '203.0.113.5'),
    ];
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('sara@example.test', 'host', OWN);
    await giveRole('bob@example.test', 'host', OWN);
    [saraId, bobId] = [await userId('sara@example.test'), await userId('bob@example.test')];
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', service({hostId: saraId, ...over}));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  /** Bob hosts something of his own, so he is one of the hosts here. */
  const bobHosts = () => make({title: 'Shave', hostId: bobId});
  const book = (who: Browser, appointmentId: number, over: Record<string, unknown> = {}, headers = key()) =>
    who.request('POST', '/site-api/bookings/admin', {appointmentId, start: slot(), timezone: 'Europe/London', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', ...over}, headers);
  const booked = async (who: Browser, appointmentId: number, over: Record<string, unknown> = {}) => {
    const res = await book(who, appointmentId, over);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.id as number;
  };
  const move = (who: Browser, id: number, body: Record<string, unknown>) => who.post(`/site-api/bookings/admin/${id}/move`, body);
  const row = (id: number) => db.booking.findUniqueOrThrow({where: {id}, include: {hosts: {select: {hostId: true, active: true, blockedFrom: true}}}});
  const starts = async (who: Browser, path: string, on = day()) => {
    const res = await who.get(`${path}${path.includes('?') ? '&' : '?'}from=${on}&to=${on}&tz=UTC`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
  };

  describe('book for a client', () => {
    it('books inside the notice and past the window, confirms, and tells the client and the host', async () => {
      const id = await make();
      const tomorrow = slot(10, 1);
      expect(await starts(visitor(), '/site-api/appointments/haircut/slots', day(1))).not.toContain(tomorrow);
      expect(await starts(admin, `/site-api/bookings/admin/services/${id}/slots`, day(1))).toContain(tomorrow);
      const made = await booked(admin, id, {start: tomorrow, phone: '+44 20 7946 0000', note: 'Likes it short'});
      expect(await row(made)).toMatchObject({
        status: 'CONFIRMED', email: 'maria@example.test', userId: null, hostId: saraId, hostNote: 'Likes it short', createdById: await userId('admin@example.test'),
      });
      expect(mailTo('maria@example.test', 'Confirmed')).toHaveLength(1);
      expect(mailTo('sara@example.test', 'New booking')[0]!.text).toContain('was booked for Maria Lopez by your team');
      await booked(admin, id, {start: slot(10, 40), email: 'later@example.test'});
      const detail = (await admin.get(`/site-api/bookings/admin/${made}`)).json.booking as Record<string, unknown>;
      expect(detail).toMatchObject({staffMade: true, answers: [{label: 'Phone', kind: 'phone', value: '+442079460000'}]});
      expect(await db.auditEvent.count({where: {action: 'booking_made', targetId: String(made)}})).toBe(1);
    });

    it('takes a client with no email: only the host is told, and a second such client is fine', async () => {
      const id = await make();
      const made = await booked(admin, id, {email: null, lastName: ''});
      expect(await row(made)).toMatchObject({email: null, userId: null, status: 'CONFIRMED'});
      expect(emails.filter(e => e.kind === 'app').map(e => e.to)).toEqual(['sara@example.test']);
      await booked(admin, id, {email: null, firstName: 'Ann', start: slot(12)});
      const list = (await admin.get('/site-api/bookings/admin')).json.items as {invitee: {name: string; email: string | null}}[];
      expect(list.map(i => [i.invitee.name, i.invitee.email])).toEqual([['Maria', null], ['Ann Lopez', null]]);
      // The client's own booking still needs an address.
      expect((await visitor().post('/site-api/bookings', {appointment: 'haircut', start: slot(14, 3), firstName: 'A', lastName: 'B', answers: {}})).status).toBe(422);
    });

    it('a paid service is confirmed without a payment, keeps what is owed, and is never a refund', async () => {
      const id = await make();
      await db.appointmentPrice.createMany({data: ['cut', 'cut-and-wash'].map((priceKey, position) => ({appointmentId: id, priceKey, position}))});
      const none = await book(admin, id);
      expect(none.status).toBe(422);
      expect(none.json.fields).toHaveProperty('priceKey');
      expect((await book(admin, id, {priceKey: 'other'})).status).toBe(422);
      const made = await booked(admin, id, {priceKey: 'cut'});
      expect(await row(made)).toMatchObject({status: 'CONFIRMED', priceKey: 'cut', checkoutId: null, holdExpiresAt: null});
      expect((await admin.post(`/site-api/bookings/admin/${made}/cancel`)).status).toBe(200);
      expect((await row(made)).needsRefund).toBe(false);
    });

    it('never double-books: taken, time off, off the grid, the same client twice', async () => {
      const id = await make();
      await booked(admin, id);
      expect((await book(admin, id, {email: 'other@example.test'})).json.error).toBe('slot_unavailable');
      expect((await book(admin, id, {start: slot(12)})).json.error).toBe('already_booked');
      expect((await book(admin, id, {email: 'other@example.test', start: slot(12).replace(':00:00.', ':07:00.')})).json.error).toBe('slot_unavailable');
      expect((await book(admin, id, {email: 'other@example.test', start: slot(10, -1)})).status).toBe(409);
      expect((await admin.post('/site-api/time-off', {hostId: saraId, startsAt: slot(15), endsAt: slot(17)})).status).toBe(201);
      expect((await book(admin, id, {email: 'other@example.test', start: slot(15)})).status).toBe(409);
      expect(await db.booking.count()).toBe(1);
    });

    it('a repeat with the same key is one booking; the key is required; bad input is named', async () => {
      const id = await make();
      const same = key();
      const results = await Promise.all(Array.from({length: 5}, () => book(admin, id, {}, same)));
      expect(results.map(r => r.status)).toEqual([201, 201, 201, 201, 201]);
      expect(new Set(results.map(r => r.json.id)).size).toBe(1);
      expect(await db.auditEvent.count({where: {action: 'booking_made'}})).toBe(1);
      expect((await admin.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: slot(12), firstName: 'A'})).json.error).toBe('idempotency_key_required');
      const bad = await book(admin, id, {firstName: ' ', email: 'nope', phone: '12', timezone: 'Mars', hostId: 'x'});
      expect(bad.status).toBe(422);
      expect(Object.keys(bad.json.fields as object).sort()).toEqual(['email', 'firstName', 'hostId', 'phone', 'timezone']);
    });

    it('twenty staff bookings racing for one time make one', async () => {
      const id = await make();
      const results = await Promise.all(Array.from({length: 20}, (_, i) => book(admin, id, {email: `c${i}@example.test`})));
      expect(results.filter(r => r.status === 201)).toHaveLength(1);
      expect(results.filter(r => r.status === 409)).toHaveLength(19);
    });

    it('signed out 401, a member 403, a host only the services they host', async () => {
      const mine = await make();
      const bobs = await bobHosts();
      expect((await book(visitor(), mine)).status).toBe(401);
      expect((await book(member, mine)).status).toBe(403);
      for (const path of ['services', `services/${mine}/slots?from=${day()}&to=${day()}&tz=UTC`]) {
        expect((await visitor().get(`/site-api/bookings/admin/${path}`)).status).toBe(401);
        expect((await member.get(`/site-api/bookings/admin/${path}`)).status).toBe(403);
      }
      expect(((await sara.get('/site-api/bookings/admin/services')).json.items as {id: number}[]).map(s => s.id)).toEqual([mine]);
      expect(((await admin.get('/site-api/bookings/admin/services')).json.items as {id: number}[]).map(s => s.id)).toEqual([mine, bobs]);
      await booked(sara, mine);
      expect((await book(sara, bobs)).status).toBe(404);
      expect((await sara.get(`/site-api/bookings/admin/services/${bobs}/slots?from=${day()}&to=${day()}&tz=UTC`)).status).toBe(404);
      const draft = await make({title: 'Draft', status: 'DRAFT'});
      expect((await book(admin, draft)).status).toBe(404);
    });

    it('round robin: a chosen host gets it and is counted; a pool host books only themselves', async () => {
      const id = await make({title: 'Team', hostId: undefined, assignment: 'ROUND_ROBIN', hosts: [{userId: saraId}, {userId: bobId}]});
      const made = await booked(admin, id, {hostId: bobId});
      expect((await row(made)).hostId).toBe(bobId);
      expect((await db.appointmentHost.findMany({where: {appointmentId: id}, orderBy: {userId: 'asc'}, select: {rrCount: true}})).map(h => h.rrCount)).toEqual([0, 1]);
      expect((await book(admin, id, {hostId: bobId, email: 'b@example.test'})).status).toBe(409);
      expect((await book(admin, id, {hostId: await userId('member@example.test'), email: 'b@example.test'})).status).toBe(422);
      expect((await book(bob, id, {hostId: saraId, email: 'c@example.test'})).status).toBe(422);
      const own = await booked(bob, id, {email: 'd@example.test', start: slot(13)});
      expect((await row(own)).hostId).toBe(bobId);
      expect(await starts(bob, `/site-api/bookings/admin/services/${id}/slots`)).not.toContain(slot(13));
      expect(await starts(admin, `/site-api/bookings/admin/services/${id}/slots`)).toContain(slot(13));
    });
  });

  describe('move and hand over', () => {
    it('moves past the client’s cutoff, tells both, and frees the old time', async () => {
      const id = await make({cancelCutoffMin: 43200});
      const made = await booked(admin, id);
      expect((await visitor().post(`/site-api/bookings/by-token/${manageToken('maria@example.test')}/reschedule`, {start: slot(12, 3)})).json.error).toBe('too_late');
      expect(await starts(sara, `/site-api/bookings/admin/${made}/slots`)).toContain(slot());
      emails.length = 0;
      const moved = await move(sara, made, {start: slot(16, 1)});
      expect(moved.status, JSON.stringify(moved.json)).toBe(200);
      expect(await row(made)).toMatchObject({startsAt: new Date(slot(16, 1)), endsAt: new Date(slot(17, 1)), hostId: saraId, version: 2, handedFromHostId: null});
      expect(mailTo('maria@example.test', 'Rescheduled')).toHaveLength(1);
      expect(mailTo('sara@example.test', 'Rescheduled')[0]!.text).toContain('Haircut with Maria Lopez is now on');
      await booked(admin, id, {email: 'next@example.test'});
      // The same time again: nothing to do, nobody told.
      emails.length = 0;
      expect((await move(admin, made, {start: slot(16, 1)})).status).toBe(200);
      expect(emails).toEqual([]);
      expect((await row(made)).version).toBe(2);
    });

    it('refuses a taken time, a cancelled booking, a past one and empty input', async () => {
      const id = await make();
      const made = await booked(admin, id);
      await booked(admin, id, {email: 'b@example.test', start: slot(12)});
      expect((await move(admin, made, {start: slot(12)})).json.error).toBe('slot_unavailable');
      expect((await move(admin, made, {start: slot(10, -1)})).status).toBe(409);
      expect((await move(admin, made, {})).status).toBe(422);
      expect((await move(admin, made, {start: 'soon'})).status).toBe(422);
      expect((await move(admin, 999999, {start: slot(14)})).status).toBe(404);
      await db.booking.update({where: {id: made}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
      expect((await move(admin, made, {start: slot(14)})).json.error).toBe('not_allowed');
      const gone = await booked(admin, id, {email: 'c@example.test', start: slot(15)});
      await admin.post(`/site-api/bookings/admin/${gone}/cancel`);
      expect((await move(admin, gone, {start: slot(18)})).json.error).toBe('not_allowed');
    });

    it('hands a one-host booking to another host at the same time: calendars swap, all three are told once', async () => {
      const id = await make();
      await bobHosts();
      const made = await booked(admin, id);
      emails.length = 0;
      const hosts = (await admin.get(`/site-api/bookings/admin/${made}/hosts`)).json;
      expect(hosts).toMatchObject({fixed: null});
      expect((hosts.hosts as {id: number}[]).map(h => h.id).sort()).toEqual([saraId, bobId].sort());
      const res = await move(admin, made, {hostId: bobId});
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      const after = await row(made);
      expect(after).toMatchObject({hostId: bobId, startsAt: new Date(slot()), rescheduledAt: null, handedFromHostId: null});
      expect(after.hosts.map(h => h.hostId)).toEqual([bobId]);
      expect(emails.map(e => [e.to, e.subject]).sort()).toEqual([
        ['bob@example.test', 'Now yours: Haircut'],
        ['maria@example.test', 'Your host has changed: Haircut'],
        ['sara@example.test', 'No longer yours: Haircut'],
      ]);
      // Sara is free then, Bob isn't.
      await booked(admin, id, {email: 'b@example.test'});
      expect(await starts(visitor(), '/site-api/appointments/shave/slots')).not.toContain(slot());
      // Bob sees and moves it now; it stays his when only its time changes.
      expect((await bob.get(`/site-api/bookings/admin/${made}`)).status).toBe(200);
      emails.length = 0;
      expect((await move(bob, made, {start: slot(13, 3)})).status).toBe(200);
      expect(await row(made)).toMatchObject({hostId: bobId, startsAt: new Date(slot(13, 3))});
      expect(emails.map(e => e.to).sort()).toEqual(['bob@example.test', 'maria@example.test']);
      expect(await db.auditEvent.count({where: {action: 'booking_handed_over', targetId: String(made)}})).toBe(1);
    });

    it('a new time and a new host together: one email each', async () => {
      const id = await make();
      await bobHosts();
      const made = await booked(admin, id);
      emails.length = 0;
      expect((await move(admin, made, {start: slot(15), hostId: bobId})).status).toBe(200);
      expect(emails.map(e => [e.to, e.subject]).sort()).toEqual([
        ['bob@example.test', 'Now yours: Haircut'],
        ['maria@example.test', 'Rescheduled: Haircut'],
        ['sara@example.test', 'No longer yours: Haircut'],
      ]);
      expect((await row(made)).handedFromHostId).toBeNull();
    });

    it('refuses a busy host, one on time off, a client’s account and a suspended host', async () => {
      const id = await make();
      const shave = await bobHosts();
      const made = await booked(admin, id);
      const bobs = await booked(admin, shave, {email: 'b@example.test'});
      expect((await move(admin, made, {hostId: bobId})).json).toMatchObject({error: 'slot_unavailable', message: expect.stringContaining('isn’t free')});
      await admin.post(`/site-api/bookings/admin/${bobs}/cancel`);
      const off = await admin.post('/site-api/time-off', {hostId: bobId, startsAt: slot(9), endsAt: slot(12)});
      expect((await move(admin, made, {hostId: bobId})).status).toBe(409);
      expect((await admin.delete(`/site-api/time-off/${(off.json.timeOff as {id: number}).id}`)).status).toBe(200);
      expect((await move(admin, made, {hostId: await userId('member@example.test')})).status).toBe(422);
      await db.user.update({where: {id: bobId}, data: {status: 'suspended'}});
      expect((await move(admin, made, {hostId: bobId})).status).toBe(422);
      expect(await row(made)).toMatchObject({hostId: saraId, version: 1});
    });

    it('round robin hands over inside its pool and moves the count; a move in time keeps the host', async () => {
      const id = await make({title: 'Team', hostId: undefined, assignment: 'ROUND_ROBIN', hosts: [{userId: saraId}, {userId: bobId}]});
      const made = await booked(admin, id, {hostId: saraId});
      expect((await move(admin, made, {hostId: bobId})).status).toBe(200);
      const counts = async () => (await db.appointmentHost.findMany({where: {appointmentId: id}, orderBy: {userId: 'asc'}, select: {rrCount: true}})).map(h => h.rrCount);
      expect(await counts()).toEqual([0, 1]);
      await booked(admin, id, {hostId: bobId, email: 'b@example.test', start: slot(14)});
      // Bob has 14:00, so his other booking can't move there, though Sara is free.
      expect((await move(admin, made, {start: slot(14)})).status).toBe(409);
      expect((await move(admin, made, {start: slot(14), hostId: saraId})).status).toBe(200);
      expect(await counts()).toEqual([1, 1]);
      expect((await move(admin, made, {hostId: await userId('admin@example.test')})).status).toBe(422);
    });

    it('collective and group bookings change time, never host', async () => {
      const both = await make({title: 'Panel', hostId: undefined, assignment: 'COLLECTIVE', hosts: [{userId: saraId}, {userId: bobId}]});
      const group = await make({title: 'Class', capacity: 5});
      const p = await booked(admin, both);
      const g = await booked(admin, group, {start: slot(13)});
      const adminId = await userId('admin@example.test');
      for (const [bookingId, fixed] of [[p, 'collective'], [g, 'group']] as const) {
        expect((await admin.get(`/site-api/bookings/admin/${bookingId}/hosts`)).json).toEqual({hosts: [], fixed});
        expect((await move(admin, bookingId, {hostId: adminId})).status).toBe(422);
      }
      expect((await move(admin, p, {start: slot(16)})).status).toBe(200);
      expect((await row(p)).hosts.map(h => h.hostId).sort()).toEqual([saraId, bobId].sort());
      expect((await move(admin, g, {start: slot(18)})).status).toBe(200);
    });

    it('who may: signed out 401, member 403, a host only their own and never the host', async () => {
      const id = await make();
      await bobHosts();
      const made = await booked(admin, id);
      expect((await move(visitor(), made, {start: slot(12)})).status).toBe(401);
      expect((await move(member, made, {start: slot(12)})).status).toBe(403);
      expect((await move(bob, made, {start: slot(12)})).status).toBe(404);
      expect((await bob.get(`/site-api/bookings/admin/${made}/slots?from=${day()}&to=${day()}&tz=UTC`)).status).toBe(404);
      expect((await move(sara, made, {hostId: bobId})).status).toBe(403);
      expect((await sara.get(`/site-api/bookings/admin/${made}/hosts`)).status).toBe(403);
      expect((await sara.get(`/site-api/bookings/admin/${made}/slots?from=${day()}&to=${day()}&tz=UTC&hostId=${bobId}`)).status).toBe(403);
      expect(await row(made)).toMatchObject({hostId: saraId, version: 1});
    });

    it('changes made at once: one host in the end, never two', async () => {
      const id = await make({minNoticeMin: 0});
      await bobHosts();
      const made = await booked(admin, id);
      const token = manageToken('maria@example.test');
      for (let round = 0; round < 5; round++) {
        const now = await row(made);
        const results = await Promise.all([
          move(admin, made, {hostId: now.hostId === bobId ? saraId : bobId}),
          visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(11 + round, 3)}),
          move(admin, made, {start: slot(11 + round, 4)}),
        ]);
        expect(results.every(r => r.status === 200 || r.status === 409), JSON.stringify(results.map(r => r.json))).toBe(true);
        const after = await row(made);
        expect(after.hosts).toHaveLength(1);
        expect(after.hosts[0]).toMatchObject({hostId: after.hostId, active: true, blockedFrom: after.startsAt});
      }
    });

    it('the client moves a handed-over booking: back to the service’s own host, and the other host hears', async () => {
      const id = await make({minNoticeMin: 0});
      await bobHosts();
      const made = await booked(admin, id);
      const token = manageToken('maria@example.test');
      await move(admin, made, {hostId: bobId});
      emails.length = 0;
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(12, 3)})).status).toBe(200);
      expect(await row(made)).toMatchObject({hostId: saraId, handedFromHostId: null});
      expect(mailTo('bob@example.test', 'No longer yours')).toHaveLength(1);
      expect(mailTo('sara@example.test', 'Now yours')).toHaveLength(1);
    });

    it('the service gets a new host: a booking already handed to somebody else stays with them', async () => {
      const id = await make();
      await bobHosts();
      const kept = await booked(admin, id);
      const other = await booked(admin, id, {email: 'b@example.test', start: slot(12)});
      await move(admin, kept, {hostId: bobId});
      const adminId = await userId('admin@example.test');
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hostId: adminId})).status).toBe(200);
      for (const [bookingId, hostId] of [[kept, bobId], [other, adminId]] as const) {
        const after = await row(bookingId);
        expect(after.hostId).toBe(hostId);
        expect(after.hosts.map(h => h.hostId)).toEqual([hostId]);
      }
    });
  });
});
