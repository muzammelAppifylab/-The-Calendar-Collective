import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {runStatsRollup, statsToday} from '../../src/server/analytics';
import {monthlyDeps, sendMonthly} from '../../src/server/monthly';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, meetings, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {payPlatform, resetMoney} from './support/money';

/** Choices no other test makes, and mixes of two tools: each once, from the form's call to what the client gets. */
const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
const DAY = 86_400_000;

describe.skipIf(!DATABASE_URL)('options nobody had tried (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    emails.length = 0;
  });

  const service = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title,
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      allowRepeat: true,
      cancelCutoffMin: 60,
      meetingUrl: 'https://meet.example.test/room',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const book = async (appointment: string, over: Record<string, unknown> = {}) => {
    const r = await member.post('/site-api/bookings', {appointment, start: slot(), timezone: 'UTC', answers: {}, ...over});
    expect([200, 201], JSON.stringify(r.json)).toContain(r.status);
    return r.json;
  };
  const last = () => db.booking.findFirstOrThrow({orderBy: {id: 'desc'}});
  const move = (id: number, start: string) => member.post(`/site-api/bookings/mine/${id}/reschedule`, {start, timezone: 'UTC'});
  const send = () => runEffectsJob(db, {});

  it('paid at the location in another way than cash or card', async () => {
    await service('Nails', {priceKeys: ['short-20'], payWhere: 'LOCATION'});
    await book('nails');
    const {id} = await last();
    expect((await owner.post(`/site-api/bookings/admin/${id}/paid`, {how: 'barter'})).status).toBe(422);
    expect((await owner.post(`/site-api/bookings/admin/${id}/paid`, {how: 'other'})).status).toBe(200);
    expect((await owner.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({due: {how: 'other'}});
  });

  it('a long answer is kept line by line, and one that is too long is refused', async () => {
    const id = await service('Review', {questions: [{label: 'Tell us more', kind: 'long_text', required: true}]});
    const question = await db.inviteeQuestion.findFirstOrThrow({where: {appointmentId: id}, select: {id: true}});
    const answer = 'First line\nSecond line <b>not bold</b>';
    const tooLong = await member.post('/site-api/bookings', {appointment: 'review', start: slot(), timezone: 'UTC', answers: {[question.id]: 'x'.repeat(20_000)}});
    expect(tooLong.status).toBe(422);
    await book('review', {answers: {[question.id]: answer}});
    const detail = JSON.stringify((await owner.get(`/site-api/bookings/admin/${(await last()).id}`)).json);
    expect(detail).toContain(JSON.stringify(answer).slice(1, -1));
  });

  it('an email only for one kind of place goes to that place’s bookings alone', async () => {
    const id = await service('Visit', {locations: [{kind: 'IN_PERSON', value: '1 High Street'}, {kind: 'LINK', value: 'https://meet.example.test/room'}]});
    const rule = await owner.post('/site-api/automations', {appointmentId: id, trigger: 'booked', offsetMin: 0, recipient: 'guest', subject: 'How to find the door', body: 'It is the blue one.', active: true, conditions: [{kind: 'place', places: ['IN_PERSON']}]});
    expect(rule.status, JSON.stringify(rule.json)).toBe(201);
    const doors = () => emails.filter(e => e.subject === 'How to find the door').length;
    await book('visit', {location: 1});
    await send();
    expect(doors()).toBe(0);
    await book('visit', {location: 0, start: slot(14)});
    await send();
    expect(doors()).toBe(1);
  });

  it.each([
    ['PLATFORM_MEETING', undefined],
    ['PHONE_HOST', '+442071838750'],
    ['LINK', 'https://meet.example.test/lunch'],
  ])('a poll held at %s becomes a meeting there', async (kind, value) => {
    const made = await owner.request('POST', '/site-api/polls', {title: 'Lunch', durationMin: 60, location: {kind, ...(value ? {value} : {})}, timezone: 'UTC', times: [slot(12, 3), slot(13, 4)], showNames: false, keepFree: false}, key());
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const poll = made.json.poll as {id: number; path: string; timeList: {id: number}[]};
    const ref = poll.path.replace(/^\/poll\/|\/$/g, '');
    const vote = await new Browser(app, '198.51.100.7').request('POST', `/site-api/polls/by-link/${ref}/votes`, {name: 'Vera Vote', email: 'vera@example.test', timezone: 'UTC', timeIds: [poll.timeList[0]!.id]}, key());
    expect(vote.status, JSON.stringify(vote.json)).toBe(200);
    const chosen = await owner.post(`/site-api/polls/${poll.id}/choose`, {timeId: poll.timeList[0]!.id});
    expect(chosen.status, JSON.stringify(chosen.json)).toBe(200);
    await send();
    expect((await last()).locationKind).toBe(kind);
    const told = emails.filter(e => e.to === 'vera@example.test');
    expect(told.length).toBeGreaterThan(0);
    if (value) expect(told.map(e => e.text).join('\n')).toContain(kind === 'LINK' ? value : value.slice(-4));
  });

  it('a package good for some days ends after them', async () => {
    const id = await service('Massage', {priceKeys: ['short-20']});
    const pack = await owner.post('/site-api/packages/admin', {name: 'Trial', description: '', visits: 2, priceKey: 'long-50', validFor: 10, validUnit: 'DAYS', serviceIds: [id], onSale: true});
    expect(pack.status, JSON.stringify(pack.json)).toBe(201);
    const bought = await member.post(`/site-api/packages/${(pack.json.package as {id: number}).id}/checkout`, {});
    await payPlatform((bought.json.checkout as {id: string}).id);
    const mine = await db.clientPackage.findFirstOrThrow({select: {id: true, expiresAt: true}});
    const days = (mine.expiresAt!.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(9);
    expect(days).toBeLessThan(11.1);
    await db.clientPackage.update({where: {id: mine.id}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await member.post('/site-api/bookings', {appointment: 'massage', start: slot(), timezone: 'UTC', answers: {}, package: mine.id})).status).toBeGreaterThanOrEqual(400);
  });

  it('a visit from a package moves without taking a second visit or asking for money', async () => {
    const id = await service('Massage', {priceKeys: ['short-20']});
    const pack = await owner.post('/site-api/packages/admin', {name: 'Two', description: '', visits: 2, priceKey: 'long-50', validFor: 6, validUnit: 'MONTHS', serviceIds: [id], onSale: true});
    const bought = await member.post(`/site-api/packages/${(pack.json.package as {id: number}).id}/checkout`, {});
    await payPlatform((bought.json.checkout as {id: string}).id);
    const mine = await db.clientPackage.findFirstOrThrow({select: {id: true}});
    await book('massage', {package: mine.id});
    const before = await last();
    const moved = await move(before.id, slot(15));
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    const after = await db.booking.findUniqueOrThrow({where: {id: before.id}});
    expect(after).toMatchObject({status: 'CONFIRMED', clientPackageId: mine.id, needsRefund: false, checkoutId: null});
    expect(after.startsAt.toISOString()).toBe(slot(15));
    expect((await db.clientPackage.findUniqueOrThrow({where: {id: mine.id}})).visitsLeft).toBe(1);
  });

  it('a booking made with a coupon moves at the price it was paid, and uses the code once', async () => {
    const id = await service('Haircut', {priceKeys: ['long-50']});
    expect((await owner.post('/site-api/coupons', {code: 'summer', appointmentId: id, minutes: 60, priceKey: 'short-20', maxUses: 1})).status).toBe(201);
    const booked = await book('haircut', {coupon: 'SUMMER'});
    await payPlatform((booked.checkout as {id: string}).id);
    const before = await last();
    expect(before).toMatchObject({status: 'CONFIRMED', priceKey: 'short-20'});
    expect((await move(before.id, slot(16))).status).toBe(200);
    expect(await db.booking.findUniqueOrThrow({where: {id: before.id}})).toMatchObject({status: 'CONFIRMED', priceKey: 'short-20', checkoutId: before.checkoutId, needsRefund: false});
    expect((await db.coupon.findFirstOrThrow()).uses).toBe(1);
  });

  it('an online meeting handed to another host: the client’s same way in still works', async () => {
    const [sara, bob] = await Promise.all(['sara@example.test', 'bob@example.test'].map(async (email, i) => (await signedIn(app, email, undefined, `203.0.113.${20 + i}`), userId(email))));
    const host = await db.role.create({data: {slug: 'hosts', name: 'Hosts', users: {create: [{userId: sara!}, {userId: bob!}]}, permissions: {create: (await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}})).map(p => ({permissionId: p.id}))}}});
    expect(host.id).toBeGreaterThan(0);
    await service('Online call', {hostId: sara, meetingUrl: undefined, locations: [{kind: 'PLATFORM_MEETING'}]});
    // A host is somebody with a service, hours or a page here.
    await service('Bob’s own', {hostId: bob});
    await book('online-call');
    await send();
    const {id} = await last();
    const handed = await owner.post(`/site-api/bookings/admin/${id}/move`, {hostId: bob});
    expect(handed.status, JSON.stringify(handed.json)).toBe(200);
    await send();
    expect((await db.bookingHost.findMany({where: {bookingId: id, active: true}, select: {hostId: true}})).map(h => h.hostId)).toEqual([bob]);
    const start = new Date(Date.now() + 5 * 60_000);
    await db.booking.update({where: {id}, data: {startsAt: start, endsAt: new Date(start.getTime() + 3_600_000)}});
    const join = await member.get(`/site-api/bookings/mine/${id}/join`);
    // The room opens once its host starts it; a way in that is lost would be 404 or 409 `no_meeting`.
    expect([200, 409], JSON.stringify(join.json)).toContain(join.status);
    if (join.status === 409) expect(join.json.error).toBe('not_live');
    expect(meetings.size).toBeGreaterThan(0);
  });

  it('the monthly summary: to who asked for it, once, with last month’s numbers', async () => {
    await service('Call');
    await book('call');
    const made = statsToday();
    const next = new Date(`${made.slice(0, 8)}01T09:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    // The night's count, up to the last day of the month.
    for (let i = 0; i < 6; i++) await runStatsRollup(db, {now: () => next.getTime()});
    const real = monthlyDeps.now;
    monthlyDeps.now = () => next.getTime();
    try {
      expect(await sendMonthly(db)).toBe(0);
      expect((await owner.request('PUT', '/site-api/booking-settings', {ownerEmail: 'boss@example.test'})).status).toBe(200);
      expect((await owner.request('PUT', '/site-api/notice-choices', {monthly: true})).status).toBe(200);
      emails.length = 0;
      expect(await sendMonthly(db)).toBe(1);
      expect(emails.map(e => e.text).join()).toContain('Booked: 1 (1 more than the month before)');
      expect(await sendMonthly(db)).toBe(0);
    } finally {
      monthlyDeps.now = real;
    }
  });
});
