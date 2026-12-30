import {offerTimes} from '../../src/server/waitlist';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {grantsAccess} from '../../src/platform/payments';
import {addDays} from '../../src/server/slots';
import {env} from './support/cloudflare-workers';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {money, resetMoney, useStripe} from './support/money';

/** Services for members: nobody else books one, and the last slot a membership includes is never spent twice. */
const day = (days: number) => addDays(new Date().toISOString().slice(0, 10), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const DAY = 86_400_000;
type Rules = {plans: string[]; only: boolean; free: boolean; visits: number | null};
const ONLY: Rules = {plans: ['club-month'], only: true, free: false, visits: null};
const FREE: Rules = {plans: ['club-month', 'club-year'], only: false, free: true, visits: null};
const vars = env as Record<string, string | undefined>;

describe.skipIf(!DATABASE_URL)('services for members (integration, real Postgres)', () => {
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
    money.prices.push(...([['club-month', 'Club', 'month'], ['club-year', 'Club, a year', 'year']] as const).map(([key, name, interval]) => ({key, name, amountCents: 3000, currency: 'GBP', interval})));
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.4');
    me = await userId('member@example.test');
  });

  const guest = () => new Browser(app, `198.51.100.${(n++ % 250) + 1}`);
  const service = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {
      title,
      durationMin: 30,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      allowRepeat: true,
      cancelCutoffMin: 60,
      locations: [{kind: 'PLATFORM_MEETING'}],
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
      ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const edit = (id: number, body: Record<string, unknown>) => owner.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const join = (over: Record<string, unknown> = {}) =>
    db.membership.create({data: {subscriptionId: `sub_${++n}`, priceKey: 'club-month', userId: me, status: 'active', currentPeriodEnd: new Date(Date.now() + 20 * DAY), ...over}, select: {id: true}});
  const person = (name = 'gina') => ({firstName: 'Gina', lastName: 'Guest', email: `${name}${n++}@example.test`});
  const book = (over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'yoga', start: slot(), timezone: 'UTC', answers: {}, ...over});
  const last = () => db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true, status: true, priceKey: true, checkoutId: true, dueMinor: true, membershipUseId: true, needsRefund: true}});
  const used = async () => (await db.membershipUse.findMany({orderBy: {id: 'asc'}, select: {used: true}})).map(u => u.used);
  const mine = async (by = member) => (await by.get('/site-api/member-booking/mine?appointment=yoga')).json;
  const said = (r: {status: number; json: Record<string, unknown>}) => [r.status, r.json.error];

  // First: the catalogue is read once a minute, and nothing here has read it yet.
  it('without a Site Key the form says so and keeps what was chosen; nothing new can be chosen', async () => {
    const id = await service('Yoga');
    await db.appointment.update({where: {id}, data: {membersOnly: true, memberPlans: [{key: 'club-old', name: 'Old club'}]}});
    const key = vars.SITE_KEY;
    delete vars.SITE_KEY;
    try {
      const plans = await owner.get('/site-api/member-booking/plans');
      expect(plans.status).toBe(200);
      expect(plans.json).toMatchObject({plans: [], unavailable: expect.stringContaining('aren’t set up'), ownProvider: false});
      const kept = await edit(id, {members: {plans: ['club-old'], only: true, free: false, visits: null}});
      expect(kept.status, JSON.stringify(kept.json)).toBe(200);
      expect(kept.json.appointment).toMatchObject({members: {plans: [{key: 'club-old', name: 'Old club'}], only: true}});
      const added = await edit(id, {members: {plans: ['club-old', 'club-month'], only: true}});
      expect([added.status, (added.json.fields as Record<string, string>).members]).toEqual([422, expect.stringContaining('can’t be read')]);
    } finally {
      vars.SITE_KEY = key;
    }
    expect((await owner.get('/site-api/member-booking/plans')).json).toEqual({plans: [
      {key: 'club-month', name: 'Club', amountCents: 3000, currency: 'GBP', interval: 'month'},
      {key: 'club-year', name: 'Club, a year', amountCents: 3000, currency: 'GBP', interval: 'year'},
    ], unavailable: null, ownProvider: false});
    // No longer sold, still theirs to keep beside a new one.
    expect((await edit(id, {members: {plans: ['club-old', 'club-month'], only: true}})).status).toBe(200);
    await useStripe();
    expect((await owner.get('/site-api/member-booking/plans')).json).toMatchObject({ownProvider: true});
    expect((await member.get('/site-api/member-booking/plans')).status).toBe(403);
  });

  it('changes nothing until it is turned on, and checks what is chosen', async () => {
    const id = await service('Yoga');
    expect(((await guest().get('/site-api/appointments/yoga')).json.appointment as Record<string, unknown>).members).toBeNull();
    const booked = await book(person(), guest());
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    expect(booked.json.booking).toMatchObject({fromMembership: false});
    for (const members of [{only: true, plans: []}, {only: true, plans: ['short-20']}, {only: true, plans: ['nope']}, {only: true, plans: ['No Key']}, {...FREE, visits: 0}, {...FREE, visits: 100}, {...FREE, visits: 1.5}, {only: true, plans: Array.from({length: 11}, (_, i) => `p-${i}`)}]) {
      const refused = await edit(id, {members});
      expect([refused.status, Object.keys(refused.json.fields as object)], JSON.stringify(members)).toEqual([422, ['members']]);
    }
    expect((await member.request('PATCH', `/site-api/appointments/manage/${id}`, {members: ONLY})).status).toBe(403);
    expect((await edit(id, {members: ONLY})).json.appointment).toMatchObject({members: {plans: [{key: 'club-month', name: 'Club'}], only: true, free: false, visits: null}});
    // The page still opens, with the names and never the keys.
    expect((await guest().get('/site-api/appointments/yoga')).json.appointment).toMatchObject({members: {only: true, free: false, plans: ['Club']}, guestBookingAllowed: false});
    // An edit of something else keeps it; null takes it off.
    expect((await edit(id, {description: 'Bring a mat'})).json.appointment).toMatchObject({members: {only: true}});
    expect((await edit(id, {members: null})).json.appointment).toMatchObject({members: null});
    expect((await book({...person(), start: slot(11)}, guest())).status).toBe(201);
  });

  it('members only: everybody else is refused on every way to book, staff still book by hand', async () => {
    const id = await service('Yoga', {members: ONLY, holdMin: 10, waitMin: 60, connectNow: true, seriesMax: 4});
    // Of the same members: may be added. For everybody: not beside a service for members.
    const [deep, open] = [await service('Deep yoga', {members: ONLY}), await service('Stretch')];
    expect((await edit(id, {combos: [deep, open]})).status).toBe(200);
    await join({userId: me});
    const page = (await guest().get('/site-api/appointments/yoga')).json.appointment as {combos: {slug: string}[]; connectNow: boolean};
    expect([page.combos.map(c => c.slug), page.connectNow]).toEqual([['deep-yoga'], false]);

    const wait = (by: Browser) => by.post('/site-api/waiting-list', {appointment: 'yoga', name: 'Gina', email: 'gina@example.test', timezone: 'UTC', from: day(2), until: day(3)});
    const hold = (by: Browser) => by.post('/site-api/bookings/hold', {appointment: 'yoga', start: slot(), duration: null, hold: null});
    const repeat = {repeat: {every: 'WEEK', starts: [slot(), slot(10, 9)]}};
    expect(said(await book(person(), guest()))).toEqual([401, 'sign_in_required']);
    expect(said(await hold(guest()))).toEqual([401, 'sign_in_required']);
    expect(said(await wait(guest()))).toEqual([401, 'sign_in_required']);
    for (const over of [{}, repeat, {extras: ['deep-yoga']}, {member: true}]) expect(said(await book(over, other)), JSON.stringify(over)).toEqual([403, 'members_only']);
    expect(said(await hold(other))).toEqual([403, 'members_only']);
    expect(said(await wait(other))).toEqual([403, 'members_only']);
    // No session travels into another website's frame.
    expect(said(await guest().post('/site-api/embed-bookings', {appointment: 'yoga', start: slot(), timezone: 'UTC', answers: {}, ...person()}))).toEqual([409, 'open_site']);
    expect(said(await other.post('/site-api/embed-bookings/hold', {appointment: 'yoga', start: slot(), duration: null, hold: null}))).toEqual([401, 'sign_in_required']);
    // "Talk now" asks for no sign-in, so a service for members doesn't offer it.
    expect((await other.post('/site-api/connect/requests', {appointment: 'yoga', name: 'Otto', email: 'member@example.test', timezone: 'UTC'})).status).toBe(404);
    expect((await guest().get('/site-api/connect/available?appointment=yoga')).json).toEqual({available: false});
    expect([await db.booking.count(), await db.slotHold.count(), await db.waitlistEntry.count()]).toEqual([0, 0, 0]);

    const kept = await hold(member);
    expect(kept.json).toMatchObject({hold: expect.any(String)});
    expect(said(await wait(member))[0]).not.toBe(403);
    await db.$executeRaw`DELETE FROM "booking_attempts"`;
    for (const [i, over] of [{hold: kept.json.hold}, {...repeat, start: slot(12), repeat: {every: 'WEEK', starts: [slot(12), slot(12, 9)]}}, {start: slot(14), extras: ['deep-yoga']}].entries()) {
      const done = await book(over);
      expect(done.status, `${i} ${JSON.stringify(done.json)}`).toBe(201);
    }
    expect(await db.booking.count()).toBe(5);
    const byHand = await owner.request('POST', '/site-api/bookings/admin', {appointmentId: id, start: slot(18), timezone: 'UTC', location: 0, ...person()}, {'idempotency-key': crypto.randomUUID()});
    expect(byHand.status, JSON.stringify(byHand.json)).toBe(201);
    // Their own booking stays theirs after the membership ended.
    await db.membership.deleteMany({});
    const own = await db.booking.findFirstOrThrow({where: {userId: me, startsAt: slot()}, select: {id: true}});
    expect((await member.post(`/site-api/bookings/mine/${own.id}/cancel`, {})).status).toBe(200);
    expect(said(await book({start: slot(20)}))).toEqual([403, 'members_only']);
  });

  it('a visit that has passed isn’t moved into a new one, and the waiting list skips who is no member any more', async () => {
    const id = await service('Yoga', {members: ONLY, movePastDays: 7, waitMin: 60});
    await join();
    expect((await book()).status).toBe(201);
    const {id: booking} = await last();
    const went = new Date(Date.now() - DAY);
    await db.booking.update({where: {id: booking}, data: {startsAt: went, endsAt: new Date(went.getTime() + 30 * 60_000)}});
    expect((await member.post(`/site-api/bookings/mine/${booking}/reschedule`, {start: slot(14), timezone: 'UTC'})).status).toBe(409);
    await edit(id, {members: null});
    // Nor while the service is paused.
    await db.appointment.update({where: {id}, data: {paused: true}});
    expect((await member.post(`/site-api/bookings/mine/${booking}/reschedule`, {start: slot(14), timezone: 'UTC'})).status).toBe(409);
    await db.appointment.update({where: {id}, data: {paused: false}});
    expect((await member.post(`/site-api/bookings/mine/${booking}/reschedule`, {start: slot(14), timezone: 'UTC'})).status).toBe(200);
    await edit(id, {members: ONLY});
    const days = {fromDate: new Date(slot().slice(0, 10)), untilDate: new Date(slot().slice(0, 10)), timezone: 'UTC'};
    await db.waitlistEntry.createMany({data: [{appointmentId: id, name: 'Other', email: 'other@example.test', ...days}, {appointmentId: id, name: 'Member', email: 'member@example.test', ...days}]});
    expect(await offerTimes(db, id)).toBe(1);
    expect((await db.waitlistEntry.findMany({orderBy: {id: 'asc'}, select: {offers: true}})).map(e => e.offers)).toEqual([0, 1]);
  });

  it('members only: a visit isn’t moved past the end of the membership, unless another one still runs then', async () => {
    await service('Yoga', {members: ONLY});
    const {id: owned} = await join();
    expect((await book()).status).toBe(201);
    const {id: booking} = await last();
    const move = (start: string) => member.post(`/site-api/bookings/mine/${booking}/reschedule`, {start, timezone: 'UTC'});
    await db.membership.update({where: {id: owned}, data: {accessEndsAt: new Date(slot(0, 5))}});
    expect(said(await move(slot(10, 6)))).toEqual([409, 'membership_ends']);
    expect((await move(slot(10, 4))).status).toBe(200);
    await join();
    expect((await move(slot(10, 6))).status).toBe(200);
  });

  it('members only and paid: a stranger never gets to a checkout, a member pays the price', async () => {
    await service('Yoga', {members: ONLY, priceKeys: ['short-20']});
    expect(said(await book({}, other))).toEqual([403, 'members_only']);
    expect(said(await book(person(), guest()))).toEqual([401, 'sign_in_required']);
    expect([money.started, await db.booking.count()]).toEqual([0, 0]);
    await join();
    // Not included in it: said, not booked free by mistake.
    expect(said(await book({member: true}))).toEqual([409, 'membership_unavailable']);
    expect((await book()).json.checkout).toMatchObject({id: expect.any(String)});
    expect(await last()).toMatchObject({status: 'PENDING_PAYMENT', priceKey: 'short-20', membershipUseId: null});
  });

  it('a membership is theirs by account, or by a verified address; past due keeps it, cancelled until its end', async () => {
    const id = await service('Yoga', {members: ONLY});
    expect(await mine()).toEqual({member: false, included: null});
    const {id: owned} = await join({userId: null, email: 'member@example.test'});
    expect([await mine(), await mine(other)]).toEqual([{member: true, included: null}, {member: false, included: null}]);
    // Anybody can type an address: not theirs until it is verified.
    await db.user.update({where: {id: me}, data: {emailVerifiedAt: null}});
    expect(await mine()).toEqual({member: false, included: null});
    await db.membership.update({where: {id: owned}, data: {userId: me}});
    for (const status of ['active', 'trialing', 'past_due', 'canceled', 'incomplete', 'unpaid']) {
      for (const accessEndsAt of [null, new Date(Date.now() - DAY), new Date(Date.now() + DAY)]) {
        await db.membership.update({where: {id: owned}, data: {status, accessEndsAt}});
        expect(((await mine()) as {member: boolean}).member, `${status} ${accessEndsAt}`).toBe(grantsAccess(status, accessEndsAt));
      }
    }
    await db.membership.update({where: {id: owned}, data: {status: 'active', priceKey: 'club-year'}});
    expect(await mine()).toEqual({member: false, included: null});
    expect((await guest().get('/site-api/member-booking/mine?appointment=yoga')).status).toBe(401);
    await edit(id, {members: null});
    expect(await mine()).toEqual({member: false, included: null});
  });

  it('included every time: booked at once with nothing to pay, and said as what it is', async () => {
    await service('Yoga', {members: FREE, priceKeys: ['short-20']});
    await join();
    expect(await mine()).toEqual({member: true, included: {left: null}});
    expect(said(await book({member: true}, other))).toEqual([403, 'members_only']);
    expect(said(await book({member: true, ...person()}, guest()))).toEqual([401, 'sign_in_required']);
    emails.length = 0;
    const done = await book({member: true});
    expect(done.status, JSON.stringify(done.json)).toBe(201);
    expect(done.json).toMatchObject({checkout: null, booking: {status: 'CONFIRMED', fromMembership: true, fromPackage: false, toPay: null}});
    const row = await last();
    expect(row).toMatchObject({status: 'CONFIRMED', priceKey: null, checkoutId: null, dueMinor: null, membershipUseId: expect.any(Number)});
    expect([money.started, await used()]).toEqual([0, [1]]);
    expect((await owner.get(`/site-api/bookings/admin/${row.id}`)).json.booking).toMatchObject({fromMembership: true, priceKey: null, due: null});
    expect(emails.some(e => e.to === 'member@example.test' && JSON.stringify(e).includes('Included in your membership.'))).toBe(true);
    // Without asking for it, the normal price as before.
    expect((await book({start: slot(11)})).json.checkout).toMatchObject({id: expect.any(String)});
    // A host who cancels owes nothing.
    expect((await owner.post(`/site-api/bookings/admin/${row.id}/cancel`, {})).status).toBe(200);
    expect(await db.booking.findUniqueOrThrow({where: {id: row.id}, select: {status: true, needsRefund: true}})).toEqual({status: 'CANCELLED', needsRefund: false});
    expect(await used()).toEqual([0]);
  });

  it('the last included slot goes to one of ten bookings at once, by two accounts on one membership', async () => {
    await service('Yoga', {members: {...FREE, visits: 2}, priceKeys: ['short-20'], capacity: 20});
    await join({email: 'other@example.test'});
    expect((await book({member: true, start: slot(1)})).status).toBe(201);
    await db.$executeRaw`DELETE FROM "booking_attempts"`;
    const all = await Promise.all(Array.from({length: 10}, (_, i) => book({member: true, start: slot(i + 2)}, i % 2 ? member : other)));
    expect(all.map(r => r.status).sort(), JSON.stringify(all.map(r => r.json.error))).toEqual([201, ...Array<number>(9).fill(409)]);
    expect(new Set(all.filter(r => r.status === 409).map(r => r.json.error))).toEqual(new Set(['membership_unavailable']));
    expect([await used(), await db.booking.count({where: {membershipUseId: {not: null}}})]).toEqual([[2], 2]);
    expect(await mine()).toEqual({member: true, included: {left: 0}, until: expect.any(String)});
    // Used up: the normal price.
    await db.$executeRaw`DELETE FROM "booking_attempts"`;
    expect((await book({start: slot(20)})).json.checkout).toMatchObject({id: expect.any(String)});
  });

  it('the same attempt sent twice takes one slot, and a time that is gone takes none', async () => {
    await service('Yoga', {members: {...FREE, visits: 1}, priceKeys: ['short-20']});
    await join();
    const key = crypto.randomUUID();
    const send = () => member.request('POST', '/site-api/bookings', {appointment: 'yoga', start: slot(), timezone: 'UTC', answers: {}, member: true}, {'idempotency-key': key});
    expect((await Promise.all([send(), send()])).map(r => r.status)).toEqual([201, 201]);
    // Asked again after the last slot went: the first answer, not "used up".
    expect((await send()).status).toBe(201);
    expect([await used(), await db.booking.count()]).toEqual([[1], 1]);
    await join({userId: await userId('other@example.test')});
    expect(said(await book({member: true}, other))).toEqual([409, 'slot_unavailable']);
    expect(await used()).toEqual([1]);
  });

  it('counts by month; cancelling in time gives it back once, moving keeps it, a no-show doesn’t', async () => {
    await service('Yoga', {members: {...FREE, visits: 1}, priceKeys: ['short-20']});
    const {id: owned} = await join();
    await book({member: true});
    const first = await last();
    expect((await member.post(`/site-api/bookings/mine/${first.id}/reschedule`, {start: slot(15)})).status).toBe(200);
    expect([(await last()).membershipUseId, await used()]).toEqual([first.membershipUseId, [1]]);
    expect(said(await book({member: true, start: slot(12)}))).toEqual([409, 'membership_unavailable']);
    await Promise.all([1, 2].map(() => member.post(`/site-api/bookings/mine/${first.id}/cancel`, {})));
    expect([await used(), (await last()).needsRefund]).toEqual([[0], false]);
    expect((await book({member: true, start: slot(12)})).status).toBe(201);
    const second = await last();

    // A month later: a new count. What is cancelled now goes back to the month it came from.
    await db.$executeRaw`UPDATE "membership_uses" SET "period_end" = "period_end" - interval '1 month' WHERE "membership_id" = ${owned}`;
    expect(await mine()).toEqual({member: true, included: {left: 1}, until: expect.any(String)});
    expect((await book({member: true, start: slot(13)})).status).toBe(201);
    expect(await used()).toEqual([1, 1]);
    expect((await member.post(`/site-api/bookings/mine/${second.id}/cancel`, {})).status).toBe(200);
    expect(await used()).toEqual([0, 1]);
    expect(await mine()).toEqual({member: true, included: {left: 0}, until: expect.any(String)});

    // Too late to cancel, and then they don't come: used.
    const missed = await db.booking.findFirstOrThrow({where: {status: 'CONFIRMED'}, select: {id: true}});
    await db.booking.update({where: {id: missed.id}, data: {startsAt: new Date(Date.now() - 45 * 60_000), endsAt: new Date(Date.now() - 15 * 60_000)}});
    expect((await member.post(`/site-api/bookings/mine/${missed.id}/cancel`, {})).status).toBe(409);
    expect((await owner.post(`/site-api/bookings/admin/${missed.id}/no-show`, {})).status).toBe(200);
    expect(await used()).toEqual([0, 1]);
  });

  it('a cancelled group session gives everybody’s slot back', async () => {
    await service('Yoga', {members: {...FREE, visits: 3}, priceKeys: ['short-20'], capacity: 5});
    await join();
    await join({userId: await userId('other@example.test')});
    for (const by of [member, other]) expect((await book({member: true}, by)).status).toBe(201);
    expect(await used()).toEqual([1, 1]);
    expect((await owner.post(`/site-api/bookings/admin/${(await last()).id}/cancel-session`, {})).json).toMatchObject({cancelled: 2});
    expect(await used()).toEqual([0, 0]);
  });

  it('a template’s copies follow it', async () => {
    const made = await owner.post('/site-api/appointments/manage', {title: 'Class', durationMin: 30, timezone: 'UTC', isTemplate: true, weeklyHours: [{weekday: 1, start: '09:00', end: '17:00'}], members: ONLY});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const {id} = made.json.appointment as {id: number};
    expect((await owner.request('PUT', `/site-api/admin/users/${me}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const shared = await owner.request('PUT', `/site-api/templates/${id}`, {locks: ['rules'], groupId: null, forGroup: false, hostIds: [me], startLive: true});
    expect(shared.status, JSON.stringify(shared.json)).toBe(200);
    const copy = () => db.appointment.findFirstOrThrow({where: {templateId: id}, select: {memberPlans: true, membersOnly: true, memberFree: true, memberVisits: true}});
    expect(await copy()).toEqual({memberPlans: [{key: 'club-month', name: 'Club'}], membersOnly: true, memberFree: false, memberVisits: null});
    expect((await edit(id, {members: {...FREE, visits: 4}})).status).toBe(200);
    expect(await copy()).toMatchObject({membersOnly: false, memberFree: true, memberVisits: 4});
  });
});
