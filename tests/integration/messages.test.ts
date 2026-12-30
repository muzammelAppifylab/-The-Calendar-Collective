import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Messages (docs/FEATURE-LIST.md group B6) against a real Postgres: automations' new moments, "only if", answers and fixed
 * addresses; a service's own reply address; each host's own choice of notices.
 */
type Json = Record<string, any>;
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Json = {}) => ({title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], ...over});
const guest = (over: Json = {}) => ({appointment: 'intro-call', start: slot(), timezone: 'Europe/London', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});
const rule = (over: Json = {}) => ({appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', subject: 'Rule mail', body: 'Hello.', ...over});
const makeDue = () => db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
let visitors = 0;
const visitor = () => new Browser(app, `198.51.100.${(visitors++ % 250) + 1}`);
const mails = (subject: string, to?: string) => emails.filter(e => e.subject === subject && (!to || e.to === to));

const streamOf = (m: {sent?: object}) => (m.sent as {stream?: string} | undefined)?.stream;

describe.skipIf(!DATABASE_URL)('messages (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const role = await db.role.create({data: {slug: 'host', name: 'Host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    emails.length = 0;
  });

  const make = async (by: Browser, over: Json = {}) => {
    const made = await by.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as Json;
  };
  const add = async (by: Browser, over: Json = {}) => {
    const made = await by.post('/site-api/automations', rule(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.rule as Json;
  };
  const book = async (over: Json = {}) => {
    const made = await visitor().post('/site-api/bookings', guest(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return db.booking.findFirstOrThrow({where: {email: (over.email as string) ?? 'maria@example.test'}, orderBy: {id: 'desc'}});
  };

  describe('new moments', () => {
    it('a request, its approval, its refusal: each tells once, and "booked" is not said of a request', async () => {
      await make(host, {approval: 'ALWAYS'});
      for (const trigger of ['requested', 'approved', 'declined', 'booked']) await add(admin, {trigger, subject: `T ${trigger}`});
      const first = await book();
      expect(first.status).toBe('PENDING_APPROVAL');
      expect(['requested', 'approved', 'declined', 'booked'].map(t => mails(`T ${t}`).length)).toEqual([1, 0, 0, 0]);
      expect((await host.post(`/site-api/bookings/admin/${first.id}/approve`, {})).status).toBe(200);
      expect(['requested', 'approved', 'declined', 'booked'].map(t => mails(`T ${t}`).length)).toEqual([1, 1, 0, 1]);
      const second = await book({email: 'ben@example.test', start: slot(12)});
      expect((await host.post(`/site-api/bookings/admin/${second.id}/decline`, {})).status).toBe(200);
      expect(mails('T declined').map(m => m.to)).toEqual(['ben@example.test']);
      expect(mails('T booked')).toHaveLength(1);
    });

    it('the guest list changed: once for each change, never for the booking itself', async () => {
      await make(host, {allowGuests: true});
      await add(admin, {trigger: 'guests_changed', recipient: 'host', subject: 'Guests changed'});
      const b = await book({guests: ['one@example.test']});
      expect(mails('Guests changed')).toHaveLength(0);
      expect((await host.post(`/site-api/bookings/admin/${b.id}/guests`, {add: ['two@example.test']})).status).toBe(200);
      expect(mails('Guests changed', 'host@example.test')).toHaveLength(1);
      expect((await db.booking.findUniqueOrThrow({where: {id: b.id}})).guestsChanged).toBe(false);
      expect((await host.post(`/site-api/bookings/admin/${b.id}/guests`, {remove: [0]})).status).toBe(200);
      expect(mails('Guests changed', 'host@example.test')).toHaveLength(2);
      // A move is not a change of guests.
      expect((await host.post(`/site-api/bookings/admin/${b.id}/move`, {start: slot(15)})).status).toBe(200);
      expect(mails('Guests changed')).toHaveLength(2);
    });

    it('a refund owed: told while it is owed, not once it is paid back', async () => {
      await make(host);
      await add(admin, {trigger: 'refund_owed', offsetMin: 60, recipient: 'host', subject: 'Refund'});
      const b = await book();
      const paid = await book({email: 'ben@example.test', start: slot(12)});
      await db.booking.updateMany({data: {priceKey: 'p', needsRefund: true}});
      for (const x of [b, paid]) expect((await host.post(`/site-api/bookings/admin/${x.id}/cancel`, {})).status).toBe(200);
      expect(await db.bookingNotice.count({where: {status: 'pending'}})).toBe(2);
      await db.booking.update({where: {id: b.id}, data: {needsRefund: false, refundedAt: new Date()}});
      await makeDue();
      await runEffectsJob(db, {});
      expect(mails('Refund')).toHaveLength(1);
      expect((await db.bookingNotice.findFirstOrThrow({where: {bookingId: b.id}})).status).toBe('cancelled');
    });
  });

  describe('only if', () => {
    it('first visit, length, who booked it: checked when it is sent', async () => {
      await make(host, {durationOptions: [30, 60]});
      await add(admin, {subject: 'Welcome', conditions: [{kind: 'visit', is: 'first'}]});
      await add(admin, {subject: 'Back again', conditions: [{kind: 'visit', is: 'again'}]});
      await add(admin, {subject: 'Short', conditions: [{kind: 'length', minutes: [30]}]});
      await add(admin, {subject: 'By client', conditions: [{kind: 'booked_by', is: 'client'}, {kind: 'price', is: 'free'}]});
      await book();
      expect(['Welcome', 'Back again', 'Short', 'By client'].map(s => mails(s).length)).toEqual([1, 0, 0, 1]);
      await db.booking.updateMany({data: {startsAt: new Date(slot(10, -3)), endsAt: new Date(slot(11, -3)), releasedAt: new Date()}});
      await db.$executeRaw`UPDATE "booking_hosts" SET "active" = false`;
      await book({start: slot(12), duration: 30});
      expect(['Welcome', 'Back again', 'Short'].map(s => mails(s).length)).toEqual([1, 1, 1]);
    });

    it('a second reminder only to who has not said they are coming; a follow-up only to who has not booked again and said yes to news', async () => {
      await make(host);
      await add(admin, {trigger: 'before_start', offsetMin: 60, subject: 'Still coming?', conditions: [{kind: 'not_coming'}]});
      await add(admin, {trigger: 'ended', offsetMin: 14 * 1440, subject: 'Come back', conditions: [{kind: 'not_rebooked'}]});
      const yes = await book();
      await book({email: 'ben@example.test', start: slot(12)});
      await db.booking.update({where: {id: yes.id}, data: {attendingAt: new Date()}});
      // It brings somebody back, so it is marketing: Maria said yes to news, Ben never did.
      await db.emailConsent.create({data: {email: 'maria@example.test', kind: 'news', wording: 'News?', source: 'booking'}});
      await makeDue();
      await runEffectsJob(db, {});
      expect(mails('Still coming?').map(m => m.to)).toEqual(['ben@example.test']);
      expect(mails('Come back').map(m => [m.to, streamOf(m)])).toEqual([['maria@example.test', 'marketing']]);
      expect(streamOf(mails('Still coming?')[0]!)).not.toBe('marketing');
    });

    it('refuses what makes no sense: more than 3, one twice, an answer for every service, a service that is gone', async () => {
      const a = await make(host, {questions: [{label: 'Topic', kind: 'text', required: false}]});
      const wrong = async (over: Json) => {
        const res = await admin.post('/site-api/automations', rule(over));
        expect(res.status).toBe(422);
        return (res.json.fields as Json).conditions as string;
      };
      expect(await wrong({conditions: [{kind: 'price', is: 'paid'}, {kind: 'visit', is: 'first'}, {kind: 'not_coming'}, {kind: 'not_rebooked'}]})).toContain('At most 3');
      expect(await wrong({conditions: [{kind: 'not_coming'}, {kind: 'not_coming'}]})).toContain('once');
      expect(await wrong({conditions: [{kind: 'answer', questionId: a.questions[0].id, value: 'x'}]})).toContain('one appointment');
      expect(await wrong({conditions: [{kind: 'service', ids: [99999]}]})).toContain('gone');
      expect(await wrong({appointmentId: a.id, conditions: [{kind: 'answer', questionId: 99999, value: 'x'}]})).toContain('question');
      expect(await wrong({conditions: 'x'})).toContain('list');
    });
  });

  it('answers in a message: filled in, the owner’s words when missing, checked against the service’s questions', async () => {
    const a = await make(host, {questions: [{label: 'Topic', kind: 'text', required: false}, {label: 'Allergies', kind: 'text', required: false}]});
    const [topic, allergies] = a.questions as {id: number}[];
    const text = {subject: 'About {{answer_' + topic!.id + '}}', body: 'Allergies: {{answer_' + allergies!.id + '}}'};
    expect((await admin.post('/site-api/automations', rule(text))).status).toBe(422);
    expect((await admin.post('/site-api/automations', rule({...text, body: '{{answer_99999}}', appointmentId: a.id}))).status).toBe(422);
    await add(host, {...text, appointmentId: a.id, answerFallback: 'none given', conditions: [{kind: 'answer', questionId: topic!.id, is: true, value: 'tax'}]});
    await book({answers: {[topic!.id]: 'Tax'}});
    const mail = mails('About Tax')[0]!;
    expect(mail.text).toBe('Allergies: none given');
    expect(mail.sent!.subject).toBe(text.subject);
    await book({email: 'ben@example.test', start: slot(12), answers: {[topic!.id]: 'Law'}});
    expect(emails.some(e => e.subject === 'About Law')).toBe(false);
  });

  it('a question left empty, and no words for it: the message still goes out', async () => {
    const a = await make(host, {questions: [{label: 'Allergies', kind: 'text', required: false}]});
    await add(host, {subject: 'See you soon', body: 'Allergies: {{answer_' + a.questions[0].id + '}}', appointmentId: a.id});
    await book();
    expect(mails('See you soon')).toHaveLength(1);
  });

  describe('a fixed address', () => {
    const linkOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/confirm-address/'))!.path!.split('/')[2]!;

    it('is asked first, gets nothing before it confirms, then what a host reads without the client’s number', async () => {
      const a = await make(host, {locations: [{kind: 'PHONE_INVITEE'}], questions: [{label: 'Second email', kind: 'email', required: false}]});
      const asked = await admin.post('/site-api/notice-addresses', {label: 'Front desk', email: 'Desk@Example.test'});
      expect(asked.status).toBe(201);
      const item = asked.json.item as Json;
      expect(item).toMatchObject({label: 'Front desk', email: 'd•••@example.test', confirmed: false});
      const over = {recipient: 'address', addressId: item.id, appointmentId: a.id, subject: 'Desk', body: '{{invitee_name}} {{location}} [{{answer_' + a.questions[0].id + '}}]', answerFallback: 'hidden'};
      const early = await admin.post('/site-api/automations', rule(over));
      expect(early.status).toBe(422);
      expect((early.json.fields as Json).addressId).toContain('not confirmed');
      const ref = linkOf('desk@example.test');
      const anyone = visitor();
      expect((await anyone.get(`/site-api/notice-addresses/confirm/${ref}`)).json).toEqual({confirmed: false});
      expect((await anyone.get(`/site-api/notice-addresses/confirm/${ref.slice(0, -1)}${ref.endsWith('A') ? 'B' : 'A'}`)).status).toBe(404);
      expect((await db.noticeAddress.findFirstOrThrow()).confirmedAt).toBeNull();
      expect((await anyone.post(`/site-api/notice-addresses/confirm/${ref}`, {})).status).toBe(200);
      const made = await add(admin, over);
      await book({phone: '+442079460000', location: 0, answers: {[a.questions[0].id]: 'second@example.test'}});
      const mail = mails('Desk', 'desk@example.test')[0]!;
      expect(mail.text).toBe('Maria Lopez Phone: call the client. [hidden]');
      expect(mail.key).toMatch(/-address$/);
      // The owner may see addresses: saved by them, the desk gets the answer and the number.
      expect((await owner.request('PATCH', `/site-api/automations/${made.id}`, {body: over.body})).status).toBe(200);
      await book({email: 'ben@example.test', start: slot(12), phone: '+442079460001', location: 0, answers: {[a.questions[0].id]: 'second@example.test'}});
      expect(mails('Desk').at(-1)!.text).toContain('+442079460001. [second@example.test]');
      expect((await admin.request('DELETE', `/site-api/notice-addresses/${item.id}`)).status).toBe(409);
      expect((await admin.request('DELETE', `/site-api/automations/${made.id}`)).status).toBe(200);
      expect((await admin.request('DELETE', `/site-api/notice-addresses/${item.id}`)).status).toBe(200);
    });

    it('is for who manages every service: a host neither lists, adds nor uses one; asked again only after a while', async () => {
      const a = await make(host);
      expect((await admin.post('/site-api/notice-addresses', {label: 'Desk', email: 'desk@example.test'})).status).toBe(201);
      const {id} = await db.noticeAddress.update({where: {email: 'desk@example.test'}, data: {confirmedAt: new Date()}});
      expect((await host.get('/site-api/notice-addresses')).status).toBe(403);
      expect((await host.post('/site-api/notice-addresses', {label: 'x', email: 'x@example.test'})).status).toBe(403);
      expect((await visitor().get('/site-api/notice-addresses')).status).toBe(401);
      expect((await host.post('/site-api/automations', rule({appointmentId: a.id, recipient: 'address', addressId: id}))).status).toBe(422);
      expect((await admin.post('/site-api/notice-addresses', {label: 'Again', email: 'desk@example.test'})).status).toBe(422);
      expect((await admin.post(`/site-api/notice-addresses/${id}/ask`, {})).json.error).toBe('already_confirmed');
      await db.noticeAddress.update({where: {id}, data: {confirmedAt: null}});
      expect((await admin.post(`/site-api/notice-addresses/${id}/ask`, {})).json.error).toBe('just_asked');
      await db.noticeAddress.update({where: {id}, data: {askedAt: new Date(Date.now() - 600_000)}});
      const both = await Promise.all([1, 2].map(() => admin.post(`/site-api/notice-addresses/${id}/ask`, {})));
      expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    });
  });

  it('a service’s own reply address: on every email to its client, an automation’s too; never public', async () => {
    const a = await make(host, {replyTo: ' Studio@Example.test '});
    expect(a.replyTo).toBe('studio@example.test');
    expect((await host.request('PATCH', `/site-api/appointments/manage/${a.id}`, {replyTo: 'nope'})).status).toBe(422);
    await add(admin);
    await book();
    const got = emails.filter(e => e.to === 'maria@example.test');
    expect(got).toHaveLength(2);
    expect(got.map(e => e.replyTo)).toEqual(['studio@example.test', 'studio@example.test']);
    expect(emails.filter(e => e.to === 'host@example.test').every(e => !e.replyTo)).toBe(true);
    expect(JSON.stringify((await visitor().get('/site-api/appointments/intro-call')).json)).not.toContain('studio@');
    expect((await host.request('PATCH', `/site-api/appointments/manage/${a.id}`, {replyTo: ''})).status).toBe(200);
    await book({email: 'ben@example.test', start: slot(12)});
    expect(emails.filter(e => e.to === 'ben@example.test').every(e => !e.replyTo)).toBe(true);
  });

  it('each host picks which emails they get; a refund that is owed comes anyway', async () => {
    await make(host);
    await add(admin, {trigger: 'before_start', offsetMin: 60, recipient: 'host', subject: 'Soon'});
    // The owner's own emails to the host about the same things follow the same choices.
    for (const [trigger, subject] of [['booked', 'Own booked'], ['rescheduled', 'Own moved'], ['cancelled', 'Own cancelled']]) await add(admin, {trigger, recipient: 'host', subject});
    expect((await host.get('/site-api/notice-choices')).json.choices).toEqual({booked: true, moved: true, cancelled: true, request: true, reminder: true, lowRating: true, monthly: false});
    expect((await host.request('PUT', '/site-api/notice-choices', {booked: false, moved: false, cancelled: false, reminder: false})).status).toBe(200);
    expect((await host.request('PUT', '/site-api/notice-choices', {booked: 'no'})).status).toBe(422);
    expect((await visitor().get('/site-api/notice-choices')).status).toBe(401);
    const b = await book();
    const paid = await book({email: 'ben@example.test', start: slot(12)});
    expect((await host.post(`/site-api/bookings/admin/${b.id}/move`, {start: slot(15)})).status).toBe(200);
    await makeDue();
    await runEffectsJob(db, {});
    expect((await host.post(`/site-api/bookings/admin/${b.id}/cancel`, {})).status).toBe(200);
    expect(emails.filter(e => e.to === 'host@example.test')).toHaveLength(0);
    // The client hears of everything as before.
    expect(emails.filter(e => e.to === 'maria@example.test')).toHaveLength(3);
    await db.booking.update({where: {id: paid.id}, data: {priceKey: 'p', needsRefund: true}});
    expect((await host.post(`/site-api/bookings/admin/${paid.id}/cancel`, {})).status).toBe(200);
    await makeDue();
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.to === 'host@example.test').map(e => e.subject).sort()).toEqual(['Cancelled: Intro call', 'Own cancelled']);
    // Wanted again: all of them.
    expect((await host.request('PUT', '/site-api/notice-choices', {booked: true})).status).toBe(200);
    await book({email: 'cleo@example.test', start: slot(13)});
    await makeDue();
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.to === 'host@example.test').map(e => e.subject)).toEqual(expect.arrayContaining(['Own booked', 'New booking: Intro call']));
  });
});
