import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn} from './support/harness';
import {failPlatform, money, payPlatform, payStripe, resetMoney, useStripe} from './support/money';

/** Coupons (C40): a code opens a hidden cheaper price; the database counts the uses. */
const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Haircut',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  priceKeys: ['long-50'],
  ...over,
});

describe.skipIf(!DATABASE_URL)('coupons (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let ip = 0;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
  });
  const make = async (over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const coupon = async (appointmentId: number, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/coupons', {code: 'summer', appointmentId, minutes: 60, priceKey: 'short-20', ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.coupon as {id: number}).id;
  };
  const guestsMayPay = async () => expect((await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: true})).status).toBe(200);
  const book = (over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'UTC', answers: {}, ...over});
  const guest = (over: Record<string, unknown> = {}) => {
    const n = ++ip;
    return book({firstName: 'Ana', lastName: 'Ruiz', email: `g${n}@example.test`, ...over}, new Browser(app, `198.51.100.${n}`));
  };
  const check = (code: string, over: Record<string, unknown> = {}) => new Browser(app, `198.51.100.${200 + (++ip % 50)}`).post('/site-api/coupons/check', {appointment: 'haircut', duration: 60, code, ...over});
  const uses = async (id: number) => (await db.coupon.findUniqueOrThrow({where: {id}, select: {uses: true}})).uses;
  const checkoutOf = (r: {json: Record<string, unknown>}) => (r.json.checkout as {id: string}).id;

  it('the code opens the price, which nothing shows or books without it', async () => {
    const id = await make();
    const page = async () => (await member.get('/site-api/appointments/haircut')).json.appointment as Record<string, unknown>;
    expect((await page()).coupons).toBe(false);
    const c = await coupon(id);
    // The cached page was cleared: the form asks for a code now, and says nothing of the price.
    expect(await page()).toMatchObject({coupons: true, priceKeys: ['long-50']});
    expect(JSON.stringify(await page())).not.toContain('short-20');

    expect((await book({priceKey: 'short-20'})).json.fields).toEqual({priceKey: 'Choose a price.'});
    expect((await book({coupon: 'WINTER'})).json.fields).toHaveProperty('coupon');
    expect((await check('winter')).status).toBe(422);
    expect((await check(' Sum mer ')).json).toEqual({code: 'SUMMER', price: '£20.00'});
    expect(money.started).toBe(0);

    // Whatever else the browser says about the price.
    const made = await book({coupon: 'summer', priceKey: 'long-50'});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(money.checkouts.get(checkoutOf(made))).toMatchObject({price: 'short-20', amountCents: 2000});
    await payPlatform(checkoutOf(made), {tell: 2});
    expect(await db.booking.findFirstOrThrow({select: {status: true, priceKey: true, couponId: true}})).toEqual({status: 'CONFIRMED', priceKey: 'short-20', couponId: c});
    expect(await uses(c)).toBe(1);
  });

  it('two people never take the last use', async () => {
    const id = await make({capacity: 20});
    await guestsMayPay();
    const c = await coupon(id, {maxUses: 2});
    const all = await Promise.all(Array.from({length: 8}, () => guest({coupon: 'SUMMER'})));
    expect(all.map(r => r.status).sort()).toEqual([201, 201, 409, 409, 409, 409, 409, 409]);
    expect(all.find(r => r.status === 409)!.json).toMatchObject({error: 'coupon_unavailable', fields: {coupon: 'This code has been used as many times as it can be.'}});
    expect([await uses(c), await db.booking.count()]).toEqual([2, 2]);
    expect((await check('SUMMER')).json.fields).toEqual({coupon: 'This code has been used as many times as it can be.'});
    // A taken time takes no use, and somebody without the code books as usual.
    expect((await guest()).status).toBe(201);
  });

  it('a round robin takes one use too', async () => {
    const hosts = [];
    for (const n of [1, 2]) {
      await signedIn(app, `host${n}@example.test`, undefined, `203.0.113.${20 + n}`);
      hosts.push((await db.user.findFirstOrThrow({where: {email: `host${n}@example.test`}, select: {id: true}})).id);
    }
    await letHost(...hosts);
    const id = await make();
    await db.appointment.update({where: {id}, data: {assignment: 'ROUND_ROBIN', hostId: null, pool: {create: hosts.map(userId => ({userId}))}}});
    await guestsMayPay();
    const c = await coupon(id, {maxUses: 1});
    const both = await Promise.all([guest({coupon: 'SUMMER'}), guest({coupon: 'SUMMER'})]);
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    expect([await uses(c), await db.booking.count()]).toEqual([1, 1]);
  });

  it('a payment that fails, never starts, or never comes gives the use back', async () => {
    const id = await make();
    const c = await coupon(id, {maxUses: 1});
    const failed = await book({coupon: 'SUMMER'});
    expect(await uses(c)).toBe(1);
    await failPlatform(checkoutOf(failed));
    expect(await uses(c)).toBe(0);

    money.down = true;
    expect((await book({coupon: 'SUMMER'})).status).toBeGreaterThanOrEqual(500);
    expect(await uses(c)).toBe(0);
    money.down = false;

    expect((await book({coupon: 'SUMMER'})).status).toBe(201);
    await db.booking.updateMany({where: {status: 'PENDING_PAYMENT'}, data: {holdExpiresAt: new Date(Date.now() - 60_000)}});
    await runBookingCleanup(db);
    expect(await uses(c)).toBe(0);
    // They left the checkout and book another time with the same code: their own hold isn't in the way.
    expect((await book({coupon: 'SUMMER'})).status).toBe(201);
    expect((await book({coupon: 'SUMMER', start: slot(15)})).status).toBe(201);
    expect(await uses(c)).toBe(1);
  });

  it('a payment after its hold ran out takes the use again, or is a refund owed when it is gone', async () => {
    const id = await make();
    await guestsMayPay();
    const c = await coupon(id, {maxUses: 1});
    const lapse = async (bookingId: number) => {
      await db.booking.update({where: {id: bookingId}, data: {holdExpiresAt: new Date(Date.now() - 60_000)}});
      await runBookingCleanup(db);
    };
    const newest = async () => (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
    const late = await guest({coupon: 'SUMMER'});
    const lateId = await newest();
    await lapse(lateId);
    expect(await uses(c)).toBe(0);
    const other = await guest({coupon: 'SUMMER', start: slot(15)});
    const otherId = await newest();
    await payPlatform(checkoutOf(late));
    expect(await db.booking.findUniqueOrThrow({where: {id: lateId}, select: {status: true, needsRefund: true}})).toEqual({status: 'CANCELLED', needsRefund: true});
    await lapse(otherId);
    await payPlatform(checkoutOf(other));
    expect((await db.booking.findUniqueOrThrow({where: {id: otherId}, select: {status: true}})).status).toBe('CONFIRMED');
    expect(await uses(c)).toBe(1);
  });

  it('is for one length, at the owner’s own Stripe and at the location too', async () => {
    const id = await make({durationMin: 30, durationOptions: [30, 60], priceKeys: ['short-20'], lengthPrices: [{minutes: 60, priceKey: 'extra-80'}]});
    await useStripe();
    await coupon(id, {priceKey: 'long-50'});
    expect((await check('SUMMER', {duration: 30})).status).toBe(422);
    expect((await book({coupon: 'SUMMER', duration: 30})).json.fields).toHaveProperty('coupon');
    const made = await book({coupon: 'SUMMER', duration: 60});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(await db.providerCheckout.findFirstOrThrow({select: {price: {select: {key: true, amountMinor: true}}}})).toEqual({price: {key: 'long-50', amountMinor: 5000}});
    await payStripe(checkoutOf(made));
    expect((await db.booking.findFirstOrThrow({select: {status: true}})).status).toBe('CONFIRMED');

    await db.appointment.update({where: {id}, data: {payWhere: 'LOCATION'}});
    await guestsMayPay();
    const there = await guest({coupon: 'SUMMER', duration: 60, start: slot(15)});
    expect([there.status, (there.json.booking as {toPay: string}).toPay]).toEqual([201, '£50.00']);
  });

  it('ends on its last day, and when staff stop it', async () => {
    const id = await make();
    const c = await coupon(id, {expiresAt: new Date(Date.now() + 86_400_000).toISOString()});
    await db.coupon.update({where: {id: c}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await book({coupon: 'SUMMER'})).json.fields).toEqual({coupon: 'This code has ended.'});
    expect((await owner.request('DELETE', `/site-api/coupons/${c}`)).status).toBe(200);
    expect((await owner.request('DELETE', `/site-api/coupons/${c}`)).status).toBe(404);
    expect((await owner.get('/site-api/coupons')).json.items).toEqual([]);
    expect(((await member.get('/site-api/appointments/haircut')).json.appointment as {coupons: boolean}).coupons).toBe(false);
    // The code is free for a new one.
    await coupon(id);
  });

  it('staff: only a lower price in the same money, one code once, and only who manages payments', async () => {
    const id = await make();
    money.prices.push({key: 'euro-10', name: 'Euro', amountCents: 1000, currency: 'EUR'});
    const post = (over: Record<string, unknown>, by = owner) => by.post('/site-api/coupons', {code: 'SUMMER', appointmentId: id, minutes: 60, priceKey: 'short-20', ...over});
    for (const [over, field] of [
      [{priceKey: 'extra-80'}, 'priceKey'],
      [{priceKey: 'long-50'}, 'priceKey'],
      [{priceKey: 'euro-10'}, 'priceKey'],
      [{priceKey: 'nothing'}, 'priceKey'],
      [{minutes: 45}, 'minutes'],
      [{appointmentId: 999_999}, 'appointmentId'],
      [{code: 'a!'}, 'code'],
      [{maxUses: 0}, 'maxUses'],
      [{expiresAt: '2020-01-01T00:00:00Z'}, 'expiresAt'],
    ] as const) {
      const r = await post(over);
      expect([r.status, Object.keys((r.json.fields ?? {}) as object)], JSON.stringify(over)).toEqual([422, [field]]);
    }
    await coupon(id);
    expect((await post({code: 'Summer'})).json.fields).toEqual({code: 'This service has this code already.'});
    expect((await owner.get('/site-api/coupons')).json).toMatchObject({items: [{code: 'SUMMER', service: 'Haircut', minutes: 60, uses: 0, maxUses: null, price: {amountCents: 2000}}], services: [{id, lengths: [60]}]});
    expect((await post({code: 'OTHER'}, member)).status).toBe(403);
    expect((await member.get('/site-api/coupons')).status).toBe(403);
    expect(await db.auditEvent.count({where: {action: 'coupon_created'}})).toBe(1);
  });
});
