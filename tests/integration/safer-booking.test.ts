import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {comingPath} from '../../src/server/attending';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ORIGIN, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Who may book and when it counts (docs/API.md "Requests", "Keeping a time", "Blocked people", "Inside another website",
 * "Are you coming?"), against a real Postgres.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  meetingUrl: 'https://meet.example.test/room',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  ...over,
});
const booking = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@acme.test',
  answers: {},
  ...over,
});
const mailTo = (to: string) => emails.filter(e => e.to === to);
const tokenOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;

describe.skipIf(!DATABASE_URL)('safer booking (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let host: Browser;
  let visits = 0;
  /** A new visitor each time: its own address, so no test meets another's rate limit. */
  const visitor = () => new Browser(app, `198.51.100.${(visits = (visits % 250) + 1)}`);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    const role = await db.role.create({data: {slug: 'host', name: 'host'}, select: {id: true}});
    for (const codename of ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']) {
      const perm = await db.permission.findUniqueOrThrow({where: {codename}, select: {id: true}});
      await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    }
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}, by = owner) => {
    const made = await by.post('/site-api/appointments/manage', appointment(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; slug: string};
  };
  const book = (over: Record<string, unknown> = {}, by = visitor()) => by.post('/site-api/bookings', booking(over));
  /** A price, put there directly: the catalogue is the platform's. */
  const charge = async (a: {id: number}) => {
    await db.appointmentPrice.create({data: {appointmentId: a.id, priceKey: 'consult-50', position: 0}});
    setCacheModeForTests('memory');
  };
  const last = () => db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true, status: true, cancelReason: true, startsAt: true, manageTokenHash: true}});
  const openHours = async (days = 2, by = visitor()) => {
    const day = addDays(today(), days);
    const res = await by.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC`);
    return (res.json.days as {slots: {time: string}[]}[]).flatMap(d => d.slots.map(s => s.time));
  };

  describe('requests', () => {
    it('waits for its host, keeps the time, and is booked by a yes: one email each way', async () => {
      const a = await make({approval: 'ALWAYS', confirmationRedirectUrl: 'https://shop.test/thanks'});
      expect((await visitor().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({approval: 'ALWAYS', offerTimes: 0, holdMin: 0});
      const made = await book();
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      // Not booked yet: no joining link, no thank-you page.
      expect(made.json).toMatchObject({booking: {status: 'PENDING_APPROVAL'}, redirectUrl: null, checkout: null});
      expect(JSON.stringify(made.json)).not.toContain('meet.example.test');
      expect(mailTo('maria@acme.test').map(e => e.subject)).toEqual(['Request sent: Intro call']);
      expect(await openHours()).not.toContain('10:00');
      expect((await book({email: 'ben@acme.test'})).status).toBe(409);
      // The client's link: the request, no calendar file.
      const token = tokenOf('maria@acme.test');
      expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({status: 'PENDING_APPROVAL'});
      expect((await visitor().get(`/site-api/bookings/by-token/${token}/invite.ics`)).status).toBe(404);

      const {id} = await last();
      expect((await owner.get('/site-api/bookings/admin/attention')).json).toMatchObject({requests: 1});
      expect(((await owner.get('/site-api/bookings/admin?when=upcoming&needs=answer')).json.items as unknown[])).toHaveLength(1);
      expect((await visitor().post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(401);
      expect((await member.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(403);
      // Somebody else's service: as if it weren't there.
      expect((await host.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(404);
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(200);
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(200);
      expect((await last()).status).toBe('CONFIRMED');
      expect(mailTo('maria@acme.test').map(e => e.subject)).toEqual(['Request sent: Intro call', 'Confirmed: Intro call']);
      // The link they have keeps working.
      expect(tokenOf('maria@acme.test')).toBe(token);
      expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({status: 'CONFIRMED'});
      expect((await owner.post(`/site-api/bookings/admin/${id}/decline`)).status).toBe(409);
      expect(a.slug).toBe('intro-call');
    });

    it('a no frees the time and tells the client why; the client may take a request back at any time', async () => {
      await make({approval: 'ALWAYS', cancelCutoffMin: 10_080});
      await book();
      const first = await last();
      expect((await owner.post(`/site-api/bookings/admin/${first.id}/decline`, {reason: 'I am away that week.'})).status).toBe(200);
      expect(await last()).toMatchObject({status: 'CANCELLED', cancelReason: 'declined'});
      expect(mailTo('maria@acme.test').at(-1)!.text).toContain('I am away that week.');
      expect(await openHours()).toContain('10:00');
      expect((await owner.post(`/site-api/bookings/admin/${first.id}/approve`)).status).toBe(409);

      expect((await book()).status).toBe(201);
      // Inside the cutoff: a request isn't a booking, so it can still be taken back.
      const back = await visitor().post(`/site-api/bookings/by-token/${tokenOf('maria@acme.test')}/cancel`);
      expect(back.status, JSON.stringify(back.json)).toBe(200);
      expect(await last()).toMatchObject({status: 'CANCELLED', cancelReason: 'withdrawn'});
      expect(await openHours()).toContain('10:00');
    });

    it('nobody answers in time: it ends by itself and the client is told', async () => {
      await make({approval: 'ALWAYS'});
      await book();
      const {id} = await last();
      const past = new Date(Date.now() - 60_000);
      await db.booking.update({where: {id}, data: {holdExpiresAt: past}});
      await db.bookingHost.updateMany({where: {bookingId: id}, data: {holdUntil: past}});
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(409);
      await runBookingCleanup(db);
      expect(await last()).toMatchObject({status: 'CANCELLED', cancelReason: 'not_answered'});
    });

    it('a request still waiting is told to its host once more, a day before it ends', async () => {
      await make({approval: 'ALWAYS'}, host);
      await book({start: slot(10, 3)});
      const {id} = await last();
      const reminders = () => emails.filter(e => e.subject === 'Still waiting for your answer: Intro call');
      expect(emails.find(e => e.subject === 'New request: Intro call')!.text).toContain(`/dashboard/bookings?booking=${id}`);
      await runBookingCleanup(db);
      expect(reminders()).toHaveLength(0);
      const from = (created: number, ends: number) => db.booking.update({where: {id}, data: {createdAt: new Date(Date.now() - created * 3_600_000), holdExpiresAt: new Date(Date.now() + ends * 3_600_000)}});
      // Under two hours to answer: its first email is that fresh. Three hours: only from halfway.
      await from(1, 0.5);
      await runBookingCleanup(db);
      await from(1, 2);
      await runBookingCleanup(db);
      expect(reminders()).toHaveLength(0);
      await from(48, 23);
      await Promise.all([runBookingCleanup(db), runBookingCleanup(db)]);
      expect(reminders()).toHaveLength(1);
      expect(reminders()[0]!.text).toContain('Maria Lopez');
      expect(reminders()[0]!.text).toContain(`/dashboard/bookings?booking=${id}`);
      await runBookingCleanup(db);
      expect(reminders()).toHaveLength(1);
    });

    it('only when it starts soon, or only from a free address', async () => {
      const a = await make({approval: 'SHORT_NOTICE', approvalNoticeMin: 4320});
      expect((await book()).json.booking).toMatchObject({status: 'PENDING_APPROVAL'});
      expect((await book({start: slot(10, 5), email: 'ben@acme.test'})).json.booking).toMatchObject({status: 'CONFIRMED'});
      expect((await owner.request('PATCH', `/site-api/appointments/manage/${a.id}`, {approval: 'FREE_EMAIL'})).status).toBe(200);
      expect((await book({start: slot(12), email: 'ann@gmail.com'})).json.booking).toMatchObject({status: 'PENDING_APPROVAL'});
      expect((await book({start: slot(14), email: 'ann@acme.test'})).json.booking).toMatchObject({status: 'CONFIRMED'});
    });

    it('several times offered: none is kept, the host picks one of them', async () => {
      await make({offerTimes: 3});
      const over = await book({offers: [slot(11), slot(12), slot(13)]});
      expect([over.status, Object.keys(over.json.fields as object)]).toEqual([422, ['offers']]);
      const made = await book({offers: [slot(11), slot(12), slot(11)]});
      expect(made.json.booking).toMatchObject({status: 'PENDING_APPROVAL'});
      expect((await visitor().get(`/site-api/bookings/by-token/${tokenOf('maria@acme.test')}`)).json.booking).toMatchObject({offers: [slot(10), slot(11), slot(12)]});
      expect(await openHours()).toEqual(expect.arrayContaining(['10:00', '11:00', '12:00']));
      const {id} = await last();
      expect((await owner.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({offers: [slot(10), slot(11), slot(12)]});
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(422);
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`, {start: slot(13)})).status).toBe(422);
      // One of them went to somebody else meanwhile.
      expect((await book({start: slot(11), email: 'ben@acme.test'})).status).toBe(201);
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`, {start: slot(11)})).status).toBe(409);
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`, {start: slot(12)})).status).toBe(200);
      expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, startsAt: true}})).toEqual({status: 'CONFIRMED', startsAt: new Date(slot(12))});
      expect(await openHours()).toContain('10:00');
      expect(await openHours()).not.toContain('12:00');
    });

    it('each seat of a group is asked for, and a paid service never waits', async () => {
      await make({approval: 'ALWAYS', capacity: 2});
      await book();
      await book({email: 'ben@acme.test'});
      expect((await book({email: 'eve@acme.test'})).status).toBe(409);
      const {id} = await last();
      expect((await owner.post(`/site-api/bookings/admin/${id}/decline`)).status).toBe(200);
      expect((await book({email: 'eve@acme.test'})).status).toBe(201);
      const paid = await make({title: 'Paid call', approval: 'ALWAYS', offerTimes: 3});
      await charge(paid);
      expect((await visitor().get(`/site-api/appointments/${paid.slug}`)).json.appointment).toMatchObject({approval: 'OFF', offerTimes: 0});
    });
  });

  describe('requests: what the review found', () => {
    it('one that ended says nowhere where it would have been', async () => {
      await make({approval: 'ALWAYS', hideAddress: true, meetingUrl: undefined, locations: [{kind: 'IN_PERSON', value: '1 Example Street, London'}]});
      await book();
      const token = tokenOf('maria@acme.test');
      expect((await visitor().post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);
      const ics = await visitor().get(`/site-api/bookings/by-token/${token}/invite.ics`);
      expect(ics.status).toBe(404);
      expect(JSON.stringify((await visitor().get(`/site-api/bookings/by-token/${token}`)).json)).not.toContain('Example Street');
    });

    it('goes to the service’s new host, who is told; one that keeps no time never stands in the way', async () => {
      const a = await make({approval: 'ALWAYS', offerTimes: 3});
      await book();
      const kept = (await last()).id;
      await book({email: 'ben@acme.test', start: slot(14), offers: [slot(15)]});
      const offered = (await last()).id;
      // The new host is busy at 14:00: only the request that keeps no time is there.
      const theirs = await make({title: 'Other call', hostId: await userId('host@example.test')});
      expect((await book({appointment: theirs.slug, email: 'eve@acme.test', start: slot(14)})).status).toBe(201);
      emails.length = 0;
      const changed = await owner.request('PATCH', `/site-api/appointments/manage/${a.id}`, {hostId: await userId('host@example.test')});
      expect(changed.status, JSON.stringify(changed.json)).toBe(200);
      expect(mailTo('host@example.test').filter(e => e.subject === 'New request: Intro call')).toHaveLength(2);
      expect((await host.post(`/site-api/bookings/admin/${kept}/approve`)).status).toBe(200);
      expect((await host.post(`/site-api/bookings/admin/${offered}/approve`, {start: slot(14)})).status).toBe(409);
      expect((await host.post(`/site-api/bookings/admin/${offered}/approve`, {start: slot(15)})).status).toBe(200);
    });

    it('counts as booked on the day it was approved, and never before', async () => {
      await make({approval: 'ALWAYS'});
      await book();
      const {id} = await last();
      const before = new Date(Date.now() - 3 * 86_400_000);
      await db.booking.update({where: {id}, data: {createdAt: before}});
      const totals = async () => {
        const report = (await owner.get(`/site-api/analytics?from=${addDays(today(), -5)}&to=${today()}`)).json.report as {series: {day: string; created: number}[]};
        return report.series.filter(d => d.created).map(d => [d.day, d.created]);
      };
      expect(await totals()).toEqual([]);
      expect((await owner.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(200);
      expect(await totals()).toEqual([[today(), 1]]);
    });

    it('round robin: another time offered goes to a colleague who is free then', async () => {
      const [me, colleague] = [(await db.user.findFirstOrThrow({where: {email: {not: 'host@example.test'}}, orderBy: {id: 'asc'}, select: {id: true}})).id, await userId('host@example.test')];
      await make({assignment: 'ROUND_ROBIN', offerTimes: 3, hosts: [{userId: me, priority: 5}, {userId: colleague, priority: 1}]});
      const only = await make({title: 'Other call'});
      const made = await book({offers: [slot(12)]});
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      const {id} = await last();
      const tied = (await db.booking.findUniqueOrThrow({where: {id}, select: {hostId: true}})).hostId!;
      await db.appointment.update({where: {id: only.id}, data: {hostId: tied}});
      setCacheModeForTests('memory');
      expect((await book({appointment: only.slug, email: 'eve@acme.test', start: slot(12)})).status).toBe(201);
      const yes = await owner.post(`/site-api/bookings/admin/${id}/approve`, {start: slot(12)});
      expect(yes.status, JSON.stringify(yes.json)).toBe(200);
      expect((await db.booking.findUniqueOrThrow({where: {id}, select: {hostId: true}})).hostId).toBe([me, colleague].find(h => h !== tied));
    });
  });

  describe('keeping a time', () => {
    const hold = (by: Browser, start: string | null, token?: string | null) => by.post('/site-api/bookings/hold', {appointment: 'intro-call', start, hold: token ?? null});

    it('nobody else gets it, its own browser books it, and it ends by itself', async () => {
      await make({holdMin: 10});
      const [ann, ben] = [visitor(), visitor()];
      const kept = await hold(ann, slot());
      expect(kept.status, JSON.stringify(kept.json)).toBe(200);
      const token = kept.json.hold as string;
      expect(new Date(kept.json.until as string).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
      expect((await hold(ben, slot())).json.error).toBe('slot_unavailable');
      expect((await book({email: 'ben@acme.test'}, ben)).json.error).toBe('slot_unavailable');
      // Another time: the one kept moves with it.
      expect((await hold(ann, slot(12), token)).json.hold).toBe(token);
      expect(await db.slotHold.count()).toBe(1);
      expect((await book({email: 'ben@acme.test'}, ben)).status).toBe(201);
      expect((await book({start: slot(12), hold: token}, ann)).status).toBe(201);
      expect(await db.slotHold.count()).toBe(0);

      const other = (await hold(ben, slot(14))).json.hold as string;
      await db.slotHold.updateMany({data: {expiresAt: new Date(Date.now() - 1000)}});
      expect((await book({start: slot(14), email: 'eve@acme.test'})).status).toBe(201);
      expect((await hold(ben, null, other)).json).toEqual({hold: null, until: null});
    });

    it('a client who moves their booking doesn’t get a time somebody else is being kept; staff may', async () => {
      await make({holdMin: 10});
      await book();
      const {id} = await last();
      expect((await hold(visitor(), slot(12))).status).toBe(200);
      const path = `/site-api/bookings/by-token/${tokenOf('maria@acme.test')}/reschedule`;
      expect((await visitor().post(path, {start: slot(12)})).json.error).toBe('slot_unavailable');
      expect((await visitor().post(path, {start: slot(14)})).status).toBe(200);
      expect((await owner.post(`/site-api/bookings/admin/${id}/move`, {start: slot(12)})).status).toBe(200);
    });

    it('two people choosing the last time at once: one keeps it', async () => {
      await make({holdMin: 5});
      const answers = await Promise.all([hold(visitor(), slot()), hold(visitor(), slot()), hold(visitor(), slot())]);
      expect(answers.map(r => r.status).sort()).toEqual([200, 409, 409]);
    });

    it('off: nothing is kept, and the booking works the same', async () => {
      await make();
      expect((await hold(visitor(), slot())).json).toEqual({hold: null, until: null});
      expect(await db.slotHold.count()).toBe(0);
      expect((await book()).status).toBe(201);
    });
  });

  it('sign in to book, for one service', async () => {
    await make({requireAccount: true});
    expect((await visitor().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({guestBookingAllowed: false});
    expect((await book()).json.error).toBe('sign_in_required');
    expect((await book({}, member)).status).toBe(201);
  });

  describe('blocked people', () => {
    const list = (by: Browser) => by.get('/site-api/blocked-clients');
    it('an address or a domain can’t book; nobody is told who is on the list; only holders manage it', async () => {
      await make();
      expect([(await list(visitor())).status, (await list(member)).status, (await list(host)).status]).toEqual([401, 403, 403]);
      expect((await owner.post('/site-api/blocked-clients', {value: 'nonsense'})).status).toBe(422);
      expect((await owner.post('/site-api/blocked-clients', {value: ' Maria@Acme.test ', note: 'Never came'})).status).toBe(201);
      expect((await owner.post('/site-api/blocked-clients', {value: 'maria@acme.test'})).json).toMatchObject({added: false});
      const refused = await book({email: 'MARIA@acme.test'});
      expect([refused.status, refused.json.error]).toEqual([403, 'not_allowed']);
      expect(refused.json.message).not.toMatch(/block/i);
      expect((await book({email: 'ben@acme.test'})).status).toBe(201);
      expect((await owner.post('/site-api/blocked-clients', {value: 'https://acme.test/'})).status).toBe(201);
      expect((await book({start: slot(12), email: 'eve@acme.test'})).status).toBe(403);
      const items = (await list(owner)).json.items as {id: number; value: string; note: string}[];
      expect(items.map(i => i.value)).toEqual(['acme.test', 'maria@acme.test']);
      for (const {id} of items) expect((await owner.delete(`/site-api/blocked-clients/${id}`)).status).toBe(200);
      expect((await book({start: slot(12), email: 'eve@acme.test'})).status).toBe(201);
      // The history says it happened, never who.
      const history = await db.auditEvent.findMany({where: {action: {startsWith: 'client_'}}, select: {action: true, targetType: true, targetId: true, meta: true}});
      expect(history.length).toBe(4);
      expect(JSON.stringify(history)).not.toContain('acme.test');
    });

    it('from a booking: its client, account or guest', async () => {
      await make();
      await book({}, member);
      expect((await owner.post('/site-api/blocked-clients', {bookingId: (await last()).id})).status).toBe(201);
      expect((await db.blockedClient.findFirstOrThrow()).value).toBe('member@example.test');
      expect((await book({start: slot(12)}, member)).status).toBe(403);
    });
  });

  describe('inside another website', () => {
    const frame = (by: Browser, over: Record<string, unknown> = {}) => by.request('POST', '/site-api/embed-bookings', booking(over), {'x-csrf-token': ''});

    it('books as a guest with no cookie and no CSRF token, never as who is signed in', async () => {
      await make();
      const made = await frame(member);
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      expect(await db.booking.findFirstOrThrow({select: {userId: true, email: true}})).toEqual({userId: null, email: 'maria@acme.test'});
      const other = await visitor().request('POST', '/site-api/embed-bookings', booking({start: slot(12), email: 'ben@acme.test'}), {origin: 'https://evil.example', 'sec-fetch-site': 'cross-site'});
      expect(other.status).toBe(403);
      expect(ORIGIN).toMatch(/^https:/);
    });

    it('a service that is paid or wants an account opens in its own tab', async () => {
      await make({requireAccount: true});
      expect((await frame(visitor())).json.error).toBe('open_site');
      await charge(await make({title: 'Paid call'}));
      expect((await frame(visitor(), {appointment: 'paid-call'})).json.error).toBe('open_site');
      expect(await db.booking.count()).toBe(0);
    });
  });

  it('“Yes, I’m coming”: only the button counts, only for this time', async () => {
    await make();
    await book();
    const {id, startsAt} = await last();
    const ref = (await comingPath(id, startsAt))!.split('/')[3]!;
    const path = `/site-api/bookings/coming/${ref}`;
    const seen = await visitor().get(path);
    expect(seen.json.booking).toMatchObject({attending: false, title: 'Intro call'});
    // Nothing about the client, and opening it changed nothing.
    expect(JSON.stringify(seen.json)).not.toMatch(/Maria|acme/);
    expect((await db.booking.findUniqueOrThrow({where: {id}, select: {attendingAt: true}})).attendingAt).toBeNull();
    expect((await visitor().post(path)).json.booking).toMatchObject({attending: true});
    expect((await visitor().post(path)).status).toBe(200);
    expect((await owner.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({attending: true});
    expect((await visitor().get(`/site-api/bookings/coming/${id}.${'A'.repeat(43)}`)).status).toBe(404);
    // Moved: the old link is for a time that isn't theirs any more, and they are asked again.
    expect((await owner.post(`/site-api/bookings/admin/${id}/move`, {start: slot(15)})).status).toBe(200);
    expect((await visitor().post(path)).status).toBe(404);
    expect((await db.booking.findUniqueOrThrow({where: {id}, select: {attendingAt: true}})).attendingAt).toBeNull();
  });
});
