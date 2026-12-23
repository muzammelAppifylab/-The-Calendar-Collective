import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, meetingCalls, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Guests, cancel reason and cutoff per appointment against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md
 * step 2.5): up to 10 guests (11 refused), each an address, lower-cased and once, never the booker, only
 * where the appointment allows them; their emails (own token: calendar file and join, never manage) and
 * the limits on them; the invitee's cutoff per appointment (240 when empty), staff unaffected; the cancel
 * reason stored, shown to staff and in the hosts' email as an escaped template value.
 */

// oxlint-disable-next-line no-explicit-any
type Body = any;
type Answer = {status: number; headers: Headers; json: Body};
type Loose = {
  get(path: string): Promise<Answer>;
  post(path: string, body?: unknown): Promise<Answer>;
  request(method: string, path: string, body?: unknown): Promise<Answer>;
};
const loose = (browser: Browser) => browser as unknown as Loose;
const browser = (ip?: string) => loose(new Browser(app, ip));

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 30,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  locations: [{kind: 'PLATFORM_MEETING'}],
  ...over,
});
const booking = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});
const manageToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  if (!mail) throw new Error(`no confirmation email to ${to}`);
  return mail.path!.split('/')[3]!;
};
/** A guest's own token, from their line in the invitee's confirmation (guests are never emailed). */
const guestToken = (guest: string, invitee = 'maria@example.test') => {
  const mail = [...emails].reverse().find(e => e.to === invitee && e.path?.startsWith('/book/manage/'));
  const line = (mail?.text ?? '').split('\n').find(l => l.startsWith(`- ${guest}: `));
  const token = /by-token\/([A-Za-z0-9_-]{43})\/invite\.ics/.exec(line ?? '')?.[1];
  if (!token) throw new Error(`no line for ${guest} in ${invitee}'s confirmation`);
  return token;
};
const moveStart = (minutesAhead: number) =>
  db.booking.updateMany({
    where: {status: 'CONFIRMED'},
    data: {startsAt: new Date(Date.now() + minutesAhead * 60_000), endsAt: new Date(Date.now() + (minutesAhead + 30) * 60_000)},
  });

