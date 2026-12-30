import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {Checkout} from '../../src/platform/payments';
import {app} from '../../src/server/app';
import {confirmPaidBooking} from '../../src/server/payments-hooks';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The booking platform against a real Postgres: who may manage appointments and see bookings
 * (permissions AND object level), the public booking flow, the manage link, and the payment hook.
 */

const today = () => new Date().toISOString().slice(0, 10);
/** 10:00 UTC two days from now: past the default notice, inside the window. */
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  meetingUrl: 'https://meet.example.test/room',
  weeklyHours: allWeek,
  questions: [{label: 'Topic', kind: 'text', required: true}],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'Europe/London',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});

/** The manage token in the last confirmation email to `to`. */
function manageToken(to: string): string {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  const token = mail?.path?.split('/')[3];
  if (!token) throw new Error(`no confirmation email to ${to}`);
  return token;
}

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('bookings (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let member: Browser;
  let host: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    // The first signed-in request syncs the catalogue (and grants `admin` its defaults).
    await owner.get('/site-api/me');
    const made = await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']});
    expect(made.status).toBe(200);
    await giveRole('host@example.test', 'host', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']);
  });

  it('appointment admin routes: signed out 401, member 403, admin 201', async () => {
    expect((await new Browser(app).post('/site-api/appointments/manage', appointment())).status).toBe(401);
    expect((await member.post('/site-api/appointments/manage', appointment())).status).toBe(403);
    expect((await member.get('/site-api/appointments/manage?before=')).status).toBe(403);
    expect((await member.get('/site-api/appointments/prices')).status).toBe(403);
    // No payments platform in the tests: the staff route answers 503 in words, never a crash.
    expect((await admin.get('/site-api/appointments/prices')).status).toBe(503);
    const created = await admin.post('/site-api/appointments/manage', appointment());
    expect(created.status).toBe(201);
    expect(created.json.appointment).toMatchObject({slug: 'intro-call', bookingWindowDays: 60, capacity: 1, status: 'LIVE'});
    const bad = await admin.post('/site-api/appointments/manage', appointment({durationMin: 2, title: ''}));
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.json.fields as object).sort()).toEqual(['durationMin', 'title']);
  });

  it('a host only reaches appointments they host', async () => {
    const adminId = await userId('admin@example.test');
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Theirs', hostId: adminId}))).status).toBe(403);
    const mine = await host.post('/site-api/appointments/manage', appointment({title: 'Host call'}));
    expect(mine.status).toBe(201);

    const others = await admin.post('/site-api/appointments/manage', appointment({title: 'Admin call'}));
    const otherId = (others.json.appointment as {id: number}).id;
    // Another host's appointment: 404 for every by-id route (no oracle).
    expect((await host.get(`/site-api/appointments/manage/${otherId}`)).status).toBe(404);
    expect((await host.request('PATCH', `/site-api/appointments/manage/${otherId}`, {title: 'Taken'})).status).toBe(404);
    expect((await host.delete(`/site-api/appointments/manage/${otherId}`)).status).toBe(404);
    const list = await host.get('/site-api/appointments/manage?before=');
    expect((list.json.items as {title: string; priceKeys: string[]}[]).map(i => [i.title, i.priceKeys])).toEqual([['Host call', []]]);
    // The admin sees all of them.
    expect(((await admin.get('/site-api/appointments/manage?before=')).json.items as unknown[]).length).toBe(2);
  });

  it('public reads: LIVE only, never the meeting link; slots in the visitor zone', async () => {
    await admin.post('/site-api/appointments/manage', appointment({title: 'Draft one', status: 'DRAFT'}));
    expect((await new Browser(app).get('/site-api/appointments/draft-one')).status).toBe(404);
    expect((await admin.post('/site-api/appointments/manage', appointment({title: 'Bad tag', tag: 9}))).status).toBe(422);
    await admin.post('/site-api/appointments/manage', appointment({tag: 3}));
    const read = await new Browser(app).get('/site-api/appointments/intro-call');
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.json)).not.toContain('meet.example.test');
    expect(read.json.appointment).toMatchObject({free: true, guestBookingAllowed: true, tag: 3});

    const day = addDays(today(), 2);
    const slots = await new Browser(app).get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=Asia/Tokyo`);
    expect(slots.status).toBe(200);
    expect(slots.json.tag).toBe(3);
    const map = await new Browser(app).get('/site-api/appointments/sitemap');
    expect((map.json.appointments as {slug: string}[]).map(a => a.slug)).toEqual(['intro-call']);
    const days = slots.json.days as {date: string; slots: {start: string; remaining: number}[]}[];
    expect(days.flatMap(d => d.slots).map(s => s.start)).toContain(slot(10));
    expect((await new Browser(app).get(`/site-api/appointments/intro-call/slots?from=${day}&to=${addDays(day, 60)}&tz=UTC`)).status).toBe(422);
  });

  it('choice questions keep their choices (JSON column) through create, edit, public read and booking', async () => {
    const questions = [{label: 'Session', kind: 'select', required: true, options: ['Morning', 'Afternoon']}];
    const created = await admin.post('/site-api/appointments/manage', appointment({questions}));
    expect(created.status).toBe(201);
    const id = (created.json.appointment as {id: number}).id;
    expect((await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment.questions).toMatchObject(questions);
    const edited = [{label: 'Session', kind: 'select', required: true, options: ['Morning', 'Evening']}];
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {questions: edited})).status).toBe(200);

    const read = await new Browser(app).get('/site-api/appointments/intro-call');
    const [q] = read.json.appointment.questions as {id: number; options: string[]}[];
    expect(q!.options).toEqual(['Morning', 'Evening']);

    const wrong = await new Browser(app).post('/site-api/bookings', guest({answers: {[q!.id]: 'Afternoon'}}));
    expect(wrong.status).toBe(422);
    expect(Object.keys(wrong.json.fields as object)).toEqual([`answers.${q!.id}`]);
    expect((await new Browser(app).post('/site-api/bookings', guest({answers: {[q!.id]: 'Evening'}}))).status).toBe(201);
  });

  it('the staff calendar: active bookings in a range, own-only for a host, names and no emails', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({questions: []}))).status).toBe(201);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Host call', questions: []}))).status).toBe(201);
    expect((await new Browser(app).post('/site-api/bookings', guest())).status).toBe(201);
    expect((await new Browser(app).post('/site-api/bookings', guest({appointment: 'host-call', start: slot(12)}))).status).toBe(201);
    const gone = await new Browser(app).post('/site-api/bookings', guest({start: slot(14), email: 'li@example.test', firstName: 'Li', lastName: 'Wei'}));
    expect(gone.status).toBe(201);
    const goneId = (await db.booking.findFirstOrThrow({where: {email: 'li@example.test'}, select: {id: true}})).id;
    expect((await admin.post(`/site-api/bookings/admin/${goneId}/cancel`)).status).toBe(200);

    const range = `from=${today()}&to=${addDays(today(), 6)}&tz=UTC`;
    const all = await admin.get(`/site-api/bookings/admin/calendar?${range}`);
    expect(all.status).toBe(200);
    expect(all.json.truncated).toBe(false);
    const items = all.json.items as {startsAt: string; appointment: {title: string}; invitee: Record<string, unknown>}[];
    expect(items.map(i => [i.startsAt, i.appointment.title, i.invitee.name])).toEqual([
      [slot(10), 'Intro call', 'Maria Lopez'],
      [slot(12), 'Host call', 'Maria Lopez'],
    ]);
    expect(JSON.stringify(all.json)).not.toContain('@');

    // A host sees only what they host; a member nothing; signed out 401.
    const own = await host.get(`/site-api/bookings/admin/calendar?${range}`);
    expect((own.json.items as {appointment: {title: string}}[]).map(i => i.appointment.title)).toEqual(['Host call']);
    expect((await member.get(`/site-api/bookings/admin/calendar?${range}`)).status).toBe(403);
    expect((await new Browser(app).get(`/site-api/bookings/admin/calendar?${range}`)).status).toBe(401);

    // Outside the range, and ranges the route refuses.
    expect(((await admin.get(`/site-api/bookings/admin/calendar?from=${addDays(today(), 3)}&to=${addDays(today(), 9)}&tz=UTC`)).json.items as unknown[]).length).toBe(0);
    expect((await admin.get(`/site-api/bookings/admin/calendar?from=${today()}&to=${addDays(today(), 42)}&tz=UTC`)).status).toBe(422);
    expect((await admin.get(`/site-api/bookings/admin/calendar?from=${today()}&to=${addDays(today(), -1)}&tz=UTC`)).status).toBe(422);
    expect((await admin.get(`/site-api/bookings/admin/calendar?from=${today()}&to=${today()}&tz=Mars/Base`)).status).toBe(422);
  });

  it('checkboxes and the other new kinds are saved and shown to staff with their kind', async () => {
    const questions = [
      {label: 'Interests', kind: 'checkboxes', required: true, options: ['Yoga', 'Pilates', 'Running']},
      {label: 'Level', kind: 'radio', required: false, options: ['New', 'Regular']},
      {label: 'Start date', kind: 'date', required: false, options: []},
    ];
    const created = await admin.post('/site-api/appointments/manage', appointment({questions}));
    expect(created.status).toBe(201);
    const read = await new Browser(app).get('/site-api/appointments/intro-call');
    const [interests, level, start] = read.json.appointment.questions as {id: number; kind: string; options: string[]}[];
    expect(interests).toMatchObject({kind: 'checkboxes', options: ['Yoga', 'Pilates', 'Running']});

    const none = await new Browser(app).post('/site-api/bookings', guest({answers: {[interests!.id]: []}}));
    expect(none.status).toBe(422);
    expect(Object.keys(none.json.fields as object)).toEqual([`answers.${interests!.id}`]);

    const booked = await new Browser(app).post(
      '/site-api/bookings',
      guest({answers: {[interests!.id]: ['Running', 'Yoga'], [level!.id]: 'New', [start!.id]: '2026-12-01'}}),
    );
    expect(booked.status).toBe(201);
    const [row] = (await admin.get('/site-api/bookings/admin?when=all')).json.items as {id: number; answersExcerpt: string}[];
    expect(row!.answersExcerpt).toBe('Interests: Yoga, Running');
    const detail = await admin.get(`/site-api/bookings/admin/${row!.id}`);
    expect(detail.json.booking.answers).toEqual([
      {questionId: interests!.id, label: 'Interests', kind: 'checkboxes', value: 'Yoga, Running', values: ['Yoga', 'Running']},
      {questionId: level!.id, label: 'Level', kind: 'radio', value: 'New'},
      {questionId: start!.id, label: 'Start date', kind: 'date', value: '2026-12-01'},
    ]);
  });

  it('a guest books once per email; a taken slot is refused; the email carries the manage link', async () => {
    await admin.post('/site-api/appointments/manage', appointment());
    const visitor = new Browser(app, '198.51.100.7');
    const missing = await visitor.post('/site-api/bookings', guest());
    expect(missing.status).toBe(422);
    expect(Object.keys(missing.json.fields as object)).toContain(`answers.${(await db.inviteeQuestion.findFirstOrThrow()).id}`);

    const qid = (await db.inviteeQuestion.findFirstOrThrow({select: {id: true}})).id;
    const booked = await visitor.post('/site-api/bookings', guest({answers: {[qid]: 'Pricing'}}));
    expect(booked.status).toBe(201);
    const staffRow = (await admin.get('/site-api/bookings/admin?when=all')).json.items as {answersExcerpt: string}[];
    expect(staffRow[0]!.answersExcerpt).toBe('Topic: Pricing');
    expect(booked.json.booking).toMatchObject({status: 'CONFIRMED', startsAt: slot()});
    // The host's own link (the old `meetingUrl` became a LINK location): shown once it is confirmed.
    expect((booked.json.booking as {location: unknown}).location).toEqual({kind: 'LINK', value: 'https://meet.example.test/room'});
    // The confirmation job ran (locally): a manage link to the guest, a lead notice to the host.
    expect(manageToken('maria@example.test')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await db.booking.findFirstOrThrow({select: {id: true, manageTokenHash: true, confirmationSentAt: true}});
    expect(emails.some(e => e.to === 'admin@example.test' && e.text?.endsWith(`/dashboard/bookings?booking=${stored.id}`))).toBe(true);
    expect(stored.manageTokenHash).toHaveLength(64);
    expect(stored.confirmationSentAt).not.toBeNull();

    // Same email again (any slot): one booking per email per appointment.
    const again = await visitor.post('/site-api/bookings', guest({start: slot(12), email: 'MARIA@example.test', answers: {[qid]: 'x'}}));
    expect(again.status).toBe(409);
    expect(again.json.error).toBe('already_booked');
    // Someone else, the same one-to-one slot: taken.
    const taken = await visitor.post('/site-api/bookings', guest({email: 'li@example.test', answers: {[qid]: 'x'}}));
    expect(taken.status).toBe(409);
    expect(taken.json.error).toBe('slot_unavailable');
    // A slot that is not on the grid.
    const offGrid = await visitor.post('/site-api/bookings', guest({start: slot(10).replace(':00:00', ':17:00'), email: 'li@example.test', answers: {[qid]: 'x'}}));
    expect(offGrid.status).toBe(409);
  });

  it('a repeat client: once their session has ended they book the same appointment again; never two upcoming at once', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const visitor = new Browser(app, '198.51.100.70');
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);
    // (While it is still to come, the same email again is 409 already_booked: the test above; the guest
    // address limit is 3 an hour, so this one books three times.)

    // The session took place (it is in the past now).
    const first = await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {id: true}});
    const past = new Date(Date.now() - 3 * 86_400_000);
    const pastEnd = new Date(past.getTime() + 3_600_000);
    await db.booking.update({where: {id: first.id}, data: {startsAt: past, endsAt: pastEnd}});
    await db.bookingHost.updateMany({where: {bookingId: first.id}, data: {blockedFrom: past, blockedTo: pastEnd}});

    // Next week's session: booked (it was 409 already_booked for ever).
    const again = await visitor.post('/site-api/bookings', guest({start: slot(12)}));
    expect(again.status).toBe(201);
    expect(await db.booking.count({where: {email: 'maria@example.test', status: 'CONFIRMED'}})).toBe(2);
    // And still never two to come at once.
    expect((await visitor.post('/site-api/bookings', guest({start: slot(14)}))).json.error).toBe('already_booked');

    // A signed-in client too (one per account).
    expect((await member.post('/site-api/bookings', guest({start: slot(15), email: undefined, firstName: undefined, lastName: undefined}))).status).toBe(201);
    const mine = await db.booking.findFirstOrThrow({where: {userId: await userId('member@example.test')}, select: {id: true}});
    await db.booking.update({where: {id: mine.id}, data: {startsAt: new Date(past.getTime() + 7_200_000), endsAt: new Date(pastEnd.getTime() + 7_200_000)}});
    await db.bookingHost.updateMany({where: {bookingId: mine.id}, data: {blockedFrom: new Date(past.getTime() + 7_200_000), blockedTo: new Date(pastEnd.getTime() + 7_200_000)}});
    expect((await member.post('/site-api/bookings', guest({start: slot(16), email: undefined, firstName: undefined, lastName: undefined}))).status).toBe(201);

    // Two bookings of one person at once, at different times: exactly one (the unique index holds).
    const racers = await Promise.all(
      [17, 18, 19].map((h, i) => new Browser(app, `198.51.100.${80 + i}`).post('/site-api/bookings', guest({start: slot(h), email: 'race@example.test'})))
    );
    expect(racers.map(r => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('a signed-in booker counts for their account, not the shared IP (an office behind one address)', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: [], capacity: 30}));
    const office = '198.51.100.99';
    // Ten guests from the office's one address: the IP's limit is reached.
    for (let i = 0; i < 10; i++) expect((await new Browser(app, office).post('/site-api/bookings', guest({start: slot(8 + (i % 10)), email: `g${i}@example.test`}))).status).toBe(201);
    expect((await new Browser(app, office).post('/site-api/bookings', guest({start: slot(18), email: 'g10@example.test'}))).status).toBe(429);
    // A colleague signed in from the same address still books (their own account's limit).
    const colleague = await signedIn(app, 'colleague@example.test', undefined, office);
    expect((await colleague.post('/site-api/bookings', guest({start: slot(19), email: undefined, firstName: undefined, lastName: undefined}))).status).toBe(201);
  });

  it('group slots fill up seat by seat', async () => {
    await admin.post('/site-api/appointments/manage', appointment({capacity: 2, questions: []}));
    const visitor = new Browser(app, '198.51.100.8');
    expect((await visitor.post('/site-api/bookings', guest({email: 'a@example.test'}))).status).toBe(201);
    const day = addDays(today(), 2);
    const slots = await visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC`);
    const ten = (slots.json.days as {slots: {start: string; remaining: number}[]}[]).flatMap(d => d.slots).find(s => s.start === slot());
    expect(ten?.remaining).toBe(1);
    expect((await visitor.post('/site-api/bookings', guest({email: 'b@example.test'}))).status).toBe(201);
    expect((await visitor.post('/site-api/bookings', guest({email: 'c@example.test'}))).status).toBe(409);
  });

  it('two people racing for the last seat: exactly one gets it', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const results = await Promise.all(
      ['r1', 'r2', 'r3'].map((who, i) => new Browser(app, `198.51.100.${30 + i}`).post('/site-api/bookings', guest({email: `${who}@example.test`})))
    );
    expect(results.map(r => r.status).sort()).toEqual([201, 409, 409]);
    expect(await db.booking.count({where: {status: 'CONFIRMED'}})).toBe(1);
  });

  it('guest booking off: guests must sign in; only the settings permission may switch it', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    expect((await member.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: false})).status).toBe(403);
    expect((await admin.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: false})).status).toBe(200);
    expect((await new Browser(app).get('/site-api/booking-settings')).json.settings).toEqual({guestBookingEnabled: false, guestPayEnabled: false, contactEmail: null, contactPhone: null, privacyUrl: null, bookingTheme: 'LIGHT', bookingAccent: null, wordHost: null, wordGuest: null, wordEvent: null, weekStartsOn: 1, ratingsEnabled: false, ratingsPublic: false, newsEnabled: false, newsText: '', unfinishedEnabled: false, unfinishedHours: 24});
    const refused = await new Browser(app, '198.51.100.9').post('/site-api/bookings', guest());
    expect(refused.status).toBe(401);
    expect(refused.json.error).toBe('sign_in_required');
    const mine = await member.post('/site-api/bookings', {appointment: 'intro-call', start: slot(), timezone: 'UTC'});
    expect(mine.status).toBe(201);
    const list = await member.get('/site-api/bookings/mine?before=');
    expect((list.json.items as {status: string}[]).map(b => b.status)).toEqual(['CONFIRMED']);
    // Its confirmation went to the member's own address.
    expect(emails.some(e => e.to === 'member@example.test' && e.path?.startsWith('/book/manage/'))).toBe(true);
  });

  it('the manage link shows, reschedules and cancels; the cutoff holds', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const visitor = new Browser(app, '198.51.100.10');
    await visitor.post('/site-api/bookings', guest());
    const token = manageToken('maria@example.test');
    expect((await visitor.get('/site-api/bookings/by-token/not-a-token')).status).toBe(404);
    const shown = await visitor.get(`/site-api/bookings/by-token/${token}`);
    expect(shown.json.booking).toMatchObject({status: 'CONFIRMED', canChange: true, firstName: 'Maria'});

    const moved = await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)});
    expect(moved.status).toBe(200);
    expect(moved.json.booking).toMatchObject({startsAt: slot(14)});
    expect(emails.some(e => e.to === 'maria@example.test' && /^Rescheduled/.test(String((e as {subject?: string}).subject)))).toBe(true);

    const cancelled = await visitor.post(`/site-api/bookings/by-token/${token}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.booking).toMatchObject({status: 'CANCELLED', canChange: false});
    // Cancelled: the same email may book again.
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);

    // Less than 4 hours to go: no more changes online.
    const token2 = manageToken('maria@example.test');
    await db.booking.updateMany({where: {status: 'CONFIRMED'}, data: {startsAt: new Date(Date.now() + 3600_000), endsAt: new Date(Date.now() + 7200_000)}});
    expect((await visitor.post(`/site-api/bookings/by-token/${token2}/cancel`)).status).toBe(409);
  });

  it('a client who booked with an account: their address is masked for staff like a guest\'s, never missing', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    expect((await member.post('/site-api/bookings', guest())).status).toBe(201);
    type Row = {id: number; invitee: {kind: string; email: string | null}};
    const [mine] = (await admin.get('/site-api/bookings/admin?when=upcoming&tz=UTC')).json.items as Row[];
    expect(mine!.invitee).toMatchObject({kind: 'user', email: expect.stringMatching(/^.•••@/)});
    expect(((await admin.get(`/site-api/bookings/admin/${mine!.id}`)).json.booking as Row).invitee.email).toBe(mine!.invitee.email);
  });

  it('bookings list: permission, own scope, masked emails; no-show and cancel', async () => {
    const adminAppt = await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    await host.post('/site-api/appointments/manage', appointment({title: 'Host call', questions: []}));
    const visitor = new Browser(app, '198.51.100.11');
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);
    expect((await visitor.post('/site-api/bookings', guest({appointment: 'host-call', start: slot(15), email: 'li@example.test', firstName: 'Li', lastName: 'Chen'}))).status).toBe(201);

    expect((await new Browser(app).get('/site-api/bookings/admin')).status).toBe(401);
    expect((await member.get('/site-api/bookings/admin')).status).toBe(403);
    const all = await admin.get('/site-api/bookings/admin?when=upcoming&tz=UTC');
    expect(all.status).toBe(200);
    const rows = all.json.items as {id: number; invitee: {email: string}; appointment: {slug: string}; location: unknown; answersExcerpt: string | null}[];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.location).toEqual({kind: 'LINK', value: 'https://meet.example.test/room'});
    expect(rows[0]!.answersExcerpt).toBeNull();
    // Owner's rule: only the owner sees full addresses.
    expect(rows.map(r => r.invitee.email).sort()).toEqual(['l•••@example.test', 'm•••@example.test']);
    const ownerRows = (await owner.get('/site-api/bookings/admin?when=upcoming&tz=UTC')).json.items as typeof rows;
    expect(ownerRows.map(r => r.invitee.email).sort()).toEqual(['li@example.test', 'maria@example.test']);
    // A host sees only bookings of appointments they host.
    const hostRows = (await host.get('/site-api/bookings/admin?when=all')).json.items as typeof rows;
    expect(hostRows.map(r => r.appointment.slug)).toEqual(['host-call']);
    const adminBooking = rows.find(r => r.appointment.slug === 'intro-call')!;
    expect((await host.get(`/site-api/bookings/admin/${adminBooking.id}`)).status).toBe(404);
    expect((await host.post(`/site-api/bookings/admin/${adminBooking.id}/cancel`)).status).toBe(404);

    // Filters: search, status, today.
    expect(((await admin.get('/site-api/bookings/admin?when=all&search=lopez')).json.items as unknown[]).length).toBe(1);
    expect(((await admin.get('/site-api/bookings/admin?when=all&search=maria%20lopez')).json.items as unknown[]).length).toBe(1);
    // Theirs to act on: said with each booking.
    expect(((await host.get('/site-api/bookings/admin?when=all')).json.items as {reach?: boolean}[]).map(b => b.reach)).toEqual([true]);
    expect(((await admin.get('/site-api/bookings/admin?when=today&tz=UTC')).json.items as unknown[]).length).toBe(0);
    expect((await admin.get('/site-api/bookings/admin?when=someday')).status).toBe(422);

    // No-show only once it started.
    expect((await admin.post(`/site-api/bookings/admin/${adminBooking.id}/no-show`)).status).toBe(409);
    await db.booking.update({where: {id: adminBooking.id}, data: {startsAt: new Date(Date.now() - 7200_000), endsAt: new Date(Date.now() - 3600_000)}});
    expect((await admin.post(`/site-api/bookings/admin/${adminBooking.id}/no-show`)).status).toBe(200);
    expect((await db.booking.findUniqueOrThrow({where: {id: adminBooking.id}})).status).toBe('NO_SHOW');
    expect(emails.some(e => e.to === 'maria@example.test' && /^We missed you/.test(String((e as {subject?: string}).subject)))).toBe(true);

    const hostBooking = hostRows[0]!;
    expect((await host.post(`/site-api/bookings/admin/${hostBooking.id}/cancel`)).status).toBe(200);
    // An appointment with bookings is not deleted (its history stays).
    const appointmentId = (adminAppt.json.appointment as {id: number}).id;
    expect((await admin.delete(`/site-api/appointments/manage/${appointmentId}`)).status).toBe(409);
  });

  it('public writes are rate limited per IP', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const visitor = new Browser(app, '198.51.100.12');
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await visitor.post('/site-api/bookings', guest({email: `p${i}@example.test`, start: slot(i + 1)}))).status);
    expect(statuses.slice(0, 10).every(s => s === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('a paid booking is confirmed once by the payment hook, never by another checkout', async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const appointmentId = (created.json.appointment as {id: number}).id;
    await db.appointmentPrice.create({data: {appointmentId, priceKey: 'consult-50'}});
    const listed = (await admin.get('/site-api/appointments/manage?before=')).json.items as {priceKeys: string[]}[];
    expect(listed[0]!.priceKeys).toEqual(['consult-50']);
    const memberId = await userId('member@example.test');
    const booking = await db.booking.create({
      data: {
        appointmentId,
        startsAt: new Date(slot()),
        endsAt: new Date(new Date(slot()).getTime() + 3600_000),
        userId: memberId,
        status: 'PENDING_PAYMENT',
        priceKey: 'consult-50',
        checkoutId: 'pcs_testcheckout1',
        holdExpiresAt: new Date(Date.now() + 1800_000),
      },
      select: {id: true},
    });
    const checkout = (over: Partial<Checkout> = {}): Checkout => ({
      id: 'pcs_testcheckout1',
      mode: 'test',
      status: 'paid',
      price: 'consult-50',
      quantity: 1,
      email: 'member@example.test',
      amountCents: 5000,
      currency: 'USD',
      paidAt: new Date().toISOString(),
      subscription: null,
      metadata: {bookingId: String(booking.id)},
      customerRef: String(memberId),
      ...over,
    });
    // Another checkout naming this booking in its metadata confirms nothing.
    expect(await confirmPaidBooking(checkout({id: 'pcs_othercheckout'}))).toBe(false);
    expect(await confirmPaidBooking(checkout())).toBe(true);
    expect(await confirmPaidBooking(checkout())).toBe(false); // the event and the thanks page both run it
    expect((await db.booking.findUniqueOrThrow({where: {id: booking.id}})).status).toBe('CONFIRMED');
    expect(emails.filter(e => e.to === 'member@example.test' && e.path?.startsWith('/book/manage/'))).toHaveLength(1);
    // A guest cannot book a paid appointment.
    const refused = await new Browser(app, '198.51.100.13').post('/site-api/bookings', guest({start: slot(12)}));
    expect(refused.status).toBe(401);
  });

  it('a booking attempt without an Idempotency-Key is refused (400), and one key books once', async () => {
    await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const visitor = new Browser(app, '198.51.100.20');
    const none = await visitor.request('POST', '/site-api/bookings', guest(), {'idempotency-key': ''});
    expect(none.status).toBe(400);
    expect(none.json.error).toBe('idempotency_key_required');
    const key = {'idempotency-key': 'retry-key-0123456789'};
    expect((await visitor.request('POST', '/site-api/bookings', guest(), key)).status).toBe(201);
    expect((await visitor.request('POST', '/site-api/bookings', guest(), key)).status).toBe(201); // the same answer, not a second booking
    expect(await db.booking.count({where: {email: 'maria@example.test'}})).toBe(1);
  });

  it('a payment that arrives after its time was taken: CANCELLED paid_slot_taken, needs_refund, invitee and host told', async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const appointmentId = (created.json.appointment as {id: number}).id;
    // Someone else booked the time once the unpaid hold had run out.
    expect((await new Browser(app, '198.51.100.21').post('/site-api/bookings', guest())).status).toBe(201);
    const other = await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {id: true}});
    const seat = await db.bookingHost.findFirstOrThrow({where: {bookingId: other.id}});
    const memberId = await userId('member@example.test');
    const late = await db.booking.create({
      data: {
        appointmentId,
        startsAt: new Date(slot()),
        endsAt: new Date(new Date(slot()).getTime() + 3600_000),
        userId: memberId,
        status: 'CANCELLED',
        cancelReason: 'payment_timeout',
        cancelledAt: new Date(),
        priceKey: 'consult-50',
        checkoutId: 'pcs_latecheckout1',
      },
      select: {id: true},
    });
    await db.bookingHost.create({
      data: {...seat, bookingId: late.id, active: false, holdUntil: new Date(Date.now() - 60_000), countedAt: null},
    });
    emails.length = 0;
    const paid = await confirmPaidBooking({
      id: 'pcs_latecheckout1',
      mode: 'test',
      status: 'paid',
      price: 'consult-50',
      quantity: 1,
      email: 'member@example.test',
      amountCents: 5000,
      currency: 'USD',
      paidAt: new Date().toISOString(),
      subscription: null,
      metadata: {bookingId: String(late.id)},
      customerRef: String(memberId),
    });
    expect(paid).toBe(false);
    const row = await db.booking.findUniqueOrThrow({where: {id: late.id}});
    expect([row.status, row.cancelReason, row.needsRefund]).toEqual(['CANCELLED', 'paid_slot_taken', true]);
    expect((await db.bookingHost.findFirstOrThrow({where: {bookingId: late.id}})).active).toBe(false);
    // The booking that holds the time is untouched.
    expect((await db.booking.findUniqueOrThrow({where: {id: other.id}})).status).toBe('CONFIRMED');
    expect(emails.some(e => e.to === 'member@example.test' && e.subject?.startsWith('Not booked'))).toBe(true);
    expect(emails.some(e => e.to === 'admin@example.test' && e.subject?.startsWith('Refund owed'))).toBe(true);
  });

  it('a payment that arrives after its hold ran out, while the time is still free, confirms it', async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const appointmentId = (created.json.appointment as {id: number}).id;
    const memberId = await userId('member@example.test');
    const late = await db.booking.create({
      data: {
        appointmentId,
        startsAt: new Date(slot(14)),
        endsAt: new Date(new Date(slot(14)).getTime() + 3600_000),
        userId: memberId,
        status: 'CANCELLED',
        cancelReason: 'payment_timeout',
        cancelledAt: new Date(),
        priceKey: 'consult-50',
        // The write of the checkout id was lost: found through the checkout's metadata, for this buyer only.
        checkoutId: null,
      },
      select: {id: true},
    });
    const checkout = (customerRef: string) => ({
      id: 'pcs_latecheckout2',
      mode: 'test' as const,
      status: 'paid' as const,
      price: 'consult-50',
      quantity: 1,
      email: 'member@example.test',
      amountCents: 5000,
      currency: 'USD',
      paidAt: new Date().toISOString(),
      subscription: null,
      metadata: {bookingId: String(late.id)},
      customerRef,
    });
    expect(await confirmPaidBooking(checkout(String(memberId + 999)))).toBe(false); // another buyer
    expect(await confirmPaidBooking(checkout(String(memberId)))).toBe(true);
    const row = await db.booking.findUniqueOrThrow({where: {id: late.id}});
    expect([row.status, row.checkoutId, row.needsRefund]).toEqual(['CONFIRMED', 'pcs_latecheckout2', false]);
  });

  it('a booking reads LIVE and the price keys fresh: a stale cached appointment never takes a booking or books a paid one free', async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment({questions: []}));
    const appointmentId = (created.json.appointment as {id: number}).id;
    // The first booking warms the cached public view (a day long).
    expect((await new Browser(app, '198.51.100.31').post('/site-api/bookings', guest({email: 'a@example.test', start: slot(9)}))).status).toBe(201);

    // Unpublished, and the clear missed (another location's cache, a failed del): the cache still says LIVE.
    await db.appointment.update({where: {id: appointmentId}, data: {status: 'DRAFT'}});
    // Moving the booking made before is refused the same way (the move reads it fresh too).
    const moved = await new Browser(app, '198.51.100.31').post(`/site-api/bookings/by-token/${manageToken('a@example.test')}/reschedule`, {start: slot(15)});
    expect([moved.status, moved.json.error]).toEqual([409, 'not_bookable']);
    const closed = await new Browser(app, '198.51.100.32').post('/site-api/bookings', guest({email: 'b@example.test', start: slot(11)}));
    expect([closed.status, closed.json.error]).toEqual([404, 'not_found']);

    // Live again and now paid, the cache still free: a guest is asked to sign in and pay, never booked free.
    await db.appointment.update({where: {id: appointmentId}, data: {status: 'LIVE'}});
    await db.appointmentPrice.create({data: {appointmentId, priceKey: 'consult-50'}});
    const paid = await new Browser(app, '198.51.100.33').post('/site-api/bookings', guest({email: 'c@example.test', start: slot(13)}));
    expect([paid.status, paid.json.error]).toEqual([401, 'sign_in_required']);
    expect(await db.booking.count({where: {appointmentId}})).toBe(1);
  });
});
