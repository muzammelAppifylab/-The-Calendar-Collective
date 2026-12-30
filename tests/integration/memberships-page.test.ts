import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {joinPath, membershipState, pageAfter, shownMemberships} from '../../src/lib/members';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, payPlatform, resetMoney} from './support/money';

/** A client becomes a member on the site itself: what `/memberships/` sells, joining, cancelling, and the way there from a service. */
const day = (days: number) => addDays(new Date().toISOString().slice(0, 10), days);
const slot = `${day(2)}T10:00:00.000Z`;
const DAY = 86_400_000;

describe('the way to join', () => {
  it('goes back only to a page of this site', () => {
    expect(pageAfter('/book/yoga/?start=2027-01-01T10:00:00.000Z')).toBe('/book/yoga/?start=2027-01-01T10:00:00.000Z');
    for (const bad of [null, '', 'https://evil.test/', '//evil.test/', '/\\evil.test', '/a b', '/a\nb', 'javascript:alert(1)', `/${'a'.repeat(300)}`]) expect(pageAfter(bad), String(bad)).toBeNull();
    expect(joinPath(['club-month', 'club-year'], '/book/yoga/')).toBe('/memberships/?plans=club-month,club-year&next=%2Fbook%2Fyoga%2F');
    expect(joinPath([], '//evil.test')).toBe('/memberships/');
    // Too long for a sign-in to carry: the page to come back to is what matters.
    expect(joinPath(Array.from({length: 10}, (_, i) => `${'k'.repeat(60)}${i}`), '/book/yoga/')).toBe('/memberships/?next=%2Fbook%2Fyoga%2F');
  });

  it('says where a membership stands, and shows an ended one only while none like it is open', () => {
    const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
    const row = (subscriptionId: string, priceKey: string, status: string, accessEndsAt: string | null = null) => ({subscriptionId, priceKey, status, currentPeriodEnd: null, accessEndsAt});
    expect(([['active', null], ['trialing', null], ['past_due', null], ['active', at(3)], ['canceled', at(3)], ['canceled', at(-3)], ['canceled', null]] as const).map(([status, accessEndsAt]) => membershipState({status, accessEndsAt}))).toEqual(['active', 'trial', 'late', 'ending', 'ending', 'ended', 'ended']);
    expect(shownMemberships([row('a', 'm', 'active'), row('b', 'm', 'canceled'), row('c', 'y', 'canceled', at(-1)), row('d', 'y', 'canceled', at(-9))]).map(m => m.subscriptionId)).toEqual(['a', 'c']);
  });
});

