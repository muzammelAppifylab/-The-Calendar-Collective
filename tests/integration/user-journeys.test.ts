import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {rollupDays} from '../../src/server/analytics';
import {settleBookingPayment} from '../../src/server/payments-hooks';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The gaps of docs/USER-JOURNEY-AUDIT.md, against a real Postgres: the owner's own emails, a service that changes hands
 * or moves, a no-show undone, a whole session cancelled, a host writing to a client, a hold left at the checkout, a
 * hidden service, and a client's own list.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Record<string, unknown> = {}) => ({title: 'Haircut', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', visibility: 'PUBLIC', weeklyHours: allWeek, questions: [], ...over});
const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
const SARA = 'sara@example.test';
const BOB = 'bob@example.test';
const MARIA = 'maria@example.test';

let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const mailTo = (to: string, subject = '') => emails.filter(e => e.to === to && e.subject?.startsWith(subject));

describe.skipIf(!DATABASE_URL)('user journeys (integration, real Postgres)', () => {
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
      await signedIn(app, SARA, undefined, '203.0.113.3'),
      await signedIn(app, BOB, undefined, '203.0.113.4'),
      await signedIn(app, 'member@example.test', undefined, '203.0.113.5'),
    ];
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const role = await db.role.upsert({where: {slug: 'stylist'}, create: {slug: 'stylist', name: 'stylist'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: OWN}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    [saraId, bobId] = [await userId(SARA), await userId(BOB)];
    await db.userRole.createMany({data: [saraId, bobId].map(id => ({userId: id, roleId: role.id}))});
    await db.platformSetting.updateMany({data: {ownerEmail: null, privacyUrl: null, contactEmail: null, contactPhone: null}});
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', service({hostId: saraId, ...over}));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const book = (who: Browser, over: Record<string, unknown> = {}) =>
    who.post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: MARIA, answers: {}, ...over});
  const booked = async (over: Record<string, unknown> = {}, who = visitor()) => {
    const res = await book(who, over);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const row = (id: number) => db.booking.findUniqueOrThrow({where: {id}});
  const edit = (id: number, body: Record<string, unknown>) => admin.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  /** As if it started an hour ago. */
  const started = async (id: number) => {
    const startsAt = new Date(Date.now() - 3_600_000);
    await db.booking.update({where: {id}, data: {startsAt, endsAt: new Date(Date.now() + 60_000), lastNotice: `confirmed:${startsAt.getTime()}`}});
  };

  describe('the site owner hosts', () => {
    const ownerId = async () => (await db.user.findFirstOrThrow({where: {platformOwnerId: {not: null}}, select: {id: true}})).id;

    it('their booking emails go to the address they gave, else the contact address, else nowhere', async () => {
      await make({hostId: await ownerId()});
      await booked({start: slot(9)});
      expect(emails.filter(e => e.subject?.startsWith('New booking'))).toHaveLength(0);

      expect((await admin.request('PUT', '/site-api/booking-settings', {contactEmail: 'hello@example.test'})).status).toBe(200);
      await booked({start: slot(11), email: 'two@example.test'});
      expect(mailTo('hello@example.test', 'New booking')).toHaveLength(1);

      expect((await admin.request('PUT', '/site-api/booking-settings', {ownerEmail: 'boss@example.test'})).status).toBe(200);
      await booked({start: slot(13), email: 'three@example.test'});
      expect(mailTo('boss@example.test', 'New booking')).toHaveLength(1);
      expect(JSON.stringify(emails)).not.toContain('owner.invalid');
      // "Site owner" is nobody's name.
      expect(mailTo('three@example.test', 'Confirmed')[0]!.text).not.toContain('With:');
    });

    it('the address is never public, and only for who may change the settings', async () => {
      await admin.request('PUT', '/site-api/booking-settings', {ownerEmail: 'boss@example.test'});
      expect(JSON.stringify((await visitor().get('/site-api/booking-settings')).json)).not.toContain('boss@');
      expect((await admin.get('/site-api/booking-settings/owner')).json).toEqual({ownerEmail: 'boss@example.test', tellNoTimes: false});
      expect((await sara.get('/site-api/booking-settings/owner')).status).toBe(403);
      expect((await visitor().get('/site-api/booking-settings/owner')).status).toBe(401);
      expect((await admin.request('PUT', '/site-api/booking-settings', {ownerEmail: 'nope'})).status).toBe(422);
    });
  });

  it('the owner’s name shows once they give it, never “Site owner”', async () => {
    const ownerId = (await db.user.findFirstOrThrow({where: {platformOwnerId: {not: null}}, select: {id: true}})).id;
    await make({hostId: ownerId});
    const page = async () => ((await visitor().get('/site-api/appointments/haircut')).json.appointment as {host: unknown}).host;
    expect(await page()).toBeNull();
    expect(JSON.stringify((await visitor().get('/site-api/services')).json)).not.toContain('Site owner');
    expect((await owner.request('PATCH', '/site-api/auth/me', {name: 'Olivia'})).status).toBe(200);
    expect(await page()).toEqual({name: 'Olivia'});
  });

  it('a privacy policy link: https only, public', async () => {
    for (const bad of ['http://example.com/privacy', 'javascript:alert(1)', 'https://user:pw@example.com', 'privacy']) {
      expect((await admin.request('PUT', '/site-api/booking-settings', {privacyUrl: bad})).status, bad).toBe(422);
    }
    expect((await admin.request('PUT', '/site-api/booking-settings', {privacyUrl: 'https://example.com/privacy'})).status).toBe(200);
    expect((await visitor().get('/site-api/booking-settings')).json.settings).toMatchObject({privacyUrl: 'https://example.com/privacy'});
  });

  it('the client reads who they meet: the answer, the emails, their link', async () => {
    await db.user.update({where: {id: saraId}, data: {name: 'Sara Ahmed'}});
    await make();
    const res = await book(visitor());
    expect((res.json.booking as {host: string}).host).toBe('Sara Ahmed');
    const mail = mailTo(MARIA, 'Confirmed')[0]!;
    expect(mail.text).toContain('With: Sara Ahmed');
    const token = /\/book\/manage\/([A-Za-z0-9_-]{43})\//.exec(mail.path ?? mail.text ?? '')![1];
    expect(((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking as {host: string}).host).toBe('Sara Ahmed');
    // The host gets a link for their own calendar.
    expect(mailTo(SARA, 'New booking')[0]!.text).toContain('calendar.google.com');
  });

  it('a service’s new host: everybody is told, once', async () => {
    const id = await make();
    const made = await booked();
    expect((await admin.get(`/site-api/appointments/manage/${id}/upcoming`)).json).toEqual({bookings: 1});
    emails.length = 0;
    expect((await edit(id, {hostId: bobId})).status).toBe(200);
    expect((await row(made)).hostId).toBe(bobId);
    expect(mailTo(MARIA, 'Your host has changed')).toHaveLength(1);
    expect(mailTo(BOB, 'Now yours')).toHaveLength(1);
    expect(mailTo(SARA, 'No longer yours')).toHaveLength(1);
    expect((await row(made)).handedFromHostId).toBeNull();
    expect((await bob.get(`/site-api/appointments/manage/${id}/upcoming`)).status).toBe(200);
    expect((await sara.get(`/site-api/appointments/manage/${id}/upcoming`)).status).toBe(404);
  });

  describe('a place that changes', () => {
    const at = (value: string) => [{kind: 'IN_PERSON', value}];

    it('the service moves: its bookings are offered the new address, and only the client is emailed', async () => {
      const id = await make({locations: at('1 Old Street')});
      const made = await booked();
      const saved = await edit(id, {locations: at('2 New Street')});
      expect(saved.json.places).toEqual([{kind: 'IN_PERSON', from: ['1 Old Street'], to: '2 New Street', bookings: 1}]);
      expect((await row(made)).locationValue).toBe('1 Old Street');
      emails.length = 0;
      const change = {kind: 'IN_PERSON', from: ['1 Old Street']};
      expect((await bob.post(`/site-api/appointments/manage/${id}/places`, change)).status).toBe(404);
      expect((await admin.post(`/site-api/appointments/manage/${id}/places`, change)).json).toEqual({changed: 1});
      expect((await row(made)).locationValue).toBe('2 New Street');
      expect(mailTo(MARIA, 'New address')[0]!.text).toContain('Where: 2 New Street');
      expect(mailTo(SARA)).toHaveLength(0);
      expect((await row(made)).placeChanged).toBe(0);
      expect((await admin.post(`/site-api/appointments/manage/${id}/places`, change)).json).toEqual({changed: 0});
      // Another save of the same thing has nothing to offer.
      expect((await edit(id, {locations: at('2 New Street')})).json.places).toEqual([]);
    });

    it('one booking: the client and the host are told; checked, and only its own staff', async () => {
      await make({locations: [{kind: 'LINK', value: 'https://meet.example.com/sara'}]});
      const made = await booked();
      emails.length = 0;
      const put = (who: Browser, value: unknown) => who.request('PUT', `/site-api/bookings/admin/${made}/place`, {value});
      expect((await put(sara, 'http://meet.example.com/x')).status).toBe(422);
      expect((await put(bob, 'https://meet.example.com/x')).status).toBe(404);
      expect((await put(sara, 'https://meet.example.com/x')).status).toBe(200);
      expect(mailTo(MARIA, 'New joining link')[0]!.text).toContain('https://meet.example.com/x');
      expect(mailTo(SARA, 'New joining link')).toHaveLength(1);
      expect(emails).toHaveLength(2);
    });

    it('handing over with the new host’s own link sends one email with that link', async () => {
      await make({locations: [{kind: 'LINK', value: 'https://meet.example.com/sara'}]});
      await make({title: 'Shave', hostId: bobId}); // he hosts here
      const made = await booked();
      emails.length = 0;
      expect((await admin.post(`/site-api/bookings/admin/${made}/move`, {hostId: bobId, place: 'nope'})).status).toBe(422);
      const moved = await admin.post(`/site-api/bookings/admin/${made}/move`, {hostId: bobId, place: 'https://meet.example.com/bob'});
      expect(moved.status, JSON.stringify(moved.json)).toBe(200);
      expect(mailTo(MARIA)).toHaveLength(1);
      expect(mailTo(MARIA, 'Your host has changed')[0]!.text).toContain('https://meet.example.com/bob');
      expect(await row(made)).toMatchObject({hostId: bobId, placeChanged: 0, handedFromHostId: null});
    });
  });

  describe('a no-show marked by mistake', () => {
    it('is undone: confirmed again, the client told, the statistics put right', async () => {
      await make({notifyNoShow: true});
      const made = await booked();
      await started(made);
      expect((await sara.post(`/site-api/bookings/admin/${made}/attended`)).status).toBe(200); // confirmed already: nothing to do
      expect((await sara.post(`/site-api/bookings/admin/${made}/no-show`)).status).toBe(200);
      expect(mailTo(MARIA, 'We missed you')).toHaveLength(1);
      await rollupDays(db, today(), today());
      const noShows = async () => (await db.bookingDailyStat.findMany({select: {noShow: true}})).reduce((n, s) => n + s.noShow, 0);
      expect(await noShows()).toBeGreaterThan(0);

      emails.length = 0;
      expect((await bob.post(`/site-api/bookings/admin/${made}/attended`)).status).toBe(404);
      expect((await sara.post(`/site-api/bookings/admin/${made}/attended`)).status).toBe(200);
      expect(await row(made)).toMatchObject({status: 'CONFIRMED', noShowAt: null});
      expect(await noShows()).toBe(0);
      expect(emails.map(e => [e.to, e.subject])).toEqual([[MARIA, 'Our mistake: Haircut']]);
      // Marked again: a new version, told again.
      emails.length = 0;
      expect((await sara.post(`/site-api/bookings/admin/${made}/no-show`)).status).toBe(200);
      expect((await row(made)).status).toBe('NO_SHOW');
      expect(mailTo(MARIA, 'We missed you')).toHaveLength(1);
    });

    it('is undone also when the client has booked again since', async () => {
      await make();
      const made = await booked();
      await started(made);
      await sara.post(`/site-api/bookings/admin/${made}/no-show`);
      const next = await booked({start: slot(15)});
      expect((await sara.post(`/site-api/bookings/admin/${made}/attended`)).status).toBe(200);
      expect([(await row(made)).status, (await row(next)).status]).toEqual(['CONFIRMED', 'CONFIRMED']);
    });

    it('sends nothing when the client was never told', async () => {
      await make({notifyNoShow: false});
      const made = await booked();
      await started(made);
      await sara.post(`/site-api/bookings/admin/${made}/no-show`);
      emails.length = 0;
      expect((await sara.post(`/site-api/bookings/admin/${made}/attended`)).status).toBe(200);
      expect(emails).toHaveLength(0);
    });
  });

  it('a host hears of a cancellation even where clients are not emailed about it', async () => {
    await make({notifyCancelled: false});
    const made = await booked({email: undefined}, member);
    emails.length = 0;
    expect((await member.post(`/site-api/bookings/mine/${made}/cancel`)).status).toBe(200);
    expect(emails.map(e => e.to)).toEqual([SARA]);
  });

  it('a whole group session is cancelled at once, other times stay', async () => {
    await make({capacity: 5});
    const [a, b] = [await booked(), await booked({email: 'two@example.test'})];
    const other = await booked({email: 'three@example.test', start: slot(15)});
    // Still at the checkout.
    const unpaid = await booked({email: 'four@example.test'});
    await db.booking.update({where: {id: unpaid}, data: {status: 'PENDING_PAYMENT', holdExpiresAt: new Date(Date.now() + 1_500_000), checkoutId: 'pcs_x', confirmationSentAt: null}});
    emails.length = 0;
    expect((await bob.post(`/site-api/bookings/admin/${a}/cancel-session`, {reason: 'Ill'})).status).toBe(404);
    expect((await sara.post(`/site-api/bookings/admin/${a}/cancel-session`, {reason: 'Ill'})).json).toMatchObject({cancelled: 3});
    expect(await row(unpaid)).toMatchObject({status: 'CANCELLED', cancelReason: 'host', needsRefund: false});
    // Paid all the same: never confirmed on a session that is off.
    expect(await settleBookingPayment(db, unpaid, 'pcs_x')).toBe(false);
    expect(await row(unpaid)).toMatchObject({status: 'CANCELLED', needsRefund: true});
    expect([(await row(a)).status, (await row(b)).status, (await row(other)).status]).toEqual(['CANCELLED', 'CANCELLED', 'CONFIRMED']);
    expect(mailTo(MARIA, 'Cancelled')).toHaveLength(1);
    expect(mailTo('two@example.test', 'Cancelled')).toHaveLength(1);
    // The host hears of the session once, with everybody on it.
    const toHost = mailTo(SARA, 'Cancelled');
    expect(toHost).toHaveLength(1);
    expect(toHost[0]!.text).toMatch(/for everybody, 3 bookings/);
    expect((await sara.post(`/site-api/bookings/admin/${a}/cancel-session`)).status).toBe(409);
    expect((await book(visitor())).status).toBe(201);
  });

  it('a one-to-one booking has no session to cancel', async () => {
    await make();
    const made = await booked();
    expect((await sara.post(`/site-api/bookings/admin/${made}/cancel-session`)).status).toBe(404);
  });

  it('a host writes to a client without seeing the address, and nothing they wrote is kept', async () => {
    await make();
    const made = await booked();
    emails.length = 0;
    const say = (who: Browser, message: string) => who.post(`/site-api/bookings/admin/${made}/message`, {message});
    expect((await say(sara, ' ')).status).toBe(422);
    expect((await say(sara, 'x'.repeat(2001))).status).toBe(422);
    expect((await say(bob, 'Hi')).status).toBe(404);
    expect((await say(member, 'Hi')).status).toBe(403);
    const sent = await say(sara, 'Please bring <b>photos</b>.');
    expect([sent.status, sent.json]).toEqual([200, {ok: true}]);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.to).toBe(MARIA);
    expect(JSON.stringify(await db.auditEvent.findMany({where: {action: 'booking_message_sent'}, select: {meta: true}}))).not.toContain('photos');
  });

  describe('a hold left at the checkout', () => {
    const hold = async (id: number) => {
      const until = new Date(Date.now() + 25 * 60_000);
      await db.booking.update({where: {id}, data: {status: 'PENDING_PAYMENT', holdExpiresAt: until, checkoutId: `pcs_${id}`, confirmationSentAt: null, email: null}});
      await db.bookingHost.updateMany({where: {bookingId: id}, data: {holdUntil: until}});
    };

    it('its own client books again at once, the same time or another', async () => {
      await make();
      const first = await booked({email: undefined}, member);
      await hold(first);
      const again = await booked({email: undefined}, member);
      expect(await row(first)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_timeout'});
      await hold(again);
      expect((await book(member, {email: undefined, start: slot(14)})).status).toBe(201);
      expect((await row(again)).status).toBe('CANCELLED');
    });

    it('its payment coming through after all confirms it, and the second hold is let go', async () => {
      await make();
      const first = await booked({email: undefined}, member);
      await hold(first);
      const again = await booked({email: undefined, start: slot(14)}, member);
      await hold(again);
      expect(await settleBookingPayment(db, first, `pcs_${first}`)).toBe(true);
      expect(await row(first)).toMatchObject({status: 'CONFIRMED', needsRefund: false});
      expect(await row(again)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_timeout'});
      // Paid too: they have their booking, this one is a refund.
      expect(await settleBookingPayment(db, again, `pcs_${again}`)).toBe(false);
      expect(await row(again)).toMatchObject({status: 'CANCELLED', needsRefund: true});
      expect((await row(first)).status).toBe('CONFIRMED');
    });

    it('its payment coming too late, the time gone to somebody else, leaves the second hold alone', async () => {
      await make();
      const first = await booked({email: undefined}, member);
      await hold(first);
      const again = await booked({email: undefined, start: slot(14)}, member);
      await hold(again);
      await booked();
      expect(await settleBookingPayment(db, first, `pcs_${first}`)).toBe(false);
      expect(await row(first)).toMatchObject({status: 'CANCELLED', needsRefund: true});
      expect((await row(again)).status).toBe('PENDING_PAYMENT');
      expect(await settleBookingPayment(db, again, `pcs_${again}`)).toBe(true);
    });

    it('nobody else’s booking touches it', async () => {
      await make();
      const first = await booked({email: undefined}, member);
      await hold(first);
      expect((await book(visitor())).status).toBe(409);
      expect((await book(visitor(), {start: slot(14)})).status).toBe(201);
      expect((await row(first)).status).toBe('PENDING_PAYMENT');
    });

    it('can be let go even inside the cancellation limit', async () => {
      await make({cancelCutoffMin: 10_000});
      const first = await booked({email: undefined}, member);
      expect((await member.post(`/site-api/bookings/mine/${first}/cancel`)).status).toBe(409);
      await hold(first);
      expect((await member.post(`/site-api/bookings/mine/${first}/cancel`)).status).toBe(200);
      expect((await row(first)).cancelReason).toBe('payment_timeout');
    });
  });

  it('a hidden service takes no new bookings, but staff still move the ones it has', async () => {
    const id = await make();
    const made = await booked();
    expect((await edit(id, {status: 'DRAFT'})).status).toBe(200);
    expect((await book(visitor(), {email: 'new@example.test', start: slot(12)})).status).toBe(404);
    expect((await sara.get(`/site-api/bookings/admin/${made}/slots?from=${addDays(today(), 3)}&to=${addDays(today(), 3)}&tz=UTC`)).status).toBe(200);
    expect((await sara.post(`/site-api/bookings/admin/${made}/move`, {start: slot(15, 3)})).status).toBe(200);
    expect((await row(made)).startsAt.toISOString()).toBe(slot(15, 3));
    expect((await visitor().get('/site-api/appointments/haircut')).status).toBe(404);
  });

  it('a client’s own list: the next one first, the past ones apart, with the way in', async () => {
    await make({allowRepeat: true, locations: [{kind: 'LINK', value: 'https://meet.example.com/sara'}]});
    const later = await booked({email: undefined, start: slot(15)}, member);
    const sooner = await booked({email: undefined, start: slot(9)}, member);
    const gone = await booked({email: undefined, start: slot(12)}, member);
    await member.post(`/site-api/bookings/mine/${gone}/cancel`);
    const ids = async (when: string) => ((await member.get(`/site-api/bookings/mine?when=${when}`)).json.items as {id: number}[]).map(b => b.id);
    expect(await ids('upcoming')).toEqual([sooner, later]);
    expect(await ids('past')).toEqual([gone]);
    expect((await member.get(`/site-api/bookings/mine/${sooner}/join`)).json.url).toBe('https://meet.example.com/sara');
    expect((await bob.get(`/site-api/bookings/mine/${sooner}/join`)).status).toBe(404);
    expect((await member.get(`/site-api/bookings/mine/${gone}/join`)).status).toBe(409);
  });
});
