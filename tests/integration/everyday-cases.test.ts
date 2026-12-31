import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {loadForEmail, sendBookingNotices} from '../../src/server/booking-notices';
import {markBookingRefunded} from '../../src/server/payments-hooks';
import {addDays} from '../../src/server/slots';
import {meetingMode, Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The everyday cases of docs/EVERYDAY-BOOKING-CASES.md, against a real Postgres: a host who leaves, a refund owed, a
 * lost link, a mistyped address, a regular client, the business's contact details, time off over bookings, and a
 * client who asks to be forgotten. (Booking for a client and moving one: staff-bookings.test.ts.)
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Record<string, unknown> = {}) => ({title: 'Haircut', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', visibility: 'PUBLIC', weeklyHours: allWeek, questions: [], ...over});
const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const mailTo = (to: string, subject: string) => emails.filter(e => e.to === to && e.subject?.startsWith(subject));
const tokenIn = (path: string | undefined) => /\/book\/manage\/([A-Za-z0-9_-]{43})\//.exec(path ?? '')?.[1];
const linkOf = (to: string, subject = 'Confirmed') => tokenIn(mailTo(to, subject).at(-1)?.path)!;

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('everyday booking cases (integration, real Postgres)', () => {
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
    await db.order.deleteMany();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    [admin, sara, bob, member] = [
      await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'),
      await signedIn(app, 'sara@example.test', undefined, '203.0.113.3'),
      await signedIn(app, 'bob@example.test', undefined, '203.0.113.4'),
      await signedIn(app, 'member@example.test', undefined, '203.0.113.5'),
    ];
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('sara@example.test', 'stylist', OWN);
    await giveRole('bob@example.test', 'stylist', OWN);
    [saraId, bobId] = [await userId('sara@example.test'), await userId('bob@example.test')];
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', service({hostId: saraId, ...over}));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const book = (who: Browser, over: Record<string, unknown> = {}) =>
    who.post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});
  const booked = async (over: Record<string, unknown> = {}, who = visitor()) => {
    const res = await book(who, over);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const row = (id: number) => db.booking.findUniqueOrThrow({where: {id}});
  const suspend = (id: number, status = 'suspended') => admin.request('PATCH', `/site-api/admin/users/${id}`, {status});
  const paid = (id: number) => db.booking.update({where: {id}, data: {priceKey: 'cut', checkoutId: `pcs_${id}`}});

  describe('a host leaves', () => {
    it('is shown what they leave, their service stops at once, and their bookings can be handed over', async () => {
      const id = await make();
      await make({title: 'Shave', hostId: bobId});
      const made = await booked();
      const leaving = (await admin.get(`/site-api/bookings/admin/leaving/${saraId}`)).json;
      expect(leaving).toMatchObject({upcoming: 1, next: [{id: made, name: 'Maria Lopez', title: 'Haircut'}], services: [{id, title: 'Haircut'}]});
      expect((await admin.get('/site-api/bookings/admin/attention')).json).toEqual({refunds: 0, hostless: 0, requests: 0, recordings: 0, waiting: 0});
      // The public view is cached by now: suspending must clear it.
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(200);

      expect((await suspend(saraId)).status).toBe(200);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(404);
      expect((await visitor().get(`/site-api/appointments/haircut/slots?from=${today()}&to=${today()}&tz=UTC`)).status).toBe(404);
      expect((await book(visitor(), {email: 'new@example.test', start: slot(12)})).status).toBe(404);
      expect((await admin.get('/site-api/bookings/admin/attention')).json).toEqual({refunds: 0, hostless: 1, requests: 0, recordings: 0, waiting: 0});
      expect(((await admin.get('/site-api/bookings/admin?when=all&needs=host')).json.items as {id: number}[]).map(b => b.id)).toEqual([made]);
      expect(((await admin.get(`/site-api/bookings/admin?hostId=${bobId}`)).json.items as unknown[])).toHaveLength(0);
      const services = (await admin.get('/site-api/bookings/admin/services')).json.items as {title: string}[];
      expect(services.map(s => s.title)).toEqual(['Shave']);

      // Only another time, still with the host who left: refused. To Bob: fine.
      const stays = await admin.post(`/site-api/bookings/admin/${made}/move`, {start: slot(14)});
      expect([stays.status, stays.json.message]).toEqual([422, 'This booking’s host can’t take bookings any more. Hand it to somebody else.']);
      expect((await admin.post(`/site-api/bookings/admin/${made}/move`, {hostId: bobId})).status).toBe(200);
      expect((await row(made)).hostId).toBe(bobId);
      expect((await admin.get('/site-api/bookings/admin/attention')).json).toEqual({refunds: 0, hostless: 0, requests: 0, recordings: 0, waiting: 0});

      expect((await suspend(saraId, 'active')).status).toBe(200);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(200);
    });

    it('a host who deletes their account stops taking bookings at once, whatever is cached', async () => {
      await make();
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(200);
      expect((await sara.post('/site-api/auth/delete-account', {password: 'a long test passphrase', confirm: 'DELETE'})).status).toBe(200);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(404);
      expect((await book(visitor())).status).toBe(404);
    });

    it('their bookings are listed soonest first', async () => {
      await make();
      const later = await booked({email: 'later@example.test', start: slot(15)});
      const sooner = await booked({email: 'sooner@example.test', start: slot(9)});
      expect((await suspend(saraId)).status).toBe(200);
      const list = async (query: string) => ((await admin.get(`/site-api/bookings/admin?when=all${query}`)).json.items as {id: number}[]).map(b => b.id);
      expect(await list('&needs=host')).toEqual([sooner, later]);
      expect(await list('')).toEqual([later, sooner]);
    });

    it('a team’s booking still has a host while one of the team is here', async () => {
      const id = await make({assignment: 'COLLECTIVE', hosts: [{userId: saraId}, {userId: bobId}]});
      const made = await booked();
      const lead = (await row(made)).hostId!;
      const other = lead === saraId ? bobId : saraId;
      const waiting = async () => [(await admin.get('/site-api/bookings/admin/attention')).json.hostless, ((await admin.get('/site-api/bookings/admin?when=all&needs=host')).json.items as unknown[]).length];
      expect(id).toBeGreaterThan(0);
      expect((await suspend(lead)).status).toBe(200);
      expect(await waiting()).toEqual([0, 0]);
      expect((await suspend(other)).status).toBe(200);
      expect(await waiting()).toEqual([1, 1]);
    });

    it('a booking made while the host is being suspended is refused, whatever the cache says', async () => {
      await make();
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(200);
      // Straight in the database: the cached service still says it can be booked.
      await db.user.update({where: {id: saraId}, data: {status: 'suspended'}});
      expect((await book(visitor())).status).toBe(409);
      expect(await db.booking.count()).toBe(0);
    });

    it('a host whose role is taken away is out like a suspended one; somebody who hosts by another role stays', async () => {
      const id = await make();
      const adminId = await userId('admin@example.test');
      await make({title: 'Shave', hostId: adminId});
      await make({title: 'Both', assignment: 'ROUND_ROBIN', hosts: [{userId: saraId}, {userId: bobId}]});
      const made = await booked();
      const waiting = async () => [(await admin.get('/site-api/bookings/admin/attention')).json.hostless, ((await admin.get('/site-api/bookings/admin?when=all&needs=host')).json.items as {id: number}[]).map(b => b.id)];
      const open = async (slug: string) => (await visitor().get(`/site-api/appointments/${slug}`)).status;
      const listed = async () => ((await visitor().get('/site-api/services')).json.services as {slug: string}[]).map(s => s.slug).sort();
      expect([await open('haircut'), await open('shave'), await listed(), await waiting()]).toEqual([200, 200, ['both', 'haircut', 'shave'], [0, []]]);
      const left = {upcoming: 1, next: [{id: made}], services: [{id, title: 'Haircut', copy: false}]};
      expect((await admin.get(`/site-api/bookings/admin/leaving/${saraId}?without=stylist`)).json).toMatchObject(left);
      expect((await admin.get('/site-api/bookings/admin/leaving-role/stylist')).json).toMatchObject(left);
      // Another role of theirs hosts too: nothing is lost with this one.
      await giveRole('admin@example.test', 'stylist', OWN);
      expect((await admin.get(`/site-api/bookings/admin/leaving/${adminId}?without=stylist`)).json).toEqual({upcoming: 0, next: [], services: []});

      // The platform's own route (Users), then the Roles screen's.
      expect((await admin.request('PUT', `/site-api/admin/users/${saraId}/roles`, {roles: ['member']})).status).toBe(200);
      expect((await admin.request('DELETE', `/site-api/role-access/stylist/members/${adminId}`)).status).toBe(200);
      expect([await open('haircut'), await open('shave'), await listed(), await waiting()]).toEqual([404, 200, ['both', 'shave'], [1, [made]]]);
      expect((await visitor().get(`/site-api/appointments/haircut/slots?from=${today()}&to=${today()}&tz=UTC`)).status).toBe(404);
      expect((await book(visitor(), {email: 'new@example.test', start: slot(12)})).status).toBe(404);
      expect((await book(visitor(), {email: 'new@example.test', start: slot(12), appointment: 'shave'})).status).toBe(201);
      expect((await row(await booked({email: 'pool@example.test', start: slot(13), appointment: 'both'}))).hostId).toBe(bobId);
      // Staff see it: on the overview, and on the service.
      const services = (await admin.get('/site-api/appointments/manage')).json.items as {title: string; noHost: boolean}[];
      expect(Object.fromEntries(services.map(s => [s.title, s.noHost]))).toEqual({Haircut: true, Shave: false, Both: false});
      expect((await admin.get('/site-api/appointments/manage/paused')).json).toEqual({services: 0, noHost: 1});
      expect((await admin.get(`/site-api/hosts/manage?hostId=${saraId}`)).json.profile).toMatchObject({canHost: false});
      // Nobody hands them a booking or a service, and theirs can be handed over.
      expect((await admin.post('/site-api/appointments/manage', service({title: 'New', hostId: saraId}))).status).toBe(422);
      expect(((await admin.get(`/site-api/bookings/admin/${made}/hosts`)).json.hosts as {id: number}[]).some(h => h.id === saraId)).toBe(false);
      expect((await admin.post(`/site-api/bookings/admin/${made}/move`, {hostId: adminId})).status).toBe(200);
      expect(await waiting()).toEqual([0, []]);
      expect((await admin.post('/site-api/role-access/stylist/members', {userId: saraId})).status).toBe(200);
      expect(await open('haircut')).toBe(200);
    });

    it('a role that hosts no more, or is deleted, stops its hosts at once; the cache can’t book them either', async () => {
      await make();
      const boss = await ownerSignedIn(app, undefined, '203.0.113.9');
      // The owner hosts by the rows of their role, as anybody does.
      expect((await boss.post('/site-api/appointments/manage', service({title: 'With the owner', hostId: undefined}))).status).toBe(201);
      expect((await book(visitor(), {appointment: 'with-the-owner', email: 'boss@example.test'})).status).toBe(201);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(200);
      const allows = (permissions: string[]) => boss.request('PATCH', '/site-api/admin/roles/stylist', {permissions});
      expect((await allows(['site:schedule:manage_own'])).status).toBe(200);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(404);
      expect((await allows(OWN)).status).toBe(200);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(200);
      // Straight in the database: the cached service still says it can be booked.
      const {id} = await db.role.findUniqueOrThrow({where: {slug: 'stylist'}, select: {id: true}});
      await db.userRole.deleteMany({where: {roleId: id, userId: saraId}});
      expect((await book(visitor())).status).toBe(409);
      expect(await db.booking.count()).toBe(1);
      await db.userRole.create({data: {roleId: id, userId: saraId}});
      expect((await boss.request('DELETE', '/site-api/admin/roles/stylist')).status).toBe(200);
      expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(404);
    });

    it('what a host leaves is only for staff who manage every booking', async () => {
      expect((await visitor().get(`/site-api/bookings/admin/leaving/${saraId}`)).status).toBe(401);
      expect((await member.get(`/site-api/bookings/admin/leaving/${saraId}`)).status).toBe(403);
      expect((await sara.get(`/site-api/bookings/admin/leaving/${saraId}`)).status).toBe(403);
      expect((await member.get('/site-api/bookings/admin/attention')).status).toBe(403);
    });
  });

  it('the ready-made Host role: an admin gives it, it opens their own things only, and takes it back by suspending', async () => {
    const own = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:host_profile:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    const role = await db.role.create({data: {slug: 'host', name: 'Host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: own}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    const id = await userId('member@example.test');
    expect((await admin.request('PUT', `/site-api/admin/users/${id}/roles`, {roles: ['member', 'host']})).status).toBe(200);
    expect((await member.post('/site-api/appointments/manage', service({title: 'Massage'}))).status).toBe(201);
    await make();
    expect(((await member.get('/site-api/appointments/manage')).json.items as {title: string}[]).map(a => a.title)).toEqual(['Massage']);
    expect((await member.get('/site-api/admin/users')).status).toBe(403);
    expect((await suspend(id)).status).toBe(200);
  });

  describe('a refund owed', () => {
    it('is counted, told to the client, and cleared once by staff', async () => {
      await make();
      const id = await booked();
      await paid(id);
      expect((await admin.post(`/site-api/bookings/admin/${id}/refunded`)).json.error).toBe('not_allowed');
      expect((await admin.post(`/site-api/bookings/admin/${id}/cancel`, {reason: 'Sara is ill'})).status).toBe(200);
      expect(await row(id)).toMatchObject({needsRefund: true, refundedAt: null});
      expect(mailTo('maria@example.test', 'Cancelled')[0]!.text).toContain('Your payment will be refunded.');
      expect(mailTo('sara@example.test', 'Cancelled')[0]!.text).toContain('a refund is owed');
      expect((await admin.get('/site-api/bookings/admin/attention')).json).toMatchObject({refunds: 1});
      expect((await bob.get('/site-api/bookings/admin/attention')).json).toMatchObject({refunds: 0});
      expect(((await admin.get('/site-api/bookings/admin?when=all&needs=refund')).json.items as {id: number}[]).map(b => b.id)).toEqual([id]);

      expect((await bob.post(`/site-api/bookings/admin/${id}/refunded`)).status).toBe(404);
      expect((await member.post(`/site-api/bookings/admin/${id}/refunded`)).status).toBe(403);
      expect((await admin.post(`/site-api/bookings/admin/${id}/refunded`)).status).toBe(200);
      expect((await admin.post(`/site-api/bookings/admin/${id}/refunded`)).status).toBe(200);
      const after = await row(id);
      expect(after.needsRefund).toBe(false);
      expect(after.refundedAt).not.toBeNull();
      expect(await db.auditEvent.count({where: {action: 'booking_refunded'}})).toBe(1);
      expect((await admin.get('/site-api/bookings/admin/attention')).json).toMatchObject({refunds: 0});
    });

    it('a payment the provider already sent back is never owed again', async () => {
      await make();
      const id = await booked();
      await paid(id);
      await markBookingRefunded(db, `pcs_${id}`);
      expect((await admin.post(`/site-api/bookings/admin/${id}/cancel`)).status).toBe(200);
      expect(await row(id)).toMatchObject({status: 'CANCELLED', needsRefund: false});
      expect(mailTo('maria@example.test', 'Cancelled')[0]!.text).not.toContain('refunded');
    });

    it('a free booking that is cancelled says nothing about money', async () => {
      await make();
      const id = await booked();
      await admin.post(`/site-api/bookings/admin/${id}/cancel`);
      expect(mailTo('maria@example.test', 'Cancelled')[0]!.text).not.toContain('refund');
    });
  });

  describe('a lost link', () => {
    it('one email with a working link for each upcoming booking; the first link keeps working', async () => {
      await make();
      await make({title: 'Shave', hostId: bobId});
      await booked();
      await booked({appointment: 'shave', start: slot(12)});
      const first = linkOf('maria@example.test');
      emails.length = 0;
      const res = await visitor().post('/site-api/bookings/find-links', {email: ' Maria@Example.test '});
      expect(res.status).toBe(202);
      expect(emails).toHaveLength(1);
      const tokens = [...emails[0]!.text!.matchAll(/\/book\/manage\/([A-Za-z0-9_-]{43})\//g)].map(m => m[1]!);
      expect(tokens).toHaveLength(2);
      expect(tokens).toContain(first);
      for (const token of tokens) expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).status).toBe(200);
    });

    it('answers the same for an address with nothing, emails nobody, and stops after a few tries', async () => {
      await make();
      await booked();
      emails.length = 0;
      const nobody = await visitor().post('/site-api/bookings/find-links', {email: 'nobody@example.test'});
      const maria = await visitor().post('/site-api/bookings/find-links', {email: 'maria@example.test'});
      expect([nobody.status, Object.keys(nobody.json)]).toEqual([maria.status, Object.keys(maria.json)]);
      expect(emails.map(e => e.to)).toEqual(['maria@example.test']);
      for (let i = 0; i < 2; i++) await visitor().post('/site-api/bookings/find-links', {email: 'maria@example.test'});
      expect((await visitor().post('/site-api/bookings/find-links', {email: 'maria@example.test'})).status).toBe(429);
      expect((await visitor().post('/site-api/bookings/find-links', {email: 'not an address'})).status).toBe(422);
    });

    it('finds what an account booked, and leaves out cancelled and past ones', async () => {
      await make();
      await booked({firstName: undefined, lastName: undefined, email: undefined}, member);
      emails.length = 0;
      await visitor().post('/site-api/bookings/find-links', {email: 'member@example.test'});
      expect(emails).toHaveLength(1);
      await db.booking.updateMany({data: {status: 'CANCELLED'}});
      emails.length = 0;
      await visitor().post('/site-api/bookings/find-links', {email: 'member@example.test'});
      expect(emails).toHaveLength(0);
    });

    it('staff send it again: their own bookings only, and only while it can still be used', async () => {
      await make();
      const id = await booked();
      const first = linkOf('maria@example.test');
      expect((await bob.post(`/site-api/bookings/admin/${id}/resend`)).status).toBe(404);
      expect((await member.post(`/site-api/bookings/admin/${id}/resend`)).status).toBe(403);
      expect((await sara.post(`/site-api/bookings/admin/${id}/resend`)).status).toBe(200);
      expect(linkOf('maria@example.test', 'Your booking')).toBe(first);
      await admin.post(`/site-api/bookings/admin/${id}/cancel`);
      expect((await sara.post(`/site-api/bookings/admin/${id}/resend`)).json.error).toBe('not_allowed');
    });

    it('after a move the link is still the first one', async () => {
      await make();
      const id = await booked();
      const first = linkOf('maria@example.test');
      expect((await admin.post(`/site-api/bookings/admin/${id}/move`, {start: slot(15)})).status).toBe(200);
      expect((await admin.post(`/site-api/bookings/admin/${id}/resend`)).status).toBe(200);
      expect(linkOf('maria@example.test', 'Your booking')).toBe(first);
    });
  });

  describe('moving my own booking, signed in', () => {
    const mine = () => booked({firstName: undefined, lastName: undefined, email: undefined}, member);

    it('moves it, tells both, and nobody else can', async () => {
      await make();
      const id = await mine();
      expect(((await member.get('/site-api/bookings/mine')).json.items as {canChange: boolean}[])[0]!.canChange).toBe(true);
      expect((await bob.post(`/site-api/bookings/mine/${id}/reschedule`, {start: slot(15), timezone: 'UTC'})).status).toBe(404);
      expect((await visitor().post(`/site-api/bookings/mine/${id}/reschedule`, {start: slot(15), timezone: 'UTC'})).status).toBe(401);
      expect((await member.post(`/site-api/bookings/mine/${id}/reschedule`, {start: slot(15), timezone: 'UTC'})).status).toBe(200);
      expect((await row(id)).startsAt.toISOString()).toBe(slot(15));
      expect(mailTo('member@example.test', 'Rescheduled')).toHaveLength(1);
      expect(mailTo('sara@example.test', 'Rescheduled')).toHaveLength(1);
    });

    it('is closed after the cutoff, and refuses a taken time', async () => {
      await make({cancelCutoffMin: 1440});
      const id = await mine();
      await booked({start: slot(15), email: 'other@example.test'});
      expect((await member.post(`/site-api/bookings/mine/${id}/reschedule`, {start: slot(15), timezone: 'UTC'})).status).toBe(409);
      const soon = new Date(Date.now() + 3_600_000);
      await db.booking.update({where: {id}, data: {startsAt: soon, endsAt: new Date(soon.getTime() + 3_600_000)}});
      expect(((await member.get('/site-api/bookings/mine')).json.items as {canChange: boolean}[])[0]!.canChange).toBe(false);
      expect((await member.post(`/site-api/bookings/mine/${id}/reschedule`, {start: slot(17), timezone: 'UTC'})).json.error).toBe('too_late');
    });
  });

  describe('a mistyped address', () => {
    const correct = (who: Browser, id: number, email: string) => who.request('PUT', `/site-api/bookings/admin/${id}/email`, {email});

    it('the confirmation goes to the right one with a new link, the old link stops, the host hears nothing twice', async () => {
      await make();
      const id = await booked({email: 'mraia@example.test'});
      const wrong = linkOf('mraia@example.test');
      emails.length = 0;
      expect((await correct(sara, id, 'maria@example.test')).status).toBe(200);
      expect(mailTo('maria@example.test', 'Confirmed')).toHaveLength(1);
      expect(emails.map(e => e.to)).toEqual(['maria@example.test']);
      expect((await visitor().get(`/site-api/bookings/by-token/${wrong}`)).status).toBe(404);
      expect((await visitor().get(`/site-api/bookings/by-token/${linkOf('maria@example.test')}`)).status).toBe(200);
    });

    it('a confirmation still on its way to the wrong address doesn’t count as sent', async () => {
      await make();
      const id = await booked();
      await db.booking.update({where: {id}, data: {confirmationSentAt: null, lastNotice: null}});
      const stale = (await loadForEmail(db, id))!;
      await db.booking.update({where: {id}, data: {email: 'right@example.test', manageTokenHash: null, version: {increment: 1}}});
      emails.length = 0;
      await sendBookingNotices(db, stale);
      expect(emails).toHaveLength(0);
      expect(await row(id)).toMatchObject({confirmationSentAt: null, manageTokenHash: null});
      await sendBookingNotices(db, (await loadForEmail(db, id))!);
      expect(mailTo('right@example.test', 'Confirmed')).toHaveLength(1);
    });

    it('a client booked without an address gets one', async () => {
      const service = await make();
      const made = await admin.request('POST', '/site-api/bookings/admin', {appointmentId: service, start: slot(), timezone: 'UTC', firstName: 'Ann', email: null}, {'idempotency-key': crypto.randomUUID()});
      expect(made.status).toBe(201);
      expect((await admin.post(`/site-api/bookings/admin/${made.json.id}/resend`)).json.error).toBe('no_email');
      expect((await correct(admin, made.json.id as number, 'ann@example.test')).status).toBe(200);
      expect(mailTo('ann@example.test', 'Confirmed')).toHaveLength(1);
      expect(mailTo('sara@example.test', 'New booking')).toHaveLength(1);
    });

    it('refuses the same address, one already booked, an account’s, a cancelled booking, and other hosts', async () => {
      await make();
      const id = await booked();
      await booked({email: 'other@example.test', start: slot(12)});
      expect((await correct(admin, id, 'maria@example.test')).status).toBe(422);
      expect((await correct(admin, id, 'nonsense')).status).toBe(422);
      expect((await correct(admin, id, 'other@example.test')).json.error).toBe('already_booked');
      expect((await correct(bob, id, 'x@example.test')).status).toBe(404);
      expect((await correct(member, id, 'x@example.test')).status).toBe(403);
      const account = await booked({firstName: undefined, lastName: undefined, email: undefined, start: slot(14)}, member);
      expect((await correct(admin, account, 'x@example.test')).json.error).toBe('account_email');
      await admin.post(`/site-api/bookings/admin/${id}/cancel`);
      expect((await correct(admin, id, 'x@example.test')).json.error).toBe('not_allowed');
      expect((await row(id)).email).toBe('maria@example.test');
    });
  });

  describe('a regular client', () => {
    it('books several ahead only where the service allows it; one time still takes one booking', async () => {
      const id = await make();
      await booked();
      expect((await book(visitor(), {start: slot(12)})).json.error).toBe('already_booked');
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {allowRepeat: true})).status).toBe(200);
      expect(((await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment as {allowRepeat: boolean}).allowRepeat).toBe(true);
      for (const days of [3, 10, 17]) await booked({start: slot(12, days)});
      expect(await db.booking.count({where: {email: 'maria@example.test', status: 'CONFIRMED'}})).toBe(4);
      expect((await book(visitor(), {start: slot(12, 3)})).json.error).toBe('slot_unavailable');
    });

    it('an account and staff too', async () => {
      const id = await make({allowRepeat: true});
      const as = {firstName: undefined, lastName: undefined, email: undefined};
      await booked(as, member);
      await booked({...as, start: slot(12)}, member);
      await booked({start: slot(14)});
      const staff = await admin.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: slot(16), timezone: 'UTC', firstName: 'Maria', email: 'maria@example.test'}, {'idempotency-key': crypto.randomUUID()});
      expect(staff.status, JSON.stringify(staff.json)).toBe(201);
    });
  });

  describe('contact details', () => {
    it('are public, checked, saved on their own, and end the emails to clients', async () => {
      const put = (who: Browser, body: Record<string, unknown>) => who.request('PUT', '/site-api/booking-settings', body);
      expect((await put(member, {contactEmail: 'hello@salon.test'})).status).toBe(403);
      const bad = await put(admin, {contactEmail: 'nope', contactPhone: '12'});
      expect([bad.status, Object.keys(bad.json.fields as object)]).toEqual([422, ['contactEmail', 'contactPhone']]);
      expect((await put(admin, {})).status).toBe(422);
      expect((await put(admin, {contactEmail: 'Hello@Salon.test', contactPhone: '+44 20 7946 0000'})).status).toBe(200);
      // The switch alone still works, and leaves them.
      expect((await put(admin, {guestBookingEnabled: true})).status).toBe(200);
      expect((await visitor().get('/site-api/booking-settings')).json.settings).toEqual({guestBookingEnabled: true, guestPayEnabled: false, contactEmail: 'hello@salon.test', contactPhone: '+442079460000', privacyUrl: null, bookingTheme: 'LIGHT', bookingAccent: null, wordHost: null, wordGuest: null, wordEvent: null, weekStartsOn: 1, ratingsEnabled: false, ratingsPublic: false, newsEnabled: false, newsText: '', unfinishedEnabled: false, unfinishedHours: 24});
      await make();
      await booked();
      const mail = mailTo('maria@example.test', 'Confirmed')[0]!;
      expect(mail.text).toContain('Questions? You can email hello@salon.test or call +442079460000.');
      expect(mail.replyTo).toBe('hello@salon.test');
      expect(mailTo('sara@example.test', 'New booking')[0]!.text).not.toContain('Questions?');
      expect((await put(admin, {contactEmail: '', contactPhone: null})).json.settings).toMatchObject({contactEmail: null, contactPhone: null});
      const audits = await db.auditEvent.findMany({where: {action: 'booking_settings_changed'}, select: {meta: true}});
      expect(JSON.stringify(audits)).not.toContain('salon');
    });
  });

  describe('time off over bookings', () => {
    const path = (from: string, to: string, hostId?: number) => `/site-api/time-off/bookings?startsAt=${from}&endsAt=${to}${hostId ? `&hostId=${hostId}` : ''}`;

    it('lists what is already booked then, and saving leaves it booked', async () => {
      await make({bufferAfterMin: 30});
      const id = await booked();
      const hit = (await sara.get(path(slot(9), slot(17)))).json;
      expect(hit).toMatchObject({total: 1, items: [{id, title: 'Haircut', name: 'Maria Lopez', startsAt: slot(10)}]});
      // Only the buffer after it: not in the way.
      expect((await sara.get(path(slot(11), slot(12)))).json).toEqual({total: 0, items: []});
      expect((await sara.post('/site-api/time-off', {startsAt: slot(9), endsAt: slot(17)})).status).toBe(201);
      expect((await row(id)).status).toBe('CONFIRMED');
      await admin.post(`/site-api/bookings/admin/${id}/cancel`);
      expect((await sara.get(path(slot(9), slot(17)))).json).toMatchObject({total: 0});
    });

    it('another host’s only for staff who manage everyone’s; names only for who may read the bookings', async () => {
      await make();
      await booked();
      expect((await visitor().get(path(slot(9), slot(17)))).status).toBe(401);
      expect((await member.get(path(slot(9), slot(17)))).status).toBe(403);
      expect((await bob.get(path(slot(9), slot(17), saraId))).status).toBe(404);
      expect((await admin.get(path(slot(9), slot(17), saraId))).json).toMatchObject({total: 1});
      expect((await admin.get(path(slot(17), slot(9), saraId))).status).toBe(422);
      await giveRole('member@example.test', 'planner', ['site:schedule:manage']);
      const planner = (await member.get(path(slot(9), slot(17), saraId))).json as {items: {name: string | null}[]};
      expect(planner.items[0]!.name).toBeNull();
    });
  });

  describe('a client asks to be forgotten', () => {
    const contactId = async (who = admin) => ((await who.get('/site-api/contacts')).json.items as {id: string; name: string}[]).find(c => c.name.startsWith('Maria'))!.id;

    it('refuses while a booking is ahead or a refund is owed, then takes every detail and keeps the booking', async () => {
      await make({questions: [{label: 'Allergies', kind: 'text', required: false}], locations: [{kind: 'PHONE_INVITEE'}]});
      const question = await db.inviteeQuestion.findFirstOrThrow({select: {id: true}});
      const id = await booked({answers: {[question.id]: 'Nuts'}, phone: '+442079460000', location: 0, guests: ['friend@example.test']});
      await sara.request('PUT', `/site-api/bookings/admin/${id}/note`, {note: 'Maria likes tea'});
      await paid(id);
      await db.order.create({data: {checkoutId: `pcs_${id}`, priceKey: 'cut', email: 'maria@example.test', status: 'paid', amountCents: 5000, currency: 'USD'}});
      const contact = await contactId();
      const erase = (who: Browser) => who.post(`/site-api/contacts/${contact}/erase`);
      expect((await visitor().post(`/site-api/contacts/${contact}/erase`)).status).toBe(401);
      expect((await sara.post(`/site-api/contacts/${contact}/erase`)).status).toBe(403);
      expect((await erase(admin)).json.error).toBe('has_upcoming');
      await admin.post(`/site-api/bookings/admin/${id}/cancel`, {reason: 'Maria is moving away'});
      expect((await erase(admin)).json.error).toBe('refund_owed');
      await admin.post(`/site-api/bookings/admin/${id}/refunded`);

      const done = await erase(admin);
      expect([done.status, done.json.bookings]).toEqual([200, 1]);
      const after = await db.booking.findUniqueOrThrow({where: {id}, include: {guests: true}});
      expect(after).toMatchObject({firstName: 'Erased', lastName: 'client', email: null, userId: null, answers: [], cancelNote: null, hostNote: null, manageTokenHash: null, locationValue: '', status: 'CANCELLED', priceKey: 'cut', guests: []});
      expect(after.erasedAt).not.toBeNull();
      expect(JSON.stringify(after)).not.toMatch(/maria|lopez|7946|nuts|tea/i);
      expect(await db.order.findFirstOrThrow({select: {email: true, amountCents: true}})).toEqual({email: null, amountCents: 5000});
      expect((await admin.get('/site-api/contacts')).json.items).toEqual([]);
      expect((await admin.get(`/site-api/bookings/admin/${id}`)).status).toBe(200);
      expect((await erase(admin)).status).toBe(404);
      expect(JSON.stringify(await db.auditEvent.findMany({where: {action: 'contact_erased'}, select: {targetId: true, meta: true}}))).not.toMatch(/maria/i);
    });

    it('leaves other clients alone, and takes the address off bookings they were a guest of', async () => {
      await make();
      const other = await booked({email: 'other@example.test', firstName: 'Olga', guests: ['maria@example.test', 'kim@example.test']});
      const id = await booked({start: slot(14)});
      await admin.post(`/site-api/bookings/admin/${id}/cancel`);
      expect((await admin.post(`/site-api/contacts/${await contactId()}/erase`)).status).toBe(200);
      expect(await db.booking.findUniqueOrThrow({where: {id: other}, select: {email: true, firstName: true, guests: {select: {email: true}}}})).toEqual({email: 'other@example.test', firstName: 'Olga', guests: [{email: 'kim@example.test'}]});
    });

    it('an account takes the bookings staff made with its address along', async () => {
      const service = await make({allowRepeat: true});
      const own = await booked({firstName: undefined, lastName: undefined, email: undefined}, member);
      const made = await admin.request('POST', '/site-api/bookings/admin', {appointmentId: service, start: slot(15), firstName: 'Mem', lastName: 'Ber', email: 'member@example.test', note: 'Phoned'}, {'idempotency-key': crypto.randomUUID()});
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      const handle = `u${await userId('member@example.test')}`;
      await admin.post(`/site-api/bookings/admin/${own}/cancel`);
      expect((await admin.post(`/site-api/contacts/${handle}/erase`)).json.error).toBe('has_upcoming');
      await admin.post(`/site-api/bookings/admin/${made.json.id as number}/cancel`);
      expect((await admin.post(`/site-api/contacts/${handle}/erase`)).json.bookings).toBe(2);
      expect(await row(made.json.id as number)).toMatchObject({firstName: 'Erased', email: null, hostNote: null});
    });

    it('a client staff booked without an address is erased from the booking, that one only', async () => {
      const service = await make();
      const phoned = async (firstName: string, hour: number) => {
        const made = await admin.request('POST', '/site-api/bookings/admin', {appointmentId: service, start: slot(hour), firstName, phone: '+442079460000'}, {'idempotency-key': crypto.randomUUID()});
        expect(made.status, JSON.stringify(made.json)).toBe(201);
        await admin.post(`/site-api/bookings/admin/${made.json.id as number}/cancel`);
        return made.json.id as number;
      };
      const [id, other] = [await phoned('Paula', 10), await phoned('Quinn', 12)];
      expect((await sara.post(`/site-api/contacts/g${id}/erase`)).status).toBe(403);
      expect((await admin.post(`/site-api/contacts/g${id}/erase`)).json.bookings).toBe(1);
      expect(JSON.stringify(await row(id))).not.toMatch(/paula|7946/i);
      expect((await row(other)).firstName).toBe('Quinn');
      expect((await admin.post(`/site-api/contacts/g${id}/erase`)).status).toBe(404);
      expect((await admin.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({erased: true});
    });

    it('an account’s bookings lose them; the account itself stays', async () => {
      await make();
      const id = await booked({firstName: undefined, lastName: undefined, email: undefined}, member);
      await admin.post(`/site-api/bookings/admin/${id}/cancel`);
      expect((await admin.post(`/site-api/contacts/u${await userId('member@example.test')}/erase`)).status).toBe(200);
      expect(await row(id)).toMatchObject({userId: null, firstName: 'Erased'});
      expect((await member.get('/site-api/me')).status).toBe(200);
      expect((await member.get('/site-api/bookings/mine')).json.items).toEqual([]);
    });
  });

  it('the setup guide’s meetings check is for people who see the settings', async () => {
    expect((await member.get('/site-api/booking-settings/meetings')).status).toBe(403);
    expect((await admin.get('/site-api/booking-settings/meetings')).json).toEqual({available: true});
    // Without a package the platform still says `available`: the guide must not.
    meetingMode.current = 'needs_package';
    expect((await admin.get('/site-api/booking-settings/meetings')).json).toEqual({available: false});
    meetingMode.current = 'ok';
  });
});