describe.skipIf(!DATABASE_URL)('becoming a member (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let other: Browser;
  let me: number;
  let n = 0;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.membership.deleteMany({});
    resetMoney();
    money.prices.push(
      ...([['club-month', 'Club', 'month'], ['club-year', 'Club, a year', 'year']] as const).map(([key, name, interval]) => ({key, name, amountCents: 3000, currency: 'GBP', interval}))
    );
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    me = await userId('member@example.test');
  });

  const service = async (title: string, members: object | null, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title,
      durationMin: 30,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      locations: [{kind: 'PLATFORM_MEETING'}],
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      ...over,
      ...(members ? {members} : {}),
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const only = (plans = ['club-month']) => ({plans, only: true, free: false, visits: null});
  const join = (over: Record<string, unknown> = {}) =>
    db.membership.create({data: {subscriptionId: `sub_own${++n}`, priceKey: 'club-month', userId: me, status: 'active', currentPeriodEnd: new Date(Date.now() + 20 * DAY), ...over}, select: {id: true, subscriptionId: true}});
  const start = (price = 'club-month', by = member) => by.post('/site-api/checkout', {price, successPath: '/memberships/?next=%2Fbook%2Fyoga%2F', cancelPath: '/memberships/'});
  const book = (by = member) => by.post('/site-api/bookings', {appointment: 'yoga', start: slot, timezone: 'UTC', answers: {}});

  it('lists the monthly and yearly prices for anybody, with the listed services each opens or includes', async () => {
    await service('Yoga', only());
    await service('Massage', {plans: ['club-month', 'club-year'], only: false, free: true, visits: 2}, {priceKeys: ['short-20']});
    const hidden = await service('Secret', only());
    await db.appointment.update({where: {id: hidden}, data: {visibility: 'UNLISTED'}});
    const sold = (await new Browser(app, '198.51.100.7').get('/site-api/memberships/plans')).json as {ready: boolean; items: {key: string; opens: {slug: string}[]; includes: {slug: string}[]}[]};
    expect(sold.ready).toBe(true);
    expect(sold.items.map(p => [p.key, p.opens.map(s => s.slug), p.includes.map(s => s.slug)])).toEqual([
      ['club-month', ['yoga'], ['massage']],
      ['club-year', [], ['massage']],
    ]);
  });

  it('from a refusal to a member: the way to join, the payment, the booking', async () => {
    await service('Yoga', only());
    const refused = await book();
    expect([refused.status, refused.json.error, refused.json.join]).toEqual([403, 'members_only', '/memberships/?plans=club-month&next=%2Fbook%2Fyoga%2F']);
    const held = await member.post('/site-api/bookings/hold', {appointment: 'yoga', start: slot});
    expect([held.status, held.json.join]).toEqual([403, '/memberships/?plans=club-month&next=%2Fbook%2Fyoga%2F']);

    const opened = await start();
    expect(opened.status, JSON.stringify(opened.json)).toBe(200);
    const [id, checkout] = [...money.checkouts.entries()].at(-1)!;
    expect(checkout).toMatchObject({price: 'club-month', customerRef: String(me)});
    // Not paid yet: nobody is a member.
    expect((await member.get(`/site-api/checkout/${id}`)).json).toMatchObject({checkout: {status: 'open'}});
    expect((await member.get('/site-api/memberships')).json).toEqual({memberships: []});
    checkout.subscription = {id: 'sub_new', status: 'active', currentPeriodEnd: new Date(Date.now() + 30 * DAY).toISOString(), accessEndsAt: null};
    await payPlatform(id);
    expect((await member.get(`/site-api/checkout/${id}`)).json).toMatchObject({checkout: {status: 'paid', price: 'club-month'}});
    expect((await member.get('/site-api/memberships')).json).toMatchObject({memberships: [{subscriptionId: 'sub_new', priceKey: 'club-month', status: 'active'}]});
    expect((await other.get('/site-api/memberships')).json).toEqual({memberships: []});
    expect((await book()).status).toBe(201);
  });

  it('never sells a membership twice; one that was cancelled or belongs to somebody else can be bought', async () => {
    const own = await join();
    const twice = await start();
    expect([twice.status, twice.json.error]).toEqual([409, 'already_member']);
    expect(money.started).toBe(0);
    expect((await start('club-year')).status).toBe(200);
    expect((await start('club-month', other)).status).toBe(200);
    await db.membership.update({where: {id: own.id}, data: {accessEndsAt: new Date(Date.now() + DAY)}});
    expect((await start()).status).toBe(200);
  });

  it('nobody cancels somebody else’s', async () => {
    const own = await join();
    expect((await other.post(`/site-api/memberships/${own.subscriptionId}/cancel`, {atPeriodEnd: true})).status).toBe(404);
    expect(await db.membership.findUniqueOrThrow({where: {id: own.id}, select: {status: true, accessEndsAt: true}})).toEqual({status: 'active', accessEndsAt: null});
  });

  it('says until when the visits left count', async () => {
    await service('Yoga', {plans: ['club-month'], only: false, free: true, visits: 2}, {priceKeys: ['short-20']});
    const mine = async () => (await member.get('/site-api/member-booking/mine?appointment=yoga')).json;
    expect(await mine()).toEqual({member: false, included: null});
    const end = new Date(Date.now() + 20 * DAY);
    await join({currentPeriodEnd: end});
    expect(await mine()).toEqual({member: true, included: {left: 2}, until: end.toISOString().slice(0, 10)});
  });

  it('marks services for members, and paused ones, on the public lists', async () => {
    await service('Yoga', only());
    const paused = await service('Massage', null);
    await db.appointment.update({where: {id: paused}, data: {paused: true}});
    const list = (await new Browser(app, '198.51.100.7').get('/site-api/services')).json.services as {slug: string; membersOnly: boolean; paused: boolean}[];
    expect(list.map(s => [s.slug, s.membersOnly, s.paused]).sort()).toEqual([['massage', false, true], ['yoga', true, false]]);
    expect(JSON.stringify(list)).not.toContain('club-month');
  });

  it('a package only members can use isn’t sold to anybody else', async () => {
    const yoga = await service('Yoga', only(), {priceKeys: ['short-20']});
    const massage = await service('Massage', null, {priceKeys: ['short-20']});
    const pack = async (name: string, serviceIds: number[]) => {
      const made = await owner.post('/site-api/packages/admin', {name, description: '', visits: 3, priceKey: 'long-50', validFor: 6, validUnit: 'MONTHS', serviceIds, onSale: true});
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      return (made.json.package as {id: number}).id;
    };
    const shut = await pack('Yoga pack', [yoga]);
    const mixed = await pack('Both', [yoga, massage]);
    const offers = (await new Browser(app, '198.51.100.7').get('/site-api/packages')).json.items as {id: number; members?: unknown}[];
    expect(offers.find(p => p.id === shut)?.members).toEqual({plans: ['Club'], keys: ['club-month']});
    expect(offers.find(p => p.id === mixed)).not.toHaveProperty('members');
    const buy = (id: number) => member.post(`/site-api/packages/${id}/checkout`, {});
    expect((await member.get('/site-api/packages/mine')).json).toMatchObject({closed: [shut]});
    const refused = await buy(shut);
    expect([refused.status, refused.json.error, refused.json.join]).toEqual([403, 'members_only', '/memberships/?next=%2Fpackages%2F']);
    expect(money.started).toBe(0);
    expect((await buy(mixed)).status).toBe(201);
    await join();
    expect((await member.get('/site-api/packages/mine')).json).toMatchObject({closed: []});
    expect((await buy(shut)).status).toBe(201);
  });
});
