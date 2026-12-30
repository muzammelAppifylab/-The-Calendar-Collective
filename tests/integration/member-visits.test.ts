import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {requestToken} from '../../src/server/booking-notices';
import {addDays} from '../../src/server/slots';
import {offerTimes} from '../../src/server/waitlist';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, resetMoney} from './support/money';

/** A membership’s included slots as people see them: their own card, the contact card with its correction, a membership that ends, and a slot that comes back. */
const day = (days: number) => addDays(new Date().toISOString().slice(0, 10), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const DAY = 86_400_000;
const ONLY = {plans: ['club-month'], only: true, free: false, visits: null};
const FOUR = {plans: ['club-month', 'club-year'], only: false, free: true, visits: 4};

describe.skipIf(!DATABASE_URL)('member slots (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let member: Browser;
  let me: number;
  let n = 0;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await db.membership.deleteMany({});
    resetMoney();
    money.prices.push(...([['club-month', 'Club', 'month'], ['club-year', 'Club, a year', 'year']] as const).map(([key, name, interval]) => ({key, name, amountCents: 3000, currency: 'GBP', interval})));
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    me = await userId('member@example.test');
    await owner.get('/site-api/me');
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    expect(perms).toHaveLength(3);
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
  });

  const service = async (title: string, over: Record<string, unknown> = {}, by = owner) => {
    const made = await by.post('/site-api/appointments/manage', {
      title, durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', allowRepeat: true, cancelCutoffMin: 60, locations: [{kind: 'PLATFORM_MEETING'}],
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const yoga = (over: Record<string, unknown> = {}) => service('Yoga', {members: FOUR, priceKeys: ['short-20'], ...over});
  const join = (over: Record<string, unknown> = {}) =>
    db.membership.create({data: {subscriptionId: `sub_${++n}`, priceKey: 'club-month', userId: me, status: 'active', currentPeriodEnd: new Date(Date.now() + 20 * DAY), ...over}, select: {id: true}});
  const book = (over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'yoga', start: slot(), timezone: 'UTC', answers: {}, member: true, ...over});
  const last = async () => (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  /** Time goes by: the month these were counted in is over. */
  const monthOver = (membership: number) => db.$executeRaw`UPDATE "membership_uses" SET "period_end" = "period_end" - interval '1 month' WHERE "membership_id" = ${membership}`;
  const used = async () => (await db.membershipUse.findMany({orderBy: {id: 'asc'}, select: {used: true}})).map(u => u.used);
  const said = (r: {status: number; json: Record<string, unknown>}) => [r.status, r.json.error];
  const card = async (by = owner, id = `u${me}`) => (await by.get(`/site-api/contacts/${id}/memberships`)).json as {memberships: {id: number; name: string; state: string; services: {id: number; left: number | null; used: number}[]}[]; offered: boolean; canCorrect: boolean};

  it('the member sees their own: state, dates, slots left; nobody else’s', async () => {
    const id = await yoga();
    await service('Hidden', {members: ONLY, visibility: 'UNLISTED'});
    await join();
    await join({status: 'canceled', accessEndsAt: new Date(Date.now() - DAY)});
    await join({userId: await userId('host@example.test')});
    expect((await book()).status).toBe(201);
    const mine = await member.get('/site-api/member-booking/memberships');
    expect(mine.status, JSON.stringify(mine.json)).toBe(200);
    expect(mine.json).toMatchObject({memberships: [
      {name: 'Club', state: 'open', renewsAt: expect.any(String), endsAt: null, subscriptionId: expect.any(String), services: [{id, slug: 'yoga', free: true, visits: 4, used: 1, left: 3}]},
      {name: 'Club', state: 'over', services: []},
    ]});
    expect((mine.json.memberships as unknown[]).length).toBe(2);
    expect((await new Browser(app, '198.51.100.9').get('/site-api/member-booking/memberships')).status).toBe(401);
  });

  it('staff see it on the contact card and add or take a slot; hosts only their own services, and no correction', async () => {
    const id = await yoga();
    const {id: owned} = await join();
    expect((await book()).status).toBe(201);
    expect(await card()).toMatchObject({offered: true, canCorrect: true, memberships: [{id: owned, name: 'Club', state: 'open', services: [{id, left: 3, used: 1}]}]});
    expect(JSON.stringify(await card())).not.toContain('sub_');
    const fix = (visits: unknown, by = owner, over: {contact?: string; membership?: number; serviceId?: number} = {}) => by.post(`/site-api/contacts/${over.contact ?? `u${me}`}/memberships/${over.membership ?? owned}/visits`, {serviceId: over.serviceId ?? id, visits});
    for (const left of [4, 5]) expect((await fix(1)).json).toMatchObject({memberships: [{services: [{left}]}]});
    // Really there: five more bookings, and not a sixth.
    const all = await Promise.all(Array.from({length: 7}, (_, i) => book({start: slot(i + 11)})));
    expect(all.filter(r => r.status === 201).length).toBe(5);
    expect(await card()).toMatchObject({memberships: [{services: [{left: 0, used: 4}]}]});
    expect(said(await fix(-1))).toEqual([409, 'not_allowed']);
    // Ten at once give ten.
    await Promise.all(Array.from({length: 10}, () => fix(1)));
    expect((await card()).memberships[0]!.services[0]!.left).toBe(10);
    for (const bad of [0, 2, '1', null]) expect((await fix(bad)).status).toBe(422);
    expect(said(await fix(1, owner, {membership: owned + 99}))).toEqual([409, 'not_allowed']);
    expect((await fix(1, member)).status).toBe(403);
    expect((await fix(1, owner, {contact: 'u999999'})).status).toBe(404);
    const [event] = await db.auditEvent.findMany({where: {action: 'membership_corrected'}, orderBy: {id: 'asc'}, take: 1, select: {targetId: true, meta: true}});
    expect(event).toMatchObject({targetId: String(owned), meta: {visits: 1, service: id}});

    // A host who never met them: no such contact. Once booked with: only what they host, and nothing to correct.
    expect((await host.get(`/site-api/contacts/u${me}/memberships`)).status).toBe(404);
    const own = await service('Pilates', {members: ONLY}, host);
    expect((await book({appointment: 'pilates', member: false, start: slot(20)})).status).toBe(201);
    const seen = await card(host);
    expect([seen.canCorrect, seen.memberships.map(m => m.services.map(s => s.id))]).toEqual([false, [[own]]]);
    expect((await fix(1, host)).status).toBe(403);
    expect((await new Browser(app, '198.51.100.9').get(`/site-api/contacts/u${me}/memberships`)).status).toBe(401);
  });

  it('a membership that ends covers bookings before its end: booking, keeping a time, moving, the waiting list', async () => {
    const id = await yoga({holdMin: 10, waitMin: 60});
    const ends = new Date(`${day(4)}T00:00:00Z`);
    const {id: owned} = await join({accessEndsAt: ends});
    const late = await book({start: slot(10, 5)});
    expect(said(late)).toEqual([409, 'membership_ends']);
    expect(String(late.json.message)).toMatch(/lasts until .* or book at the normal price/);
    expect(await used()).toEqual([]);
    expect((await book({start: slot(10, 3)})).status).toBe(201);
    const booking = await last();
    const move = (start: string) => member.post(`/site-api/bookings/mine/${booking}/reschedule`, {start, timezone: 'UTC'});
    expect(said(await move(slot(10, 5)))).toEqual([409, 'membership_ends']);
    expect((await move(slot(12, 3))).status).toBe(200);
    // The host asks for another time: the client may choose any.
    await db.booking.update({where: {id: booking}, data: {moveAskedAt: new Date()}});
    expect((await move(slot(10, 5))).status).toBe(200);
    expect(await used()).toEqual([1]);

    // One that goes on is used for it instead.
    const {id: second} = await join({priceKey: 'club-year'});
    expect((await book({start: slot(14, 5)})).status).toBe(201);
    expect(await db.membershipUse.count({where: {membershipId: second}})).toBe(1);
    await db.membership.delete({where: {id: second}});

    // Members only: the same, whether or not it is paid; staff still book it by hand.
    expect((await owner.request('PATCH', `/site-api/appointments/manage/${id}`, {members: ONLY, priceKeys: []})).status).toBe(200);
    const refused = await book({member: false, start: slot(16, 5)});
    expect(said(refused)).toEqual([409, 'membership_ends']);
    expect(String(refused.json.message)).not.toContain('normal price');
    const hold = (start: string) => member.post('/site-api/bookings/hold', {appointment: 'yoga', start, duration: null, hold: null});
    expect(said(await hold(slot(16, 5)))).toEqual([409, 'membership_ends']);
    expect((await hold(slot(16, 3))).status).toBe(200);
    expect((await book({member: false, start: slot(18, 3)})).status).toBe(201);
    const wait = (from: number) => db.waitlistEntry.create({data: {appointmentId: id, name: 'Member', email: 'member@example.test', timezone: 'UTC', fromDate: new Date(`${day(from)}T00:00:00Z`), untilDate: new Date(`${day(5)}T00:00:00Z`)}});
    await wait(5);
    expect(await offerTimes(db, id)).toBe(0);
    await db.waitlistEntry.deleteMany({});
    await wait(3);
    expect(await offerTimes(db, id)).toBe(1);
    expect((await db.waitlistEntry.findFirstOrThrow({select: {offerStart: true}})).offerStart!.getTime()).toBeLessThan(ends.getTime());
    await db.waitlistEntry.deleteMany({});
    await db.membership.update({where: {id: owned}, data: {status: 'canceled', accessEndsAt: new Date(Date.now() - DAY)}});
    await wait(3);
    expect(await offerTimes(db, id)).toBe(0);
  });

  it('a yearly membership with 4 a month: a fifth is refused, and next month there are 4 again', async () => {
    await yoga({capacity: 20});
    const {id: owned} = await join({priceKey: 'club-year', currentPeriodEnd: new Date(Date.now() + 300 * DAY)});
    const left = async () => (await member.get('/site-api/member-booking/mine?appointment=yoga')).json as {included: {left: number}; until: string};
    const four = async (from: number) => {
      for (let i = 0; i < 4; i++) expect((await book({start: slot(from + i)})).status).toBe(201);
      expect(said(await book({start: slot(from + 4)}))).toEqual([409, 'membership_unavailable']);
      expect((await left()).included).toEqual({left: 0});
    };
    // Counted until the end of this month of it, not of the year.
    const before = await left();
    expect(before.included).toEqual({left: 4});
    expect(before.until > day(0) && before.until <= day(31), before.until).toBe(true);
    await four(1);
    await monthOver(owned);
    expect(await left()).toEqual(before);
    await four(8);
    expect(await used()).toEqual([4, 4]);
  });

  it('a host who cancels a month later gives the slot to the month of now; the client’s own cancel doesn’t, and isn’t told so', async () => {
    await yoga({capacity: 5});
    const {id: owned} = await join({currentPeriodEnd: new Date(Date.now() + 3 * DAY)});
    for (const hour of [10, 11, 12]) expect((await book({start: slot(hour, 6)})).status).toBe(201);
    const ids = (await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true}})).map(b => b.id);
    const until = async (id: number) => {
      const {token, hash} = await requestToken(id);
      await db.booking.update({where: {id}, data: {manageTokenHash: hash}});
      return ((await member.get(`/site-api/bookings/by-token/${token}`)).json.booking as {visitBackUntil?: string | null}).visitBackUntil;
    };
    expect(await until(ids[0]!)).toBe(new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10));
    await monthOver(owned);
    expect(await until(ids[0]!)).toBeNull();
    expect((await owner.post(`/site-api/bookings/admin/${ids[0]}/cancel`, {})).status).toBe(200);
    expect(await used()).toEqual([3, -1]);
    expect((await owner.post(`/site-api/bookings/admin/${ids[1]}/cancel-session`, {})).json).toMatchObject({cancelled: 1});
    expect((await member.get('/site-api/member-booking/mine?appointment=yoga')).json).toMatchObject({member: true, included: {left: 6}});
    // A second try gives nothing more.
    await owner.post(`/site-api/bookings/admin/${ids[0]}/cancel`, {});
    expect((await member.post(`/site-api/bookings/mine/${ids[2]}/cancel`, {})).status).toBe(200);
    expect(await used()).toEqual([2, -2]);
  });

  it('whoever looks at Payments may read the memberships on sale', async () => {
    expect((await owner.get('/site-api/member-booking/plans')).json).toMatchObject({plans: [{key: 'club-month'}, {key: 'club-year'}]});
    expect((await member.get('/site-api/member-booking/plans')).status).toBe(403);
    await service('Open');
    await service('Closed', {members: ONLY});
    expect((await owner.get('/site-api/combos')).json).toMatchObject({services: [{title: 'Open', members: null}, {title: 'Closed', members: {only: true}}]});
  });
});
