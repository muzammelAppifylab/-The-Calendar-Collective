import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, payPlatform, resetMoney, useStripe} from './support/money';

/** "Pay at the location" (K51): booked at once, with what is owed written down; staff mark it as paid. */
const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

describe.skipIf(!DATABASE_URL)('paid at the location (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
  });
  const make = async (payWhere: string, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title: 'Massage',
      durationMin: 30,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      meetingUrl: 'https://meet.example.test/room',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      priceKeys: ['short-20'],
      payWhere,
      ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; payWhere: string};
  };
  const book = (over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'massage', start: slot(), timezone: 'UTC', answers: {}, ...over});
  const only = () => db.booking.findFirstOrThrow({select: {id: true, status: true, priceKey: true, checkoutId: true, dueMinor: true, dueCurrency: true, duePaidAt: true, duePaidHow: true, duePaidById: true, needsRefund: true}});
  const paid = (id: number, how: unknown, by = owner) => by.post(`/site-api/bookings/admin/${id}/paid`, {how});
  const list = async (query: string, by = owner) => (await by.get(`/site-api/bookings/admin?when=all&${query}`)).json.items as {id: number; due: unknown}[];

  it('is online unless the owner says otherwise', async () => {
    const made = await owner.post('/site-api/appointments/manage', {title: 'Plain', durationMin: 30, timezone: 'UTC', status: 'DRAFT', weeklyHours: [], priceKeys: ['short-20'], meetingUrl: 'https://meet.example.test/room'});
    expect(made.json.appointment).toMatchObject({payWhere: 'ONLINE'});
    await make('ONLINE');
    // Asking for it does nothing: the service decides.
    const done = await book({payAt: 'LOCATION'});
    expect([done.status, (done.json.booking as {status: string}).status]).toEqual([201, 'PENDING_PAYMENT']);
    expect((await only()).dueMinor).toBeNull();
    expect((await owner.post('/site-api/appointments/manage', {title: 'X', durationMin: 30, timezone: 'UTC', weeklyHours: [], payWhere: 'LATER'})).json.fields).toHaveProperty('payWhere');
  });

  it('at the location only: booked at once with the amount from the catalogue, guests too, and no checkout', async () => {
    await make('LOCATION');
    const guest = new Browser(app, '198.51.100.9');
    expect((await guest.get('/site-api/appointments/massage')).json.appointment).toMatchObject({payWhere: 'LOCATION', guestBookingAllowed: true, free: false});
    const done = await book({firstName: 'Ann', lastName: 'Lee', email: 'ann@example.test', dueMinor: 1, payAt: 'ONLINE'}, guest);
    expect(done.status, JSON.stringify(done.json)).toBe(201);
    expect(done.json).toMatchObject({checkout: null, booking: {status: 'CONFIRMED', toPay: '£20.00'}});
    expect(money.started).toBe(0);
    expect(await only()).toMatchObject({status: 'CONFIRMED', priceKey: 'short-20', checkoutId: null, dueMinor: 2000, dueCurrency: 'GBP', duePaidAt: null});
    // Said to the client.
    expect(emails.find(e => e.subject?.startsWith('Confirmed: Massage'))?.text).toContain('To pay at the location: £20.00');
  });

  it('the client chooses: said by them, and online stays the checkout', async () => {
    await make('CHOICE', {allowRepeat: true});
    expect((await book()).json.fields).toEqual({payAt: 'Choose how you would like to pay.'});
    const there = await book({payAt: 'LOCATION'});
    expect(there.json).toMatchObject({checkout: null, booking: {status: 'CONFIRMED', toPay: '£20.00'}});
    const online = await book({payAt: 'ONLINE', start: slot(14)});
    expect(online.json).toMatchObject({booking: {status: 'PENDING_PAYMENT', toPay: null}});
    await payPlatform((online.json.checkout as {id: string}).id, {tell: 2});
    expect(await db.booking.count({where: {status: 'CONFIRMED', dueMinor: null, checkoutId: {not: null}}})).toBe(1);
    // A guest may only do so where guests may pay.
    expect((await book({payAt: 'LOCATION', firstName: 'A', lastName: 'B', email: 'a@b.test', start: slot(16)}, new Browser(app, '198.51.100.9'))).status).toBe(401);
  });

  it('the amount is the picked provider’s, and a price that isn’t for sale books nothing', async () => {
    await useStripe();
    await make('LOCATION');
    expect((await book()).status).toBe(201);
    expect((await only()).dueMinor).toBe(2000);
    await db.providerPrice.updateMany({data: {archivedAt: new Date()}});
    const gone = await book({start: slot(15)}, await signedIn(app, 'other@example.test', undefined, '203.0.113.4'));
    expect([gone.status, gone.json.error]).toEqual([409, 'price_unavailable']);
    expect(await db.booking.count()).toBe(1);
  });

  it('staff mark it as paid once, and may take it back', async () => {
    await make('LOCATION');
    await book();
    const {id} = await only();
    expect((await list('needs=payment')).map(b => b.due)).toEqual([{amountMinor: 2000, currency: 'GBP', paidAt: null, how: null}]);
    expect((await paid(id, 'cheque')).status).toBe(422);
    // Pressed twice at once: one mark, one line in the activity.
    const both = await Promise.all([paid(id, 'cash'), paid(id, 'cash')]);
    expect(both.map(r => r.status)).toEqual([200, 200]);
    expect(await only()).toMatchObject({duePaidHow: 'cash', duePaidById: expect.any(Number)});
    expect(await db.auditEvent.count({where: {action: 'booking_paid'}})).toBe(1);
    expect((await paid(id, 'card')).status).toBe(409);
    expect(await list('needs=payment')).toEqual([]);
    const detail = (await owner.get(`/site-api/bookings/admin/${id}`)).json.booking;
    expect(detail).toMatchObject({due: {how: 'cash'}, paidBy: expect.any(String)});
    expect((await paid(id, null)).status).toBe(200);
    expect(await only()).toMatchObject({duePaidAt: null, duePaidHow: null, duePaidById: null});
    // Nobody else's to mark: no permission, and a host only their own.
    expect((await paid(id, 'cash', member)).status).toBe(403);
    expect((await paid(999_999, 'cash')).status).toBe(404);
  });

  it('a host marks only their own bookings', async () => {
    await make('LOCATION');
    await book();
    const {id} = await only();
    const host = await signedIn(app, 'host@example.test', undefined, '203.0.113.7');
    const role = await db.role.create({data: {slug: 'own-host', name: 'Own host'}, select: {id: true}});
    const permission = await db.permission.findUniqueOrThrow({where: {codename: 'site:booking:manage_own'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: permission.id}});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    expect((await paid(id, 'cash', host)).status).toBe(404);
    expect((await only()).duePaidAt).toBeNull();
  });

  it('cancelled: a refund is owed only when it was marked as paid', async () => {
    await make('LOCATION', {allowRepeat: true});
    await book();
    await book({start: slot(14)});
    const [first, second] = await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true}});
    await owner.post(`/site-api/bookings/admin/${first!.id}/cancel`, {});
    expect(await db.booking.findUniqueOrThrow({where: {id: first!.id}, select: {status: true, needsRefund: true}})).toEqual({status: 'CANCELLED', needsRefund: false});
    // Nothing is left to pay on it.
    expect((await paid(first!.id, 'cash')).status).toBe(409);
    const refunds = async () => ((await member.get('/site-api/bookings/mine')).json.items as {id: number; refund: string | null}[]).sort((a, b) => a.id - b.id).map(b => [b.id, b.refund]);
    // The client reads what happens to their money: nothing was paid yet.
    expect(await refunds()).toEqual([[first!.id, null], [second!.id, null]]);
    await paid(second!.id, 'card');
    expect(await refunds()).toEqual([[first!.id, null], [second!.id, 'if_cancelled']]);
    // The client cancels theirs, before the cut-off.
    const cancelled = await member.post(`/site-api/bookings/mine/${second!.id}/cancel`, {});
    expect([cancelled.status, (cancelled.json.booking as {refund: string}).refund]).toEqual([200, 'owed']);
    expect(await refunds()).toEqual([[first!.id, null], [second!.id, 'owed']]);
    expect(await db.booking.findUniqueOrThrow({where: {id: second!.id}, select: {status: true, needsRefund: true}})).toEqual({status: 'CANCELLED', needsRefund: true});
    expect((await owner.post(`/site-api/bookings/admin/${second!.id}/refunded`, {})).status).toBe(200);
    expect(await refunds()).toEqual([[first!.id, null], [second!.id, 'sent']]);
  });

  it('staff book it: owed the same way', async () => {
    const a = await make('LOCATION');
    const made = await owner.request('POST', '/site-api/bookings/admin', {appointmentId: a.id, start: slot(), timezone: 'UTC', firstName: 'Ann', lastName: '', location: 0, hostId: null, note: null, email: null, phone: null, duration: 30, priceKey: null}, {'idempotency-key': `staff-${crypto.randomUUID()}`});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(await only()).toMatchObject({status: 'CONFIRMED', dueMinor: 2000, dueCurrency: 'GBP'});
  });
});
