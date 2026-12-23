import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {background} from '../../src/server/background';
import {app} from '../../src/server/app';
import {campaignDeps, purgeCampaigns, runCampaign, startAutoMessages, wakeCampaigns} from '../../src/server/campaigns';
import {monthlyDeps, sendMonthly} from '../../src/server/monthly';
import {addDays} from '../../src/server/slots';
import {sendUnfinished} from '../../src/server/unfinished';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Emails that need a yes (docs/FEATURE-LIST.md C36, C45, C47) and the monthly summary (K46), against a real Postgres: nobody
 * without a saved yes ever gets one, nobody gets one twice, and nobody learns who is known here.
 */
type Json = Record<string, any>;
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const guest = (over: Json = {}) => ({appointment: 'intro-call', start: slot(), timezone: 'Europe/London', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});
let visitors = 0;
const visitor = () => new Browser(app, `198.51.100.${(visitors++ % 250) + 1}`);
const BASE = '/site-api/contacts';
const yes = (email: string, kind = 'news') => db.emailConsent.create({data: {email, kind, wording: 'Yes please', source: 'booking'}});
const to = (subject: string) => emails.filter(e => e.subject === subject).map(e => e.to).sort();

describe.skipIf(!DATABASE_URL)('emails that need a yes (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: Browser;
  let member: Browser;

  beforeAll(() => {
    configureEnv();
    expect(Object.keys(background.handlers)).toContain('contact-emails');
  });
  afterAll(async () => {
    // The admin role stays between test files: as it ships again.
    await db.rolePermission.deleteMany({where: {role: {slug: 'admin'}, permission: {codename: 'site:booking:emails'}}});
    await db.$disconnect();
  });
  beforeEach(async () => {
    campaignDeps.now = () => Date.now();
    monthlyDeps.now = () => Date.now();
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.5');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const role = await db.role.create({data: {slug: 'host', name: 'Host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    // Seeing addresses is a permission of its own, which the admin role doesn't start with.
    const [adminRole, addresses] = await Promise.all([db.role.findUniqueOrThrow({where: {slug: 'admin'}, select: {id: true}}), db.permission.findUniqueOrThrow({where: {codename: 'site:booking:emails'}, select: {id: true}})]);
    await db.rolePermission.createMany({data: [{roleId: adminRole.id, permissionId: addresses.id}], skipDuplicates: true});
    const made = await host.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: []});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    emails.length = 0;
  });

  const settings = async (body: Json) => expect((await admin.request('PUT', '/site-api/booking-settings', body)).status).toBe(200);
  const book = async (over: Json = {}, by = visitor()) => {
    const made = await by.post('/site-api/bookings', guest(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
  };
  /** A visit that is over: `days` ago, straight in the tables. */
  const visited = async (email: string, days: number, first = 'Vera') => {
    await book({email, firstName: first, start: slot(1 + (await db.booking.count()), 5)});
    const b = await db.booking.findFirstOrThrow({where: {email}, orderBy: {id: 'desc'}});
    const at = new Date(`${addDays(today(), -days)}T12:00:00Z`);
    await db.booking.update({where: {id: b.id}, data: {startsAt: at, endsAt: new Date(at.getTime() + 3_600_000), createdAt: at}});
    await db.$executeRaw`UPDATE "booking_hosts" SET "active" = false WHERE "booking_id" = ${b.id}`;
    return b.id;
  };
  const send = (body: Json = {}) => admin.post(`${BASE}/emails`, {subject: 'News for {{first_name}}', body: 'Hi {{first_name}},\n\nWe are open on Sunday.', audience: {to: 'all'}, ...body});

  describe('a yes', () => {
    it('comes from the tick on the booking form only, in the owner’s words, while the owner asks for it', async () => {
      await book({news: true});
      expect(await db.emailConsent.count()).toBe(0);
      await settings({newsEnabled: true, newsText: 'Send me your monthly letter'});
      await book({email: 'no@example.test', start: slot(11)});
      await book({email: 'odd@example.test', start: slot(12), news: 'yes'});
      await book({email: 'Yes@Example.test', start: slot(13), news: true});
      await book({email: undefined, start: slot(14), news: true}, member);
      const rows = await db.emailConsent.findMany({orderBy: {email: 'asc'}});
      expect(rows.map(r => [r.email, r.kind, r.wording, r.source])).toEqual([
        ['member@example.test', 'news', 'Send me your monthly letter', 'booking'],
        ['yes@example.test', 'news', 'Send me your monthly letter', 'booking'],
      ]);
      // A refused booking says nothing.
      expect((await visitor().post('/site-api/bookings', guest({email: 'late@example.test', start: slot(13), news: true}))).status).toBe(409);
      expect(await db.emailConsent.count()).toBe(2);
      // Added by staff: never one.
      expect((await admin.post(BASE, {firstName: 'Added', lastName: '', email: 'added@example.test', phone: '', company: ''})).status).toBe(201);
      expect(await db.emailConsent.count()).toBe(2);
    });

    it('is the person’s to stop and to give again; staff can only stop it', async () => {
      expect((await member.get('/site-api/notice-choices')).json).toEqual({choices: null, news: null});
      expect((await member.request('PUT', '/site-api/notice-choices', {news: true})).status).toBe(409);
      expect((await member.request('PUT', '/site-api/notice-choices', {booked: false})).status).toBe(403);
      await settings({newsEnabled: true});
      expect((await member.request('PUT', '/site-api/notice-choices', {news: true})).json.news).toMatchObject({on: true});
      expect((await member.request('PUT', '/site-api/notice-choices', {news: false})).json.news).toMatchObject({on: false});
      expect((await member.request('PUT', '/site-api/notice-choices', {news: true})).json.news).toMatchObject({on: true});
      await book({start: slot(14)}, member);
      const id = `u${await userId('member@example.test')}`;
      expect((await host.get(`${BASE}/${id}/news`)).json).toMatchObject({yes: true, stopped: null});
      expect((await member.get(`${BASE}/${id}/news`)).status).toBe(403);
      expect((await host.request('DELETE', `${BASE}/${id}/news`)).status).toBe(200);
      expect((await host.get(`${BASE}/${id}/news`)).json).toMatchObject({yes: false, since: null});
      expect((await db.emailConsent.findFirstOrThrow()).stoppedAt).not.toBeNull();
      // Somebody another host's client is: not there.
      await yes('else@example.test');
      expect((await host.get(`${BASE}/g999/news`)).status).toBe(404);
    });
  });

  describe('an email to many', () => {
    it('goes only to those with a yes, each with their own name, and says who is left out', async () => {
      await book({email: 'maria@example.test'});
      await book({email: 'ben@example.test', firstName: 'Ben', start: slot(11)});
      await book({email: 'stopped@example.test', firstName: 'Sam', start: slot(12)});
      for (const e of ['maria@example.test', 'ben@example.test', 'nameless@example.test']) await yes(e);
      await db.emailConsent.create({data: {email: 'stopped@example.test', kind: 'news', wording: 'x', source: 'booking', stoppedAt: new Date()}});
      await yes('other@example.test', 'unfinished');
      emails.length = 0;

      expect((await admin.post(`${BASE}/emails/audience`, {audience: {to: 'all'}})).json).toEqual({yes: 3, leftOut: null});
      const made = await send();
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      expect(made.json.total).toBe(3);
      expect(emails.map(e => [e.to, e.subject]).sort()).toEqual([
        ['ben@example.test', 'News for Ben'],
        ['maria@example.test', 'News for Maria'],
        ['nameless@example.test', 'News for there'],
      ]);
      // What was typed is one email for all; the names are values.
      expect((emails[0]!.sent as Json).html).toContain('Hi {{first_name}}');
      expect((emails[0]!.sent as Json).stream).toBe('marketing');
      const sent = await admin.get(`${BASE}/emails/sent`);
      expect(sent.json.items).toMatchObject([{status: 'sent', total: 3, sent: 3, leftOut: 0, automatic: false, problem: null}]);
      // The same again by mistake: refused, nothing more goes.
      expect((await send()).json.error).toBe('sent_already');
      await wakeCampaigns(db);
      expect(emails).toHaveLength(3);
      expect((await db.auditEvent.findMany({where: {action: 'contacts_emailed'}})).map(a => a.meta)).toEqual([{people: 3}]);
    });

    it('to a list, or to people picked: the same rule, and never a person who isn’t a contact', async () => {
      await book({email: 'maria@example.test'});
      await book({email: 'ben@example.test', firstName: 'Ben', start: slot(11)});
      await yes('maria@example.test');
      const list = (await admin.post(`${BASE}/setup/lists`, {name: 'VIP'})).json.id as number;
      const ids = (await db.booking.findMany({orderBy: {id: 'asc'}})).map(b => `g${b.id}`);
      for (const id of ids) expect((await admin.request('PUT', `${BASE}/${id}/lists/${list}`, {on: true})).status).toBe(200);
      expect((await admin.post(`${BASE}/emails/audience`, {audience: {to: 'list', listId: list}})).json).toEqual({yes: 1, leftOut: 1});
      expect((await admin.post(`${BASE}/emails/audience`, {audience: {to: 'people', ids}})).json).toEqual({yes: 1, leftOut: 1});
      expect((await send({audience: {to: 'people', ids: [ids[1]]}})).json.error).toBe('nobody');
      // An account that never booked and nobody added.
      await yes('member@example.test');
      expect((await admin.post(`${BASE}/emails/audience`, {audience: {to: 'people', ids: [`u${await userId('member@example.test')}`]}})).json.yes).toBe(0);
      emails.length = 0;
      expect((await send({audience: {to: 'list', listId: list}})).json.total).toBe(1);
      expect(to('News for Maria')).toEqual(['maria@example.test']);
      for (const audience of [null, {to: 'list'}, {to: 'people', ids: []}, {to: 'people', ids: ['x1']}, {to: 'people', ids: Array.from({length: 101}, (_, i) => `g${i + 1}`)}]) {
        expect((await send({audience})).status).toBe(422);
      }
      expect((await send({subject: 'Hi {{name}}'})).json.fields).toHaveProperty('subject');
      expect((await send({body: '{{first_name'})).json.fields).toHaveProperty('body');
    });

    it('today’s limit waits, a problem only the owner can fix stops, and nobody gets it twice', async () => {
      for (let i = 0; i < 3; i++) await yes(`p${i}@example.test`);
      appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
      const {id} = (await send()).json as Json;
      const state = () => db.campaign.findUniqueOrThrow({where: {id}});
      expect(await state()).toMatchObject({status: 'sending', problem: 'daily_limit'});
      expect(((await admin.get(`${BASE}/emails/sent`)).json as Json).items[0].problem).toMatch(/next days by itself/);
      appEmailMode.current = 'ok';
      // Not before its time.
      await wakeCampaigns(db);
      expect(emails).toHaveLength(0);
      await db.campaign.update({where: {id}, data: {nextAt: new Date(Date.now() - 1000)}});
      appEmailMode.current = 'E_EMAIL_MARKETING_NOT_SET_UP';
      await wakeCampaigns(db);
      expect(await state()).toMatchObject({status: 'stopped', problem: 'marketing_not_set_up'});
      expect(((await admin.get(`${BASE}/emails/sent`)).json as Json).items[0].problem).toMatch(/postal address/);
      appEmailMode.current = 'ok';
      // One stops their yes, one is erased, before it goes on.
      await db.emailConsent.update({where: {email_kind: {email: 'p1@example.test', kind: 'news'}}, data: {stoppedAt: new Date()}});
      expect((await admin.post(`${BASE}/emails/${id}/again`, {})).status).toBe(200);
      expect(emails.map(e => e.to).sort()).toEqual(['p0@example.test', 'p2@example.test']);
      expect(((await admin.get(`${BASE}/emails/sent`)).json as Json).items[0]).toMatchObject({status: 'sent', sent: 2, leftOut: 1, total: 3});
      expect((await admin.post(`${BASE}/emails/${id}/again`, {})).status).toBe(409);
      // The write after a part got lost: the same key, so nothing more reaches anybody.
      await db.campaignRecipient.updateMany({where: {campaignId: id, status: 'sent'}, data: {status: 'waiting'}});
      await db.campaign.update({where: {id}, data: {status: 'sending', nextAt: new Date(Date.now() - 1000)}});
      await Promise.all([runCampaign(db, {id}), runCampaign(db, {id})]);
      expect(emails).toHaveLength(2);
      expect(await state()).toMatchObject({status: 'sent'});
    });

    it('more than a thousand: in parts, each once', async () => {
      await db.emailConsent.createMany({data: Array.from({length: 2300}, (_, i) => ({email: `n${String(i).padStart(4, '0')}@example.test`, kind: 'news', wording: 'x', source: 'booking'}))});
      const {id, total} = (await send()).json as Json;
      expect(total).toBe(2300);
      expect(new Set(emails.map(e => e.key))).toEqual(new Set([1, 2, 3].map(n => `news-${id}-part-${n}`)));
      expect(new Set(emails.map(e => e.to)).size).toBe(2300);
      expect(emails).toHaveLength(2300);
      // Addresses go after 90 days, the numbers stay.
      await db.campaign.update({where: {id}, data: {finishedAt: new Date(Date.now() - 91 * 86_400_000)}});
      await purgeCampaigns(db);
      expect(await db.campaignRecipient.count({where: {email: {not: null}}})).toBe(0);
      expect(((await admin.get(`${BASE}/emails/sent`)).json as Json).items[0].sent).toBe(2300);
    });

    it('is for staff who manage every booking and see addresses; the test goes to themselves', async () => {
      const text = {subject: 'Try {{first_name}}', body: 'Hello'};
      for (const who of [host, member]) {
        expect((await who.get(`${BASE}/emails`)).status).toBe(403);
        expect((await who.post(`${BASE}/emails`, {...text, audience: {to: 'all'}})).status).toBe(403);
        expect((await who.post(`${BASE}/emails/test`, text)).status).toBe(403);
      }
      expect((await visitor().get(`${BASE}/emails`)).status).toBe(401);
      // An admin who may not see addresses doesn't write to them either.
      const clerk = await signedIn(app, 'clerk@example.test', undefined, '203.0.113.9');
      const role = await db.role.create({data: {slug: 'clerk', name: 'Clerk'}, select: {id: true}});
      const all = await db.permission.findUniqueOrThrow({where: {codename: 'site:booking:manage'}, select: {id: true}});
      await db.rolePermission.create({data: {roleId: role.id, permissionId: all.id}});
      await db.userRole.create({data: {userId: await userId('clerk@example.test'), roleId: role.id}});
      expect((await clerk.post(`${BASE}/emails`, {...text, audience: {to: 'all'}})).status).toBe(403);
      // (Its own sign-up code.)
      emails.length = 0;
      expect(((await admin.post(`${BASE}/emails/preview`, text)).json as Json).preview.subject).toBe('Try Maria');
      expect(emails).toHaveLength(0);
      expect((await admin.post(`${BASE}/emails/test`, text)).json).toEqual({to: 'admin@example.test'});
      expect((await admin.post(`${BASE}/emails/test`, text)).status).toBe(200);
      expect(emails.map(e => [e.to, e.subject])).toEqual([['admin@example.test', 'Try admin']]);
    });

    it('somebody erased is out of it, with their yes', async () => {
      const id = await visited('gone@example.test', 3);
      await yes('gone@example.test');
      await yes('stays@example.test');
      appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
      const made = (await send()).json as Json;
      expect((await admin.post(`${BASE}/g${id}/erase`, {})).status).toBe(200);
      appEmailMode.current = 'ok';
      emails.length = 0;
      await db.campaign.update({where: {id: made.id}, data: {nextAt: new Date(Date.now() - 1000)}});
      await wakeCampaigns(db);
      expect(emails.map(e => e.to)).toEqual(['stays@example.test']);
      expect(await db.emailConsent.count({where: {email: 'gone@example.test'}})).toBe(0);
      expect(JSON.stringify(await db.campaignRecipient.findMany())).not.toContain('gone@');
    });
  });

  describe('automatic emails', () => {
    const at = (hour: number) => new Date(`${today()}T${String(hour).padStart(2, '0')}:05:00Z`).getTime();
    const message = async (over: Json = {}) => {
      const made = await admin.post(`${BASE}/emails/messages`, {moment: 'after_last', days: 30, subject: 'We miss you', body: 'Come back', active: true, ...over});
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      return made.json.id as number;
    };

    it('days after the last or the first visit: once, in the morning, only with a yes, not to who comes again', async () => {
      await message();
      await message({moment: 'after_first', days: 7, subject: 'How was it'});
      await visited('back@example.test', 30);
      await book({email: 'back@example.test', start: slot(9, 6)});
      await visited('lapsed@example.test', 30);
      await visited('quiet@example.test', 30);
      await visited('missed@example.test', 30);
      await db.booking.updateMany({where: {email: 'missed@example.test'}, data: {noShowAt: new Date(), status: 'NO_SHOW'}}).catch(() => null);
      await visited('new@example.test', 7);
      for (const e of ['back@example.test', 'lapsed@example.test', 'missed@example.test', 'new@example.test']) await yes(e);
      emails.length = 0;
      campaignDeps.now = () => at(8);
      expect(await startAutoMessages(db)).toBe(0);
      campaignDeps.now = () => at(9);
      await Promise.all([startAutoMessages(db), startAutoMessages(db)]);
      await startAutoMessages(db);
      expect(to('We miss you')).toEqual(['lapsed@example.test']);
      expect(to('How was it')).toEqual(['new@example.test']);
      expect((await admin.get(`${BASE}/emails`)).json).toMatchObject({yes: 4, messages: [{subject: 'We miss you', sent: 1, active: true}, {subject: 'How was it', sent: 1}]});
      expect(((await admin.get(`${BASE}/emails/sent`)).json as Json).items.map((i: Json) => i.automatic)).toEqual([true, true]);
    });

    it('a birthday, and never two automatic emails to one person in a week', async () => {
      const field = (await admin.post(`${BASE}/setup/fields`, {name: 'Birthday', kind: 'date'})).json.id as number;
      const id = (await admin.post(BASE, {firstName: 'Bea', lastName: '', email: 'bea@example.test', phone: '', company: ''})).json.id as string;
      expect((await admin.request('PATCH', `${BASE}/${id}/card`, {values: {[field]: `1990-${today().slice(5)}`}})).status).toBe(200);
      await yes('bea@example.test');
      await message({moment: 'date_field', fieldId: field, subject: 'Happy birthday {{first_name}}'});
      await message({moment: 'date_field', fieldId: field, subject: 'And a gift'});
      campaignDeps.now = () => at(10);
      await startAutoMessages(db);
      expect(emails.map(e => e.subject)).toEqual(['Happy birthday Bea']);
      // Off, or changed, or gone.
      const all = (await admin.get(`${BASE}/emails`)).json.messages as Json[];
      expect((await admin.request('PATCH', `${BASE}/emails/messages/${all[0]!.id}`, {active: false})).status).toBe(200);
      expect((await admin.request('DELETE', `${BASE}/emails/messages/${all[1]!.id}`)).status).toBe(200);
      expect((await admin.request('DELETE', `${BASE}/emails/messages/${all[1]!.id}`)).status).toBe(404);
      expect((await admin.get(`${BASE}/emails`)).json.messages).toMatchObject([{active: false, field: 'Birthday'}]);
      for (const bad of [{days: 0}, {days: 731}, {moment: 'whenever'}, {moment: 'date_field'}, {moment: 'date_field', fieldId: 999}]) {
        expect((await admin.post(`${BASE}/emails/messages`, {moment: 'after_last', days: 30, subject: 'a', body: 'b', ...bad})).status, JSON.stringify(bad)).toBe(422);
      }
    });
  });

  describe('a booking not finished', () => {
    const note = (over: Json = {}, by = visitor()) => by.post('/site-api/unfinished-bookings', {appointment: 'intro-call', on: true, email: 'maria@example.test', firstName: 'Maria', lastName: 'Lopez', ...over});
    const due = () => db.$executeRaw`UPDATE "unfinished_bookings" SET "due_at" = now() - interval '1 minute'`;

    it('one email, only to an address known to be theirs; the answer never says which', async () => {
      expect((await note()).status).toBe(202);
      expect(await db.unfinishedBooking.count()).toBe(0);
      await settings({unfinishedEnabled: true, unfinishedHours: 3});
      // Never booked here: nothing is kept, and the answer is the same.
      const unknown = await note();
      expect(await db.unfinishedBooking.count()).toBe(0);
      expect(await db.emailConsent.count()).toBe(0);
      await visited('maria@example.test', 40, 'Maria');
      const known = await note();
      expect([known.status, known.json]).toEqual([unknown.status, unknown.json]);
      expect((await note({email: 'someone@else.test', firstName: 'Ivy'}, member)).status).toBe(202);
      expect((await db.unfinishedBooking.findMany({orderBy: {email: 'asc'}})).map(u => u.email)).toEqual(['maria@example.test', 'member@example.test']);
      emails.length = 0;
      expect(await sendUnfinished(db)).toBe(0);
      await due();
      expect(await sendUnfinished(db)).toBe(2);
      expect(await sendUnfinished(db)).toBe(0);
      expect(emails.map(e => e.to).sort()).toEqual(['maria@example.test', 'member@example.test']);
      const mail = emails.find(e => e.to === 'maria@example.test')!;
      expect(mail).toMatchObject({subject: 'Finish booking Intro call?', path: '/book/intro-call/'});
      expect(mail.html).not.toContain('link.invalid');
      // The link gives back what they typed, to whoever holds it; the address isn't in it.
      const link = mail.text!.match(/https?:\/\/\S+$/)![0];
      expect(link).not.toContain('maria');
      const ref = link.split('#again=')[1]!;
      expect((await visitor().post('/site-api/unfinished-bookings/open', {ref})).json).toEqual({name: 'Maria Lopez', email: 'maria@example.test'});
      expect((await visitor().post('/site-api/unfinished-bookings/open', {ref: `${ref.slice(0, -2)}aa`})).status).toBe(404);
      // Told once about a service is told.
      await note();
      await due();
      expect(await sendUnfinished(db)).toBe(0);
    });

    it('not when they booked meanwhile, unticked it, stopped their yes, or it is off again', async () => {
      await settings({unfinishedEnabled: true});
      for (const [i, name] of ['booked', 'unticked', 'stopped', 'left'].entries()) await visited(`${name}@example.test`, 40 + i);
      for (const name of ['booked', 'unticked', 'stopped', 'left']) await note({email: `${name}@example.test`});
      expect(await db.unfinishedBooking.count()).toBe(4);
      await book({email: 'booked@example.test', start: slot(20)});
      await note({email: 'unticked@example.test', on: false});
      await db.emailConsent.updateMany({where: {email: 'stopped@example.test'}, data: {stoppedAt: new Date()}});
      emails.length = 0;
      await due();
      await settings({unfinishedEnabled: false});
      expect(await sendUnfinished(db)).toBe(0);
      await settings({unfinishedEnabled: true});
      expect(await sendUnfinished(db)).toBe(1);
      expect(emails.map(e => e.to)).toEqual(['left@example.test']);
    });
  });

  it('the monthly summary: on the 1st, once, to who asked, with what they may see', async () => {
    const first = `${today().slice(0, 8)}01`;
    const last = addDays(first, -1);
    monthlyDeps.now = () => new Date(`${first}T07:00:00Z`).getTime();
    await db.platformSetting.update({where: {id: 1}, data: {statsFrom: new Date(`${addDays(last, -80)}T00:00:00Z`), statsThrough: new Date(`${last}T00:00:00Z`)}});
    const a = await db.appointment.findFirstOrThrow();
    const hostId = await userId('host@example.test');
    const day = (d: string, created: number, cancelled = 0) => [0, hostId].map(h => ({day: new Date(`${d}T00:00:00Z`), appointmentId: a.id, hostId: h, created, cancelled, rescheduled: 0, noShow: 1}));
    await db.bookingDailyStat.createMany({data: [...day(last, 5, 2), ...day(addDays(last, -40), 3)]});
    for (const who of [admin, host]) expect((await who.request('PUT', '/site-api/notice-choices', {monthly: true})).status).toBe(200);
    // Asked for it, staff no more.
    await db.noticeChoice.create({data: {userId: await userId('member@example.test'), monthly: true}});
    await Promise.all([sendMonthly(db), sendMonthly(db)]);
    await sendMonthly(db);
    expect(emails.map(e => e.to).sort()).toEqual(['admin@example.test', 'host@example.test']);
    const mail = emails.find(e => e.to === 'admin@example.test')!;
    expect(mail.text).toContain('Booked: 5');
    expect(mail.text).toContain('Cancelled: 2');
    expect(mail.text).toContain('Booked most: Intro call, 5 times');
    expect(mail.text).toMatch(/^All bookings in /);
    expect(emails.find(e => e.to === 'host@example.test')!.text).toMatch(/^Your bookings in /);
    monthlyDeps.now = () => new Date(`${addDays(first, 9)}T07:00:00Z`).getTime();
    await db.noticeChoice.updateMany({data: {monthlySent: null}});
    expect(await sendMonthly(db)).toBe(0);
  });
});
