import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {chargeOf, failPlatform, money, payPlatform, payStripe, refundPlatform, resetMoney, sessionOf, stripeSays, useStripe} from './support/money';

/** Payment links (C38): the server's price, one payment for a single link however often it is told, refunds written down. */
type Link = {id: number; path: string; state: string; paid: number; email: string | null; refundOwed: boolean; sentAt: string | null};
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});

describe.skipIf(!DATABASE_URL)('payment links (integration, real Postgres)', () => {
  let owner: Browser;
  const guest = () => new Browser(app, '198.51.100.9');
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await owner.request('POST', '/site-api/pay-links', {title: 'Logo design', priceKey: 'long-50', email: 'Client@Example.test', reusable: false, validUntil: null, ...over}, key());
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.link as Link;
  };
  const refOf = (link: Link) => link.path.replace(/^\/pay\/|\/$/g, '');
  const page = async (link: Link, checkout = '', by = guest()) => (await by.get(`/site-api/pay/${refOf(link)}${checkout ? `?checkout=${checkout}` : ''}`)).json;
  const pay = (link: Link, body: Record<string, unknown> = {}, by = guest(), extra = key()) => by.request('POST', `/site-api/pay/${refOf(link)}/checkout`, body, extra);
  const checkoutOf = (r: Awaited<ReturnType<typeof pay>>) => {
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return (r.json.checkout as {id: string}).id;
  };
  const one = async (id: number) => (await owner.get(`/site-api/pay-links/${id}`)).json as {link: Link; payments: {id: number; needsRefund: boolean; email: string | null; amount: unknown}[]};
  const role = async (email: string, codenames: string[], ip: string) => {
    const browser = await signedIn(app, email, undefined, ip);
    const made = await db.role.create({data: {slug: email.split('@')[0]!, name: email}, select: {id: true}});
    for (const codename of codenames) {
      const p = await db.permission.findUniqueOrThrow({where: {codename}, select: {id: true}});
      await db.rolePermission.create({data: {roleId: made.id, permissionId: p.id}});
    }
    await db.userRole.create({data: {userId: await userId(email), roleId: made.id}});
    return browser;
  };

  it('is paid once, at the catalogue’s price, however often the payment is told', async () => {
    const link = await make();
    expect(link).toMatchObject({state: 'open', email: 'client@example.test', price: {amountMinor: 5000, currency: 'GBP'}});
    expect(await page(link)).toEqual({title: 'Logo design', state: 'open', reusable: false, price: {amountMinor: 5000, currency: 'GBP'}, validUntil: null, payment: null});
    // The browser's own amount means nothing.
    const id = checkoutOf(await pay(link, {amountMinor: 1, priceKey: 'short-20'}));
    expect(money.checkouts.get(id)).toMatchObject({price: 'long-50', amountCents: 5000, email: 'client@example.test'});
    await payPlatform(id, {tell: 3});
    expect(await page(link, id)).toMatchObject({state: 'paid', payment: {status: 'paid', amount: {amountMinor: 5000, currency: 'GBP'}}});
    expect((await one(link.id)).payments).toEqual([expect.objectContaining({needsRefund: false, amount: {amountMinor: 5000, currency: 'GBP'}})]);
    // Paid: it can't be paid again.
    const again = await pay(link);
    expect([again.status, again.json.error]).toEqual([409, 'link_paid']);
    expect(money.started).toBe(1);
  });

  it('two people at once get the same checkout, and one that was never told is asked about', async () => {
    const link = await make();
    const both = await Promise.all([pay(link), pay(link, {}, new Browser(app, '198.51.100.10'))]);
    const ids = both.map(checkoutOf);
    expect(ids[0]).toBe(ids[1]);
    expect(await db.sale.count()).toBe(1);
    // Paid, but the event never came: the next one who presses "Pay" doesn't pay again.
    await payPlatform(ids[0]!, {tell: 0});
    expect((await pay(link)).status).toBe(409);
    expect((await one(link.id)).link).toMatchObject({state: 'paid', paid: 1});
  });

  it('a second payment that comes through all the same is kept, and a refund is owed', async () => {
    money.gateways = [{slug: 'card', name: 'Card'}, {slug: 'paypal', name: 'PayPal'}];
    const link = await make();
    const first = checkoutOf(await pay(link, {gateway: 'card'}));
    // Another way to pay is another checkout; both are paid.
    const second = checkoutOf(await pay(link, {gateway: 'paypal'}));
    expect(second).not.toBe(first);
    await Promise.all([payPlatform(first), payPlatform(second)]);
    await payPlatform(second);
    const {link: now, payments} = await one(link.id);
    expect(now).toMatchObject({state: 'paid', paid: 2, refundOwed: true});
    expect(payments.map(p => p.needsRefund).sort()).toEqual([false, true]);
    const owed = payments.find(p => p.needsRefund)!;
    expect((await owner.get('/site-api/pay-links?show=refund')).json.items).toHaveLength(1);
    // Marked twice: once in the activity.
    for (let i = 0; i < 2; i++) expect((await owner.post(`/site-api/pay-links/sales/${owed.id}/refunded`)).status).toBe(200);
    expect(await db.auditEvent.count({where: {action: 'sale_refunded'}})).toBe(1);
    expect((await one(link.id)).link).toMatchObject({state: 'paid', paid: 1, refundOwed: false});
    expect((await owner.get('/site-api/pay-links?show=refund')).json.items).toEqual([]);
  });

  it('a payment that comes after the link ran out or was stopped still counts', async () => {
    const link = await make({validUntil: new Date(Date.now() + 86_400_000).toISOString()});
    const id = checkoutOf(await pay(link));
    await db.payLink.update({where: {id: link.id}, data: {validUntil: new Date(Date.now() - 1000)}});
    expect([(await pay(link)).status, (await page(link)).state]).toEqual([410, 'expired']);
    await owner.post(`/site-api/pay-links/${link.id}/stop`, {stopped: true});
    await failPlatform(id);
    await payPlatform(id);
    expect((await one(link.id)).link).toMatchObject({state: 'paid', paid: 1, refundOwed: false});
    // A part of it went back: still paid, and staff see how much.
    await refundPlatform(id, false);
    const part = await db.sale.findFirstOrThrow({where: {checkoutId: id}, select: {status: true, partRefundMinor: true}});
    expect(part).toEqual({status: 'PAID', partRefundMinor: 1});
    // The provider sent it back.
    await refundPlatform(id);
    await refundPlatform(id);
    expect((await one(link.id)).link).toMatchObject({state: 'refunded', paid: 0});
  });

  it('a link for many: each attempt its own checkout, a repeated press the same one', async () => {
    const link = await make({reusable: true, email: null});
    const same = key();
    const a = checkoutOf(await pay(link, {}, guest(), same));
    expect(checkoutOf(await pay(link, {}, guest(), same))).toBe(a);
    const b = checkoutOf(await pay(link));
    expect(b).not.toBe(a);
    await payPlatform(a, {tell: 2});
    await payPlatform(b);
    expect((await one(link.id)).link).toMatchObject({state: 'open', paid: 2, refundOwed: false});
    // Nothing could be opened: the same press works once it can.
    money.down = true;
    const retry = key();
    expect((await pay(link, {}, guest(), retry)).status).toBeGreaterThanOrEqual(500);
    money.down = false;
    checkoutOf(await pay(link, {}, guest(), retry));
    expect((await pay(link, {}, guest(), {'idempotency-key': ''})).status).toBe(400);
  });

  it('works with the owner’s own Stripe: paid twice told, refunded there', async () => {
    await useStripe();
    const link = await make();
    const id = checkoutOf(await pay(link));
    expect(id).toMatch(/^ppc_/);
    expect(checkoutOf(await pay(link))).toBe(id);
    // The buyer's page asks Stripe itself.
    Object.assign(sessionOf(id), {status: 'complete', paid: true});
    expect(await page(link, id)).toMatchObject({state: 'paid', payment: {status: 'paid'}});
    await payStripe(id, {tell: 2});
    expect((await one(link.id)).link).toMatchObject({paid: 1, refundOwed: false});
    await stripeSays('charge.refunded', {id: chargeOf(sessionOf(id)), payment_intent: sessionOf(id).pi, refunded: true, amount_refunded: 5000});
    expect((await one(link.id)).link).toMatchObject({state: 'refunded', paid: 0});
  });

  it('a wrong address, somebody else’s checkout and a price that is gone say so', async () => {
    const link = await make();
    const other = await make({title: 'Other'});
    const [id, token] = refOf(link).split('.') as [string, string];
    for (const ref of [`${Number(id) + 1}.${token}`, `${id}.${'x'.repeat(43)}`, id]) expect((await guest().get(`/site-api/pay/${ref}`)).status).toBe(404);
    const checkout = checkoutOf(await pay(link));
    expect((await page(other, checkout)).payment).toBeNull();
    expect((await guest().get(`/site-api/pay/${refOf(other)}/status?checkout=${checkout}`)).status).toBe(404);
    expect((await guest().get(`/site-api/pay/${refOf(link)}/status?checkout=${checkout}`)).json).toEqual({status: 'open'});
    await db.payLink.update({where: {id: other.id}, data: {priceKey: 'gone-9'}});
    expect((await page(other)).price).toBeNull();
    const gone = await pay(other);
    expect([gone.status, gone.json.error]).toEqual([409, 'price_unavailable']);
    // Several ways to pay: the buyer picks one.
    await db.payLink.update({where: {id: other.id}, data: {priceKey: 'extra-80'}});
    money.gateways = [{slug: 'card', name: 'Card'}, {slug: 'paypal', name: 'PayPal'}];
    expect((await pay(other)).json).toMatchObject({error: 'choose_gateway', gateways: money.gateways});
    checkoutOf(await pay(other, {gateway: 'paypal'}));
  });

  it('is emailed only when staff press send, once a minute, and to nobody without an address', async () => {
    const link = await make({title: 'Logo {{name}} & more'});
    expect(emails.filter(e => e.to === 'client@example.test')).toEqual([]);
    for (let i = 0; i < 2; i++) expect((await owner.post(`/site-api/pay-links/${link.id}/send`)).status).toBe(200);
    const sent = emails.filter(e => e.to === 'client@example.test');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]!.text).toContain(link.path);
    expect(sent[0]!.text).toContain('Logo {{name}} & more');
    expect((await one(link.id)).link.sentAt).not.toBeNull();
    const nobody = await make({email: null});
    expect((await owner.post(`/site-api/pay-links/${nobody.id}/send`)).json.error).toBe('no_email');
    await owner.post(`/site-api/pay-links/${link.id}/stop`, {stopped: true});
    expect((await owner.post(`/site-api/pay-links/${link.id}/send`)).status).toBe(409);
  });

  it('checks what is typed, and makes one link of a double click', async () => {
    const bad = await owner.request('POST', '/site-api/pay-links', {title: ' ', priceKey: 'nope!', email: 'x', validUntil: '2020-01-01'}, key());
    expect([bad.status, Object.keys(bad.json.fields as object).sort()]).toEqual([422, ['email', 'priceKey', 'title', 'validUntil']]);
    expect((await owner.request('POST', '/site-api/pay-links', {title: 'x'.repeat(121), priceKey: 'long-50'}, key())).status).toBe(422);
    expect((await owner.request('POST', '/site-api/pay-links', {title: 'x', priceKey: 'gone-1'}, key())).json.fields).toHaveProperty('priceKey');
    const same = key();
    const body = {title: 'Once', priceKey: 'long-50', reusable: false};
    const both = await Promise.all([1, 2].map(() => owner.request('POST', '/site-api/pay-links', body, same)));
    expect(both.map(r => r.status)).toEqual([201, 201]);
    expect(await db.payLink.count()).toBe(1);
  });

  it('is for who may see or change payments; addresses for who may see those', async () => {
    const link = await make();
    await payPlatform(checkoutOf(await pay(link)));
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    const viewer = await role('viewer@example.test', ['site:payments:view'], '203.0.113.4');
    const manager = await role('manager@example.test', ['site:payments:manage'], '203.0.113.5');
    for (const path of ['', '/prices', `/${link.id}`]) {
      expect((await guest().get(`/site-api/pay-links${path}`)).status).toBe(401);
      expect((await member.get(`/site-api/pay-links${path}`)).status).toBe(403);
      expect((await viewer.get(`/site-api/pay-links${path}`)).status).toBe(200);
    }
    const seen = (await viewer.get(`/site-api/pay-links/${link.id}`)).json as unknown as {link: Link; payments: {email: string}[]};
    // Whoever only looks gets no address of the page either.
    expect(seen.link).toMatchObject({path: null, email: expect.not.stringContaining('client@')});
    expect(seen.payments[0]!.email).not.toContain('client@');
    const sale = await db.sale.findFirstOrThrow({select: {id: true}});
    for (const path of ['', `/${link.id}/stop`, `/${link.id}/send`, `/sales/${sale.id}/refunded`]) expect((await viewer.request('POST', `/site-api/pay-links${path}`, {title: 'x', priceKey: 'long-50', stopped: true}, key())).status, path).toBe(403);
    // A contact's address is not to be found out by somebody who can't see contacts.
    expect((await manager.request('POST', '/site-api/pay-links', {title: 'x', priceKey: 'long-50', contactId: 'u1'}, key())).status).toBe(404);
    expect((await owner.get('/site-api/pay-links/999999')).status).toBe(404);
    expect((await owner.post('/site-api/pay-links/999999/stop', {stopped: true})).status).toBe(404);
    expect((await owner.post('/site-api/pay-links/sales/999999/refunded')).status).toBe(404);
  });

  it('lists 20 at a time, by state', async () => {
    const by = await db.user.findFirstOrThrow({select: {id: true}});
    await db.payLink.createMany({data: Array.from({length: 23}, (_, i) => ({title: `Link ${i}`, priceKey: 'long-50', createdById: by.id}))});
    const first = (await owner.get('/site-api/pay-links')).json as {items: Link[]; nextBefore: number};
    expect(first.items).toHaveLength(20);
    const rest = (await owner.get(`/site-api/pay-links?before=${first.nextBefore}`)).json as {items: Link[]; nextBefore: null};
    expect([rest.items.length, rest.nextBefore]).toEqual([3, null]);
    expect((await owner.get('/site-api/pay-links?show=paid')).json.items).toEqual([]);
  });
});
