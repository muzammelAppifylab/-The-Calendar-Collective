import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, payPlatform, payStripe, refundPlatform, resetMoney, useStripe} from './support/money';

/** Packages (C39): a visit is taken with the booking, given back when it is cancelled, and the last one is never spent twice. */
const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
type Entry = {kind: string; delta: number; note: string | null; by: string | null};

describe.skipIf(!DATABASE_URL)('packages (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let serviceId: number;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    serviceId = await service('Massage');
  });

  const service = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title,
      durationMin: 30,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      allowRepeat: true,
      cancelCutoffMin: 60,
      meetingUrl: 'https://meet.example.test/room',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      priceKeys: ['short-20'],
      ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const body = (over: Record<string, unknown> = {}) => ({name: '3 massages', description: 'Cheaper together', visits: 3, priceKey: 'long-50', validFor: 6, validUnit: 'MONTHS', serviceIds: [serviceId], onSale: true, ...over});
  const make = async (over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/packages/admin', body(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.package as {id: number}).id;
  };
  const buy = (id: number, by = member) => by.post(`/site-api/packages/${id}/checkout`, {});
  /** Bought and paid: the client's own package. */
  const bought = async (over: Record<string, unknown> = {}, by = member) => {
    const answer = await buy(await make(over), by);
    expect(answer.status, JSON.stringify(answer.json)).toBe(201);
    await payPlatform((answer.json.checkout as {id: string}).id);
    return (await db.clientPackage.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const book = (pack: number | null, over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'massage', start: slot(), timezone: 'UTC', answers: {}, ...(pack ? {package: pack} : {}), ...over});
  const left = async (id: number) => {
    const p = await db.clientPackage.findUniqueOrThrow({where: {id}, select: {visitsLeft: true, entries: {select: {delta: true}}}});
    // The lines always add up to what is left.
    expect(p.entries.reduce((sum, e) => sum + e.delta, 0)).toBe(p.visitsLeft);
    return p.visitsLeft;
  };
  const detail = async (id: number) => (await owner.get(`/site-api/packages/admin/bought/${id}`)).json as unknown as {bought: {left: number; state: string; client: {name: string; email: string}}; entries: Entry[]; payment: {id: number}};
  const lastBooking = () => db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true, status: true, priceKey: true, checkoutId: true, clientPackageId: true, needsRefund: true}});

  it('nothing shows until one is on sale; then it is sold for the catalogue’s price, once, to an account', async () => {
    const guest = new Browser(app, '198.51.100.9');
    const page = async () => (await guest.get('/site-api/appointments/massage')).json.appointment as {packages: boolean};
    expect([(await guest.get('/site-api/packages')).json.items, (await page()).packages]).toEqual([[], false]);
    const id = await make({onSale: false});
    expect((await guest.get('/site-api/packages')).json.items).toEqual([]);
    // The website's menu has the link only while there is one.
    expect((await guest.get('/site-api/site/menu')).json).toMatchObject({events: false, packages: false});
    expect((await buy(id)).status).toBe(404);
    expect((await owner.post(`/site-api/packages/admin/${id}`, body())).status).toBe(200);
    expect((await guest.get('/site-api/site/menu')).json).toMatchObject({events: false, packages: true});
    expect((await guest.get('/site-api/packages')).json.items).toEqual([{id, name: '3 massages', description: 'Cheaper together', visits: 3, validFor: 6, validUnit: 'MONTHS', price: {amountMinor: 5000, currency: 'GBP'}, services: [{title: 'Massage', slug: 'massage', paused: false}]}]);
    expect((await page()).packages).toBe(true);
    expect((await buy(id, guest)).status).toBe(401);
    // A double click: one checkout. Told three times: one package.
    const both = await Promise.all([buy(id), buy(id)]);
    const [a, b] = both.map(r => (r.json.checkout as {id: string}).id);
    expect(a).toBe(b);
    expect(money.checkouts.get(a!)).toMatchObject({price: 'long-50', amountCents: 5000});
    await payPlatform(a!, {tell: 3});
    expect(await db.clientPackage.count()).toBe(1);
    const mine = (await member.get('/site-api/packages/mine')).json.items as {id: number; expiresAt: string}[];
    expect(mine).toEqual([expect.objectContaining({name: '3 massages', visits: 3, left: 3, state: 'open'})]);
    const months = (new Date(mine[0]!.expiresAt).getTime() - Date.now()) / (30.4 * 86_400_000);
    expect(months).toBeGreaterThan(5.8);
    expect(months).toBeLessThan(6.2);
    expect((await member.get(`/site-api/packages/payment?checkout=${a}`)).json).toEqual({status: 'paid', title: '3 massages', amount: {amountMinor: 5000, currency: 'GBP'}});
    // Somebody else's payment is nobody's business.
    const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    for (const path of ['payment', 'payment/status']) expect((await other.get(`/site-api/packages/${path}?checkout=${a}`)).status).toBe(404);
  });

  it('paid but never told: the next press says so instead of charging again', async () => {
    const id = await make();
    const checkout = ((await buy(id)).json.checkout as {id: string}).id;
    await payPlatform(checkout, {tell: 0});
    const again = await buy(id);
    expect([again.status, again.json.error]).toEqual([409, 'package_paid']);
    expect(await db.clientPackage.count()).toBe(1);
    // Wanted on purpose, another one can be bought.
    expect((await buy(id)).status).toBe(201);
  });

  it('works with the owner’s own Stripe', async () => {
    await useStripe();
    const answer = await buy(await make());
    await payStripe((answer.json.checkout as {id: string}).id, {tell: 2});
    expect(await db.clientPackage.findMany({select: {visitsLeft: true}})).toEqual([{visitsLeft: 3}]);
  });

  it('books with a visit: confirmed at once, no checkout, said as what it is', async () => {
    const pack = await bought();
    expect((await member.get('/site-api/packages/mine?appointment=massage')).json.usable).toEqual([expect.objectContaining({id: pack, left: 3})]);
    const started = money.started;
    const done = await book(pack);
    expect(done.status, JSON.stringify(done.json)).toBe(201);
    expect(done.json).toMatchObject({checkout: null, booking: {status: 'CONFIRMED', fromPackage: true, toPay: null}});
    expect(money.started).toBe(started);
    expect(await lastBooking()).toMatchObject({status: 'CONFIRMED', priceKey: null, checkoutId: null, clientPackageId: pack});
    expect(await left(pack)).toBe(2);
    expect(emails.find(e => e.subject?.startsWith('Confirmed: Massage'))?.text).toContain('Paid with a visit from a package.');
    // Pressed again with the same key: the same booking, one visit.
    const same = {'idempotency-key': `test-${crypto.randomUUID()}`};
    const twice = await Promise.all([1, 2].map(() => member.request('POST', '/site-api/bookings', {appointment: 'massage', start: slot(14), timezone: 'UTC', answers: {}, package: pack}, same)));
    expect(twice.map(r => r.status)).toEqual([201, 201]);
    expect(await left(pack)).toBe(1);
  });

  it('the last visit is never spent twice: nine bookings at once', async () => {
    const pack = await bought({visits: 1});
    const all = await Promise.all(Array.from({length: 9}, (_, i) => book(pack, {start: slot(8 + i)})));
    expect(all.filter(r => r.status === 201)).toHaveLength(1);
    for (const r of all.filter(x => x.status !== 201)) expect([r.status, r.json.error]).toEqual([409, 'package_unavailable']);
    expect(await db.booking.count({where: {status: 'CONFIRMED'}})).toBe(1);
    expect(await left(pack)).toBe(0);
    await db.$executeRaw`DELETE FROM "booking_attempts"`;
    expect((await book(pack, {start: slot(20)})).json.message).toContain('has no visits left');
  });

  it('two people after one time: whoever doesn’t get it keeps their visit', async () => {
    const mine = await bought({visits: 1});
    const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    const theirs = await bought({visits: 1, name: 'Theirs'}, other);
    const both = await Promise.all([book(mine), book(theirs, {}, other)]);
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    expect([await left(mine), await left(theirs)].sort()).toEqual([0, 1]);
  });

  it('round robin takes one visit too', async () => {
    const me = await userId('member@example.test');
    const host = await db.user.findFirstOrThrow({where: {id: {not: me}}, select: {id: true}});
    const pooled = await service('Pooled', {assignment: 'ROUND_ROBIN', hosts: [{userId: host.id, priority: 1}]});
    const pack = await bought({serviceIds: [pooled], visits: 1});
    const all = await Promise.all([9, 11, 13].map(h => book(pack, {appointment: 'pooled', start: slot(h)})));
    expect(all.map(r => r.status).sort(), JSON.stringify(all.map(r => r.json))).toEqual([201, 409, 409]);
    expect(await left(pack)).toBe(0);
  });

  it('is only for its owner, its services and its time, and says why not', async () => {
    const pack = await bought();
    const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    expect((await book(pack, {}, other)).status).toBe(409);
    expect((await other.get('/site-api/packages/mine?appointment=massage')).json.usable).toEqual([]);
    expect((await book(pack, {}, new Browser(app, '198.51.100.9'))).status).toBe(401);
    await service('Facial');
    expect((await book(pack, {appointment: 'facial'})).json.message).toContain('doesn’t cover this');
    expect((await book(null, {package: 'x'})).json.fields).toHaveProperty('package');
    // Good until tomorrow, the visit is after that.
    await db.clientPackage.update({where: {id: pack}, data: {expiresAt: new Date(Date.now() + 86_400_000)}});
    expect((await book(pack)).json.message).toContain('is good until');
    await db.clientPackage.update({where: {id: pack}, data: {expiresAt: new Date(Date.now() - 86_400_000)}});
    expect((await book(pack)).json.message).toContain('ran out on');
    expect(await left(pack)).toBe(3);
    expect(await db.booking.count()).toBe(0);
    // Without it the service costs what it always did.
    expect((await book(null)).json).toMatchObject({booking: {status: 'PENDING_PAYMENT', fromPackage: false}});
  });

  it('gives the visit back when the client cancels in time or the host cancels, once, and not for a no-show', async () => {
    const pack = await bought();
    await book(pack);
    const first = await lastBooking();
    await Promise.all([1, 2].map(() => member.post(`/site-api/bookings/mine/${first.id}/cancel`, {})));
    expect(await left(pack)).toBe(3);
    // No money is owed for it.
    expect(await db.booking.findUniqueOrThrow({where: {id: first.id}, select: {status: true, needsRefund: true}})).toEqual({status: 'CANCELLED', needsRefund: false});
    await book(pack, {start: slot(12)});
    await book(pack, {start: slot(14)});
    const two = await db.booking.findMany({where: {status: 'CONFIRMED'}, orderBy: {id: 'asc'}, select: {id: true}});
    expect(await left(pack)).toBe(1);
    // Several at once by the host.
    expect((await owner.post('/site-api/bookings/admin/bulk', {ids: two.map(b => b.id), action: 'cancel'})).status).toBe(200);
    expect(await left(pack)).toBe(3);
    await book(pack, {start: slot(16)});
    const missed = await lastBooking();
    // Too late to cancel by themselves, and then they don't come.
    await db.booking.update({where: {id: missed.id}, data: {startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() - 1_800_000)}});
    expect((await member.post(`/site-api/bookings/mine/${missed.id}/cancel`, {})).status).toBe(409);
    expect((await owner.post(`/site-api/bookings/admin/${missed.id}/no-show`, {})).status).toBe(200);
    expect(await left(pack)).toBe(2);
    expect((await detail(pack)).entries.map(e => e.kind)).toEqual(['VISIT', 'BACK', 'BACK', 'VISIT', 'VISIT', 'BACK', 'VISIT', 'BOUGHT']);
  });

  it('a cancelled group session gives everybody’s visit back', async () => {
    const group = await service('Class', {capacity: 5});
    const mine = await bought({serviceIds: [group], visits: 1});
    const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    const theirs = await bought({serviceIds: [group], visits: 1, name: 'Theirs'}, other);
    expect([(await book(mine, {appointment: 'class'})).status, (await book(theirs, {appointment: 'class'}, other)).status]).toEqual([201, 201]);
    const {id} = await lastBooking();
    expect((await owner.post(`/site-api/bookings/admin/${id}/cancel-session`, {})).json).toMatchObject({cancelled: 2});
    expect([await left(mine), await left(theirs)]).toEqual([1, 1]);
  });

  it('staff add or take visits with a reason; refunded, what is left stops', async () => {
    const pack = await bought();
    const correct = (over: Record<string, unknown>, by = owner) => by.post(`/site-api/packages/admin/bought/${pack}/correct`, {visits: 1, reason: 'One on us', ...over});
    expect((await correct({reason: ' '})).json.fields).toHaveProperty('reason');
    expect((await correct({visits: 0})).json.fields).toHaveProperty('visits');
    expect((await correct({visits: 1.5})).status).toBe(422);
    expect((await correct({})).status).toBe(200);
    expect((await correct({visits: -9})).status).toBe(409);
    const until = new Date(Date.now() + 400 * 86_400_000).toISOString();
    expect((await correct({visits: 0, expiresAt: until, reason: 'Was ill'})).json).toMatchObject({bought: {left: 4, expiresAt: until}});
    expect((await detail(pack)).entries[1]).toMatchObject({kind: 'STAFF', delta: 1, note: 'One on us', by: expect.any(String)});
    expect(await left(pack)).toBe(4);
    // The reason is not copied into the activity.
    expect(JSON.stringify(await db.auditEvent.findMany({where: {action: 'package_corrected'}, select: {meta: true}}))).not.toContain('One on us');
    // Taken away and booked at once: never below none.
    await correct({visits: -3});
    const race = await Promise.all([correct({visits: -1}), book(pack)]);
    expect(race.map(r => r.status).filter(s => s < 300)).toHaveLength(1);
    expect(await left(pack)).toBe(0);
    await correct({visits: 2});
    const {payment} = await detail(pack);
    expect((await owner.post(`/site-api/sales/${payment.id}/refunded`)).status).toBe(200);
    // Pressed twice: the same answer, once in the activity.
    expect((await owner.post(`/site-api/sales/${payment.id}/refunded`)).status).toBe(200);
    expect(await db.auditEvent.count({where: {action: 'sale_refunded'}})).toBe(1);
    expect(await left(pack)).toBe(0);
    expect((await detail(pack)).bought.state).toBe('refunded');
    expect((await correct({})).status).toBe(409);
    expect((await book(pack, {start: slot(18)})).json.message).toContain('was refunded');
  });

  it('prices and refunds are for who may see or change payments', async () => {
    const {payment} = await detail(await bought());
    const refund = `/site-api/sales/${payment.id}/refunded`;
    const viewer = await signedIn(app, 'viewer@example.test', undefined, '203.0.113.6');
    const role = await db.role.create({data: {slug: 'viewer', name: 'Viewer'}, select: {id: true}});
    const {id: permissionId} = await db.permission.findUniqueOrThrow({where: {codename: 'site:payments:view'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId}});
    await db.userRole.create({data: {userId: await userId('viewer@example.test'), roleId: role.id}});
    const guest = new Browser(app, '198.51.100.9');
    expect([(await guest.get('/site-api/sales/prices')).status, (await member.get('/site-api/sales/prices')).status, (await viewer.get('/site-api/sales/prices')).status]).toEqual([401, 403, 200]);
    expect([(await guest.post(refund)).status, (await member.post(refund)).status, (await viewer.post(refund)).status]).toEqual([401, 403, 403]);
    expect((await owner.post('/site-api/sales/999999/refunded')).status).toBe(404);
    expect(await db.sale.findMany({select: {status: true}})).toEqual([{status: 'PAID'}]);
  });

  it('refunded at the provider: the same, and a visit cancelled later doesn’t bring it back', async () => {
    const id = await make();
    const checkout = ((await buy(id)).json.checkout as {id: string}).id;
    await payPlatform(checkout);
    const pack = (await db.clientPackage.findFirstOrThrow({select: {id: true}})).id;
    await book(pack);
    await refundPlatform(checkout);
    await refundPlatform(checkout);
    expect(await left(pack)).toBe(0);
    const {id: booking} = await lastBooking();
    await owner.post(`/site-api/bookings/admin/${booking}/cancel`, {});
    expect(await left(pack)).toBe(0);
  });

  it('what a package holds stays as it was bought', async () => {
    const id = await make();
    expect((await owner.post(`/site-api/packages/admin/${id}`, body({visits: 4}))).status).toBe(200);
    await buy(id);
    const changed = await owner.post(`/site-api/packages/admin/${id}`, body({visits: 1}));
    expect([changed.status, changed.json.error]).toEqual([409, 'package_sold']);
    // Its name, price and sale may change.
    expect((await owner.post(`/site-api/packages/admin/${id}`, body({visits: 4, name: 'Four', onSale: false}))).status).toBe(200);
    expect((await owner.post('/site-api/packages/admin/999999', body())).status).toBe(404);
    for (const [field, value] of Object.entries({name: '', visits: 101, priceKey: 'gone-1', validFor: 0, serviceIds: [], description: 'x'.repeat(501)})) {
      expect((await owner.post('/site-api/packages/admin', body({[field]: value}))).json.fields, field).toHaveProperty(field);
    }
    expect((await owner.post('/site-api/packages/admin', body({serviceIds: [999_999]}))).json.fields).toHaveProperty('serviceIds');
  });

  it('erasing the client: not while visits are left; after that nothing names them', async () => {
    const pack = await bought({visits: 1});
    await book(pack);
    const {id} = await lastBooking();
    await owner.post(`/site-api/packages/admin/bought/${pack}/correct`, {visits: 1, reason: 'Ann was ill'});
    await db.booking.update({where: {id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    const handle = `u${await userId('member@example.test')}`;
    const erase = () => owner.post(`/site-api/contacts/${handle}/erase`, {});
    const refused = await erase();
    expect([refused.status, refused.json.error]).toEqual([409, 'has_visits']);
    await owner.post(`/site-api/packages/admin/bought/${pack}/correct`, {visits: -1, reason: 'Used by phone'});
    expect((await erase()).status).toBe(200);
    expect(await db.clientPackage.findFirstOrThrow({select: {userId: true, entries: {where: {note: {not: null}}, select: {id: true}}}})).toEqual({userId: null, entries: []});
    expect(await db.sale.findFirstOrThrow({select: {userId: true, email: true, amountMinor: true}})).toEqual({userId: null, email: null, amountMinor: 5000});
    expect((await detail(pack)).bought.client).toEqual({name: 'No longer here', email: null});
  });

  it('is for who may see or change payments', async () => {
    const pack = await bought();
    const packageId = (await db.package.findFirstOrThrow({select: {id: true}})).id;
    const viewer = await signedIn(app, 'viewer@example.test', undefined, '203.0.113.5');
    const role = await db.role.create({data: {slug: 'viewer', name: 'Viewer'}, select: {id: true}});
    const see = await db.permission.findUniqueOrThrow({where: {codename: 'site:payments:view'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: see.id}});
    await db.userRole.create({data: {userId: await userId('viewer@example.test'), roleId: role.id}});
    for (const path of ['', '/services', `/${packageId}/bought`, `/bought/${pack}`]) {
      expect((await new Browser(app, '198.51.100.9').get(`/site-api/packages/admin${path}`)).status).toBe(401);
      expect((await member.get(`/site-api/packages/admin${path}`)).status).toBe(403);
      expect((await viewer.get(`/site-api/packages/admin${path}`)).status, path).toBe(200);
    }
    expect(JSON.stringify((await viewer.get(`/site-api/packages/admin/bought/${pack}`)).json)).not.toContain('member@example.test');
    expect((await detail(pack)).bought.client.email).toBe('member@example.test');
    for (const [path, sent] of [['', body()], [`/${packageId}`, body()], [`/bought/${pack}/correct`, {visits: 1, reason: 'x'}]] as const) expect((await viewer.post(`/site-api/packages/admin${path}`, sent)).status, path).toBe(403);
    expect((await owner.get('/site-api/packages/admin/999999/bought')).status).toBe(404);
    expect((await owner.get('/site-api/packages/admin/bought/999999')).status).toBe(404);
    expect((await owner.post('/site-api/packages/admin/bought/999999/correct', {visits: 1, reason: 'x'})).status).toBe(404);
  });
});
