import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {eventCleanup} from '../../src/server/event-notices';
import {addDays} from '../../src/server/slots';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, meetings, ownerSignedIn, resetDatabase, signedIn} from './support/harness';
import {failPlatform, money, payPlatform, payStripe, resetMoney, sessionOf, useStripe} from './support/money';

/** Events (K16), for who comes: never more tickets than seats however many ask at once, late money is owed back, one email each. */
type Json = Record<string, any>;
const day = (n = 10) => addDays(new Date().toISOString().slice(0, 10), n);
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
const seat = (over: Json = {}) => ({id: null, name: 'Seat', priceKey: null, seats: null, perPerson: 1, ...over});

describe.skipIf(!DATABASE_URL)('events: signing up (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.${100 + Math.floor(ip / 250)}.${(ip++ % 250) + 1}`);
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: true});
  });

  const form = (over: Json = {}) => ({
    title: 'Autumn talk', description: 'Come along', startsAt: `${day()}T18:00`, endsAt: `${day()}T20:00`, timezone: 'UTC', place: {kind: 'ADDRESS', value: '1 High Street'},
    opensAt: null, closesAt: null, seats: null, live: true, agenda: [{at: `${day()}T18:00`, title: 'Doors', speaker: ''}], kinds: [seat()], ...over,
  });
  const make = async (over: Json = {}) => {
    const r = await owner.request('POST', '/site-api/events/admin', form(over), key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.event as Json;
  };
  const page = async (e: Json) => (await guest().get(`/site-api/events/by-slug/${e.slug}`)).json.event as Json;
  const signUp = (e: Json, name: string, over: Json = {}, by = guest(), headers = key()) =>
    by.request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 1, name, email: `${name.toLowerCase().replace(/\W/g, '')}@example.test`, ...over}, headers);
  const got = async (...args: Parameters<typeof signUp>) => {
    const r = await signUp(...args);
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json as {path: string; pay: boolean; heldUntil: string | null};
  };
  const api = (t: {path: string}) => `/site-api/events/by-link/${t.path.split('/')[2]}`;
  const ticket = async (t: {path: string}, checkout = '') => (await guest().get(`${api(t)}${checkout ? `?checkout=${checkout}` : ''}`)).json as Json;
  const pay = (t: {path: string}, body: Json = {}) => guest().request('POST', `${api(t)}/checkout`, body, key());
  const checkoutOf = async (t: {path: string}) => {
    const r = await pay(t);
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return (r.json.checkout as {id: string}).id;
  };
  const taken = async () => (await db.eventSignup.aggregate({_sum: {quantity: true}, where: {status: 'CONFIRMED'}}))._sum.quantity ?? 0;
  /** The hold ran out, as far as the database can tell. */
  const lapse = () => db.eventSignup.updateMany({where: {status: 'HELD'}, data: {holdExpiresAt: new Date(Date.now() - 1000)}});

  it('is there for everybody only while it is public; a free ticket is theirs at once, with one email', async () => {
    const draft = await make({live: false, title: 'Secret'});
    expect((await guest().get('/site-api/events')).json.events).toEqual([]);
    expect((await guest().get(`/site-api/events/by-slug/${draft.slug}`)).status).toBe(404);
    expect((await signUp(draft, 'Maria')).status).toBe(404);
    const e = await make();
    expect((await guest().get('/site-api/events')).json.events).toEqual([expect.objectContaining({slug: 'autumn-talk', free: true, place: {kind: 'ADDRESS', text: '1 High Street'}})]);
    expect(await page(e)).toMatchObject({state: 'open', kinds: [{name: 'Seat', free: true, left: null, max: 1}], guests: {free: true, paid: true}, agenda: [{title: 'Doors'}]});

    const headers = key();
    const by = guest();
    const [a, b] = await Promise.all([signUp(e, 'Maria Lopez', {}, by, headers), signUp(e, 'Maria Lopez', {}, by, headers)]);
    expect([a.status, b.status, a.json.path === b.json.path, a.json.pay]).toEqual([201, 201, true, false]);
    const t = a.json as {path: string};
    expect(await db.eventSignup.count()).toBe(1);
    const mine = await ticket(t);
    expect(mine).toMatchObject({status: 'CONFIRMED', name: 'Maria Lopez', free: true, quantity: 1, price: null, link: null, room: null, canLeave: true});
    const sent = emails.filter(m => m.to === 'marialopez@example.test');
    expect(sent.map(m => m.subject)).toEqual(['Your ticket: Autumn talk']);
    expect(sent[0]!.path).toBe(t.path);
    expect(sent[0]!.text).toContain(`${mine.code.slice(0, 4)}-${mine.code.slice(4)}`);
    // What people typed is filled in by the platform, never pasted into the email.
    expect(JSON.stringify([sent[0]!.sent!.subject, sent[0]!.sent!.text])).not.toMatch(/Maria|Autumn talk/);
    await eventCleanup(db);
    expect(emails.filter(m => m.to === 'marialopez@example.test')).toHaveLength(1);
    // The same person again; a changed link; the calendar file.
    expect([(await signUp(e, 'Maria Lopez')).json.error]).toEqual(['already_signed_up']);
    expect((await guest().get(api(t).replace(/.$/, x => (x === 'A' ? 'B' : 'A')))).status).toBe(404);
    const ics = await guest().get(`${api(t)}/event.ics`);
    expect(ics.headers.get('content-type')).toContain('text/calendar');
    expect(ics.json.text).toContain('SUMMARY:Autumn talk');
    // Given back: the seat is free, the link says so, and it can be had again.
    expect((await guest().post(`${api(t)}/leave`)).status).toBe(200);
    expect((await guest().post(`${api(t)}/leave`)).status).toBe(200);
    expect(await ticket(t)).toMatchObject({status: 'CANCELLED', reason: 'left', code: null, scan: null});
    await db.bookingAttempt.deleteMany();
    expect((await signUp(e, 'Maria Lopez')).status).toBe(201);
  });

  it('an account lists its own tickets only, what is to come first, each with its own link', async () => {
    const far = await make({title: 'Later talk', startsAt: `${day(20)}T18:00`, endsAt: `${day(20)}T20:00`, agenda: []});
    const e = await make({place: {kind: 'LINK', value: 'https://secret.example.test/room'}, kinds: [seat({perPerson: 2}), seat({name: 'Paid', priceKey: 'short-20'})]});
    const off = await make({title: 'Called off'});
    const maria = await signedIn(app, 'maria@example.test', undefined, '203.0.113.21');
    const ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.22');
    expect((await guest().get('/site-api/events/mine')).status).toBe(401);
    expect((await maria.get('/site-api/events/mine')).json).toEqual({items: []});
    await got(far, 'Maria', {}, maria);
    const near = await got(e, 'Maria', {quantity: 2}, maria);
    await got(e, 'Maria', {kindId: e.kinds[1].id}, maria);
    await got(off, 'Maria', {}, maria);
    expect((await owner.request('POST', `/site-api/events/admin/${off.id}/cancel`, {}, key())).status).toBe(200);

    const mine = await maria.get('/site-api/events/mine');
    expect(mine.headers.get('cache-control')).toContain('no-store');
    const items = mine.json.items as Json[];
    expect(items.map(i => [i.title, i.ticket, i.quantity, i.status, i.upcoming])).toEqual([
      ['Autumn talk', 'Seat', 2, 'CONFIRMED', true],
      ['Autumn talk', 'Paid', 1, 'HELD', true],
      ['Later talk', 'Seat', 1, 'CONFIRMED', true],
      ['Called off', 'Seat', 1, 'CANCELLED', false],
    ]);
    expect(items[0]).toMatchObject({path: near.path, startsAt: e.startsAt, place: {kind: 'LINK', text: null}, heldUntil: null});
    expect(items[1]!.heldUntil).toEqual(expect.any(String));
    // Nothing the ticket's page keeps back, and no address or door code.
    expect(JSON.stringify(items)).not.toMatch(/secret\.example|maria@|"code"/);
    // Somebody else gets nothing, whatever they ask for.
    const id = (await db.user.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {id: true}})).id;
    expect((await ben.get(`/site-api/events/mine?userId=${id}`)).json).toEqual({items: []});
    // Seats nobody paid for in time are no ticket.
    await lapse();
    expect(((await maria.get('/site-api/events/mine')).json.items as Json[]).map(i => i.ticket)).toEqual(['Seat', 'Seat', 'Seat']);
  });

  it('forty people at once for the last seats, over two kinds of ticket: never one too many', async () => {
    const e = await make({seats: 7, kinds: [seat({name: 'Front', seats: 3}), seat({name: 'Back', perPerson: 2})]});
    const [front, back] = e.kinds as {id: number}[];
    const asks = await Promise.all(Array.from({length: 40}, (_, i) => signUp(e, `Person ${i}`, i % 2 ? {kindId: front!.id} : {kindId: back!.id, quantity: (i % 4) / 2 + 1})));
    expect(asks.filter(r => r.status !== 201).every(r => r.status === 409 && ['sold_out', 'few_left'].includes(String(r.json.error)))).toBe(true);
    expect(await taken()).toBeLessThanOrEqual(7);
    const frontTaken = await db.eventSignup.aggregate({_sum: {quantity: true}, where: {kindId: front!.id, status: 'CONFIRMED'}});
    expect(frontTaken._sum.quantity ?? 0).toBeLessThanOrEqual(3);
    // The seats that are left go to who asks next, to the last one.
    for (let i = 0; (await taken()) < 7 && i < 9; i++) await signUp(e, `Later ${i}`, {kindId: back!.id});
    expect(await taken()).toBe(7);
    expect(await page(e)).toMatchObject({state: 'full', kinds: [{left: 0, max: 0}, {left: 0, max: 0}]});
    expect((await signUp(e, 'Too late', {kindId: back!.id})).json.error).toBe('sold_out');
  });

  it('seats are kept while they pay, for the whole amount, and confirmed only by the payment', async () => {
    const e = await make({seats: 3, kinds: [seat({priceKey: 'short-20', perPerson: 3})]});
    expect(await page(e)).toMatchObject({free: false, kinds: [{price: {amountMinor: 2000, currency: 'GBP'}, left: 3, max: 3}]});
    const t = await got(e, 'Maria', {quantity: 3});
    expect(t).toMatchObject({pay: true, heldUntil: expect.any(String)});
    expect(emails.filter(m => m.to.startsWith('maria'))).toEqual([]);
    expect(await ticket(t)).toMatchObject({status: 'HELD', code: null, price: {amountMinor: 6000, currency: 'GBP'}, canLeave: true});
    // Kept: nobody else can have them.
    expect((await signUp(e, 'Ben')).json.error).toBe('sold_out');
    const [one, two] = await Promise.all([checkoutOf(t), checkoutOf(t)]);
    expect(one).toBe(two);
    expect(money.checkouts.get(one)).toMatchObject({price: 'short-20', quantity: 3, amountCents: 6000, email: 'maria@example.test'});
    await payPlatform(one, {tell: 3});
    expect(await ticket(t, one)).toMatchObject({status: 'CONFIRMED', payment: {status: 'paid', amount: {amountMinor: 6000, currency: 'GBP'}}, refund: null, canLeave: false});
    expect(await db.sale.findMany({select: {kind: true, status: true, needsRefund: true, amountMinor: true}})).toEqual([{kind: 'EVENT', status: 'PAID', needsRefund: false, amountMinor: 6000}]);
    expect(emails.filter(m => m.to === 'maria@example.test').map(m => m.subject)).toEqual(['Your ticket: Autumn talk']);
    // Paid: no second payment, and not theirs to give back here.
    expect((await pay(t)).json.error).toBe('already_paid');
    expect((await guest().post(`${api(t)}/leave`)).status).toBe(409);
    expect(money.started).toBe(1);
  });

  it('a payment nobody told us about is found when they come back, and a failed one can be tried again', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20'})]});
    const t = await got(e, 'Maria');
    const first = await checkoutOf(t);
    await failPlatform(first);
    expect(await ticket(t, first)).toMatchObject({status: 'HELD', payment: {status: 'failed'}});
    const second = await checkoutOf(t);
    expect(second).not.toBe(first);
    await payPlatform(second, {tell: 0});
    expect(await ticket(t, second)).toMatchObject({status: 'CONFIRMED', payment: {status: 'paid'}});
    // Somebody else's payment says nothing here.
    const other = await got(e, 'Ben');
    expect((await ticket(other, second)).payment).toBeNull();
  });

  it('seats that weren’t paid in time are free; money that comes late gets them if they still are, else it is owed back', async () => {
    const e = await make({seats: 1, kinds: [seat({priceKey: 'short-20'})]});
    const late = await got(e, 'Late');
    const paid = await checkoutOf(late);
    await lapse();
    expect(await ticket(late)).toMatchObject({status: 'CANCELLED', reason: 'expired'});
    expect((await pay(late)).json.error).toBe('let_go');
    // Still free when the money comes: theirs after all, also once the cleanup wrote it off.
    await eventCleanup(db);
    expect((await db.eventSignup.findFirstOrThrow()).cancelReason).toBe('expired');
    await payPlatform(paid);
    expect(await ticket(late)).toMatchObject({status: 'CONFIRMED', reason: null});

    await db.eventSignup.updateMany({data: {status: 'CANCELLED', cancelReason: 'staff'}});
    const slow = await got(e, 'Slow');
    const slowPaid = await checkoutOf(slow);
    await lapse();
    const quick = await got(e, 'Quick');
    const quickPaid = await checkoutOf(quick);
    // Both pay in the same moment, each told twice: one seat, one ticket, one refund.
    await Promise.all([payPlatform(slowPaid, {tell: 2}), payPlatform(quickPaid, {tell: 2})]);
    const rows = await db.eventSignup.findMany({where: {name: {in: ['Slow', 'Quick']}}, include: {sales: true}, orderBy: {id: 'asc'}});
    expect(rows.filter(r => r.status === 'CONFIRMED')).toHaveLength(1);
    const lost = rows.find(r => r.status !== 'CONFIRMED')!;
    expect([lost.status, lost.cancelReason, lost.sales.map(s => [s.status, s.needsRefund])]).toEqual(['CANCELLED', 'full', [['PAID', true]]]);
    expect(emails.filter(m => m.to === lost.email).map(m => m.subject)).toEqual(['Your payment comes back: Autumn talk']);
  });

  it('paid twice in two windows: one ticket, the second payment is owed back', async () => {
    money.gateways = [{slug: 'card', name: 'Card'}, {slug: 'paypal', name: 'PayPal'}];
    const e = await make({kinds: [seat({priceKey: 'short-20'})]});
    const t = await got(e, 'Maria');
    expect((await pay(t)).json.error).toBe('choose_gateway');
    const ids = [(await pay(t, {gateway: 'card'})).json, (await pay(t, {gateway: 'paypal'})).json].map(j => (j.checkout as {id: string}).id);
    expect(new Set(ids).size).toBe(2);
    await Promise.all(ids.map(id => payPlatform(id)));
    expect(await ticket(t)).toMatchObject({status: 'CONFIRMED', refund: 'owed'});
    expect((await db.sale.findMany({where: {status: 'PAID'}})).filter(s => s.needsRefund)).toHaveLength(1);
    expect(emails.filter(m => m.to === 'maria@example.test')).toHaveLength(1);
  });

  it('the owner’s own Stripe takes the same amount, several tickets in one payment', async () => {
    await useStripe();
    const e = await make({kinds: [seat({priceKey: 'short-20', perPerson: 4})]});
    const t = await got(e, 'Maria', {quantity: 4});
    const id = await checkoutOf(t);
    expect(id).toMatch(/^ppc_/);
    expect(sessionOf(id).quantity).toBe(4);
    await payStripe(id, {tell: 2});
    expect(await ticket(t, id)).toMatchObject({status: 'CONFIRMED', payment: {status: 'paid', amount: {amountMinor: 8000, currency: 'GBP'}}});
  });

  it('guests follow the same rules as for a booking, and nobody blocked gets in', async () => {
    const free = await make();
    const paid = await make({title: 'Paid', kinds: [seat({priceKey: 'short-20'})]});
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.6');
    await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: false});
    expect((await signUp(paid, 'Maria')).status).toBe(401);
    expect((await signUp(free, 'Maria')).status).toBe(201);
    expect((await page(paid)).guests).toEqual({free: true, paid: false});
    await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: false});
    expect((await signUp(free, 'Ben')).status).toBe(401);
    // Signed in: with the account's own address, whatever the browser says.
    const own = await signUp(free, 'Carl', {email: 'somebody@else.test'}, client);
    expect(own.status).toBe(201);
    expect((await db.eventSignup.findFirstOrThrow({where: {name: 'Carl'}})).email).toBe('client@example.test');
    await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true});
    await db.blockedClient.create({data: {value: 'bad.test', createdBy: 1}});
    expect((await signUp(free, 'Zed', {email: 'zed@bad.test'})).status).toBe(403);
    expect((await signUp(free, '', {email: 'x@example.test'})).status).toBe(422);
    expect((await signUp(free, 'Two', {quantity: 2})).status).toBe(422);
    expect((await signUp(free, 'Other', {kindId: paid.kinds[0].id})).status).toBe(422);
    expect((await guest().post(`/site-api/events/by-slug/${free.slug}/sign-up`, {kindId: free.kinds[0].id, quantity: 1, name: 'No key', email: 'k@example.test'})).status).toBe(400);
  });

  it('sign-up opens and closes when it should', async () => {
    const soon = await make({opensAt: `${day(5)}T10:00`});
    expect([(await page(soon)).state, (await signUp(soon, 'Maria')).json.error]).toEqual(['soon', 'sign_up_soon']);
    const e = await make({title: 'Later'});
    await db.event.update({where: {id: e.id}, data: {closesAt: new Date(Date.now() - 1000)}});
    expect([(await page(e)).state, (await signUp(e, 'Maria')).status]).toEqual(['closed', 410]);
    await db.event.update({where: {id: e.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect([(await page(e)).state, (await signUp(e, 'Maria')).json.error]).toEqual(['over', 'sign_up_over']);
    // The list is read from the cache, but one that is over is never shown.
    expect(((await guest().get('/site-api/events')).json.events as Json[]).map(x => x.slug)).toEqual([soon.slug]);
  });

  it('an email the service was too busy for goes later, once', async () => {
    const e = await make();
    appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
    await got(e, 'Maria');
    appEmailMode.current = 'ok';
    const mine = () => emails.filter(m => m.to === 'maria@example.test').length;
    expect(mine()).toBe(0);
    // Not again until the claim ran out.
    await eventCleanup(db);
    expect(mine()).toBe(0);
    await db.eventSignup.updateMany({data: {tellAt: new Date(Date.now() - 1000)}});
    await Promise.all([eventCleanup(db), eventCleanup(db)]);
    expect(mine()).toBe(1);
    expect(await db.eventSignup.count({where: {tell: {not: null}}})).toBe(0);
  });

  it('the site’s room: no way in before staff open it, then a link of their own per ticket, never kept anywhere', async () => {
    const e = await make({place: {kind: 'ROOM', value: ''}, seats: 50, kinds: [seat({perPerson: 2})]});
    const t = await got(e, 'Maria', {quantity: 2});
    expect((await page(e)).place).toEqual({kind: 'ROOM', text: null});
    expect(await ticket(t)).toMatchObject({room: 'waiting'});
    expect((await guest().post(`${api(t)}/join`)).json.error).toBe('not_open');
    expect((await owner.post(`/site-api/events/admin/${e.id}/room`)).json.error).toBe('too_early');
    expect(meetings.size).toBe(0);
    await db.event.update({where: {id: e.id}, data: {startsAt: new Date(Date.now() + 600_000), endsAt: new Date(Date.now() + 4_200_000)}});
    const [a, b] = await Promise.all([owner.post(`/site-api/events/admin/${e.id}/room`), owner.post(`/site-api/events/admin/${e.id}/room`)]);
    expect([a.status, b.status, meetings.size]).toEqual([200, 200, 1]);
    expect(await ticket(t)).toMatchObject({room: 'open'});
    const urls = await Promise.all([1, 2, 9].map(async n => (await guest().post(`${api(t)}/join`, {seat: n})).json.url as string));
    expect(urls[0]).toContain('ticket-');
    expect(new Set(urls).size).toBe(2);
    // The way in is in no page, email or row.
    expect(JSON.stringify([await ticket(t), await page(e), emails, await db.event.findMany()])).not.toContain('/room/');
    // Ended too early by mistake: opened again, in a new one.
    for (const m of meetings.values()) m.status = 'ended';
    const closed = await guest().post(`${api(t)}/join`);
    expect([closed.status, closed.json.error, closed.json.message]).toEqual([409, 'room_closed', 'The room closed. The host can open it again.']);
    expect((await owner.post(`/site-api/events/admin/${e.id}/room`)).status).toBe(200);
    expect((await guest().post(`${api(t)}/join`)).status).toBe(200);
  });

  it('a long event’s room is opened later, so it never closes before the end', async () => {
    const e = await make({place: {kind: 'ROOM', value: ''}, seats: 50});
    const t = await got(e, 'Maria');
    const at = (startMin: number, lastsMin: number) => db.event.update({where: {id: e.id}, data: {startsAt: new Date(Date.now() + startMin * 60_000), endsAt: new Date(Date.now() + (startMin + lastsMin) * 60_000)}});
    const open = () => owner.post(`/site-api/events/admin/${e.id}/room`);
    // Five hours, in half an hour from now: its longest time would be over before the event is.
    await at(30, 300);
    expect((await owner.get(`/site-api/events/admin/${e.id}`)).json.event).toMatchObject({roomOpen: false});
    const early = await open();
    expect([early.status, early.json.error, early.json.message]).toEqual([409, 'too_early', expect.stringMatching(/^The room can be opened from .+ \(UTC\)\.$/)]);
    await at(-1, 300);
    expect((await owner.get(`/site-api/events/admin/${e.id}`)).json.event).toMatchObject({roomOpen: true});
    expect((await open()).status).toBe(200);
    const {endsAt} = await db.event.findUniqueOrThrow({where: {id: e.id}});
    const [room] = [...meetings.values()];
    expect(Date.parse(room!.startsAt!) + room!.durationMinutes * 60_000).toBeGreaterThanOrEqual(endsAt.getTime());
    // Over is over, whatever became of the room.
    await at(-120, 60);
    expect((await guest().post(`${api(t)}/join`)).json.error).toBe('meeting_over');
  });

  it('the site owner signs up without an address: once, and by email only where they gave one', async () => {
    const e = await make({seats: 5});
    const first = await owner.request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 1}, key());
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    expect(await db.eventSignup.findFirstOrThrow()).toMatchObject({name: 'Site owner', email: null, userId: expect.any(Number), status: 'CONFIRMED'});
    expect(emails.filter(m => m.subject?.startsWith('Your ticket'))).toEqual([]);
    const twice = await owner.request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 1}, key());
    expect([twice.status, twice.json.error, twice.json.message]).toEqual([409, 'already_signed_up', 'You have a ticket already. If you can’t find it, contact us.']);
    await owner.request('PUT', '/site-api/booking-settings', {ownerEmail: 'boss@example.test'});
    const other = await make({title: 'Second', kinds: [seat({priceKey: 'short-20'})]});
    const paid = await owner.request('POST', `/site-api/events/by-slug/${other.slug}/sign-up`, {kindId: other.kinds[0].id, quantity: 1}, key());
    expect(paid.status, JSON.stringify(paid.json)).toBe(201);
    await payPlatform(await checkoutOf(paid.json as {path: string}));
    expect(emails.filter(m => m.to === 'boss@example.test').map(m => m.subject)).toEqual(['Your ticket: Second']);
    expect(JSON.stringify([emails, await db.eventSignup.findMany(), await db.sale.findMany()])).not.toContain('owner.invalid');
  });

  it('while emails can’t go out, nothing says that one was sent', async () => {
    const e = await make();
    expect((await page(e)).emails).toBe(true);
    appEmailMode.current = 'E_EMAIL_NOT_SET_UP';
    const t = await got(e, 'Maria');
    expect(emails.filter(m => m.to === 'maria@example.test')).toEqual([]);
    expect((await page(e)).emails).toBe(false);
    const again = await signUp(e, 'Maria');
    expect([again.json.error, (await guest().get(`${api(t)}x`)).json.message, again.json.message].join(' ')).not.toMatch(/sent|email/i);
  });

  it('a payment still on its way when the seats ran out is shown as such', async () => {
    const e = await make({seats: 1, kinds: [seat({priceKey: 'short-20'})]});
    const t = await got(e, 'Maria');
    const id = await checkoutOf(t);
    await lapse();
    expect(await ticket(t, id)).toMatchObject({status: 'CANCELLED', reason: 'expired', payment: {status: 'open'}});
    expect((await guest().get(`${api(t)}/status?checkout=${id}`)).json).toEqual({status: 'open'});
    await payPlatform(id, {tell: 0});
    expect(await ticket(t, id)).toMatchObject({status: 'CONFIRMED', payment: {status: 'paid'}});
  });

  it('the owner’s own link is only on the ticket', async () => {
    const e = await make({place: {kind: 'LINK', value: 'https://video.example/abc'}, kinds: [seat({priceKey: 'short-20'})]});
    const t = await got(e, 'Maria');
    expect(JSON.stringify([await page(e), await ticket(t), (await guest().get('/site-api/events')).json])).not.toContain('video.example');
    await payPlatform(await checkoutOf(t));
    expect((await ticket(t)).link).toBe('https://video.example/abc');
    expect(JSON.stringify(emails)).not.toContain('video.example');
  });
});
