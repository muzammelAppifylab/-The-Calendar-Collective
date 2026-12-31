import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** What hosts can do beside the everyday (docs/API.md › More booking tools), against a real Postgres. */

const today = () => new Date().toISOString().slice(0, 10);
const day = (days = 2) => addDays(today(), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '09:00', end: '17:00'}));
const OWN = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
const HOUR = 3_600_000;

let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const key = () => ({'idempotency-key': `host-tools-${crypto.randomUUID()}`});
const mailTo = (to: string, subject: string) => emails.filter(e => e.to === to && e.subject?.startsWith(subject));
const manageToken = (to: string) => mailTo(to, 'Confirmed').at(-1)!.path!.split('/')[3]!;

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('host tools (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let sara: Browser;
  let bob: Browser;
  let member: Browser;
  let saraId: number;
  let bobId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    [admin, sara, bob, member] = [
      await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'),
      await signedIn(app, 'sara@example.test', undefined, '203.0.113.3'),
      await signedIn(app, 'bob@example.test', undefined, '203.0.113.4'),
      await signedIn(app, 'member@example.test', undefined, '203.0.113.5'),
    ];
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('sara@example.test', 'host', OWN);
    await giveRole('bob@example.test', 'host', OWN);
    [saraId, bobId] = [await userId('sara@example.test'), await userId('bob@example.test')];
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Haircut', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, hostId: saraId, ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; slug: string};
  };
  const patch = async (id: number, body: Record<string, unknown>) => {
    const res = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, body);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  };
  const book = (over: Record<string, unknown> = {}, who = visitor()) =>
    who.post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});
  const booked = async (over: Record<string, unknown> = {}, who = visitor()) => {
    const res = await book(over, who);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const row = (id: number) => db.booking.findUniqueOrThrow({where: {id}, include: {guests: {orderBy: {position: 'asc'}}, hosts: true}});
  /** As if booked for `hours` from now (negative: it has been). */
  const shift = async (id: number, hours: number) => {
    const start = new Date(Date.now() + hours * HOUR);
    const end = new Date(start.getTime() + HOUR);
    await db.booking.update({where: {id}, data: {startsAt: start, endsAt: end}});
    await db.bookingHost.updateMany({where: {bookingId: id}, data: {blockedFrom: start, blockedTo: end}});
  };
  const staffBook = (who: Browser, over: Record<string, unknown>) =>
    who.request('POST', '/site-api/bookings/admin', {start: slot(), timezone: 'UTC', firstName: 'Ann', lastName: 'Lee', email: 'ann@example.test', ...over}, key());

  /* ------------------------------ C7 ------------------------------ */
  describe('one-off meeting', () => {
    const wanted = (over: Record<string, unknown> = {}) => ({title: 'Talk with Ann', durationMin: 30, location: {kind: 'PHONE_HOST', value: '+442079460000'}, timezone: 'UTC', lastDay: day(9), ...over});
    const token = (path: string) => path.split('#')[1]!;

    it('makes the service and its link at once, the same ones when sent twice, and lists it only when asked', async () => {
      const headers = key();
      const made = await sara.request('POST', '/site-api/one-off-meetings', wanted(), headers);
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      const again = await sara.request('POST', '/site-api/one-off-meetings', wanted(), headers);
      expect(again.json).toEqual(made.json);
      expect(await db.appointment.count()).toBe(1);
      expect(await db.oneOffLink.count()).toBe(1);
      expect(await db.appointment.findFirstOrThrow()).toMatchObject({oneOff: true, visibility: 'UNLISTED', status: 'LIVE', hostId: saraId});
      expect((await sara.request('POST', '/site-api/one-off-meetings', wanted({title: 'Other'}), headers)).status).toBe(409);
      const items = async (query: string) => ((await sara.get(`/site-api/appointments/manage?${query}`)).json.items as unknown[]).length;
      expect([await items(''), await items('type=ONE_OFF')]).toEqual([0, 1]);
      expect(JSON.stringify((await visitor().get('/site-api/appointments')).json)).not.toContain('Talk with Ann');
    });

    it('opens and books only with its link; the link works once', async () => {
      const made = (await sara.request('POST', '/site-api/one-off-meetings', wanted(), key())).json as {slug: string; path: string; id: number};
      // Each try from its own address: one address may only try so often.
      const as = (n: number) => ({email: `try${n}@example.test`});
      const link = token(made.path);
      const page = `/site-api/appointments/${made.slug}`;
      const days = `${page}/slots?from=${day()}&to=${day(8)}&tz=UTC`;
      expect((await visitor().get(page)).status).toBe(404);
      expect((await visitor().get(days)).status).toBe(404);
      expect((await visitor().request('GET', page, undefined, {'x-booking-link': 'A'.repeat(43)})).status).toBe(404);
      expect((await visitor().request('GET', page, undefined, {'x-booking-link': link})).status).toBe(200);
      const free = (await visitor().request('GET', days, undefined, {'x-booking-link': link})).json.days as {slots: {start: string}[]}[];
      const start = free.flatMap(d => d.slots)[0]!.start;
      expect((await visitor().post('/site-api/bookings/hold', {appointment: made.slug, start})).status).toBe(404);
      const without = await book({appointment: made.slug, start, ...as(1)});
      const unknown = await book({appointment: 'nothing-here', start, ...as(2)});
      expect([without.status, without.json]).toEqual([404, unknown.json]);
      expect((await book({appointment: made.slug, start, link: 'A'.repeat(43), ...as(3)})).status).toBe(404);
      const ok = await book({appointment: made.slug, start, link});
      expect(ok.status, JSON.stringify(ok.json)).toBe(201);
      expect(ok.json.booking).toMatchObject({appointment: {bookAgain: false}});
      expect((await book({appointment: made.slug, start, link, email: 'second@example.test'})).json.error).toBe('link_used');
      // Its own client can still move it, without the link.
      const mine = manageToken('maria@example.test');
      const times = (await visitor().get(`/site-api/bookings/by-token/${mine}/slots?from=${day()}&to=${day(8)}&tz=UTC`)).json.days as {slots: {start: string}[]}[];
      // The time it has now isn't a new one.
      expect(times.flatMap(d => d.slots).map(slot => slot.start)).not.toContain(start);
      expect((await visitor().post(`/site-api/bookings/by-token/${mine}/reschedule`, {start: times.flatMap(d => d.slots)[3]!.start, timezone: 'UTC'})).status).toBe(200);
      // Never made public.
      expect((await sara.request('PATCH', `/site-api/appointments/manage/${made.id}`, {visibility: 'PUBLIC'})).status).toBe(422);
    });

    it('only for who may make a service; for somebody else only with the full permission; checked', async () => {
      const make = (who: Browser, body: Record<string, unknown>) => who.request('POST', '/site-api/one-off-meetings', body, key());
      expect((await make(visitor(), wanted())).status).toBe(401);
      expect((await make(member, wanted())).status).toBe(403);
      expect((await make(sara, wanted({hostId: bobId}))).status).toBe(403);
      expect((await make(admin, wanted({hostId: bobId}))).status).toBe(201);
      expect((await make(sara, wanted({lastDay: day(-1)}))).json.fields).toHaveProperty('lastDay');
      expect((await make(sara, wanted({lastDay: day(200)}))).json.fields).toHaveProperty('lastDay');
      expect((await make(sara, wanted({title: ''}))).status).toBe(422);
      expect((await sara.post('/site-api/one-off-meetings', wanted())).status).toBe(400);
    });
  });

  /* ------------------------------ C11 ------------------------------ */
  it('staff book and move outside the hours when they say so; a clash and the past still count', async () => {
    const a = await make();
    const night = slot(22);
    expect((await staffBook(sara, {appointmentId: a.id, start: night})).status).toBe(409);
    const made = await staffBook(sara, {appointmentId: a.id, start: night, outside: true});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect((await staffBook(sara, {appointmentId: a.id, start: slot(22).replace(':00:00', ':30:00'), outside: true, email: 'two@example.test'})).status).toBe(409);
    expect((await staffBook(sara, {appointmentId: a.id, start: slot(10, -1), outside: true, email: 'two@example.test'})).status).toBe(409);
    expect((await staffBook(bob, {appointmentId: a.id, start: slot(21), outside: true})).status).toBe(404);
    const id = made.json.id as number;
    // Over midnight, and off the usual quarter hours.
    const late = `${day(3)}T23:35:00.000Z`;
    expect((await sara.post(`/site-api/bookings/admin/${id}/move`, {start: late})).status).toBe(409);
    expect((await sara.post(`/site-api/bookings/admin/${id}/move`, {start: late, outside: true})).status).toBe(200);
    expect((await row(id)).startsAt.toISOString()).toBe(late);
    // A client can't ask for it.
    expect((await book({start: night, outside: true})).status).toBe(409);
    // Start times that fit around other meetings are for clients: the chosen time is the staff's own.
    expect((await sara.request('PATCH', `/site-api/appointments/manage/${a.id}`, {startTimes: 'FIT'})).status).toBe(200);
    expect((await staffBook(sara, {appointmentId: a.id, start: `${day(4)}T21:10:00.000Z`, outside: true, email: 'three@example.test'})).status).toBe(201);
    expect((await staffBook(sara, {appointmentId: a.id, start: `${day(4)}T18:25:00.000Z`, outside: true, email: 'four@example.test'})).status).toBe(201);
  });

  /* ------------------------------ K10 ------------------------------ */
  describe('at most so many upcoming bookings', () => {
    it('counts the account and the address, staff included, and the ones that are over do not count', async () => {
      const a = await make({maxUpcoming: 2});
      expect(await db.appointment.findFirstOrThrow()).toMatchObject({allowRepeat: true, maxUpcoming: 2});
      const first = await booked({email: 'member@example.test', start: slot(9)});
      await booked({start: slot(10)}, member);
      const third = await book({start: slot(11)}, member);
      expect([third.status, third.json.error]).toEqual([409, 'too_many_bookings']);
      // A visitor typing that address isn't told, and books nothing.
      expect((await book({start: slot(11), email: 'member@example.test'})).json.check).toBe('many');
      expect(await db.booking.count()).toBe(2);
      await db.slotHold.deleteMany();
      const byStaff = await staffBook(sara, {appointmentId: a.id, start: slot(11), email: 'member@example.test'});
      expect([byStaff.status, byStaff.json.error]).toEqual([409, 'too_many_bookings']);
      expect(byStaff.json.message).toContain('This client already has 2');
      await booked({start: slot(11)});
      await shift(first, -5);
      await booked({start: slot(12)}, member);
    });

    it('eight at once, with two hosts to take them: never more than allowed', async () => {
      await make({maxUpcoming: 2, assignment: 'ROUND_ROBIN', hosts: [{userId: saraId}, {userId: bobId}]});
      const answers = await Promise.all(Array.from({length: 8}, (_, i) => book({start: slot(9 + (i % 4), 2 + Math.floor(i / 4))})));
      // The page tells none of them which were booked.
      expect(answers.filter(r => r.status === 201 && r.json.check !== 'many').map(r => r.json)).toEqual([]);
      expect(await db.booking.count({where: {status: 'CONFIRMED'}})).toBe(2);
    });

    it('the setting: 2 to 50, and off again', async () => {
      const a = await make();
      const set = (maxUpcoming: unknown) => admin.request('PATCH', `/site-api/appointments/manage/${a.id}`, {maxUpcoming, allowRepeat: true});
      for (const bad of [1, 51, 2.5, '3']) expect((await set(bad)).status, String(bad)).toBe(422);
      expect((await set(50)).status).toBe(200);
      await patch(a.id, {allowRepeat: false});
      expect(await db.appointment.findFirstOrThrow()).toMatchObject({allowRepeat: false, maxUpcoming: null});
    });
  });

  /* ------------------------------ K24 ------------------------------ */
  it('visitors who found nothing: counted when switched on, emailed once a week, forgotten after 30 days', async () => {
    const a = await make({bookingFrom: day(20), bookingUntil: day(25)});
    const look = (query = '&first=1', from = day(1), to = day(5)) => visitor().get(`/site-api/appointments/haircut/slots?from=${from}&to=${to}&tz=UTC${query}`);
    const hits = async () => (await db.emptySearch.findMany()).reduce((n, r) => n + r.hits, 0);
    await look();
    expect(await hits()).toBe(0);
    expect((await admin.request('PUT', '/site-api/booking-settings', {tellNoTimes: 'yes'})).status).toBe(422);
    expect((await owner.request('PUT', '/site-api/booking-settings', {tellNoTimes: true, contactEmail: 'office@example.test'})).status).toBe(200);
    expect(JSON.stringify((await visitor().get('/site-api/booking-settings')).json)).not.toContain('tellNoTimes');
    await Promise.all([look(), look(), look()]);
    await look('');
    await look('&first=1', day(20), day(22));
    await look('&first=1', day(-6), day(-3));
    expect(await hits()).toBe(3);
    const told = () => emails.filter(e => e.to === 'office@example.test');
    await runBookingCleanup(db);
    await runBookingCleanup(db);
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatchObject({subject: 'No free times for Haircut', text: expect.stringContaining('3 times today and found none')});
    expect(told()[0]!.path).toBe('/dashboard/availability');
    await Promise.all([look(), look(), look()]);
    await runBookingCleanup(db);
    expect(told()).toHaveLength(1);
    await db.emptySearch.create({data: {appointmentId: a.id, day: new Date(`${day(-31)}T00:00:00Z`), hits: 1}});
    await runBookingCleanup(db);
    expect(await db.emptySearch.count({where: {day: {lt: new Date(`${day(-30)}T00:00:00Z`)}}})).toBe(0);
  });

  /* ------------------------------ K31, K32 ------------------------------ */
  describe('changes by the client', () => {
    it('cancelling or moving switched off: refused, no button, no promise in the email; a request can be taken back', async () => {
      const a = await make({allowCancel: false});
      const id = await booked({}, member);
      const token = manageToken('member@example.test');
      expect(mailTo('member@example.test', 'Confirmed')[0]!.text).toContain('Need to reschedule?');
      const shown = await visitor().get(`/site-api/bookings/by-token/${token}`);
      expect(shown.json.booking).toMatchObject({canChange: true, canCancel: false, canMove: true});
      expect(shown.json.service).toMatchObject({slug: 'haircut', allowCancel: false});
      for (const res of [await visitor().post(`/site-api/bookings/by-token/${token}/cancel`, {}), await member.post(`/site-api/bookings/mine/${id}/cancel`, {})]) {
        expect([res.status, res.json.message]).toEqual([409, 'This booking can’t be cancelled online. Contact the host.']);
      }
      await patch(a.id, {allowCancel: true, allowMove: false});
      const moved = await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(12), timezone: 'UTC'});
      expect([moved.status, moved.json.message]).toEqual([409, 'This booking can’t be moved online. Contact the host.']);
      expect((await member.get(`/site-api/bookings/mine/${id}/slots?from=${day()}&to=${day()}&tz=UTC`)).status).toBe(409);
      expect((await member.get('/site-api/bookings/mine')).json.items).toMatchObject([{canCancel: true, canMove: false}]);
      expect((await member.post(`/site-api/bookings/mine/${id}/cancel`, {})).status).toBe(200);
      await patch(a.id, {allowCancel: false, approval: 'ALWAYS'});
      const request = await booked({}, member);
      expect((await member.post(`/site-api/bookings/mine/${request}/cancel`, {})).status).toBe(200);
      expect((await row(request)).cancelReason).toBe('withdrawn');
    });

    it('asked to choose a new time: past the cutoff and with moving off, until they choose', async () => {
      const a = await make({allowMove: false, cancelCutoffMin: 2880 * 2});
      const id = await booked();
      const token = manageToken('maria@example.test');
      const ask = (who: Browser, body: Record<string, unknown> = {}) => who.post(`/site-api/bookings/admin/${id}/ask-move`, body);
      expect((await ask(visitor())).status).toBe(401);
      expect((await ask(member)).status).toBe(403);
      expect((await ask(bob)).status).toBe(404);
      expect((await ask(sara, {message: 'x'.repeat(2001)})).status).toBe(422);
      expect((await ask(sara, {message: 'I am {{away}} <b>that</b> day'})).status).toBe(200);
      const mail = mailTo('maria@example.test', 'Please choose')[0]!;
      expect(mail.path).toBe(`/book/manage/${token}/`);
      // What was typed is a value, never part of the text that is filled in.
      expect(mail.sent!.text).not.toContain('<b>');
      expect(mail.sent!.variables!.message).toBe('I am {{away}} <b>that</b> day');
      const shown = await visitor().get(`/site-api/bookings/by-token/${token}`);
      expect(shown.json.booking).toMatchObject({moveAsked: true, canMove: true, canCancel: false});
      expect(((await sara.get('/site-api/bookings/admin')).json.items as {moveAsked: boolean}[])[0]!.moveAsked).toBe(true);
      expect((await visitor().get(`/site-api/bookings/by-token/${token}/slots?from=${day()}&to=${day()}&tz=UTC`)).json.days).toHaveLength(1);
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(12), timezone: 'UTC'})).status).toBe(200);
      expect(await row(id)).toMatchObject({moveAskedAt: null, startsAt: new Date(slot(12))});
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(13), timezone: 'UTC'})).status).toBe(409);
      // Staff move it themselves, or cancel: nothing is asked any more.
      expect((await ask(sara)).status).toBe(200);
      expect((await sara.post(`/site-api/bookings/admin/${id}/move`, {start: slot(15)})).status).toBe(200);
      expect((await row(id)).moveAskedAt).toBeNull();
      expect((await ask(sara)).status).toBe(200);
      expect((await sara.post(`/site-api/bookings/admin/${id}/cancel`, {})).status).toBe(200);
      expect((await row(id)).moveAskedAt).toBeNull();
      expect((await ask(sara)).status).toBe(409);
      // Nobody to write to.
      const silent = await staffBook(sara, {appointmentId: a.id, email: undefined, start: slot(9)});
      expect(silent.status, JSON.stringify(silent.json)).toBe(201);
      const res = await sara.post(`/site-api/bookings/admin/${silent.json.id}/ask-move`, {});
      expect([res.status, res.json.error]).toEqual([409, 'no_email']);
      expect((await row(silent.json.id as number)).moveAskedAt).toBeNull();
    });
  });

  /* ------------------------------ K33 ------------------------------ */
  it('a visit that has passed: moved for as long as allowed, not a no-show, a paid one, or one replaced since', async () => {
    const a = await make();
    const id = await booked();
    const token = manageToken('maria@example.test');
    const move = (hour: number) => visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(hour), timezone: 'UTC'});
    await shift(id, -30);
    expect((await move(12)).status).toBe(409);
    await patch(a.id, {movePastDays: 1});
    expect((await move(12)).status).toBe(409);
    await patch(a.id, {movePastDays: 3});
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${a.id}`, {movePastDays: 2})).status).toBe(422);
    await db.booking.update({where: {id}, data: {checkoutId: 'c_1'}});
    expect((await move(12)).status).toBe(409);
    await db.booking.update({where: {id}, data: {checkoutId: null, status: 'NO_SHOW', noShowAt: new Date()}});
    expect((await move(12)).status).toBe(409);
    await db.booking.update({where: {id}, data: {status: 'CONFIRMED', noShowAt: null}});
    expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({canMove: true, canCancel: false});
    emails.length = 0;
    expect((await move(12)).status).toBe(200);
    expect(await row(id)).toMatchObject({startsAt: new Date(slot(12)), status: 'CONFIRMED', releasedAt: null});
    expect(mailTo('maria@example.test', 'Rescheduled')).toHaveLength(1);
    // Over again, and they booked another one meanwhile.
    await shift(id, -5);
    await booked({start: slot(14)});
    expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({canMove: false});
    expect((await move(15)).status).toBe(409);
  });

  /* ------------------------------ K34 ------------------------------ */
  describe('guests after booking', () => {
    it('the client adds and removes; who stays keeps their link; nobody is emailed', async () => {
      await make();
      const id = await booked({guests: ['ann@example.test', 'ben@example.test']}, member);
      const token = manageToken('member@example.test');
      const before = await row(id);
      const linkOf = (email: string) => new RegExp(`${email}: calendar file \\S*/by-token/([\\w-]{43})/`).exec(mailTo('member@example.test', 'Confirmed')[0]!.text!)![1]!;
      const [ann, ben] = [linkOf('ann@example.test'), linkOf('ben@example.test')];
      emails.length = 0;
      const put = (guests: unknown, who = visitor()) => who.request('PUT', `/site-api/bookings/by-token/${token}/guests`, {guests});
      const saved = await put(['Ben@example.test', 'cy@example.test']);
      expect(saved.status, JSON.stringify(saved.json)).toBe(200);
      const links = saved.json.guests as {email: string; calendarUrl: string}[];
      expect(links.map(l => l.email).sort()).toEqual(['ben@example.test', 'cy@example.test']);
      expect(links.find(l => l.email === 'ben@example.test')!.calendarUrl).toContain(ben);
      const path = new URL(links.find(l => l.email === 'cy@example.test')!.calendarUrl).pathname;
      expect((await visitor().get(path)).status).toBe(200);
      expect((await visitor().get(`/site-api/bookings/by-token/${ann}/invite.ics`)).status).toBe(404);
      expect((await row(id)).version).toBe(before.version + 1);
      expect(emails).toHaveLength(0);
      // Nothing changed: the same links, no new version.
      expect((await put(['ben@example.test', 'cy@example.test'])).json).toEqual(saved.json);
      expect((await row(id)).version).toBe(before.version + 1);
      expect((await put(['member@example.test'])).status).toBe(422);
      expect((await put(['nope'])).status).toBe(422);
      expect((await put(Array.from({length: 11}, (_, i) => `g${i}@example.test`))).status).toBe(422);
      const mine = await member.request('PUT', `/site-api/bookings/mine/${id}/guests`, {guests: []});
      expect([mine.status, mine.json.guests]).toEqual([200, []]);
      expect((await sara.request('PUT', `/site-api/bookings/mine/${id}/guests`, {guests: []})).status).toBe(404);
      // A guest's own link manages nothing.
      expect((await visitor().request('PUT', `/site-api/bookings/by-token/${ben}/guests`, {guests: []})).status).toBe(404);
      await shift(id, 1);
      expect((await put(['late@example.test'])).status).toBe(409);
    });

    it('staff find each guest’s links again later, the same ones; nobody else does', async () => {
      await make();
      const id = await booked({guests: ['ann@example.test']});
      const added = await owner.post(`/site-api/bookings/admin/${id}/guests`, {add: ['new@example.test'], remove: []});
      const later = await owner.get(`/site-api/bookings/admin/${id}/guests/links`);
      expect(later.json.guests).toEqual(added.json.guests);
      expect((later.json.guests as {calendarUrl: string}[]).every(g => g.calendarUrl)).toBe(true);
      expect((await member.get(`/site-api/bookings/admin/${id}/guests/links`)).status).toBe(403);
      expect((await visitor().get(`/site-api/bookings/admin/${id}/guests/links`)).status).toBe(401);
    });

    it('the client finds each guest’s links again later, the same ones; only their own booking’s', async () => {
      await make();
      const id = await booked({guests: ['ann@example.test']}, member);
      const path = `/site-api/bookings/mine/${id}/guests/links`;
      const saved = await member.request('PUT', `/site-api/bookings/mine/${id}/guests`, {guests: ['ann@example.test', 'cy@example.test']});
      const later = await member.get(path);
      expect(later.json.guests).toEqual(saved.json.guests);
      expect((later.json.guests as {calendarUrl: string}[]).map(g => Boolean(g.calendarUrl))).toEqual([true, true]);
      expect((await sara.get(path)).status).toBe(404);
      expect((await visitor().get(path)).status).toBe(401);
      expect((await member.request('POST', `/site-api/bookings/mine/${id}/cancel`, {})).status).toBe(200);
      expect((await member.get(path)).json.guests).toEqual([]);
    });

    it('two changes at once: one is refused, never a mix; none where the service takes no guests', async () => {
      const a = await make();
      const id = await booked({guests: ['ann@example.test']});
      const token = manageToken('maria@example.test');
      const all = await Promise.all(['x', 'y', 'z'].map(n => visitor().request('PUT', `/site-api/bookings/by-token/${token}/guests`, {guests: [`${n}@example.test`]})));
      expect(all.every(r => [200, 409].includes(r.status))).toBe(true);
      expect(all.some(r => r.status === 200)).toBe(true);
      expect((await row(id)).guests).toHaveLength(1);
      await patch(a.id, {allowGuests: false});
      expect((await visitor().request('PUT', `/site-api/bookings/by-token/${token}/guests`, {guests: []})).status).toBe(409);
    });

    it('staff change them by their place, never seeing an address they may not', async () => {
      await make();
      const id = await booked({guests: ['ann@example.test', 'ben@example.test']});
      const edit = (who: Browser, body: Record<string, unknown>) => who.post(`/site-api/bookings/admin/${id}/guests`, body);
      const detail = (await sara.get(`/site-api/bookings/admin/${id}`)).json.booking as {guestList: {position: number; email: string}[]; canEditGuests: boolean};
      expect(detail.canEditGuests).toBe(true);
      expect(JSON.stringify(detail)).not.toContain('ann@example.test');
      expect((await edit(bob, {remove: [0]})).status).toBe(404);
      expect((await edit(member, {remove: [0]})).status).toBe(403);
      const done = await edit(sara, {remove: [0], add: ['cy@example.test']});
      expect(done.status, JSON.stringify(done.json)).toBe(200);
      expect(JSON.stringify(done.json)).not.toContain('ben@example.test');
      expect((await row(id)).guests.map(g => [g.position, g.email])).toEqual([[1, 'ben@example.test'], [2, 'cy@example.test']]);
      expect((await edit(sara, {remove: [0]})).status).toBe(409);
      expect((await edit(sara, {add: ['maria@example.test']})).status).toBe(422);
      expect((await edit(sara, {remove: [12]})).status).toBe(422);
      expect(await db.auditEvent.count({where: {action: 'booking_guests_changed', targetId: String(id)}})).toBe(1);
    });
  });

  /* ------------------------------ K35 ------------------------------ */
  it('many at once: each by its own rule, others’ bookings never touched', async () => {
    await make();
    const bobs = await make({title: 'Shave', hostId: bobId});
    const [one, two] = [await booked({email: 'a@example.test', start: slot(9)}), await booked({email: 'b@example.test', start: slot(10)})];
    const his = await booked({email: 'c@example.test', appointment: bobs.slug});
    const bulk = (who: Browser, body: Record<string, unknown>) => who.post('/site-api/bookings/admin/bulk', body);
    expect((await bulk(visitor(), {ids: [one], action: 'cancel'})).status).toBe(401);
    expect((await bulk(member, {ids: [one], action: 'cancel'})).status).toBe(403);
    for (const bad of [{ids: [], action: 'cancel'}, {ids: Array.from({length: 51}, (_, i) => i + 1), action: 'cancel'}, {ids: [one], action: 'delete'}, {ids: ['1'], action: 'cancel'}, {ids: [one], action: 'cancel', reason: 'x'.repeat(501)}]) {
      expect((await bulk(sara, bad)).status).toBe(422);
    }
    expect((await bulk(sara, {ids: [one], action: 'no_show'})).json).toMatchObject({done: 0, skipped: [{id: one}]});
    await db.booking.update({where: {id: two}, data: {checkoutId: 'c_2'}});
    emails.length = 0;
    const done = await bulk(sara, {ids: [two, one, his], action: 'cancel', reason: 'I am ill'});
    expect(done.json).toEqual({done: 2, skipped: [{id: his, reason: 'No such booking.'}]});
    expect(await row(one)).toMatchObject({status: 'CANCELLED', cancelReason: 'host', cancelNote: 'I am ill', needsRefund: false, hosts: [{active: false}]});
    expect((await row(two)).needsRefund).toBe(true);
    expect((await row(his)).status).toBe('CONFIRMED');
    expect([mailTo('a@example.test', 'Cancelled').length, mailTo('b@example.test', 'Cancelled').length]).toEqual([1, 1]);
    expect((await bulk(sara, {ids: [one], action: 'cancel'})).json).toMatchObject({done: 0, skipped: [{reason: 'It is cancelled already.'}]});
    expect(await db.auditEvent.count({where: {action: 'bookings_cancel'}})).toBe(1);
  });

  it('many requests at once: approved or declined, and one for a time just taken is left', async () => {
    await make({approval: 'ALWAYS', capacity: 1});
    const ids = [await booked({email: 'a@example.test', start: slot(9)}), await booked({email: 'b@example.test', start: slot(11)}), await booked({email: 'c@example.test', start: slot(13)})];
    const bulk = (body: Record<string, unknown>) => sara.post('/site-api/bookings/admin/bulk', body);
    expect((await bulk({ids: [ids[0], ids[1]], action: 'approve'})).json).toEqual({done: 2, skipped: []});
    expect((await bulk({ids, action: 'decline'})).json).toMatchObject({done: 1, skipped: [{id: ids[0]}, {id: ids[1]}]});
    expect((await db.booking.findMany({orderBy: {id: 'asc'}, select: {status: true}})).map(b => b.status)).toEqual(['CONFIRMED', 'CONFIRMED', 'CANCELLED']);
  });

  /* ------------------------------ K37 ------------------------------ */
  it('a guest or the host who didn’t come: once it has started, taken back, and in the file', async () => {
    await make();
    const id = await booked({guests: ['ann@example.test']});
    const guest = (who: Browser, missed: unknown, position = 0) => who.post(`/site-api/bookings/admin/${id}/guests/${position}/no-show`, {missed});
    const host = (who: Browser, missed: boolean) => who.post(`/site-api/bookings/admin/${id}/host-no-show`, {missed});
    expect((await guest(sara, true)).status).toBe(409);
    expect((await host(admin, true)).status).toBe(409);
    await shift(id, -0.5);
    emails.length = 0;
    expect((await guest(bob, true)).status).toBe(404);
    expect((await guest(sara, true, 4)).status).toBe(404);
    expect((await guest(sara, 'yes')).status).toBe(422);
    expect((await guest(sara, true)).status).toBe(200);
    expect((await host(sara, true)).status).toBe(403);
    expect((await host(admin, true)).status).toBe(200);
    expect((await sara.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({guestList: [{position: 0, noShow: true}], hostNoShowAt: expect.any(String), canMarkHost: false});
    expect(emails).toHaveLength(0);
    // Staff move it on (it isn't over yet): nobody has missed the new time.
    expect((await sara.post(`/site-api/bookings/admin/${id}/move`, {start: slot(15)})).status).toBe(200);
    expect(await row(id)).toMatchObject({hostNoShowAt: null, guests: [{noShowAt: null}]});
    await shift(id, -3);
    expect((await guest(sara, true)).status).toBe(200);
    expect((await guest(sara, false)).status).toBe(200);
    expect((await row(id)).guests[0]!.noShowAt).toBeNull();
  });
});
