import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {giveSlots} from '../../src/server/slots-monthly';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, resetMoney} from './support/money';

/** Subscription packages: new slots each month (a yearly one has twelve months), none carried over, none before the payment. */
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY);
const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

describe.skipIf(!DATABASE_URL)('monthly slots (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let me: number;
  let n = 0;
  let yoga: number;
  let pilates: number;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.membership.deleteMany({});
    resetMoney();
    money.prices.push(...([['four-month', 'Four', 'month'], ['four-year', 'Four, a year', 'year']] as const).map(([key, name, interval]) => ({key, name, amountCents: 3000, currency: 'GBP', interval})));
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    me = await userId('member@example.test');
    [yoga, pilates] = [await service('Yoga'), await service('Pilates')];
  });

  const service = async (title: string) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title, durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', allowRepeat: true, cancelCutoffMin: 60, meetingUrl: 'https://meet.example.test/room',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), priceKeys: ['short-20'],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const body = (over: Record<string, unknown> = {}) => ({name: 'Four a month', description: '', visits: 4, priceKey: 'four-month', serviceIds: [yoga, pilates], onSale: true, ...over});
  const make = async (over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/packages/admin', body(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.package as {id: number}).id;
  };
  const join = (over: Record<string, unknown> = {}) =>
    db.membership.create({data: {subscriptionId: `sub_${++n}`, priceKey: 'four-month', userId: me, status: 'active', currentPeriodEnd: inDays(20), ...over}, select: {id: true}});
  const mine = async (by = member) => (await by.get('/site-api/packages/mine')).json.items as {id: number; left: number; visits: number; state: string; monthly: boolean; expiresAt: string; nextAt: string | null}[];
  const book = (pack: number, over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'yoga', start: slot(), timezone: 'UTC', answers: {}, package: pack, ...over});
  /** Time goes by: this month of theirs is over. */
  const monthOver = (id: number) => db.clientPackage.update({where: {id}, data: {expiresAt: new Date(Date.now() - 60_000)}});
  const months = () => db.clientPackage.count();
  /** The lines add up to what is left, in every month. */
  const adds = async () => {
    for (const p of await db.clientPackage.findMany({select: {visitsLeft: true, entries: {select: {delta: true}}}})) expect(p.entries.reduce((sum, e) => sum + e.delta, 0)).toBe(p.visitsLeft);
  };

  it('a month’s slots book any of its services; the next month has all of them again, never more', async () => {
    await make();
    const {id: sub} = await join();
    const [now] = await mine();
    expect(now).toMatchObject({left: 4, visits: 4, state: 'open', monthly: true, nextAt: expect.any(String)});
    expect(Math.abs(Date.parse(now!.expiresAt) - inDays(20).getTime())).toBeLessThan(60_000);
    expect((await book(now!.id)).status).toBe(201);
    expect((await book(now!.id, {appointment: 'pilates', start: slot(12)})).status).toBe(201);
    expect((await mine())[0]!.left).toBe(2);
    // Over, and the renewal isn't paid yet: nothing new.
    await db.membership.update({where: {id: sub}, data: {currentPeriodEnd: new Date(Date.now() - 1000)}});
    await monthOver(now!.id);
    expect(await mine()).toEqual([expect.objectContaining({state: 'late', nextAt: null})]);
    expect((await book(now!.id, {start: slot(14)})).status).toBe(409);
    await db.membership.update({where: {id: sub}, data: {currentPeriodEnd: inDays(30)}});
    const after = await mine();
    expect(after).toEqual([expect.objectContaining({left: 4, visits: 4, state: 'open'})]);
    expect(after[0]!.id).not.toBe(now!.id);
    await adds();
  });

  it('a yearly one has new slots each month, on the day it renews', async () => {
    await make({priceKey: 'four-year'});
    const end = inDays(300);
    const {id: sub} = await join({priceKey: 'four-year', currentPeriodEnd: end});
    const [first] = await mine();
    const until = new Date(first!.expiresAt);
    expect(until.getTime()).toBeGreaterThan(Date.now());
    expect(until.getTime()).toBeLessThanOrEqual(inDays(31).getTime());
    await monthOver(first!.id);
    const [second] = await mine();
    expect(second).toMatchObject({left: 4, state: 'open'});
    // Cancelled: the paid year goes on, month by month.
    await db.membership.update({where: {id: sub}, data: {status: 'canceled', accessEndsAt: end}});
    await monthOver(second!.id);
    expect((await mine())[0]).toMatchObject({left: 4, state: 'open'});
  });

  it('the month ends on the same day, the last one of a short month', async () => {
    const at = async (paid: string, now: string) => (await db.$queryRaw<{d: string | null}[]>`SELECT to_char(slot_month_end(${paid}::timestamp, ${now}::timestamp), 'YYYY-MM-DD HH24:MI') AS d`)[0]!.d;
    expect(await at('2027-01-31 09:00', '2026-02-10 00:00')).toBe('2026-02-28 09:00');
    expect(await at('2027-01-31 09:00', '2026-02-28 09:00')).toBe('2026-03-31 09:00');
    expect(await at('2027-01-15 09:00', '2026-12-20 00:00')).toBe('2027-01-15 09:00');
    expect(await at('2027-01-15 09:00', '2027-01-15 09:00')).toBe(null);
  });

  it('asked for many times at once, a month is given once; a renewal paid early adds none', async () => {
    await make();
    const {id: sub} = await join();
    await Promise.all(Array.from({length: 8}, () => mine()));
    await giveSlots(db);
    expect(await months()).toBe(1);
    await db.membership.update({where: {id: sub}, data: {currentPeriodEnd: inDays(50)}});
    await giveSlots(db);
    expect(await months()).toBe(1);
  });

  it('the last slot goes to one of two bookings at once', async () => {
    await make({visits: 1});
    await join();
    const [p] = await mine();
    const both = await Promise.all([book(p!.id), book(p!.id, {start: slot(13)})]);
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    // The booking form says they are used, and when new ones come; not to who has none, nor on another service.
    const asked = async (slug: string, by = member) => (await by.get(`/site-api/packages/mine?appointment=${slug}`)).json;
    expect(await asked('yoga')).toEqual({usable: [], used: {name: 'Four a month', nextAt: (await mine())[0]!.nextAt}});
    await service('Boxing');
    expect(await asked('boxing')).toEqual({usable: [], used: null});
    expect(await asked('yoga', owner)).toEqual({usable: [], used: null});
    await adds();
  });

  it('late, cancelled or somebody else’s: no slots', async () => {
    await make();
    const {id: sub} = await join({status: 'past_due'});
    expect(await mine()).toEqual([]);
    await db.membership.update({where: {id: sub}, data: {status: 'active'}});
    const [p] = await mine();
    const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    expect(await mine(other)).toEqual([]);
    expect((await book(p!.id, {}, other)).status).toBe(409);
    // Cancelled for a day in this month: good for bookings before it only.
    await db.membership.update({where: {id: sub}, data: {status: 'canceled', accessEndsAt: inDays(5)}});
    expect((await book(p!.id, {start: slot(10, 8)})).status).toBe(409);
    expect((await book(p!.id, {start: slot(10, 3)})).status).toBe(201);
    await db.membership.update({where: {id: sub}, data: {accessEndsAt: new Date(Date.now() - 1000)}});
    expect((await book(p!.id, {start: slot(15, 3)})).status).toBe(409);
    expect((await mine())[0]).toMatchObject({state: 'ended', nextAt: null});
    // Called by its package in every state, not by its price.
    expect((await member.get('/site-api/member-booking/memberships')).json.memberships).toEqual([expect.objectContaining({name: 'Four a month', state: 'over'})]);
  });

  it('a cancelled booking gives its slot back: in its month, or by the host into the month of now', async () => {
    await make();
    await join({currentPeriodEnd: inDays(20)});
    const [p] = await mine();
    const ids: number[] = [];
    for (const hour of [10, 12]) {
      expect((await book(p!.id, {start: slot(hour, 5)})).status).toBe(201);
      ids.push((await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id);
    }
    expect((await mine())[0]!.left).toBe(2);
    await monthOver(p!.id);
    await db.membership.updateMany({data: {currentPeriodEnd: inDays(28)}});
    const [next] = await mine();
    expect([next!.left, next!.id === p!.id]).toEqual([4, false]);
    const cancelled = await owner.post(`/site-api/bookings/admin/${ids[0]}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.json)).toBe(200);
    expect((await mine())[0]!.left).toBe(5);
    const told = () => emails.filter(e => e.subject?.startsWith('Cancelled: Yoga') && e.text?.includes('Your booking'));
    expect(told().map(e => e.text?.includes('Your slot goes back'))).toEqual([true]);
    // By the client, its month is over: nothing to use again, so nothing is promised.
    expect((await member.post(`/site-api/bookings/mine/${ids[1]}/cancel`, {})).status).toBe(200);
    expect((await mine())[0]!.left).toBe(5);
    expect(told().map(e => e.text?.includes('Your slot goes back'))).toEqual([true, false]);
    await adds();
  });

  it('cancelled by the host between two months: the next one has the slot on top', async () => {
    await make();
    const {id: sub} = await join();
    const [p] = await mine();
    expect((await book(p!.id, {start: slot(10, 5)})).status).toBe(201);
    const {id} = await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}});
    await db.membership.update({where: {id: sub}, data: {currentPeriodEnd: new Date(Date.now() - 1000)}});
    await monthOver(p!.id);
    expect((await owner.post(`/site-api/bookings/admin/${id}/cancel`, {})).status).toBe(200);
    await db.membership.update({where: {id: sub}, data: {currentPeriodEnd: inDays(30)}});
    expect((await mine())[0]).toMatchObject({left: 5, visits: 4, state: 'open'});
    await adds();
    await monthOver((await mine())[0]!.id);
    expect((await mine())[0]).toMatchObject({left: 4});
  });

  it('stopped: not sold any more, but who has it or was paying goes on; never on sale gives nothing', async () => {
    const draft = await make({onSale: false});
    await join();
    expect(await mine()).toEqual([]);
    await owner.post(`/site-api/packages/admin/${draft}`, body());
    expect(await mine()).toHaveLength(1);
    await owner.post(`/site-api/packages/admin/${draft}`, body({onSale: false}));
    const late = await signedIn(app, 'late@example.test', undefined, '203.0.113.5');
    expect((await late.post('/site-api/checkout', {price: 'four-month', successPath: '/packages/'})).status).toBe(404);
    await join({userId: await userId('late@example.test')});
    expect(await mine(late)).toEqual([expect.objectContaining({left: 4, state: 'open'})]);
  });

  it('changed to another price: over for this package; a new account with the same verified address goes on', async () => {
    await make();
    const {id: sub} = await join({userId: 999_999, email: 'member@example.test'});
    expect((await mine())[0]).toMatchObject({left: 4, state: 'open'});
    await db.membership.update({where: {id: sub}, data: {priceKey: 'four-year'}});
    expect((await mine())[0]).toMatchObject({state: 'ended', nextAt: null});
  });

  it('each subscription package has its own price; with subscribers it keeps it', async () => {
    const id = await make();
    expect((await owner.post('/site-api/packages/admin', body({name: 'Again'}))).status).toBe(422);
    await join();
    await mine();
    expect((await owner.post(`/site-api/packages/admin/${id}`, body({priceKey: 'four-year'}))).status).toBe(409);
    // More slots count from the next month.
    expect((await owner.post(`/site-api/packages/admin/${id}`, body({visits: 6}))).json.package).toMatchObject({visits: 6, sold: 1, locked: 'price', renews: {every: 'month', count: 1}});
    expect((await mine())[0]!.left).toBe(4);
    const offers = (await new Browser(app, '198.51.100.9').get('/site-api/packages')).json.items;
    expect(offers).toEqual([expect.objectContaining({id, visits: 6, renews: {every: 'month', count: 1}, priceKey: 'four-month', price: {amountMinor: 3000, currency: 'GBP'}})]);
    const bought = (await owner.get(`/site-api/packages/admin/${id}/bought`)).json.items as {id: number}[];
    expect(bought).toHaveLength(1);
    expect((await owner.get(`/site-api/packages/admin/bought/${bought[0]!.id}`)).json).toMatchObject({payment: null, entries: [{kind: 'MONTHLY', delta: 4}]});
    expect((await member.get(`/site-api/packages/admin/bought/${bought[0]!.id}`)).status).toBe(403);
  });
});
