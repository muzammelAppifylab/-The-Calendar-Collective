import {appendFileSync} from 'node:fs';

import pg from 'pg';
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {sendJob} from '../../src/platform/background';
import {app} from '../../src/server/app';
import {drainNotices, runRetiredReminder, syncNotices} from '../../src/server/automations';
import {formatWhen} from '../../src/server/booking-notices';
import {drainEffects, kickDeps, runBookingEffects, runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Automations against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.2): rules arm one notice per
 * booking per rule in the drain; a reschedule moves them, a cancel cancels them; the minute drain sends
 * each once through a template (values escaped by the platform, never html per person); the default
 * rules say what the old reminder said; the retired reminder job drains out. Who may manage which rules.
 */

const PLATFORM = 'https://platform.example.test';
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [],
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
const rule = (over: Record<string, unknown> = {}) => ({
  appointmentId: null,
  trigger: 'booked',
  offsetMin: 0,
  recipient: 'guest',
  subject: 'Thanks, {{invitee_first_name}}',
  body: 'See you soon.',
  ...over,
});

const noticesOf = (bookingId: number) =>
  db.bookingNotice.findMany({
    where: {bookingId},
    select: {ruleId: true, status: true, dueAt: true, armedFor: true, version: true, rule: {select: {trigger: true, recipient: true}}},
    orderBy: {ruleId: 'asc'},
  });
