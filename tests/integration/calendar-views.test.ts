import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {PopularTimes} from '../../src/lib/popular-times';
import {weekStartOf} from '../../src/lib/week';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The calendar's views, against a real Postgres: how a service's times are laid out, the first day of the week, what
 * may be dragged in the staff calendar and what the move then answers, and "Popular times" in Analytics.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Record<string, unknown> = {}) => ({title: 'Haircut', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', visibility: 'PUBLIC', weeklyHours: allWeek, questions: [], ...over});
const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('calendar views (integration, real Postgres)', () => {
  let admin: Browser;
  let sara: Browser;
  let bob: Browser;
  let viewer: Browser;
  let member: Browser;
  let saraId: number;
  let bobId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    [admin, sara, bob, viewer, member] = [
      await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'),
      await signedIn(app, 'sara@example.test', undefined, '203.0.113.3'),
      await signedIn(app, 'bob@example.test', undefined, '203.0.113.4'),
      await signedIn(app, 'viewer@example.test', undefined, '203.0.113.5'),
      await signedIn(app, 'member@example.test', undefined, '203.0.113.6'),
    ];
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('sara@example.test', 'stylist', OWN);
    await giveRole('bob@example.test', 'stylist', OWN);
    await giveRole('viewer@example.test', 'viewer', ['site:booking:read']);
    [saraId, bobId] = [await userId('sara@example.test'), await userId('bob@example.test')];
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', service({hostId: saraId, ...over}));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const booked = async (over: Record<string, unknown> = {}) => {
    const res = await visitor().post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };

  describe('how a service shows its times', () => {
    it('is the month unless the owner chooses, is checked, and reaches the public page at once', async () => {
      const id = await make();
      const shown = async () => ((await visitor().get('/site-api/appointments/haircut')).json.appointment as {bookingLayout: string}).bookingLayout;
      expect(await shown()).toBe('MONTH');
      for (const bookingLayout of ['WEEK', 'COLUMN', 'MONTH']) {
        const saved = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {bookingLayout});
        expect([saved.status, (saved.json.appointment as {bookingLayout: string}).bookingLayout]).toEqual([200, bookingLayout]);
        expect(await shown()).toBe(bookingLayout);
      }
      for (const bookingLayout of ['week', 'LIST', '', null, 3]) {
        const bad = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {bookingLayout});
        expect([bad.status, Object.keys((bad.json.fields ?? {}) as object)], String(bookingLayout)).toEqual([422, ['bookingLayout']]);
      }
      // Another field alone leaves it.
      await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {bookingLayout: 'WEEK'});
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {description: 'New'})).status).toBe(200);
      expect(await shown()).toBe('WEEK');
      // Somebody else's service.
      expect((await bob.request('PATCH', `/site-api/appointments/manage/${id}`, {bookingLayout: 'MONTH'})).status).toBe(404);
    });
  });

  describe('the first day of the week', () => {
    const put = (who: Browser, body: Record<string, unknown>) => who.request('PUT', '/site-api/booking-settings', body);

    it('is Monday until the owner changes it; only the settings permission may, and only to a day', async () => {
      const now = async () => ((await visitor().get('/site-api/booking-settings')).json.settings as {weekStartsOn: number}).weekStartsOn;
      expect(await now()).toBe(1);
      expect((await put(visitor(), {weekStartsOn: 0})).status).toBe(401);
      expect((await put(sara, {weekStartsOn: 0})).status).toBe(403);
      for (const weekStartsOn of [-1, 7, 1.5, '1', null]) {
        const bad = await put(admin, {weekStartsOn});
        expect([bad.status, Object.keys((bad.json.fields ?? {}) as object)], String(weekStartsOn)).toEqual([422, ['weekStartsOn']]);
      }
      expect(await now()).toBe(1);
      expect((await put(admin, {weekStartsOn: 0})).json.settings).toMatchObject({weekStartsOn: 0, guestBookingEnabled: true});
      expect(await now()).toBe(0);
      // Another setting leaves it.
      expect((await put(admin, {contactPhone: '+442079460000'})).json.settings).toMatchObject({weekStartsOn: 0});
    });

    it('decides what "This week" holds, in the list and for each first day', async () => {
      const appointmentId = await make();
      const days = Array.from({length: 15}, (_, i) => addDays(today(), i - 7));
      await db.booking.createMany({data: days.map(d => ({appointmentId, hostId: saraId, startsAt: new Date(`${d}T12:00:00Z`), endsAt: new Date(`${d}T13:00:00Z`), email: `${d}@example.test`, status: 'CONFIRMED'}))});
      for (const weekStartsOn of [1, 0, 6, 3]) {
        expect((await put(admin, {weekStartsOn})).status).toBe(200);
        const items = (await admin.get('/site-api/bookings/admin?when=week&tz=UTC')).json.items as {startsAt: string}[];
        const first = weekStartOf(today(), weekStartsOn);
        expect(items.map(i => i.startsAt.slice(0, 10)).sort(), String(weekStartsOn)).toEqual(Array.from({length: 7}, (_, i) => addDays(first, i)));
      }
    });
  });

  describe('dragging in the staff calendar', () => {
    type Item = {id: number; canMove: boolean; emailed: boolean};
    const calendar = async (who: Browser) => {
      const res = await who.get(`/site-api/bookings/admin/calendar?from=${addDays(today(), -2)}&to=${addDays(today(), 6)}&tz=UTC`);
      expect(res.status).toBe(200);
      return new Map((res.json.items as Item[]).map(i => [i.id, i]));
    };

    it('offers only what the viewer may move: confirmed, not over, and theirs', async () => {
      const mine = await make();
      await make({title: 'Shave', hostId: bobId});
      const [cut, shave] = [await booked(), await booked({appointment: 'shave', start: slot(12)})];
      const at = (from: string) => ({startsAt: new Date(from), endsAt: new Date(Date.parse(from) + 3_600_000)});
      const base = {appointmentId: mine, hostId: saraId, email: 'x@example.test'};
      const over = await db.booking.create({data: {...base, ...at(slot(9, -1)), status: 'CONFIRMED'}});
      const request = await db.booking.create({data: {...base, ...at(slot(15)), status: 'PENDING_APPROVAL', holdExpiresAt: new Date(slot(15))}});
      const unpaid = await db.booking.create({data: {...base, email: 'y@example.test', ...at(slot(16)), status: 'PENDING_PAYMENT', holdExpiresAt: new Date(Date.now() + 600_000)}});
      const silent = await db.booking.create({data: {...base, email: null, createdById: saraId, ...at(slot(18)), status: 'CONFIRMED'}});

      const can = async (who: Browser) => [...(await calendar(who)).values()].filter(i => i.canMove).map(i => i.id).sort((a, b) => a - b);
      expect(await can(admin)).toEqual([cut, shave, silent.id].sort((a, b) => a - b));
      expect(await can(sara)).toEqual([cut, silent.id]);
      expect(await can(bob)).toEqual([shave]);
      // Sees every booking, moves none.
      expect((await calendar(viewer)).size).toBe(6);
      expect(await can(viewer)).toEqual([]);
      const seen = await calendar(admin);
      expect([over.id, request.id, unpaid.id].map(id => seen.get(id)?.canMove)).toEqual([false, false, false]);
      expect([seen.get(cut)?.emailed, seen.get(silent.id)?.emailed]).toEqual([true, false]);
      // The route it leads to says the same.
      expect((await viewer.post(`/site-api/bookings/admin/${cut}/move`, {start: slot(14)})).status).toBe(403);
      expect((await bob.post(`/site-api/bookings/admin/${cut}/move`, {start: slot(14)})).status).toBe(404);
      expect((await sara.post(`/site-api/bookings/admin/${over.id}/move`, {start: slot(14)})).status).toBe(409);
    });

    it('a drop on a free time moves it; a taken one is refused in words and nothing changes; two drops on one time: one wins', async () => {
      await make();
      const [a, b, c] = [await booked(), await booked({start: slot(12), email: 'li@example.test'}), await booked({start: slot(16), email: 'jo@example.test'})];
      const when = async (id: number) => (await db.booking.findUniqueOrThrow({where: {id}})).startsAt.toISOString();
      // What the calendar offers while dragging: its own time is free, the others' are not.
      const free = await sara.get(`/site-api/bookings/admin/${a}/slots?from=${addDays(today(), 2)}&to=${addDays(today(), 2)}&tz=UTC`);
      const times = (free.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
      expect([slot(10), slot(12), slot(14)].map(t => times.includes(t))).toEqual([true, false, true]);

      const taken = await sara.post(`/site-api/bookings/admin/${a}/move`, {start: slot(12)});
      expect([taken.status, taken.json.message]).toEqual([409, 'That time was just taken. Choose another.']);
      expect(await when(a)).toBe(slot(10));

      const both = await Promise.all([sara.post(`/site-api/bookings/admin/${a}/move`, {start: slot(14)}), admin.post(`/site-api/bookings/admin/${b}/move`, {start: slot(14)})]);
      expect(both.map(r => r.status).sort()).toEqual([200, 409]);
      expect([await when(a), await when(b)].filter(t => t === slot(14))).toHaveLength(1);
      expect(await when(c)).toBe(slot(16));
    });
  });

  it('where bookings came from: by source and campaign, only what counts, and only their own', async () => {
    expect((await sara.post('/site-api/appointments/manage', service())).status).toBe(201);
    const book = async (hour: number, utm: object | undefined, who = `c${hour}@example.test`) =>
      expect((await visitor().post('/site-api/bookings', {appointment: 'haircut', start: slot(hour), timezone: 'UTC', firstName: 'Ann', lastName: 'B', email: who, answers: {}, ...(utm ? {utm} : {})})).status).toBe(201);
    await book(9, {source: 'newsletter', campaign: 'summer'});
    await book(11, {source: 'newsletter', campaign: 'summer'});
    await book(13, {source: 'instagram'});
    await book(15, undefined);
    const of = async (who: Browser, query = '') => (await who.get(`/site-api/analytics/campaigns${query}`)).json.campaigns as {items: unknown[]; more: boolean};
    const all = [{source: 'newsletter', campaign: 'summer', bookings: 2}, {source: 'instagram', campaign: null, bookings: 1}];
    expect(await of(viewer)).toMatchObject({items: all, more: false});
    expect((await of(sara)).items).toEqual(all);
    expect((await of(bob)).items).toEqual([]);
    // A request nobody said yes to is not a booking.
    await db.booking.updateMany({where: {email: 'c13@example.test'}, data: {status: 'CANCELLED', cancelReason: 'declined'}});
    expect((await of(viewer)).items).toEqual(all.slice(0, 1));
    expect((await of(viewer, `?from=${addDays(today(), -9)}&to=${addDays(today(), -5)}`)).items).toEqual([]);
    expect((await sara.get(`/site-api/analytics/campaigns?hostId=${bobId}`)).status).toBe(404);
    expect((await member.get('/site-api/analytics/campaigns')).status).toBe(403);
  });

  describe('popular times', () => {
    const read = async (who: Browser, query = '') => {
      const res = await who.get(`/site-api/analytics/popular-times${query}`);
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      return res.json.popular as PopularTimes;
    };
    let seq = 0;
    const met = (appointmentId: number, hostId: number, startsAt: string, status = 'CONFIRMED') =>
      db.booking.create({data: {appointmentId, hostId, startsAt: new Date(startsAt), endsAt: new Date(Date.parse(startsAt) + 3_600_000), email: `p${seq++}@example.test`, status, ...(status === 'NO_SHOW' ? {noShowAt: new Date()} : {})}, select: {id: true}});
    const on = (daysAgo: number, time: string) => `${addDays(today(), -daysAgo)}T${time}:00.000Z`;
    const weekday = (daysAgo: number) => new Date(`${addDays(today(), -daysAgo)}T00:00:00Z`).getUTCDay();
    const cell = (p: PopularTimes, daysAgo: number, hour: number) => p.times.find(t => t.weekday === weekday(daysAgo) && t.hour === hour)?.meetings ?? 0;

    it('counts confirmed and no-show meetings by weekday and hour, a group session once, and nothing else', async () => {
      const cut = await make();
      const group = await make({title: 'Class', capacity: 5, hostId: bobId});
      await met(cut, saraId, on(3, '14:00'));
      await met(cut, saraId, on(3, '14:45'));
      await met(cut, saraId, on(10, '14:00'), 'NO_SHOW'); // the same weekday, a week before
      await met(cut, saraId, on(4, '09:59'));
      for (const status of ['CANCELLED', 'PENDING_PAYMENT', 'PENDING_APPROVAL']) await met(cut, saraId, on(3, '14:00'), status);
      for (let i = 0; i < 4; i++) await met(group, bobId, on(5, '18:00'));
      await met(cut, saraId, on(40, '14:00')); // before the 30 days shown

      const all = await read(admin);
      expect(all).toMatchObject({from: addDays(today(), -29), to: today(), timezone: 'UTC', meetings: 5});
      // By the service's own clock: 14:00 UTC is 20:00 in Dhaka, and what starts at 18:00 UTC is the next day there.
      await db.appointment.update({where: {id: cut}, data: {timezone: 'Asia/Dhaka'}});
      const dhaka = await read(admin, `?appointmentId=${cut}`);
      expect([dhaka.timezone, cell(dhaka, 3, 20), cell(dhaka, 4, 15), dhaka.meetings]).toEqual(['Asia/Dhaka', 3, 1, 4]);
      expect((await read(admin)).timezone).toBeNull();
      await db.appointment.update({where: {id: cut}, data: {timezone: 'UTC'}});
      expect([cell(all, 3, 14), cell(all, 4, 9), cell(all, 5, 18), all.times.length]).toEqual([3, 1, 1, 3]);
      expect((await read(admin, `?from=${addDays(today(), -40)}&to=${addDays(today(), -40)}`)).meetings).toBe(1);
      expect((await read(admin, `?from=${addDays(today(), -4)}&to=${addDays(today(), -3)}`)).meetings).toBe(3);
      expect((await read(admin, `?appointmentId=${group}`)).meetings).toBe(1);
      expect((await read(admin, `?hostId=${saraId}`)).meetings).toBe(4);
      expect((await read(admin, `?hostId=${saraId}&appointmentId=${group}`)).times).toEqual([]);
    });

    it('is theirs alone for a host, and checked as the rest of Analytics is', async () => {
      const cut = await make();
      const shave = await make({title: 'Shave', hostId: bobId});
      await met(cut, saraId, on(3, '14:00'));
      const shared = await met(shave, bobId, on(3, '16:00'));
      // Sara was one of the hosts of a meeting of Bob's service.
      await db.bookingHost.create({data: {bookingId: shared.id, hostId: saraId, appointmentId: shave, blockedFrom: new Date(on(3, '16:00')), blockedTo: new Date(on(3, '17:00')), seatKey: 1n, active: true}});
      await met(shave, bobId, on(3, '18:00'));
      expect((await read(admin)).meetings).toBe(3);
      expect((await read(sara)).meetings).toBe(2);
      expect((await read(sara, `?hostId=${saraId}`)).meetings).toBe(2);
      expect((await read(bob)).meetings).toBe(2);
      expect((await sara.get(`/site-api/analytics/popular-times?hostId=${bobId}`)).status).toBe(404);
      expect((await member.get('/site-api/analytics/popular-times')).status).toBe(403);
      expect((await visitor().get('/site-api/analytics/popular-times')).status).toBe(401);
      expect((await admin.get(`/site-api/analytics/popular-times?from=${addDays(today(), -400)}&to=${today()}`)).status).toBe(422);
      expect((await admin.get('/site-api/analytics/popular-times?from=x&to=y')).status).toBe(422);
    });
  });
});
