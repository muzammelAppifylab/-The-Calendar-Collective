import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {wakeCampaigns} from '../../src/server/campaigns';
import {remindEvents, startNotice} from '../../src/server/event-notices';
import {addDays} from '../../src/server/slots';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, meetingCap, meetings, ownerSignedIn, resetDatabase, signedIn, storedFiles, userId} from './support/harness';
import {chargeOf, payPlatform, payStripe, refundPlatform, resetMoney, sessionOf, stripeSays, useStripe} from './support/money';

/** Events (K16), for staff: whose event it is, changes people hear of once, the door, calling off, the list as a file, erasing. */
type Json = Record<string, any>;
const day = (n = 10) => addDays(new Date().toISOString().slice(0, 10), n);
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
const seat = (over: Json = {}) => ({id: null, name: 'Seat', priceKey: null, seats: null, perPerson: 1, ...over});
const ADMIN = '/site-api/events/admin';

describe.skipIf(!DATABASE_URL)('events: staff (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: true});
  });

  const form = (over: Json = {}) => ({
    title: 'Autumn talk', description: '', startsAt: `${day()}T18:00`, endsAt: `${day()}T20:00`, timezone: 'UTC', place: {kind: 'ADDRESS', value: '1 High Street'},
    opensAt: null, closesAt: null, seats: null, live: true, agenda: [], kinds: [seat()], ...over,
  });
  const make = async (over: Json = {}, by = owner) => {
    const r = await by.request('POST', ADMIN, form(over), key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.event as Json;
  };
  const one = async (e: Json, by = owner) => (await by.get(`${ADMIN}/${e.id}`)).json.event as Json;
  const save = async (e: Json, over: Json = {}, by = owner) => {
    const now = await one(e);
    return by.request('PUT', `${ADMIN}/${e.id}`, {...now.form, seen: now.seen, ...over});
  };
  const signUp = async (e: Json, name: string, over: Json = {}) => {
    const r = await guest().request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 1, name, email: `${name.toLowerCase()}@example.test`, ...over}, key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return {path: r.json.path as string, api: `/site-api/events/by-link/${String(r.json.path).split('/')[2]}`};
  };
  const buy = async (e: Json, name: string, over: Json = {}) => {
    const t = await signUp(e, name, over);
    const checkout = ((await guest().request('POST', `${t.api}/checkout`, {}, key())).json.checkout as {id: string}).id;
    await payPlatform(checkout);
    return {...t, checkout};
  };
  const people = async (e: Json, query = '', by = owner) => (await by.get(`${ADMIN}/${e.id}/people${query}`)).json.items as Json[];
  const role = async (email: string, codenames: string[], address: string) => {
    const browser = await signedIn(app, email, undefined, address);
    const made = await db.role.create({data: {slug: email.split('@')[0]!, name: email}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
    expect(perms).toHaveLength(codenames.length);
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: made.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId(email), roleId: made.id}});
    return browser;
  };
  const about = (subject: string) => emails.filter(m => m.subject?.startsWith(subject)).map(m => m.to).sort();

  it('takes its host’s time while it is public: moved with it, given back when it is a draft, off or nobody’s', async () => {
    const me = (await db.user.findFirstOrThrow({select: {id: true}})).id;
    const made = await owner.post('/site-api/appointments/manage', {title: 'Haircut', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), questions: []});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const book = (hour: number, email = `c${hour}@example.test`) =>
      guest().request('POST', '/site-api/bookings', {appointment: 'haircut', start: `${day()}T${hour}:00:00.000Z`, durationMin: 60, timezone: 'UTC', firstName: 'Cara', lastName: 'Lane', email, answers: [], location: 0}, key());
    const free = async (hour: number) => {
      const r = await guest().get(`/site-api/appointments/haircut/slots?from=${day()}&to=${day()}&tz=UTC`);
      expect(r.status).toBe(200);
      return JSON.stringify(r.json).includes(`"start":"${day()}T${hour}:00:00.000Z"`);
    };
    const draft = await make({live: false});
    expect(draft.form).toMatchObject({hostId: me, remind: true});
    expect(await free(18)).toBe(true);
    expect((await save(draft, {live: true})).status).toBe(200);
    expect([await free(17), await free(18), await free(19), await free(20)]).toEqual([true, false, false, true]);
    expect((await book(18)).json.error).toBe('slot_unavailable');
    expect((await owner.get('/site-api/time-off')).json.items).toEqual([]);
    expect((await save(draft, {startsAt: `${day()}T10:00`, endsAt: `${day()}T11:00`})).status).toBe(200);
    expect([await free(10), await free(18)]).toEqual([false, true]);
    // A booking that is there already stays, and staff see it.
    expect((await book(12)).status).toBe(201);
    expect((await save(draft, {endsAt: `${day()}T13:00`})).json.event).toMatchObject({hostBookings: 1});
    expect((await save(draft, {hostId: null})).json.event).toMatchObject({hostBookings: 0});
    expect(await free(10)).toBe(true);
    expect((await save(draft, {hostId: 987654})).json.fields).toHaveProperty('hostId');
    expect((await save(draft, {hostId: me})).status).toBe(200);
    expect(await free(10)).toBe(false);
    expect((await owner.post(`${ADMIN}/${draft.id}/cancel`, {})).status).toBe(200);
    expect(await free(10)).toBe(true);
  });

  it('reminds everybody with a ticket once, the day before, only when it is wanted', async () => {
    const e = await make();
    const off = await make({title: 'Quiet talk', remind: false});
    await signUp(e, 'Maria');
    await signUp(off, 'Ben');
    await remindEvents(db);
    expect(about('Reminder')).toEqual([]);
    await db.$executeRaw`UPDATE "events" SET "starts_at" = now() + interval '20 hours', "ends_at" = now() + interval '22 hours', "created_at" = now() - interval '5 days'`;
    await Promise.all([remindEvents(db), remindEvents(db)]);
    await wakeCampaigns(db);
    await remindEvents(db);
    expect(about('Reminder')).toEqual(['maria@example.test']);
    expect(emails.find(m => m.subject?.startsWith('Reminder'))?.text).toContain('/ticket/');
    expect((await one(e)).notice).toMatchObject({kind: 'reminder', total: 1});
  });

  it('no reminder right after "moved" or a new ticket, and none once the event has started', async () => {
    const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString().slice(0, 16);
    const at = async (e: Json, hours: number, over: Json = {}) => {
      const put = await save(e, {startsAt: soon(hours), endsAt: soon(hours + 2), tell: true, ...over});
      expect(put.status, JSON.stringify(put.json)).toBe(200);
    };
    const e = await make();
    await signUp(e, 'Maria');
    const draft = await make({title: 'Late talk', live: false});
    await db.$executeRaw`UPDATE "events" SET "created_at" = now() - interval '5 days'`;
    await at(e, 20);
    await at(draft, 20, {live: true});
    await signUp(draft, 'Ben');
    await wakeCampaigns(db);
    await remindEvents(db);
    await wakeCampaigns(db);
    expect(about('Reminder')).toEqual([]);

    // One that waits until the event has started stays unsent, and can't be sent again.
    await db.$executeRaw`UPDATE "events" SET "reminded_at" = NULL WHERE "id" = ${e.id}`;
    await db.$transaction(tx => startNotice(tx, {id: e.id, title: 'x'}, 'reminder', 1));
    await db.$executeRaw`UPDATE "events" SET "starts_at" = now() - interval '1 minute' WHERE "id" = ${e.id}`;
    await wakeCampaigns(db);
    expect(about('Reminder')).toEqual([]);
    expect((await owner.post(`${ADMIN}/${e.id}/notice/again`, {})).status).toBe(409);
  });

  it('is for who may change it: nobody, a client, a host with their own, and the read-only role', async () => {
    const e = await make();
    const t = await signUp(e, 'Maria');
    const id = (await people(e))[0]!.id as number;
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.6');
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    const host = await role('host@example.test', own, '203.0.113.4');
    const reader = await role('reader@example.test', ['site:setup:read'], '203.0.113.5');
    const calls: [string, string, unknown][] = [
      ['GET', ADMIN, undefined], ['GET', `${ADMIN}/${e.id}`, undefined], ['POST', ADMIN, form()], ['PUT', `${ADMIN}/${e.id}`, form()], ['DELETE', `${ADMIN}/${e.id}`, undefined],
      ['POST', `${ADMIN}/${e.id}/cancel`, {}], ['POST', `${ADMIN}/${e.id}/room`, {}], ['POST', `${ADMIN}/${e.id}/notice/again`, {}], ['GET', `${ADMIN}/${e.id}/people`, undefined],
      ['POST', `${ADMIN}/${e.id}/check-in`, {code: 'ABCDEFGH'}], ['PUT', `${ADMIN}/${e.id}/people/${id}/arrived`, {arrived: 1}], ['POST', `${ADMIN}/${e.id}/people/${id}/cancel`, {}],
    ];
    for (const [method, path, body] of calls) {
      expect((await guest().request(method, path, body, key())).status, `${method} ${path} signed out`).toBe(401);
      expect((await client.request(method, path, body, key())).status, `${method} ${path} client`).toBe(403);
      if (path !== ADMIN) expect((await host.request(method, path, body, key())).status, `${method} ${path} another host`).toBe(404);
      if (method !== 'GET') expect((await reader.request(method, path, body, key())).status, `${method} ${path} reader`).toBe(403);
    }
    expect((await host.get(ADMIN)).json.items).toEqual([]);
    expect((await reader.get(ADMIN)).json.items).toHaveLength(1);
    expect((await one(e, reader)).canEdit).toBe(false);
    expect((await reader.get(`${ADMIN}/${e.id}/people`)).status).toBe(403);
    // A host's own: everything, with the addresses masked.
    const mine = await make({title: 'Mine'}, host);
    await signUp(mine, 'Ben');
    expect((await people(mine, '', host))[0]).toMatchObject({name: 'Ben', email: 'b•••@example.test', status: 'CONFIRMED'});
    expect(await people(mine, '?search=ben@example.test', host)).toEqual([]);
    expect(await people(mine, '?search=ben@example.test')).toHaveLength(1);
    expect((await owner.get(ADMIN)).json.items).toHaveLength(2);
    // A person of another event isn't found through mine.
    expect((await host.request('POST', `${ADMIN}/${mine.id}/people/${id}/cancel`, {})).status).toBe(404);
    expect((await guest().get(t.api)).json.status).toBe('CONFIRMED');
  });

  it('pressed twice makes one event; a price that isn’t sold, or somebody else’s picture, is refused', async () => {
    const headers = key();
    const [a, b] = await Promise.all([owner.request('POST', ADMIN, form(), headers), owner.request('POST', ADMIN, form(), headers)]);
    expect([a.status, b.status, (a.json.event as Json).id === (b.json.event as Json).id, await db.event.count()]).toEqual([201, 201, true, 1]);
    expect((await make()).slug).toMatch(/^autumn-talk-[0-9a-f]{6}$/);
    expect((await owner.request('POST', ADMIN, form({kinds: [seat({priceKey: 'nope-1'})]}), key())).json.fields).toEqual({'kinds.0': 'This price isn’t for sale now. Choose another.'});
    expect((await owner.request('POST', ADMIN, form({startsAt: `${day(-2)}T10:00`, endsAt: `${day(-2)}T11:00`}), key())).json.fields).toHaveProperty('startsAt');
    await db.bannerFile.create({data: {fileId: `file_${'a'.repeat(26)}`, uploadedBy: 999, url: 'https://files.example/a.jpg'}});
    expect((await owner.request('POST', ADMIN, form({bannerFileId: `file_${'a'.repeat(26)}`}), key())).status).toBe(422);
  });

  it('a new time or place is told once to everybody with a ticket, and only after a yes', async () => {
    const e = await make({kinds: [seat({perPerson: 1}), seat({name: 'Second'})]});
    await signUp(e, 'Maria');
    await signUp(e, 'Maria', {kindId: e.kinds[1].id});
    const ben = await signUp(e, 'Ben');
    await guest().post(`${ben.api}/leave`);
    // Its words change without telling anybody.
    expect((await save(e, {description: 'More', seats: 50})).status).toBe(200);
    const move = {startsAt: `${day(12)}T18:00`, endsAt: `${day(12)}T20:00`};
    const asked = await save(e, move);
    expect([asked.status, asked.json.error, asked.json.people]).toEqual([409, 'confirm_move', 1]);
    expect(about('New date')).toEqual([]);
    const now = await one(e);
    const body = {...now.form, ...move, seen: now.seen, tell: true};
    const both = await Promise.all([owner.request('PUT', `${ADMIN}/${e.id}`, body), owner.request('PUT', `${ADMIN}/${e.id}`, body)]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    await wakeCampaigns(db);
    expect(about('New date')).toEqual(['maria@example.test']);
    const sent = emails.find(m => m.subject === 'New date or place: Autumn talk')!;
    expect(sent.text).toContain('Maria');
    expect(sent.text).toMatch(/\/ticket\/\d+\.[\w-]{43}\/$/);
    expect((sent.sent as Json).stream).toBe('transactional');
    expect(await one(e)).toMatchObject({notice: {kind: 'moved', status: 'sent', total: 1, sent: 1}, startsAt: `${day(12)}T18:00:00.000Z`});
    // Not among the emails to contacts.
    expect((await owner.get('/site-api/contacts/emails/sent')).json.items).toEqual([]);
  });

  it('what people signed up for stays: the ticket, its price, enough seats, a public page', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20', perPerson: 3}), seat({name: 'Free'})], seats: 10});
    await buy(e, 'Maria', {quantity: 3});
    const [paid, free] = (await one(e)).form.kinds as Json[];
    expect((await save(e, {kinds: [free]})).json.fields).toHaveProperty('kinds');
    expect((await save(e, {kinds: [{...paid, priceKey: null}, free]})).json.fields).toHaveProperty(['kinds.0']);
    expect((await save(e, {kinds: [{...paid, seats: 2}, free]})).json.fields).toHaveProperty(['kinds.0']);
    expect((await save(e, {seats: 2})).json.fields).toHaveProperty('seats');
    expect((await save(e, {live: false})).json.error).toBe('has_people');
    expect((await owner.delete(`${ADMIN}/${e.id}`)).status).toBe(409);
    // One nobody took may go, and a new one come.
    const changed = await save(e, {kinds: [{...paid, seats: 3, name: 'Early'}, seat({name: 'Late', priceKey: 'long-50'})]});
    expect((changed.json.event as Json).kinds.map((k: Json) => [k.name, k.confirmed, k.locked])).toEqual([['Early', 3, true], ['Late', 0, false]]);
    // A form opened before somebody else's change doesn't undo it.
    expect((await owner.request('PUT', `${ADMIN}/${e.id}`, {...e.form, seen: e.seen})).json.error).toBe('changed');
    const empty = await make({title: 'Empty', live: false});
    expect((await owner.delete(`${ADMIN}/${empty.id}`)).status).toBe(200);
  });

  it('at the door: a code lets in once, for this event only, and staff put a wrong count right', async () => {
    const e = await make({kinds: [seat({perPerson: 3})]});
    const other = await make({title: 'Other'});
    const t = await signUp(e, 'Maria', {quantity: 3});
    const code = ((await guest().get(t.api)).json as Json).code as string;
    const checkIn = (at: Json, typed: string) => owner.post(`${ADMIN}/${at.id}/check-in`, {code: typed});
    expect([(await checkIn(other, code)).status, (await checkIn(e, 'ABCD-EFGH')).status, (await checkIn(e, 'no')).status]).toEqual([404, 404, 422]);
    const doors = await Promise.all([checkIn(e, code), checkIn(e, `https://x.test/?code=${code}`)]);
    expect(doors.map(r => r.json.again).sort()).toEqual([false, true]);
    expect(doors[0]!.json.person).toMatchObject({name: 'Maria', arrived: 3, quantity: 3});
    const id = (await people(e, '?show=here'))[0]!.id as number;
    expect((await owner.request('PUT', `${ADMIN}/${e.id}/people/${id}/arrived`, {arrived: 2})).json.person).toMatchObject({arrived: 2});
    expect((await owner.request('PUT', `${ADMIN}/${e.id}/people/${id}/arrived`, {arrived: 4})).status).toBe(404);
    expect(await one(e)).toMatchObject({confirmed: 3, arrived: 2, people: 1});
    await owner.post(`${ADMIN}/${e.id}/people/${id}/cancel`);
    expect((await checkIn(e, code)).json.error).toBe('not_valid');
  });

  it('a ticket its owner gave back stays on the list, and in Activity; seats nobody paid for don’t', async () => {
    const e = await make({kinds: [seat({perPerson: 2}), seat({name: 'Paid', priceKey: 'long-50'})]});
    const maria = await signUp(e, 'Maria', {quantity: 2});
    const ben = await signUp(e, 'Ben', {kindId: (e.kinds as Json[])[1]!.id});
    for (const t of [maria, maria, ben]) expect((await guest().post(`${t.api}/leave`)).status).toBe(200);
    expect(await people(e, '?show=cancelled')).toEqual([expect.objectContaining({name: 'Maria', status: 'CANCELLED', reason: 'left', quantity: 2, refund: null})]);
    expect(await people(e, '?show=cancelled&search=maria')).toHaveLength(1);
    expect(await people(e, '')).toEqual([]);
    expect(await one(e)).toMatchObject({confirmed: 0, held: 0, people: 0});
    expect(await db.auditEvent.count({where: {action: 'event_ticket_left'}})).toBe(1);
  });

  it('one person’s ticket is cancelled: they are told once, the seat is free, what they paid is owed until it went back', async () => {
    const e = await make({seats: 1, kinds: [seat({priceKey: 'short-20'})]});
    const t = await buy(e, 'Maria');
    const [maria] = await people(e);
    expect(maria).toMatchObject({paid: {amountMinor: 2000, currency: 'GBP'}, refund: null, owed: []});
    await Promise.all([1, 2].map(() => owner.post(`${ADMIN}/${e.id}/people/${maria!.id}/cancel`)));
    expect(about('Your ticket was cancelled')).toEqual(['maria@example.test']);
    expect(emails.find(m => m.subject?.startsWith('Your ticket was cancelled'))!.text).toContain('will be refunded');
    expect(await one(e)).toMatchObject({confirmed: 0, refunds: 1});
    const gone = (await people(e, '?show=cancelled'))[0]!;
    expect(gone).toMatchObject({refund: 'owed', reason: 'staff'});
    expect((await guest().get(t.api)).json).toMatchObject({status: 'CANCELLED', reason: 'staff', refund: 'owed'});
    expect((await owner.post(`/site-api/sales/${gone.owed[0]}/refunded`)).status).toBe(200);
    expect((await guest().get(t.api)).json).toMatchObject({refund: 'sent'});
    // The seat is anybody's again.
    await signUp(e, 'Ben');
  });

  it('a refunded ticket isn’t valid any more, whoever says it was refunded; a part of it, or a second payment, changes nothing', async () => {
    const e = await make({seats: 1, kinds: [seat({priceKey: 'short-20'})]});
    const own = async (t: {api: string}) => (await guest().get(t.api)).json as Json;
    const maria = await buy(e, 'Maria');
    const code = (await own(maria)).code as string;
    await refundPlatform(maria.checkout, false);
    expect(await own(maria)).toMatchObject({status: 'CONFIRMED', refund: null});
    // Told twice, at once: one email, one seat free.
    await Promise.all([refundPlatform(maria.checkout), refundPlatform(maria.checkout)]);
    expect(await own(maria)).toMatchObject({status: 'CANCELLED', reason: 'refunded', refund: 'sent', code: null, scan: null});
    expect(about('Your ticket was cancelled')).toEqual(['maria@example.test']);
    expect(emails.find(m => m.subject?.startsWith('Your ticket was cancelled'))!.text).toContain('What you paid was sent back.');
    const door = await owner.post(`${ADMIN}/${e.id}/check-in`, {code});
    expect([door.status, door.json.message]).toEqual([409, 'This ticket was refunded, so it isn’t valid any more.']);
    expect(await one(e)).toMatchObject({confirmed: 0, refunds: 0});
    expect(await people(e, '?show=cancelled')).toEqual([expect.objectContaining({name: 'Maria', reason: 'refunded', refund: 'sent'})]);

    // Staff mark a payment that nobody had asked back; the seat is Ben's now, and then anybody's.
    const ben = await buy(e, 'Ben');
    const sale = await db.sale.findUniqueOrThrow({where: {checkoutId: ben.checkout}, select: {id: true, eventSignupId: true, priceKey: true}});
    // He paid twice: the second one goes back, his ticket stays.
    const second = await db.sale.create({data: {kind: 'EVENT', eventSignupId: sale.eventSignupId, title: 'Autumn talk', priceKey: sale.priceKey, amountMinor: 2000, currency: 'GBP', status: 'PAID', paidAt: new Date(), needsRefund: true, checkoutId: 'pcs_second00001'}, select: {id: true}});
    const mark = (id: number) => owner.post(`/site-api/sales/${id}/refunded`);
    expect((await mark(second.id)).status).toBe(200);
    expect(await own(ben)).toMatchObject({status: 'CONFIRMED', refund: 'sent'});
    expect([(await mark(sale.id)).status, (await mark(sale.id)).status]).toEqual([200, 200]);
    expect(await own(ben)).toMatchObject({status: 'CANCELLED', reason: 'refunded'});
    await signUp(e, 'Cleo');

    // The owner's own Stripe says it too; nothing changes once the event is over.
    await useStripe();
    const more = await make({title: 'More', kinds: [seat({priceKey: 'short-20'})]});
    const stripe = async (name: string) => {
      const t = await signUp(more, name);
      const id = ((await guest().request('POST', `${t.api}/checkout`, {}, key())).json.checkout as {id: string}).id;
      await payStripe(id);
      return {...t, id, charge: chargeOf(sessionOf(id))};
    };
    const [dora, emil] = [await stripe('Dora'), await stripe('Emil')];
    sessionOf(dora.id).partly = true;
    await stripeSays('charge.refunded', {id: dora.charge});
    expect(await own(dora)).toMatchObject({status: 'CONFIRMED'});
    sessionOf(dora.id).partly = false;
    await stripeSays('charge.refunded', {id: dora.charge});
    expect(await own(dora)).toMatchObject({status: 'CANCELLED', reason: 'refunded'});
    await db.event.update({where: {id: more.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    await stripeSays('charge.refunded', {id: emil.charge});
    expect(await own(emil)).toMatchObject({status: 'CONFIRMED', refund: 'sent'});
  });

  it('somebody who only began holds nothing back: the price, the ticket, and calling a draft off', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20'}), seat({name: 'Second', priceKey: 'long-50'}), seat({name: 'Third'})]});
    await signUp(e, 'Slow');
    expect((await one(e)).kinds.map((k: Json) => k.locked)).toEqual([true, false, false]);
    await signUp(e, 'Later', {kindId: e.kinds[1].id});
    await db.eventSignup.updateMany({data: {holdExpiresAt: new Date(Date.now() - 1000)}});
    const [first, second, third] = (await one(e)).form.kinds as Json[];
    const changed = await save(e, {kinds: [{...first, priceKey: 'long-50'}, third]});
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);
    expect((changed.json.event as Json).kinds.map((k: Json) => [k.name, k.priceKey, k.locked])).toEqual([['Seat', 'long-50', false], ['Third', null, false]]);
    expect(await db.eventSignup.count({where: {kindId: second!.id}})).toBe(0);
    // Nobody has a ticket: it may be a draft again, and then it can be called off, not deleted.
    expect((await save(e, {live: false})).status).toBe(200);
    expect(await one(e)).toMatchObject({status: 'DRAFT', used: true});
    expect((await owner.delete(`${ADMIN}/${e.id}`)).status).toBe(409);
    const off = await owner.post(`${ADMIN}/${e.id}/cancel`);
    expect([off.status, (off.json.event as Json).status]).toEqual([200, 'CANCELLED']);
    const never = await make({title: 'Never', live: false});
    expect([(await one(never)).used, (await owner.post(`${ADMIN}/${never.id}/cancel`)).json.error]).toEqual([false, 'not_allowed']);
  });

  it('one kind of ticket stops being sold: as many seats as are taken, none included', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20'}), seat({name: 'Free'})]});
    const maria = await buy(e, 'Maria');
    const [paid, free] = (await one(e)).form.kinds as Json[];
    expect((await save(e, {kinds: [{...paid, seats: 0}, free]})).json.fields).toEqual({'kinds.0': '1 of these are taken already. Give it 1 to stop selling it.'});
    expect((await save(e, {kinds: [{...paid, seats: 1}, free]})).status).toBe(200);
    const left = async () => ((await guest().get(`/site-api/events/by-slug/${e.slug}`)).json.event as Json).kinds.map((k: Json) => k.left);
    expect(await left()).toEqual([0, null]);
    await refundPlatform(maria.checkout);
    expect(await left()).toEqual([1, null]);
    // Her payment is still in the books, so the ticket can't go; it can be sold no more.
    expect(((await save(e, {kinds: [free]})).json.fields as Json).kinds).toContain('give it 0');
    expect((await save(e, {kinds: [{...paid, seats: 0}, free]})).status).toBe(200);
    expect(await left()).toEqual([0, null]);
    const r = await guest().request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 1, name: 'Ben', email: 'ben@example.test'}, key());
    expect(r.json.error).toBe('sold_out');
  });

  it('the site’s room can’t sell more tickets than people fit in', async () => {
    const room = {place: {kind: 'ROOM', value: ''}};
    const ask = (over: Json) => owner.request('POST', ADMIN, form({...room, ...over}), key());
    expect((await ask({})).json.fields).toEqual({seats: 'Your site’s room holds 300 people, you included. Give 299 seats in all or fewer.'});
    expect((await ask({seats: 300})).status).toBe(422);
    expect((await ask({kinds: [seat({seats: 200}), seat({name: 'More', seats: 100})]})).status).toBe(422);
    // A draft may still miss it; the tickets' own numbers do as well as one for all.
    expect((await ask({live: false})).status).toBe(201);
    expect((await ask({kinds: [seat({seats: 200}), seat({name: 'More', seats: 99})]})).status).toBe(201);
    const e = (await ask({title: 'Full', seats: 299})).json.event as Json;
    expect((await save(e, {seats: null})).status).toBe(422);
    // A smaller package: said with its number, and what is public already can still be saved.
    meetingCap.current = 100;
    expect((await ask({seats: 100})).json.fields).toEqual({seats: 'Your site’s room holds 100 people, you included. Give 99 seats in all or fewer.'});
    expect((await ask({title: 'Small', seats: 99})).status).toBe(201);
    expect((await save(e, {description: 'More'})).status).toBe(200);
  });

  it('a lost ticket is sent again: to its own address, a new email each time, three an hour, by who may', async () => {
    const e = await make();
    const t = await signUp(e, 'Maria');
    const [maria] = await people(e);
    const send = (by = owner, id = maria!.id as number) => by.post(`${ADMIN}/${e.id}/people/${id}/send`);
    const mine = () => emails.filter(m => m.to === 'maria@example.test');
    expect((await send()).status).toBe(200);
    expect(mine()).toHaveLength(2);
    expect(new Set(mine().map(m => m.key)).size).toBe(2);
    expect(mine().map(m => m.path)).toEqual([t.path, t.path]);
    expect(JSON.stringify([mine()[1]!.sent!.subject, mine()[1]!.sent!.text])).not.toMatch(/Maria|Autumn talk/);
    const own = ['site:booking:read_own', 'site:booking:manage_own'];
    const host = await role('host@example.test', own, '203.0.113.4');
    const reader = await role('reader@example.test', ['site:booking:read'], '203.0.113.5');
    expect([(await guest().post(`${ADMIN}/${e.id}/people/${maria!.id}/send`)).status, (await send(reader)).status, (await send(host)).status, (await send(owner, 9999)).status]).toEqual([401, 403, 404, 404]);
    appEmailMode.current = 'E_EMAIL_NOT_SET_UP';
    expect((await send()).json.error).toBe('email_not_sent');
    appEmailMode.current = 'ok';
    expect([(await send()).status, (await send()).status]).toEqual([200, 429]);
    await owner.post(`${ADMIN}/${e.id}/people/${maria!.id}/cancel`);
    expect((await send()).json.error).toBe('not_allowed');
  });

  it('who only has bookings can open the door: the event without its private link, their own ones only with `_own`', async () => {
    const e = await make({place: {kind: 'LINK', value: 'https://video.example/abc'}});
    const t = await signUp(e, 'Maria');
    const code = ((await guest().get(t.api)).json as Json).code as string;
    const door = await role('door@example.test', ['site:booking:read', 'site:booking:manage'], '203.0.113.4');
    const seen = await door.get(`${ADMIN}/${e.id}`);
    expect(seen.status).toBe(200);
    expect(seen.json.event).toMatchObject({title: 'Autumn talk', confirmed: 1, canEdit: false, form: {place: {kind: 'LINK', value: ''}}});
    expect(JSON.stringify(seen.json)).not.toContain('video.example');
    expect((await door.get(ADMIN)).json.items).toHaveLength(1);
    expect((await door.post(`${ADMIN}/${e.id}/check-in`, {code})).status).toBe(200);
    expect((await door.request('PUT', `${ADMIN}/${e.id}`, form())).status).toBe(403);
    expect((await one(e)).form.place.value).toBe('https://video.example/abc');
    const own = await role('own@example.test', ['site:booking:read_own', 'site:booking:manage_own'], '203.0.113.5');
    expect([(await own.get(`${ADMIN}/${e.id}`)).status, (await own.get(ADMIN)).json.items]).toEqual([404, []]);
    await db.event.update({where: {id: e.id}, data: {createdById: await userId('own@example.test')}});
    expect((await own.get(`${ADMIN}/${e.id}`)).status).toBe(200);
  });

  it('calling it off, or moving it, ends a room that is open', async () => {
    const soon = {startsAt: new Date(Date.now() + 600_000), endsAt: new Date(Date.now() + 4_200_000)};
    const open = async (title: string) => {
      const e = await make({title, place: {kind: 'ROOM', value: ''}, seats: 20});
      await db.event.update({where: {id: e.id}, data: soon});
      expect((await owner.post(`${ADMIN}/${e.id}/room`)).status).toBe(200);
      const {meetingId} = await db.event.findUniqueOrThrow({where: {id: e.id}});
      return {e, room: meetings.get(Number(meetingId))!};
    };
    const [off, moved, same] = [await open('Off'), await open('Moved'), await open('Same')];
    expect([off, moved, same].map(x => x.room.status)).toEqual(['live', 'live', 'live']);
    await owner.post(`${ADMIN}/${off.e.id}/cancel`);
    expect((await save(moved.e, {startsAt: `${day(12)}T18:00`, endsAt: `${day(12)}T20:00`})).status).toBe(200);
    // The form's times have no seconds: put back to whole minutes, so only the words change.
    const whole = (d: Date) => new Date(Math.floor(d.getTime() / 60_000) * 60_000);
    await db.event.update({where: {id: same.e.id}, data: {startsAt: whole(soon.startsAt), endsAt: whole(soon.endsAt)}});
    expect((await save(same.e, {description: 'More'})).status).toBe(200);
    expect([off, moved, same].map(x => x.room.status)).toEqual(['ended', 'ended', 'live']);
    // A later end alone sends nobody out.
    expect((await save(same.e, {endsAt: whole(new Date(soon.endsAt.getTime() + 1_800_000)).toISOString().slice(0, 16)})).status).toBe(200);
    expect(same.room.status).toBe('live');
    expect((await db.event.findUniqueOrThrow({where: {id: same.e.id}})).meetingId).not.toBeNull();
    expect((await db.event.findUniqueOrThrow({where: {id: moved.e.id}})).meetingId).toBeNull();
  });

  it('called off: everybody hears of it once, holds are let go, what was paid is owed, and late money too', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20'}), seat({name: 'Free'})]});
    await buy(e, 'Maria');
    const refunded = await buy(e, 'Refunded');
    await refundPlatform(refunded.checkout);
    await signUp(e, 'Ben', {kindId: e.kinds[1].id});
    const slow = await signUp(e, 'Slow');
    const late = ((await guest().request('POST', `${slow.api}/checkout`, {}, key())).json.checkout as {id: string}).id;
    const both = await Promise.all([owner.post(`${ADMIN}/${e.id}/cancel`), owner.post(`${ADMIN}/${e.id}/cancel`)]);
    expect(both.map(r => [r.status, (r.json.event as Json).status])).toEqual([[200, 'CANCELLED'], [200, 'CANCELLED']]);
    await wakeCampaigns(db);
    // Who got their money back had no ticket any more.
    expect(about('Cancelled: ')).toEqual(['ben@example.test', 'maria@example.test']);
    expect(await one(e)).toMatchObject({refunds: 1, confirmed: 0, held: 0, canEdit: false, notice: {kind: 'cancelled', status: 'sent', sent: 2}});
    await payPlatform(late);
    expect((await guest().get(slow.api)).json).toMatchObject({status: 'CANCELLED', reason: 'event', refund: 'owed', event: {cancelled: true}});
    expect(await one(e)).toMatchObject({refunds: 2});
    expect((await guest().get('/site-api/events')).json.events).toEqual([]);
    expect((await guest().get(`/site-api/events/by-slug/${e.slug}`)).json.event).toMatchObject({state: 'cancelled'});
    expect((await save(e, {title: 'Again'})).status).toBe(409);
  });

  it('an email to everybody that stopped goes on for who didn’t get it', async () => {
    const e = await make();
    await signUp(e, 'Maria');
    appEmailMode.current = 'E_EMAIL_PAUSED';
    await owner.post(`${ADMIN}/${e.id}/cancel`);
    expect(await one(e)).toMatchObject({notice: {status: 'stopped', sent: 0, problem: expect.any(String)}});
    appEmailMode.current = 'ok';
    const again = await Promise.all([owner.post(`${ADMIN}/${e.id}/notice/again`), owner.post(`${ADMIN}/${e.id}/notice/again`)]);
    expect(again.some(r => r.status === 200)).toBe(true);
    expect(about('Cancelled: ')).toEqual(['maria@example.test']);
    expect((await owner.post(`${ADMIN}/${e.id}/notice/again`)).status).toBe(409);
  });

  it('the list as a file: whole addresses only for who may see them, and only one’s own events', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20', perPerson: 2})]});
    await buy(e, 'Maria', {quantity: 2, name: '=Maria'});
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own', 'site:booking:export_own'];
    const host = await role('host@example.test', own, '203.0.113.4');
    const file = async (by: Browser, id: number) => {
      const r = await by.post('/site-api/exports', {kind: 'event', filter: {eventId: id}});
      expect(r.status, JSON.stringify(r.json)).toBe(202);
      const row = await db.bookingExport.findUniqueOrThrow({where: {id: (r.json.export as Json).id}});
      expect(row.fileName).toMatch(/^event [a-z0-9-]+ \d{4}-\d\d-\d\d\.csv$/);
      return new TextDecoder().decode(storedFiles.get(row.fileId!)!.bytes as Uint8Array);
    };
    const all = await file(owner, e.id);
    expect(all).toContain('maria@example.test');
    expect(all).toContain("'=Maria");
    expect(all).toContain('40.00,GBP');
    expect((await host.post('/site-api/exports', {kind: 'event', filter: {eventId: e.id}})).status).toBe(404);
    expect((await owner.post('/site-api/exports', {kind: 'event', filter: {}})).status).toBe(404);
    const mine = await make({title: 'Mine'}, host);
    await signUp(mine, 'Ben');
    const masked = await file(host, mine.id);
    expect(masked).toContain('b•••@example.test');
    expect(masked).not.toContain('ben@example.test');
  });

  it('somebody who asks to be forgotten leaves the list, once their event is over', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20'})]});
    const t = await buy(e, 'Maria');
    const saved = await owner.post('/site-api/contacts', {firstName: 'Maria', email: 'maria@example.test'});
    expect(saved.status, JSON.stringify(saved.json)).toBe(201);
    const contact = (await db.contact.findFirstOrThrow({where: {email: 'maria@example.test'}})).id;
    const erase = () => owner.post(`/site-api/contacts/c${contact}/erase`, {});
    expect((await erase()).json.error).toBe('has_upcoming');
    await db.event.update({where: {id: e.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect((await erase()).status).toBe(200);
    expect(await people(e)).toEqual([expect.objectContaining({name: 'Erased client', email: null, paid: {amountMinor: 2000, currency: 'GBP'}})]);
    expect(JSON.stringify([await db.eventSignup.findMany(), await db.sale.findMany(), await db.campaignRecipient.findMany()])).not.toMatch(/maria/i);
    expect((await guest().get(t.api)).json.name).toBe('Erased client');
  });

  it('somebody known only from a ticket is erased from their row, and a deleted account leaves its tickets', async () => {
    const e = await make({kinds: [seat({priceKey: 'short-20'}), seat({name: 'Free'})]});
    await buy(e, 'Maria');
    const [maria] = await people(e);
    const erase = (by = owner, id = maria!.id as number) => by.post(`/site-api/contacts/t${id}/erase`, {});
    const own = await role('own@example.test', ['site:booking:read_own', 'site:booking:manage_own'], '203.0.113.4');
    expect([(await guest().post(`/site-api/contacts/t${maria!.id}/erase`, {})).status, (await erase(own)).status, (await erase(owner, 9999)).status]).toEqual([401, 403, 404]);
    expect((await erase()).json.error).toBe('has_upcoming');

    // An account with a free ticket, a paid one, and one it got before signing in; and somebody else's.
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.6');
    const id = await userId('client@example.test');
    const mine = async (kind: number) => {
      const r = await client.request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[kind].id, quantity: 1, name: 'Carl Client'}, key());
      expect(r.status, JSON.stringify(r.json)).toBe(201);
      return `/site-api/events/by-link/${String(r.json.path).split('/')[2]}`;
    };
    const paid = await mine(0);
    await payPlatform(((await guest().request('POST', `${paid}/checkout`, {}, key())).json.checkout as {id: string}).id);
    await mine(1);
    await signUp(e, 'Ben', {kindId: e.kinds[1].id});
    const gone = await client.post('/site-api/auth/delete-account', {password: 'a long test passphrase', confirm: 'DELETE'});
    expect(gone.status, JSON.stringify(gone.json)).toBe(200);
    expect(JSON.stringify([await db.eventSignup.findMany(), await db.sale.findMany(), await db.campaignRecipient.findMany()])).not.toMatch(/client@|Carl/);
    expect(await db.eventSignup.count({where: {userId: id}})).toBe(0);
    // Seats and money stay as they were.
    expect(await one(e)).toMatchObject({confirmed: 4, people: 4});
    expect((await people(e)).filter(p => p.erased).map(p => [p.name, p.paid?.amountMinor ?? null])).toEqual([['Erased client', null], ['Erased client', 2000]]);
    expect((await people(e)).filter(p => !p.erased).map(p => p.name).sort()).toEqual(['Ben', 'Maria']);

    await db.event.update({where: {id: e.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect((await erase()).status).toBe(200);
    expect(JSON.stringify([await db.eventSignup.findMany(), await db.sale.findMany()])).not.toMatch(/maria/i);
    expect((await erase()).status).toBe(404);
  });

  // Payment links are gone; a site that took money with them kept the table (migration remove_payment_links).
  it('an erased address leaves the old payment links of a site that kept them', async () => {
    const e = await make({kinds: [seat({name: 'Free'})]});
    await signUp(e, 'Maria');
    const [maria] = await people(e);
    const email = (await db.eventSignup.findFirstOrThrow({select: {email: true}})).email;
    await db.event.update({where: {id: e.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    await db.$executeRaw`CREATE TABLE "pay_links" ("email" VARCHAR(254), "updated_at" TIMESTAMPTZ(3))`;
    try {
      await db.$executeRaw`INSERT INTO "pay_links" ("email") VALUES (${email}), ('other@example.test')`;
      expect((await owner.post(`/site-api/contacts/t${maria!.id}/erase`, {})).status).toBe(200);
      expect(await db.$queryRaw`SELECT "email" FROM "pay_links" ORDER BY "email"`).toEqual([{email: 'other@example.test'}, {email: null}]);
    } finally {
      await db.$executeRaw`DROP TABLE "pay_links"`;
    }
  });
});