const bookingOf = (email: string) => db.booking.findFirstOrThrow({where: {email}, select: {id: true, startsAt: true, version: true}});
const tokenOf = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  if (!mail) throw new Error(`no confirmation email to ${to}`);
  return mail.path!.split('/')[3]!;
};
/** Everything due now, as if its time had come. */
const makeDue = () => db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('automations (integration, real Postgres)', () => {
  let admin: Browser;
  let member: Browser;
  let host: Browser;
  let other: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => {
    kickDeps.send = sendJob;
  });
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'nobody', []);
  });

  it('default rules reproduce the old reminder: same minutes, same words, guest and host; sent once', async () => {
    const made = await host.post('/site-api/appointments/manage', appointment({reminderMin: 60, hostReminders: true}));
    expect(made.status).toBe(201);
    const appointmentId = (made.json.appointment as {id: number}).id;
    const list = await host.get(`/site-api/automations?appointmentId=${appointmentId}`);
    expect(list.status).toBe(200);
    expect(list.json.items).toMatchObject([
      {trigger: 'before_start', offsetMin: 60, recipient: 'guest', subject: 'Reminder: {{event}}', position: 0, active: true},
      {trigger: 'before_start', offsetMin: 60, recipient: 'host', subject: 'Reminder: {{event}} with {{invitee_name}}', position: 1, active: true},
    ]);
    // An edit can't set the old fields any more: reminders are automations.
    expect((await host.request('PATCH', `/site-api/appointments/manage/${appointmentId}`, {reminderMin: 30})).status).toBe(422);

    expect((await new Browser(app, '198.51.100.1').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    const notices = await noticesOf(booking.id);
    expect(notices).toHaveLength(2);
    for (const n of notices) {
      expect(n).toMatchObject({status: 'pending', version: 1, armedFor: booking.startsAt});
      expect(n.dueAt.getTime()).toBe(booking.startsAt.getTime() - 60 * 60_000);
    }
    expect(emails.some(e => e.subject?.startsWith('Reminder'))).toBe(false);

    await makeDue();
    const run = await runEffectsJob(db, {});
    expect(run.notices).toMatchObject({sent: 2, settled: 0, retrying: 0});
    const join = 'Join: open the booking in your dashboard and press Start meeting.';
    const toGuest = emails.filter(e => e.to === 'maria@example.test' && e.subject === 'Reminder: Intro call');
    expect(toGuest).toHaveLength(1);
    // The words `booking-reminders` sent (before step 2.2), and the link their confirmation has: it still works.
    expect(toGuest[0]!.text).toBe(['Hi Maria Lopez,', '', 'A reminder of your booking: Intro call.', `When: ${formatWhen(booking.startsAt, 'Europe/London')}`, 'Join: open your booking with the link in this email.', '', `Open your booking: ${PLATFORM}/book/manage/${tokenOf('maria@example.test')}/`].join('\n'));
    const toHost = emails.filter(e => e.to === 'host@example.test' && e.subject === 'Reminder: Intro call with Maria Lopez');
    expect(toHost).toHaveLength(1);
    expect(toHost[0]!.text).toBe(['Intro call with Maria Lopez', `When: ${formatWhen(booking.startsAt, 'UTC')}`, join, '', `${PLATFORM}/dashboard/bookings`].join('\n'));
    expect(toHost[0]!.path).toBe('/dashboard/bookings');
    expect((await noticesOf(booking.id)).map(n => n.status)).toEqual(['sent', 'sent']);

    // At most once per rule: another drain, and another sync, send nothing new.
    await makeDue();
    const loaded = await db.booking.findUniqueOrThrow({where: {id: booking.id}, select: {id: true, status: true, startsAt: true, confirmationSentAt: true, cancelReason: true, lastNotice: true}});
    expect(await syncNotices(db, loaded)).toEqual({armed: 0, cancelled: 0});
    expect((await runEffectsJob(db, {})).notices.sent).toBe(0);
    expect(emails.filter(e => e.subject?.startsWith('Reminder'))).toHaveLength(2);
  });

  it('a reminder that asks “Are you coming?” links to the booking too; a follow-up and a fixed address never do', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    expect((await admin.post('/site-api/automations', rule({trigger: 'before_start', offsetMin: 60, subject: 'Soon', body: 'See you {{when}}.', askAttending: true}))).status).toBe(201);
    expect((await admin.post('/site-api/automations', rule({trigger: 'ended', offsetMin: 0, subject: 'Thanks', body: 'Thanks.'}))).status).toBe(201);
    expect((await new Browser(app, '198.51.100.3').post('/site-api/bookings', guest())).status).toBe(201);
    const token = tokenOf('maria@example.test');
    const {id} = await bookingOf('maria@example.test');
    await db.bookingNotice.updateMany({where: {bookingId: id, rule: {trigger: 'before_start'}}, data: {dueAt: new Date(Date.now() - 1000)}});
    await runEffectsJob(db, {});
    const text = emails.find(e => e.subject === 'Soon')!.text!;
    expect(text).toMatch(new RegExp(`Yes, I’m coming: ${PLATFORM}/book/coming/${id}\\.[\\w-]{43}/`));
    expect(text).toContain(`Open your booking: ${PLATFORM}/book/manage/${token}/`);
    await db.booking.update({where: {id}, data: {startsAt: new Date(Date.now() - 7200_000), endsAt: new Date(Date.now() - 3600_000)}});
    await db.bookingNotice.updateMany({where: {bookingId: id, status: 'pending'}, data: {dueAt: new Date(Date.now() - 1000), armedFor: (await bookingOf('maria@example.test')).startsAt}});
    await runEffectsJob(db, {});
    const after = emails.find(e => e.subject === 'Thanks')!;
    expect(after.text).not.toMatch(/book\/manage/);
  });

  it('a reschedule moves the notices (a sent reminder goes again for the new start); a cancel cancels them', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({reminderMin: 60}))).status).toBe(201);
    expect((await admin.post('/site-api/automations', rule({trigger: 'rescheduled', subject: 'Moved: {{event}}', body: 'Now {{when}}.'}))).status).toBe(201);
    expect((await admin.post('/site-api/automations', rule({trigger: 'cancelled', subject: 'Sorry to see you go', body: 'Book again: {{booking_url}}'}))).status).toBe(201);
    expect((await admin.post('/site-api/automations', rule({trigger: 'ended', offsetMin: 30, subject: 'How was it?', body: 'Thanks, {{invitee_first_name}}.'}))).status).toBe(201);
    const visitor = new Browser(app, '198.51.100.2');
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    const token = tokenOf('maria@example.test');
    // Booked: the reminder and the follow-up; no "moved" notice yet, no "cancelled" one.
    let notices = await noticesOf(booking.id);
    expect(notices.map(n => [n.rule.trigger, n.status])).toEqual([
      ['before_start', 'pending'],
      ['ended', 'pending'],
    ]);
    // The reminder already went (as if its time had come).
    await db.bookingNotice.updateMany({where: {bookingId: booking.id, rule: {trigger: 'before_start'}}, data: {status: 'sent', sentAt: new Date()}});

    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    const moved = await bookingOf('maria@example.test');
    notices = await noticesOf(booking.id);
    expect(notices.map(n => [n.rule.trigger, n.status, n.version])).toEqual([
      ['before_start', 'pending', 2],
      ['rescheduled', 'sent', 2],
      ['ended', 'pending', 2],
    ]);
    const reminder = notices.find(n => n.rule.trigger === 'before_start');
    const followUp = notices.find(n => n.rule.trigger === 'ended');
    expect(reminder!.armedFor).toEqual(moved.startsAt);
    expect(reminder!.dueAt.getTime()).toBe(moved.startsAt.getTime() - 60 * 60_000);
    expect(followUp!.dueAt.getTime()).toBe(moved.startsAt.getTime() + 90 * 60_000);
    // The "moved" email went at once, in the guest's own zone.
    const movedMail = emails.filter(e => e.to === 'maria@example.test' && e.subject === 'Moved: Intro call');
    expect(movedMail).toHaveLength(1);
    expect(movedMail[0]!.text).toBe(`Now ${formatWhen(moved.startsAt, 'Europe/London')}.`);

    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);
    notices = await noticesOf(booking.id);
    expect(notices.map(n => [n.rule.trigger, n.status])).toEqual([
      ['before_start', 'cancelled'],
      ['rescheduled', 'sent'],
      ['cancelled', 'sent'],
      ['ended', 'cancelled'],
    ]);
    expect(emails.filter(e => e.subject === 'Sorry to see you go').map(e => e.text)).toEqual(['Book again: https://platform.example.test/book/intro-call/']);
    // Nothing cancelled is sent later.
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second'`;
    expect((await runEffectsJob(db, {})).notices.sent).toBe(0);
  });

  it('variables are escaped by the platform: the html is built once from the rule, never per person', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    const made = await admin.post('/site-api/automations', rule({subject: 'Hi {{ invitee_first_name }}', body: 'Hello <b>{{invitee_name}}</b> & "friends"\n\nSee you: {{when}}'}));
    expect(made.status).toBe(201);
    const ruleId = (made.json.rule as {id: number}).id;
    expect((await new Browser(app, '198.51.100.3').post('/site-api/bookings', guest({firstName: '<script>alert(1)</script>', lastName: '<img src=x onerror=alert(2)>'}))).status).toBe(201);
    const mail = emails.find(e => e.to === 'maria@example.test' && e.key?.includes('-notice-'));
    expect(mail).toBeDefined();
    const {id} = await bookingOf('maria@example.test');
    expect(mail!.key).toBe(`booking-${id}-notice-${ruleId}-v1-guest`);
    // What left the server: the rule's own words escaped, the tags left for the platform, the values apart.
    expect(mail!.sent!.template).toMatchObject({ref: `automation-${ruleId}`});
    expect(mail!.sent!.html).toContain('Hello &lt;b&gt;{{invitee_name}}&lt;/b&gt; &amp; &quot;friends&quot;');
    expect(mail!.sent!.html).not.toContain('script');
    expect(mail!.sent!.subject).toBe('Hi {{ invitee_first_name }}');
    expect(mail!.sent!.variables).toMatchObject({invitee_first_name: '<script>alert(1)</script>', invitee_name: '<script>alert(1)</script> <img src=x onerror=alert(2)>'});
    // As the reader gets it: the value is text, never markup.
    expect(mail!.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(2)&gt;');
    expect(mail!.html).not.toMatch(/<script|<img/);

    // An unknown tag or a lone brace is refused when the rule is saved.
    const bad = await admin.post('/site-api/automations', rule({body: 'Hi {{password}}'}));
    expect(bad.status).toBe(422);
    expect(bad.json.fields).toMatchObject({body: expect.stringContaining('{{password}}')});
    expect((await admin.post('/site-api/automations', rule({subject: 'Hi {{'}))).status).toBe(422);
  });

  it('two drains at once send each notice once', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({reminderMin: 30}))).status).toBe(201);
    for (let i = 0; i < 6; i++) {
      expect((await new Browser(app, `198.51.100.${10 + i}`).post('/site-api/bookings', guest({start: slot(8 + i), email: `g${i}@example.test`}))).status).toBe(201);
    }
    expect(await db.bookingNotice.count({where: {status: 'pending'}})).toBe(6);
    await makeDue();
    // Count what reaches the platform (its own key check would hide a second send).
    let calls = 0;
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/email/messages')) {
        calls++;
        await new Promise(r => setTimeout(r, 20));
      }
      return real(input, init);
    }) as typeof fetch;
    try {
      const [a, b] = await Promise.all([drainNotices(db, {batch: 2, concurrency: 2}), drainNotices(db, {batch: 2, concurrency: 2})]);
      expect(a.sent + b.sent).toBe(6);
      expect(a.sent).toBeGreaterThan(0);
      expect(b.sent).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = real;
    }
    expect(calls).toBe(6);
    expect(await db.bookingNotice.count({where: {status: 'sent'}})).toBe(6);
    expect(new Set(emails.filter(e => e.subject === 'Reminder: Intro call').map(e => e.to)).size).toBe(6);
  });

  it('the retired booking-reminders job drains out: it arms its booking’s reminder, once, and only for the start it was made for', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({reminderMin: 60}))).status).toBe(201);
    expect((await new Browser(app, '198.51.100.4').post('/site-api/bookings', guest())).status).toBe(201);
    const {id} = await bookingOf('maria@example.test');
    // A booking from before step 2.2: no notices, its reminder job still waiting. Its time has come:
    // the meeting starts in 50 minutes, the reminder was due 10 minutes ago.
    await db.bookingNotice.deleteMany({where: {bookingId: id}});
    const startsAt = new Date(Math.ceil((Date.now() + 50 * 60_000) / 1000) * 1000);
    await db.booking.update({where: {id}, data: {startsAt, endsAt: new Date(startsAt.getTime() + 3600_000)}});
    const loaded = await db.booking.findUniqueOrThrow({where: {id}, select: {id: true, status: true, startsAt: true, confirmationSentAt: true, cancelReason: true, lastNotice: true}});

    // A job for an older start does nothing.
    await runRetiredReminder(db, {bookingId: id, startsAt: startsAt.getTime() - 3600_000});
    expect(await noticesOf(id)).toEqual([]);
    // Bad data is not tried again.
    await expect(runRetiredReminder(db, {bookingId: 'x'})).rejects.toThrow('Bad job data.');

    // Its own job arms the reminder though it is a little late, and the drain sends it.
    await runRetiredReminder(db, {bookingId: id, startsAt: startsAt.getTime()});
    expect((await noticesOf(id)).map(n => [n.rule.trigger, n.status])).toEqual([['before_start', 'sent']]);
    expect(emails.filter(e => e.to === 'maria@example.test' && e.subject === 'Reminder: Intro call')).toHaveLength(1);
    // Run again (a job runs at least once): nothing new.
    await runRetiredReminder(db, {bookingId: id, startsAt: startsAt.getTime()});
    expect(emails.filter(e => e.subject === 'Reminder: Intro call')).toHaveLength(1);
    // A booking change at this point would not arm it late (the confirmation says it all): skipped.
    await db.bookingNotice.deleteMany({where: {bookingId: id}});
    await syncNotices(db, loaded);
    expect((await noticesOf(id)).map(n => n.status)).toEqual(['skipped']);
    // A booking the old job already reminded is left alone.
    await db.bookingNotice.deleteMany({where: {bookingId: id}});
    await db.booking.update({where: {id}, data: {reminderSentAt: new Date()}});
    await runRetiredReminder(db, {bookingId: id, startsAt: startsAt.getTime()});
    expect(await noticesOf(id)).toEqual([]);
  });

  it('a rule switched off cancels its planned emails; a new offset moves them; deleting it removes them', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({reminderMin: 60}))).status).toBe(201);
    expect((await new Browser(app, '198.51.100.5').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await bookingOf('maria@example.test');
    const [{id: ruleId}] = await db.notificationRule.findMany({select: {id: true}});
    expect((await admin.request('PATCH', `/site-api/automations/${ruleId}`, {offsetMin: 1440})).status).toBe(200);
    expect((await noticesOf(booking.id))[0]!.dueAt.getTime()).toBe(booking.startsAt.getTime() - 1440 * 60_000);
    expect((await admin.request('PATCH', `/site-api/automations/${ruleId}`, {trigger: 'ended'})).status).toBe(422);
    expect((await admin.request('PATCH', `/site-api/automations/${ruleId}`, {active: false})).status).toBe(200);
    expect((await noticesOf(booking.id))[0]!.status).toBe('cancelled');
    expect((await admin.delete(`/site-api/automations/${ruleId}`)).status).toBe(200);
    expect(await noticesOf(booking.id)).toEqual([]);
  });

  it('who may: the owner’s admins every rule, a host only their own appointments’ rules, others none (404, never 403 on a record)', async () => {
    const mine = await host.post('/site-api/appointments/manage', appointment());
    const theirs = await admin.post('/site-api/appointments/manage', appointment({title: 'Admin call'}));
    const mineId = (mine.json.appointment as {id: number}).id;
    const theirsId = (theirs.json.appointment as {id: number}).id;

    // Global rules: `manage` only.
    expect((await admin.post('/site-api/automations', rule())).status).toBe(201);
    expect((await host.post('/site-api/automations', rule())).status).toBe(404);
    expect((await host.get('/site-api/automations')).status).toBe(404);
    expect((await admin.get('/site-api/automations')).json.items).toHaveLength(1);
    // A host's own appointment: yes; another's: 404.
    const made = await host.post('/site-api/automations', rule({appointmentId: mineId, recipient: 'host'}));
    expect(made.status).toBe(201);
    const hostRule = (made.json.rule as {id: number}).id;
    expect((await host.post('/site-api/automations', rule({appointmentId: theirsId}))).status).toBe(404);
    expect((await host.get(`/site-api/automations?appointmentId=${theirsId}`)).status).toBe(404);
    const adminRule = (await admin.post('/site-api/automations', rule({appointmentId: theirsId}))).json.rule as {id: number};
    expect((await host.request('PATCH', `/site-api/automations/${adminRule.id}`, {active: false})).status).toBe(404);
    expect((await host.delete(`/site-api/automations/${adminRule.id}`)).status).toBe(404);
    const globalRule = (await admin.get('/site-api/automations')).json.items as Array<{id: number}>;
    expect((await host.delete(`/site-api/automations/${globalRule[0]!.id}`)).status).toBe(404);
    // The admin reaches the host's rule.
    expect((await admin.request('PATCH', `/site-api/automations/${hostRule}`, {subject: 'Edited'})).status).toBe(200);
    // No permission at all: 403; signed out: 401.
    expect((await member.get('/site-api/automations')).status).toBe(403);
    expect((await other.get(`/site-api/automations?appointmentId=${mineId}`)).status).toBe(403);
    expect((await new Browser(app, '198.51.100.6').get('/site-api/automations')).status).toBe(401);
  });

  it('the two built-in emails with a switch: on or off for every service at once, by who manages them all', async () => {
    const make = async (who: Browser, title: string) => ((await who.post('/site-api/appointments/manage', appointment({title}))).json.appointment as {id: number}).id;
    const mine = await make(host, 'Intro call');
    await make(admin, 'Yoga');
    const path = '/site-api/automations/built-in';
    expect((await admin.get(path)).json).toEqual({services: 2, cancelled: 2, noShow: 2});
    expect((await host.request('PATCH', `/site-api/appointments/manage/${mine}`, {notifyCancelled: false})).status).toBe(200);
    expect((await admin.get(path)).json).toEqual({services: 2, cancelled: 1, noShow: 2});
    expect((await admin.request('PUT', path, {noShow: false})).json).toEqual({services: 2, cancelled: 1, noShow: 0});
    expect((await admin.request('PUT', path, {cancelled: true})).json).toEqual({services: 2, cancelled: 2, noShow: 0});
    expect((await admin.request('PUT', path, {cancelled: 'no'})).status).toBe(422);
    expect((await admin.request('PUT', path, {})).status).toBe(422);
    for (const who of [host, other, member]) expect([(await who.get(path)).status, (await who.request('PUT', path, {cancelled: false})).status]).toEqual([403, 403]);
    expect(await db.appointment.count({where: {notifyCancelled: true, notifyNoShow: false}})).toBe(2);
    // The client's email is off, so the client hears nothing; the host does.
    expect((await admin.request('PUT', path, {cancelled: false})).status).toBe(200);
    expect((await new Browser(app, '198.51.100.7').post('/site-api/bookings', guest())).status).toBe(201);
    await runEffectsJob(db, {});
    emails.length = 0;
    const {id} = await bookingOf('maria@example.test');
    expect((await host.post(`/site-api/bookings/admin/${id}/cancel`, {})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(emails.map(e => e.to)).toEqual(['host@example.test']);
  });

  it('caps, order and checks: 10 per appointment, reorder keeps the set, offsets per trigger', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    const appointmentId = (made.json.appointment as {id: number}).id;
    const ids: number[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await admin.post('/site-api/automations', rule({appointmentId, subject: `Rule ${i}`}));
      expect(res.status).toBe(201);
      ids.push((res.json.rule as {id: number}).id);
    }
    const full = await admin.post('/site-api/automations', rule({appointmentId}));
    expect(full.status).toBe(409);
    expect(full.json.error).toBe('too_many_automations');
    const reversed = [...ids].reverse();
    const ordered = await admin.request('PUT', '/site-api/automations/order', {appointmentId, ids: reversed});
    expect(ordered.status).toBe(200);
    expect((ordered.json.items as Array<{id: number}>).map(r => r.id)).toEqual(reversed);
    expect((await admin.request('PUT', '/site-api/automations/order', {appointmentId, ids: reversed.slice(1)})).status).toBe(409);
    expect((await admin.post('/site-api/automations', rule({trigger: 'at_start', offsetMin: 10}))).status).toBe(422);
    expect((await admin.post('/site-api/automations', rule({trigger: 'before_start', offsetMin: 2}))).status).toBe(422);
    expect((await admin.post('/site-api/automations', rule({offsetMin: 50_000}))).status).toBe(422);
    expect((await admin.post('/site-api/automations', rule({body: 'x'.repeat(4001)}))).status).toBe(422);
    const preview = await admin.post('/site-api/automations/preview', {subject: 'Hi {{invitee_first_name}}', body: 'See you {{when}}', recipient: 'guest'});
    expect(preview.status).toBe(200);
    expect(preview.json.preview).toMatchObject({subject: 'Hi Maria', text: 'See you Monday, November 2, 2026 at 9:30 AM (Europe/London)'});
  });

  it('round trips: one booking’s drain, and the drain per notice', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({reminderMin: 60, hostReminders: true}))).status).toBe(201);
    kickDeps.send = (async () => ({id: 'job_test', deduplicated: false})) as unknown as typeof kickDeps.send;
    for (let i = 0; i < 4; i++) {
      expect((await new Browser(app, `198.51.100.${30 + i}`).post('/site-api/bookings', guest({start: slot(8 + i), email: `r${i}@example.test`}))).status).toBe(201);
    }
    const original = pg.Client.prototype.query;
    let sent = 0;
    pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
      sent++;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof original;
    const count = async (run: () => Promise<unknown>) => {
      sent = 0;
      await run();
      return sent;
    };
    try {
      const first = (await db.booking.findFirstOrThrow({where: {email: 'r0@example.test'}, select: {id: true}})).id;
      const effects = await count(() => runBookingEffects(db, PLATFORM, first));
      await drainEffects(db, PLATFORM);
      await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "booking_id" = ${first}`;
      const one = await count(() => drainNotices(db));
      await makeDue();
      const six = await count(() => drainNotices(db));
      const line = `drain: one booking's effects ${effects} trips; notices: 1 booking (2 notices) ${one} trips, 3 bookings (6 notices) ${six} trips`;
      if (process.env.ROUND_TRIPS_OUT) appendFileSync(process.env.ROUND_TRIPS_OUT, `${line}\n`);
      // claim + bookings/rules + people + mark, then an empty claim: whatever the batch size.
      expect(one).toBeLessThanOrEqual(6);
      expect(six).toBe(one);
    } finally {
      pg.Client.prototype.query = original;
    }
  });
});
