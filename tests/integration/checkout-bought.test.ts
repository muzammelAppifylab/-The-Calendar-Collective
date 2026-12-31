import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn} from './support/harness';
import {money, payPlatform, resetMoney} from './support/money';

/** What the checkout page says is being paid for, and the way back to an unpaid booking's checkout from "Your bookings". */
describe.skipIf(!DATABASE_URL)('what a checkout is for (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let other: Browser;
  let serviceId: number;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.membership.deleteMany({});
    resetMoney();
    money.prices.push({key: 'club-month', name: 'Club', amountCents: 2900, currency: 'GBP', interval: 'month', trialDays: 7}, {key: 'four-month', name: 'Four price', amountCents: 6000, currency: 'GBP', interval: 'month'});
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    const made = await owner.post('/site-api/appointments/manage', {
      title: 'Massage',
      durationMin: 30,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      priceKeys: ['short-20'],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    serviceId = (made.json.appointment as {id: number}).id;
  });

  const start = async (price: string, over: Record<string, unknown> = {}) => {
    const r = await member.post('/site-api/checkout', {price, successPath: '/thanks/', cancelPath: '/', ...over});
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return r.json.id as string;
  };
  const look = async (id: string, by = member) => (await by.get(`/site-api/checkout/${id}`)).json;
  const pack = async (over: Record<string, unknown>) => {
    const made = await owner.post('/site-api/packages/admin', {name: 'Massages', description: '', visits: 3, priceKey: 'long-50', serviceIds: [serviceId], onSale: true, ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.package as {id: number}).id;
  };

  it('a membership: its free days, unless this checkout was started without them', async () => {
    const renews = {every: 'month', count: 1, amountCents: 2900, trialDays: 7};
    // Nobody but our own server says it is without the trial.
    expect((await look(await start('club-month', {metadata: {noTrial: '1'}}))).bought).toEqual({title: 'Club', slots: null, renews});
    expect((await look(await start('club-month', {noTrial: true}))).bought).toEqual({title: 'Club', slots: null, renews: {...renews, trialDays: 0}});
  });

  it('a package, each month or once: its name and slots, and nothing about who buys it', async () => {
    await pack({name: 'Four a month', visits: 4, priceKey: 'four-month'});
    expect((await look(await start('four-month'))).bought).toEqual({title: 'Four a month', slots: 4, renews: {every: 'month', count: 1, amountCents: 6000, trialDays: 0}});
    const bought = await member.post(`/site-api/packages/${await pack({})}/checkout`, {});
    const id = (bought.json.checkout as {id: string}).id;
    const mine = await look(id);
    expect(mine.bought).toEqual({title: 'Massages', slots: 3, renews: null});
    for (const by of [other, new Browser(app, '198.51.100.9')]) {
      const theirs = await look(id, by);
      expect(theirs).toEqual(mine);
      expect(JSON.stringify(theirs)).not.toContain('member@');
    }
    await payPlatform(id);
    expect(await look(id)).not.toHaveProperty('bought');
  });

  it('an unpaid booking goes on at its own checkout, for its own client only; then what they paid is on it', async () => {
    const booked = await member.post('/site-api/bookings', {appointment: 'massage', start: `${addDays(new Date().toISOString().slice(0, 10), 2)}T10:00:00.000Z`, timezone: 'UTC', answers: {}});
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    const {id} = booked.json.checkout as {id: string};
    const [made] = await db.booking.findMany({select: {id: true}});
    const paidOnline = async () => ((await owner.get(`/site-api/bookings/admin/${made!.id}`)).json.booking as {paidOnline: unknown}).paidOnline;
    expect(await paidOnline()).toBeNull();
    // A booking's checkout never says what it is for to anybody else.
    expect(await look(id, other)).toMatchObject({booking: null});
    expect(await look(id, other)).not.toHaveProperty('bought');
    const list = async (by = member, when = 'upcoming') => (await by.get(`/site-api/bookings/mine?when=${when}`)).json.items as Record<string, unknown>[];
    expect(await list()).toEqual([expect.objectContaining({status: 'PENDING_PAYMENT', finish: {until: expect.any(String), path: `/checkout/?id=${id}`}})]);
    expect(await list(other)).toEqual([]);
    await payPlatform(id);
    const [paid] = await list();
    expect(paid).toMatchObject({status: 'CONFIRMED', charged: {amount: {amountMinor: 2000, currency: 'GBP'}, state: 'paid'}});
    expect(paid).not.toHaveProperty('finish');
    await db.booking.updateMany({data: {partRefundMinor: 500, partRefundCurrency: 'GBP'}});
    // The same key sells for something else now: staff still read what was paid.
    const price = money.prices.find(p => p.key === 'short-20')!;
    const was = price.amountCents;
    price.amountCents = 9900;
    expect(await paidOnline()).toEqual({amountMinor: 2000, currency: 'GBP'});
    price.amountCents = was;
    expect((await member.post(`/site-api/bookings/mine/${paid!.id as number}/cancel`, {})).status).toBe(200);
    expect((await list(member, 'past'))[0]!.charged).toEqual({amount: {amountMinor: 2000, currency: 'GBP'}, state: 'owed', back: {amountMinor: 500, currency: 'GBP'}});
    await db.booking.updateMany({data: {needsRefund: false, refundedAt: new Date()}});
    expect((await list(member, 'past'))[0]!.charged).toEqual({amount: {amountMinor: 2000, currency: 'GBP'}, state: 'refunded'});
  });

  it('another time instead: the unpaid one is let go, but never one that was paid meanwhile', async () => {
    const book = async (hour: string) => {
      const booked = await member.post('/site-api/bookings', {appointment: 'massage', start: `${addDays(new Date().toISOString().slice(0, 10), 2)}T${hour}:00:00.000Z`, timezone: 'UTC', answers: {}});
      expect(booked.status, JSON.stringify(booked.json)).toBe(201);
      const [row] = await db.booking.findMany({orderBy: {id: 'desc'}, take: 1, select: {id: true}});
      return {id: row!.id, checkout: (booked.json.checkout as {id: string}).id};
    };
    const letGo = (id: number, by = member) => by.post(`/site-api/bookings/mine/${id}/cancel`, {unpaidOnly: true});
    const first = await book('10');
    expect((await letGo(first.id, other)).status).toBe(404);
    expect((await letGo(first.id)).status).toBe(200);
    expect(await db.booking.findUnique({where: {id: first.id}, select: {status: true, needsRefund: true}})).toEqual({status: 'CANCELLED', needsRefund: false});
    const second = await book('10');
    await payPlatform(second.checkout);
    expect((await letGo(second.id)).status).toBe(409);
    expect(await db.booking.findUnique({where: {id: second.id}, select: {status: true, needsRefund: true}})).toEqual({status: 'CONFIRMED', needsRefund: false});
  });

  it('says why a booking nobody paid for isn’t on', async () => {
    await member.post('/site-api/bookings', {appointment: 'massage', start: `${addDays(new Date().toISOString().slice(0, 10), 2)}T10:00:00.000Z`, timezone: 'UTC', answers: {}});
    await db.booking.updateMany({data: {status: 'CANCELLED', cancelReason: 'payment_timeout', holdExpiresAt: null}});
    const [row] = (await member.get('/site-api/bookings/mine?when=past')).json.items as Record<string, unknown>[];
    expect(row).toMatchObject({status: 'CANCELLED', why: 'not_paid'});
    expect(row).not.toHaveProperty('charged');
  });
});