describe.skipIf(!DATABASE_URL)('guests, cancel reason, cutoff (integration, real Postgres)', () => {
  let admin: Loose;
  let owner: Loose;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = loose(await ownerSignedIn(app, undefined, '203.0.113.1'));
    admin = loose(await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'));
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
  });

  it('the appointment keeps allowGuests (on by default) and its cutoff (empty = 240); the public view says both', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    expect(made.status).toBe(201);
    const id = made.json.appointment.id as number;
    expect(made.json.appointment).toMatchObject({allowGuests: true, cancelCutoffMin: null});
    expect((await browser().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({allowGuests: true, cancelCutoffMin: 240});
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {allowGuests: false, cancelCutoffMin: 1440})).status).toBe(200);
    expect((await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment).toMatchObject({allowGuests: false, cancelCutoffMin: 1440});
    expect((await browser().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({allowGuests: false, cancelCutoffMin: 1440});
    const bad = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {cancelCutoffMin: 43201});
    expect(bad.status).toBe(422);
    expect(bad.json.fields).toHaveProperty('cancelCutoffMin');
    // A group appointment never takes guests (its seats are its guests).
    expect((await admin.post('/site-api/appointments/manage', appointment({title: 'Workshop', capacity: 5}))).status).toBe(201);
    expect((await browser().get('/site-api/appointments/workshop')).json.appointment.allowGuests).toBe(false);
  });

  it('guests: at most 10 (11 refused), each an address, lower-cased, each once, never the booker, only where allowed', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    const ten = Array.from({length: 10}, (_, i) => `g${i}@example.test`);
    const eleven = await browser('198.51.100.20').post('/site-api/bookings', booking({guests: [...ten, 'g10@example.test']}));
    expect(eleven.status).toBe(422);
    expect(eleven.json.fields).toEqual({guests: 'Add at most 10 guests.'});
    const invalid = await browser('198.51.100.21').post('/site-api/bookings', booking({guests: ['ok@example.test', 'nope']}));
    expect(invalid.status).toBe(422);
    expect(invalid.json.fields).toHaveProperty(['guests.1']);
    const self = await browser('198.51.100.22').post('/site-api/bookings', booking({guests: ['MARIA@example.test']}));
    expect(self.status).toBe(422);
    expect(self.json.fields.guests).toMatch(/already/);
    expect(await db.booking.count()).toBe(0);

    // Duplicates (any case) are dropped; the order is kept.
    const ok = await browser('198.51.100.23').post('/site-api/bookings', booking({guests: ['Ana@Example.test', 'ben@example.test', 'ana@example.test ']}));
    expect(ok.status).toBe(201);
    expect(ok.json.booking.guests).toEqual(['ana@example.test', 'ben@example.test']);
    expect(await db.bookingGuest.findMany({select: {position: true, email: true}, orderBy: {position: 'asc'}})).toEqual([
      {position: 0, email: 'ana@example.test'},
      {position: 1, email: 'ben@example.test'},
    ]);
    // Ten is fine (another slot, another booker, another IP).
    const full = await browser('198.51.100.24').post('/site-api/bookings', booking({start: slot(12), email: 'zed@example.test', guests: ten}));
    expect(full.status).toBe(201);
    expect(await db.bookingGuest.count()).toBe(12);

    // Off on the appointment: refused.
    const id = (await db.appointment.findFirstOrThrow({select: {id: true}})).id;
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {allowGuests: false})).status).toBe(200);
    const off = await browser('198.51.100.25').post('/site-api/bookings', booking({start: slot(14), email: 'yan@example.test', guests: ['x@example.test']}));
    expect(off.status).toBe(422);
    expect(off.json.fields.guests).toMatch(/doesn’t take guests/);
  });

  it('guests are never emailed (an address typed for someone else): the invitee gets each guest’s own links to forward; no automations', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    expect((await admin.post('/site-api/automations', {appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', subject: 'Thanks {{invitee_first_name}}', body: 'See you.'})).status).toBe(201);
    const visitor = browser('198.51.100.30');
    expect((await visitor.post('/site-api/bookings', booking({guests: ['ana@example.test', 'ben@example.test']}))).status).toBe(201);

    // docs/agent/email.md: never an address a visitor typed for someone else.
    expect(emails.filter(e => e.to === 'ana@example.test' || e.to === 'ben@example.test')).toEqual([]);
    // The invitee's confirmation (with the manage link) lists each guest with their own links, never the manage link.
    const confirmations = emails.filter(e => e.to === 'maria@example.test' && e.path?.startsWith('/book/manage/'));
    expect(confirmations).toHaveLength(1);
    const lines = confirmations[0]!.text!.split('\n').filter(l => l.startsWith('- '));
    expect(lines).toHaveLength(2);
    for (const [i, guest] of ['ana@example.test', 'ben@example.test'].entries()) {
      expect(lines[i]).toMatch(new RegExp(`^- ${guest.replace('.', '\\.')}: calendar file \\S+/site-api/bookings/by-token/[A-Za-z0-9_-]{43}/invite\\.ics, join \\S+/b/[A-Za-z0-9_-]{43}/join$`));
      expect(lines[i]).not.toContain('/book/manage/');
    }
    expect(guestToken('ana@example.test')).not.toBe(guestToken('ben@example.test'));
    // The automation goes to the invitee only.
    expect(emails.filter(e => e.key?.includes('-notice-')).map(e => e.to)).toEqual(['maria@example.test']);
    // The meeting has room for them.
    const create = meetingCalls.find(c => c.method === 'POST' && c.path === '');
    expect((create?.body as {maxParticipants: number}).maxParticipants).toBe(6);

    // A guest's token: their own calendar file (only them as attendee, no manage link) and join; never manage.
    const ana = guestToken('ana@example.test');
    const anaIcs = await browser().get(`/site-api/bookings/by-token/${ana}/invite.ics`);
    expect(anaIcs.status).toBe(200);
    const anaFile = String(anaIcs.json.text ?? '').replace(/\r\n /g, '');
    expect(anaFile).toContain('mailto:ana@example.test');
    expect(anaFile).not.toContain('ben@example.test');
    expect(anaFile).not.toContain('manage');
    expect((await browser().get(`/site-api/bookings/by-token/${ana}`)).status).toBe(404);
    expect((await browser().post(`/site-api/bookings/by-token/${ana}/cancel`)).status).toBe(404);
    expect((await browser().post(`/site-api/bookings/by-token/${ana}/reschedule`, {start: slot(14)})).status).toBe(404);
    expect([200, 409]).toContain((await browser().get(`/site-api/bookings/by-token/${ana}/join`)).status);
    // The invitee's file lists both guests.
    const token = manageToken('maria@example.test');
    const mine = String((await browser().get(`/site-api/bookings/by-token/${token}/invite.ics`)).json.text ?? '').replace(/\r\n /g, '');
    expect(mine).toContain('mailto:ana@example.test');
    expect(mine).toContain('mailto:ben@example.test');
    const view = await browser().get(`/site-api/bookings/by-token/${token}`);
    expect(view.json.booking.guests).toEqual(['ana@example.test', 'ben@example.test']);

    // Rescheduled and cancelled: still no email to a guest; the invitee is asked to tell them.
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`, {reason: 'Something came up'})).status).toBe(200);
    expect(emails.filter(e => e.to === 'ana@example.test' || e.to === 'ben@example.test')).toEqual([]);
    for (const subject of ['Rescheduled: Intro call', 'Cancelled: Intro call']) {
      const mail = emails.filter(e => e.to === 'maria@example.test' && e.subject === subject);
      expect(mail).toHaveLength(1);
      expect(mail[0]!.text).toContain("We don't email your guests: please let them know.");
    }
    // The guest's calendar file now cancels the entry.
    expect(String((await browser().get(`/site-api/bookings/by-token/${ana}/invite.ics`)).json.text)).toContain('METHOD:CANCEL');
  });

  it('a guest address and an IP have a budget, as any address typed on the form', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    // One address as a guest: 3 an hour, whoever adds it.
    for (let i = 0; i < 3; i++) {
      expect((await browser(`198.51.100.${40 + i}`).post('/site-api/bookings', booking({start: slot(8 + i), email: `b${i}@example.test`, guests: ['target@example.test']}))).status).toBe(201);
    }
    expect((await browser('198.51.100.49').post('/site-api/bookings', booking({start: slot(12), email: 'b9@example.test', guests: ['target@example.test']}))).status).toBe(429);
    // One IP: 20 guests an hour.
    const ip = browser('198.51.100.50');
    const tens = (n: number) => Array.from({length: 10}, (_, i) => `ip${n}-${i}@example.test`);
    expect((await ip.post('/site-api/bookings', booking({start: slot(13), email: 'c1@example.test', guests: tens(1)}))).status).toBe(201);
    expect((await ip.post('/site-api/bookings', booking({start: slot(14), email: 'c2@example.test', guests: tens(2)}))).status).toBe(201);
    expect((await ip.post('/site-api/bookings', booking({start: slot(15), email: 'c3@example.test', guests: ['one@example.test']}))).status).toBe(429);
    // Without guests the same IP still books.
    expect((await ip.post('/site-api/bookings', booking({start: slot(16), email: 'c4@example.test'}))).status).toBe(201);
  });

  it('the cutoff is the appointment’s (240 when empty) for the invitee’s cancel and reschedule; staff cancel at any time', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    const id = made.json.appointment.id as number;
    const visitor = browser('198.51.100.60');
    expect((await visitor.post('/site-api/bookings', booking())).status).toBe(201);
    const token = manageToken('maria@example.test');

    // Empty: 240 minutes. Five hours ahead may change; three may not.
    await moveStart(300);
    const shown = await visitor.get(`/site-api/bookings/by-token/${token}`);
    expect(shown.json.booking.canChange).toBe(true);
    expect(new Date(shown.json.booking.startsAt).getTime() - new Date(shown.json.booking.changesCloseAt).getTime()).toBe(240 * 60_000);
    await moveStart(180);
    expect((await visitor.get(`/site-api/bookings/by-token/${token}`)).json.booking.canChange).toBe(false);
    const late = await visitor.post(`/site-api/bookings/by-token/${token}/cancel`);
    expect(late.status).toBe(409);
    expect(late.json.message).toContain('less than 4 hours');

    // A day: ten hours ahead is too late for both cancel and reschedule.
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {cancelCutoffMin: 1440})).status).toBe(200);
    await moveStart(600);
    const dayLate = await visitor.post(`/site-api/bookings/by-token/${token}/cancel`);
    expect(dayLate.status).toBe(409);
    expect(dayLate.json.message).toContain('less than 1 day');
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(409);
    expect((await visitor.get(`/site-api/bookings/by-token/${token}`)).json.booking.canChange).toBe(false);

    // 0: until the start. Thirty minutes ahead, the invitee may still cancel.
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {cancelCutoffMin: 0})).status).toBe(200);
    await moveStart(30);
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);

    // A signed-in booker's own cancel honours it too; staff don't.
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {cancelCutoffMin: 1440})).status).toBe(200);
    const member = loose(await signedIn(app, 'member@example.test', undefined, '198.51.100.61'));
    expect((await member.post('/site-api/bookings', booking({start: slot(16), email: undefined, firstName: undefined, lastName: undefined}))).status).toBe(201);
    const mineId = (await db.booking.findFirstOrThrow({where: {status: 'CONFIRMED'}, select: {id: true}})).id;
    await moveStart(600);
    expect((await member.post(`/site-api/bookings/mine/${mineId}/cancel`)).status).toBe(409);
    expect((await admin.post(`/site-api/bookings/admin/${mineId}/cancel`)).status).toBe(200);
  });

  it('a cancel reason is stored, shown to staff, and reaches the hosts’ email as an escaped template value', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    const visitor = browser('198.51.100.70');
    expect((await visitor.post('/site-api/bookings', booking())).status).toBe(201);
    const token = manageToken('maria@example.test');
    const tooLong = await visitor.post(`/site-api/bookings/by-token/${token}/cancel`, {reason: 'x'.repeat(501)});
    expect(tooLong.status).toBe(422);
    expect(tooLong.json.fields).toHaveProperty('reason');

    const reason = '<b>Sick</b> & "sorry" {{when}}';
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`, {reason})).status).toBe(200);
    const row = await db.booking.findFirstOrThrow({select: {id: true, cancelReason: true, cancelNote: true}});
    expect(row).toMatchObject({cancelReason: 'invitee', cancelNote: reason});
    const detail = await admin.get(`/site-api/bookings/admin/${row.id}`);
    expect(detail.json.booking).toMatchObject({cancelReason: 'invitee', cancelNote: reason, guestCount: 0, guests: []});

    // The host's email: the text holds only tags; the reason is a value the platform fills in and escapes.
    const hostMail = emails.find(e => e.to === 'admin@example.test' && /-cancelled-\d+-host$/.test(e.key ?? ''));
    expect(hostMail?.sent?.template).toMatchObject({ref: 'booking-cancelled-host'});
    expect(hostMail!.sent!.variables).toMatchObject({reason, invitee_name: 'Maria Lopez', event: 'Intro call'});
    expect(hostMail!.sent!.html).toContain('{{reason}}');
    expect(hostMail!.sent!.html).not.toContain('Sick');
    expect(hostMail!.html).toContain('&lt;b&gt;Sick&lt;/b&gt; &amp; &#34;sorry&#34; {{when}}');
    expect(hostMail!.html).not.toContain('<b>');
    // The invitee's own cancelled email does not repeat their reason.
    expect(emails.find(e => e.to === 'maria@example.test' && e.subject === 'Cancelled: Intro call')?.text).not.toContain('Sick');

    // A host's reason reaches the invitee (escaped the same way).
    expect((await visitor.post('/site-api/bookings', booking({start: slot(14)}))).status).toBe(201);
    const second = await db.booking.findFirstOrThrow({where: {status: 'CONFIRMED'}, select: {id: true}});
    expect((await admin.post(`/site-api/bookings/admin/${second.id}/cancel`, {reason: 'Host is <i>ill</i>'})).status).toBe(200);
    const toInvitee = emails.find(e => e.to === 'maria@example.test' && e.key === `booking-${second.id}-cancelled-${new Date(slot(14)).getTime()}-invitee`);
    expect(toInvitee?.sent?.variables).toMatchObject({reason: 'Host is <i>ill</i>'});
    expect(toInvitee!.html).toContain('Host is &lt;i&gt;ill&lt;/i&gt;');
    const list = await admin.get('/site-api/bookings/admin?when=all');
    expect((list.json.items as {id: number; cancelNote: string | null}[]).find(r => r.id === second.id)?.cancelNote).toBe('Host is <i>ill</i>');
  });
});
