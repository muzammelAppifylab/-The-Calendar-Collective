import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn} from './support/harness';
import {money, payPlatform, payStripe, resetMoney, useStripe} from './support/money';

/** A price for each length (K49): the server decides it from the length, never the browser. */
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const LENGTHS = [{minutes: 60, priceKey: 'long-50'}];
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Massage',
  durationMin: 30,
  durationOptions: [30, 60],
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  meetingUrl: 'https://meet.example.test/room',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  priceKeys: ['short-20'],
  lengthPrices: LENGTHS,
  ...over,
});

describe.skipIf(!DATABASE_URL)('a price for each length (integration, real Postgres)', () => {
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
  const make = async (over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; slug: string; lengthPrices: unknown[]};
  };
  const patch = (id: number, body: Record<string, unknown>) => owner.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const book = (over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'massage', start: slot(), timezone: 'UTC', answers: {}, ...over});

  it('charges the price of the chosen length, whatever the browser sends', async () => {
    await make();
    expect((await member.get('/site-api/appointments/massage')).json.appointment).toMatchObject({priceKeys: ['short-20'], lengthPrices: LENGTHS, free: false});

    // The long visit at the short one's price: refused.
    const cheap = await book({duration: 60, priceKey: 'short-20'});
    expect([cheap.status, cheap.json.fields]).toEqual([422, {priceKey: 'Choose a price.'}]);
    expect(money.started).toBe(0);

    const long = await book({duration: 60});
    expect(long.status, JSON.stringify(long.json)).toBe(201);
    const id = (long.json.checkout as {id: string}).id;
    expect(money.checkouts.get(id)).toMatchObject({price: 'long-50', amountCents: 5000});
    await payPlatform(id, {tell: 2});
    expect(await db.booking.findFirstOrThrow({select: {status: true, priceKey: true, needsRefund: true}})).toEqual({status: 'CONFIRMED', priceKey: 'long-50', needsRefund: false});
    expect(emails.find(e => e.subject === 'Confirmed: Massage')?.text).toContain('Paid: £50.00');

    // The short one keeps the service's price, and never the long one's.
    expect((await book({duration: 30, priceKey: 'long-50', start: slot(15)})).status).toBe(422);
  });

  it('the same at the owner’s own provider', async () => {
    await useStripe();
    await make();
    const long = await book({duration: 60});
    expect(long.status, JSON.stringify(long.json)).toBe(201);
    const id = (long.json.checkout as {id: string}).id;
    expect(await db.providerCheckout.findFirstOrThrow({select: {price: {select: {key: true, amountMinor: true}}}})).toEqual({price: {key: 'long-50', amountMinor: 5000}});
    await payStripe(id, {tell: 2});
    expect(await db.booking.findFirstOrThrow({select: {status: true}})).toEqual({status: 'CONFIRMED'});
    expect(emails.find(e => e.subject === 'Confirmed: Massage')?.text).toContain('Paid: £50.00');
  });

  it('a free length of a service with a paid one is booked at once', async () => {
    await make({priceKeys: []});
    const short = await book({duration: 30});
    expect([short.status, short.json.checkout, (short.json.booking as {status: string}).status]).toEqual([201, null, 'CONFIRMED']);
    expect((await book({duration: 60, start: slot(15)})).json.error).toBe('already_booked');
    // A guest signs in for a service that takes money, whatever the length: guests may not pay here.
    expect((await book({firstName: 'A', lastName: 'B', email: 'a@b.test', start: slot(16)}, new Browser(app, '198.51.100.9'))).status).toBe(401);
  });

  it('a price changed a moment ago is the one charged', async () => {
    const a = await make();
    // The page (and its cached copy) was read before.
    await member.get('/site-api/appointments/massage');
    await db.appointmentLengthPrice.update({where: {appointmentId_durationMin: {appointmentId: a.id, durationMin: 60}}, data: {priceKey: 'extra-80'}});
    const long = await book({duration: 60});
    expect(money.checkouts.get((long.json.checkout as {id: string}).id)).toMatchObject({price: 'extra-80', amountCents: 8000});
  });

  it('staff: owed what the length costs', async () => {
    const a = await make();
    const services = (await owner.get('/site-api/bookings/admin/services')).json.items as {lengthPrices: unknown[]}[];
    expect(services[0]!.lengthPrices).toEqual(LENGTHS);
    const made = (over: Record<string, unknown>) =>
      owner.request('POST', '/site-api/bookings/admin', {appointmentId: a.id, start: slot(), timezone: 'UTC', firstName: 'Ann', lastName: '', location: 0, hostId: null, note: null, email: null, phone: null, duration: 60, priceKey: null, ...over}, {'idempotency-key': `staff-${crypto.randomUUID()}`});
    expect((await made({priceKey: 'short-20'})).status).toBe(422);
    const done = await made({});
    expect(done.status, JSON.stringify(done.json)).toBe(201);
    expect(await db.booking.findFirstOrThrow({select: {priceKey: true}})).toEqual({priceKey: 'long-50'});
  });

  it('checks what is saved: known one-time prices, offered lengths, one each; a length taken away takes its price along', async () => {
    const a = await make();
    expect((await patch(a.id, {lengthPrices: [{minutes: 45, priceKey: 'long-50'}]})).json.fields).toHaveProperty('lengthPrices');
    expect((await patch(a.id, {lengthPrices: [{minutes: 60, priceKey: 'nope'}]})).json.fields).toHaveProperty('lengthPrices');
    expect((await patch(a.id, {lengthPrices: [...LENGTHS, ...LENGTHS]})).json.fields).toHaveProperty('lengthPrices');
    expect((await owner.post('/site-api/appointments/manage', service({title: 'One length', durationOptions: []}))).json.fields).toHaveProperty('lengthPrices');
    // An edit that says nothing about prices keeps them.
    expect((await patch(a.id, {title: 'Massage'})).json.appointment).toMatchObject({lengthPrices: LENGTHS});
    expect((await patch(a.id, {durationMin: 30, durationOptions: [30, 45]})).json.appointment).toMatchObject({lengthPrices: []});
    expect((await member.get('/site-api/appointments/massage')).json.appointment).toMatchObject({lengthPrices: []});
    // Someone who may not edit it.
    expect((await member.request('PATCH', `/site-api/appointments/manage/${a.id}`, {lengthPrices: []})).status).toBe(403);
  });

  it('is said in the lists', async () => {
    await make({priceKeys: [], visibility: 'PUBLIC'});
    expect(((await member.get('/site-api/services')).json.services as unknown[])[0]).toMatchObject({priceKeys: [], lengthPrices: LENGTHS, free: false});
  });
});
