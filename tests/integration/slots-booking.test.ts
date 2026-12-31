import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {type Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, resetMoney} from './support/money';

/** A client books with slots: what the booking page is offered, told when it is refused, and what the managing page says and does. */
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);
const slot = (hour = 10, days = 3) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

describe.skipIf(!DATABASE_URL)('booking with slots (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let me: number;
  let yoga: number;
  let sub: number;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.membership.deleteMany({});
    resetMoney();
    emails.length = 0;
    const monthly = {key: 'four-month', name: 'Four', amountCents: 3000, currency: 'GBP', interval: 'month'};
    money.prices.push(monthly);
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    me = await userId('member@example.test');
    yoga = await service('Yoga');
    const made = await owner.post('/site-api/packages/admin', {name: 'Four a month', description: '', visits: 4, priceKey: 'four-month', serviceIds: [yoga], onSale: true});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    sub = (await db.membership.create({data: {subscriptionId: 'sub_1', priceKey: 'four-month', userId: me, status: 'active', currentPeriodEnd: inDays(20)}, select: {id: true}})).id;
  });

  const service = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title, durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', allowRepeat: true, cancelCutoffMin: 60, meetingUrl: 'https://meet.example.test/room',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), priceKeys: ['short-20'], ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const usable = async () => (await member.get('/site-api/packages/mine?appointment=yoga')).json.usable as {id: number; left: number; expiresAt: string | null}[];
  const book = (pack: number, over: Record<string, unknown> = {}) => member.post('/site-api/bookings', {appointment: 'yoga', start: slot(), timezone: 'UTC', answers: {}, package: pack, ...over});
  const token = () => [...emails].reverse().find(e => e.to === 'member@example.test' && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
  const page = async () => (await member.get(`/site-api/bookings/by-token/${token()}`)).json.booking;

  it('slots that don’t end are offered with no date; a month’s before them, for a later month’s day too', async () => {
    const packageId = (await db.package.findFirstOrThrow({select: {id: true}})).id;
    const sale = await db.sale.create({data: {kind: 'PACKAGE', packageId, userId: me, title: 'Ten', priceKey: 'short-20', amountMinor: 9000, currency: 'GBP', status: 'PAID'}, select: {id: true}});
    const once = (await db.clientPackage.create({data: {packageId, saleId: sale.id, userId: me, name: 'Ten', appointmentIds: [yoga], visits: 10, visitsLeft: 10}, select: {id: true}})).id;
    const [month, ten] = await usable();
    expect(month).toMatchObject({left: 4, expiresAt: expect.any(String)});
    expect(ten).toMatchObject({id: once, left: 10, expiresAt: null});
    expect((await book(month!.id, {start: slot(10, 25)})).json).toMatchObject({booking: {fromPackage: true, toPay: null}, checkout: null});
    expect((await book(once)).status).toBe(201);
    expect((await usable()).map(p => p.left)).toEqual([3, 9]);
  });

  it('refused: used up, over, or its subscription ends first, each with its own words', async () => {
    const [p] = await usable();
    await db.membership.update({where: {id: sub}, data: {status: 'canceled', accessEndsAt: inDays(5)}});
    // Only too late for it: an earlier time still can.
    expect((await book(p!.id, {start: slot(10, 8)})).json).toMatchObject({error: 'package_ends', message: expect.stringContaining('ends on')});
    expect((await usable())[0]!.left).toBe(4);
    await db.clientPackage.update({where: {id: p!.id}, data: {visitsLeft: 0}});
    expect((await book(p!.id)).json).toMatchObject({error: 'package_unavailable', message: expect.stringContaining('no slots left')});
    expect(await usable()).toEqual([]);
    await db.clientPackage.update({where: {id: p!.id}, data: {visitsLeft: 4, expiresAt: new Date(Date.now() - 1000)}});
    expect((await book(p!.id)).json).toMatchObject({error: 'package_unavailable', message: expect.stringContaining('ended on')});
    expect(await db.booking.count()).toBe(0);
  });

  it('the managing page: moved within the subscription, cancelled in time it gives the slot back', async () => {
    const [p] = await usable();
    expect((await book(p!.id)).status).toBe(201);
    expect(await page()).toMatchObject({fromPackage: true, canCancel: true, canMove: true});
    await db.membership.update({where: {id: sub}, data: {status: 'canceled', accessEndsAt: inDays(6)}});
    const move = (start: string) => member.post(`/site-api/bookings/by-token/${token()}/reschedule`, {start, timezone: 'UTC'});
    // Its last day has the times before it ends, the days after have none.
    const over = new Date((await db.membership.findUniqueOrThrow({where: {id: sub}, select: {accessEndsAt: true}})).accessEndsAt!).toISOString();
    const free = ((await member.get(`/site-api/bookings/by-token/${token()}/slots?from=${slot(10, 3).slice(0, 10)}&to=${slot(10, 9).slice(0, 10)}&tz=UTC`)).json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
    expect(free).toContain(slot(10, 4));
    // The page's calendar ends there too.
    expect(await page()).toMatchObject({moveEndsAt: over});
    expect(free.filter(start => start >= over)).toEqual([]);
    expect(Date.parse(over) - Date.parse(free.at(-1)!)).toBeLessThanOrEqual(30 * 60_000);
    expect((await move(slot(10, 9))).json).toMatchObject({error: 'membership_ends', message: expect.stringContaining('uses a slot from it')});
    expect((await move(slot(10, 4))).status).toBe(200);
    expect((await usable())[0]!.left).toBe(3);
    expect((await member.post(`/site-api/bookings/by-token/${token()}/cancel`)).status).toBe(200);
    expect((await usable())[0]!.left).toBe(4);
    // Moved from a page that was still open.
    expect((await move(slot(10, 5))).json).toMatchObject({error: 'not_active', message: 'This booking is cancelled.'});
  });

  it('cancelled by the client after its month: the slot is gone with that month', async () => {
    const [p] = await usable();
    expect((await book(p!.id)).status).toBe(201);
    await db.clientPackage.update({where: {id: p!.id}, data: {expiresAt: new Date(Date.now() - 1000)}});
    await db.membership.update({where: {id: sub}, data: {currentPeriodEnd: inDays(29)}});
    const [next] = await usable();
    expect(next!.left).toBe(4);
    expect((await member.post(`/site-api/bookings/by-token/${token()}/cancel`)).status).toBe(200);
    expect(await usable()).toEqual([next]);
  });

  it('a service booked with slots can’t be repeated or added to another, and the page doesn’t offer it', async () => {
    expect((await owner.request('PATCH', `/site-api/appointments/manage/${yoga}`, {seriesMax: 4})).status).toBeLessThan(500);
    expect((await member.get('/site-api/appointments/yoga')).json.appointment).toMatchObject({repeatMax: 0, combos: []});
    const [p] = await usable();
    const twice = await book(p!.id, {repeat: {every: 'WEEK', starts: [slot(), slot(10, 10)]}});
    expect([twice.status, Object.keys(twice.json.fields as object)]).toEqual([422, ['repeat']]);
    expect((await book(p!.id, {extras: ['pilates']})).status).toBe(422);
    expect((await usable())[0]!.left).toBe(4);
  });
});
