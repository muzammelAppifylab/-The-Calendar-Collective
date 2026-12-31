import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {drainWebhooks, webhookDeps} from '../../src/server/webhooks/deliver';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** What anybody can do to somebody else's address or in bulk, and what staff may not see: each stays closed. */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const HOST = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];

describe.skipIf(!DATABASE_URL)('limits and privacy (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  const giveRole = async (email: string, slug: string, codenames: string[]) => {
    const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
    expect(perms).toHaveLength(codenames.length);
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    await db.userRole.createMany({data: [{userId: await userId(email), roleId: role.id}], skipDuplicates: true});
    return role.id;
  };
  const service = async (over: Json = {}, by = host) => {
    const made = await by.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as Json;
  };
  const book = (over: Json = {}, by = guest()) =>
    by.post('/site-api/bookings', {appointment: 'intro-call', start: at(10), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await giveRole('host@example.test', 'host', HOST);
    emails.length = 0;
  });

  describe('limits', () => {
    const tryCode = (address: string) => new Browser(app, address).post('/site-api/coupons/check', {appointment: 'intro-call', code: 'NOPE123'});

    it('an IPv6 network counts as one address; another network has its own', async () => {
      await service();
      for (let i = 0; i < 20; i++) expect((await tryCode(`2001:db8:1:2${i.toString(16).padStart(2, '0')}::1`)).status).not.toBe(429);
      expect((await tryCode('2001:db8:1:2ff::9')).status).toBe(429);
      expect((await tryCode('2001:db8:1:300::1')).status).not.toBe(429);
    });

    it('a burst gets no more through than one after another', async () => {
      await service();
      const one = new Browser(app, '198.51.100.77');
      await one.get('/site-api/auth/csrf');
      // Saving an attempt takes a moment, so all of them are at it together.
      await db.$executeRaw`CREATE OR REPLACE FUNCTION test_slow_attempt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.5); RETURN NEW; END $$`;
      await db.$executeRaw`CREATE TRIGGER test_slow_attempt BEFORE INSERT ON "booking_attempts" FOR EACH ROW EXECUTE FUNCTION test_slow_attempt()`;
      try {
        const all = await Promise.all(Array.from({length: 40}, () => one.post('/site-api/coupons/check', {appointment: 'intro-call', code: 'NOPE123'})));
        expect(all.filter(r => r.status !== 429).length).toBeLessThanOrEqual(20);
      } finally {
        await db.$executeRaw`DROP TRIGGER test_slow_attempt ON "booking_attempts"`;
        await db.$executeRaw`DROP FUNCTION test_slow_attempt()`;
      }
      expect((await tryCode('198.51.100.77')).status).toBe(429);
    });

    it('the built-in checkout: so many from one place, by JSON and by a plain form', async () => {
      const one = new Browser(app, '198.51.100.78');
      const buy = () => one.post('/site-api/checkout', {price: 'pro', gateway: 'stripe', successPath: '/thanks/', cancelPath: '/'});
      for (let i = 0; i < 20; i++) expect((await buy()).status).not.toBe(429);
      const refused = await buy();
      expect([refused.status, refused.json.error]).toEqual([429, 'rate_limited']);
      const form = await app.request('https://shop.example.test/site-api/checkout', {
        method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded', origin: 'https://shop.example.test', 'sec-fetch-site': 'same-origin', 'cf-connecting-ip': '198.51.100.78'},
        body: 'price=pro&gateway=stripe',
      });
      expect([form.status, form.headers.get('location')]).toEqual([303, '/checkout/?error=rate_limited']);
      // Somebody else, and somebody signed in from the same place, still buy.
      expect((await new Browser(app, '198.51.100.79').post('/site-api/checkout', {price: 'pro', gateway: 'stripe'})).status).not.toBe(429);
    });
  });

  describe('an address that has a booking already', () => {
    const mails = (to: string) => emails.filter(m => m.to === to);
    const free = async (hour: number, path = '/site-api/appointments/intro-call/slots', by = guest()) =>
      JSON.stringify((await by.get(`${path}?from=${day()}&to=${day()}&tz=UTC`)).json).includes(`"start":"${at(hour)}"`);
    const theirLink = async () => {
      await runEffectsJob(db, {});
      return mails('maria@example.test').map(m => m.path?.match(/^\/book\/manage\/([^/]+)\/$/)?.[1]).find(Boolean)!;
    };

    it('answers the page exactly as a new one, books nothing, keeps the time a while and tells the address itself', async () => {
      await service();
      expect((await book()).status).toBe(201);
      const token = await theirLink();
      emails.length = 0;
      const headers = {'idempotency-key': 'a-stranger-looks-1'};
      const by = guest();
      const body = (over: Json) => ({appointment: 'intro-call', start: at(12), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over});
      const known = await by.request('POST', '/site-api/bookings', body({}), headers);
      const fresh = await book({start: at(14), email: 'new@example.test'});
      const plain = (r: Json) => JSON.parse(JSON.stringify(r).replaceAll(at(14), at(12)).replaceAll(at(15), at(13)).replaceAll(at(10), at(8)));
      expect(known.status).toBe(fresh.status);
      expect({...plain(known.json), booking: {...plain(known.json).booking, changesCloseAt: ''}}).toEqual({...plain(fresh.json), booking: {...plain(fresh.json).booking, changesCloseAt: ''}});
      expect(known.json.check).toBe('one');
      expect(await db.booking.count({where: {email: 'maria@example.test'}})).toBe(1);
      // To everybody the time is taken as if booked: to look at, to book, and with the same key.
      expect([await free(12), await free(14), await free(16)]).toEqual([false, false, true]);
      expect((await book({start: at(12), email: 'other@example.test'})).json.error).toBe('slot_unavailable');
      expect((await by.request('POST', '/site-api/bookings', body({}), headers)).json).toEqual(known.json);
      await db.bookingAttempt.deleteMany();
      expect((await by.request('POST', '/site-api/bookings', body({start: at(16)}), headers)).json.error).toBe('idempotency_conflict');
      // The address hears of it once, with the link to what it has.
      const told = mails('maria@example.test');
      expect(told.map(m => m.subject)).toEqual(['Nothing new was booked: Intro call']);
      expect(told[0]!.text).toContain(`/book/manage/${token}/`);
      expect(JSON.stringify([told[0]!.sent!.subject, told[0]!.sent!.text])).not.toContain('Intro call');
      // Its own link may still move there.
      expect(await free(12, `/site-api/bookings/by-token/${token}/slots`)).toBe(true);
      expect((await guest().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: at(12)})).status).toBe(200);
    });

    it('says a taken time is taken, as to anybody, and frees the kept one when the old booking is cancelled', async () => {
      await service();
      expect((await book()).status).toBe(201);
      const token = await theirLink();
      expect((await book({start: at(12), email: 'other@example.test'})).status).toBe(201);
      expect((await book({start: at(12)})).json.error).toBe('slot_unavailable');
      expect((await book({start: at(14)})).json.check).toBe('one');
      expect(await free(14)).toBe(false);
      expect((await guest().post(`/site-api/bookings/by-token/${token}/cancel`, {})).status).toBe(200);
      expect(await free(14)).toBe(true);
      await db.bookingAttempt.deleteMany();
      expect((await book({start: at(14)})).status).toBe(201);
      expect(await db.booking.count({where: {email: 'maria@example.test', status: 'CONFIRMED'}})).toBe(1);
    });

    it('an account’s address typed by a visitor too; who is signed in, and staff, are still told', async () => {
      const {id} = await service();
      const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
      const mine = (hour: number) => member.post('/site-api/bookings', {appointment: 'intro-call', start: at(hour), timezone: 'UTC', firstName: 'Mem', lastName: 'Ber', answers: {}});
      const first = await mine(10);
      expect([first.status, 'check' in first.json]).toEqual([201, false]);
      expect((await book({start: at(12), email: 'member@example.test'})).json.check).toBe('one');
      expect((await mine(14)).json.error).toBe('already_booked');
      expect(await db.booking.count()).toBe(1);
      // No rule, nothing to hide: the page says "You're booked".
      expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {allowRepeat: true})).status).toBe(200);
      const open = await book({start: at(16)});
      expect([open.status, 'check' in open.json]).toEqual([201, false]);
    });

    it('while emails can’t go out nobody would hear of it: the page says so itself', async () => {
      await service();
      expect((await book()).status).toBe(201);
      await db.platformSetting.upsert({where: {id: 1}, create: {id: 1, emailProblem: 'E_EMAIL_NOT_SET_UP'}, update: {emailProblem: 'E_EMAIL_NOT_SET_UP'}});
      expect((await book({start: at(12)})).json.error).toBe('already_booked');
    });
  });

  describe('the waiting list', () => {
    const join = (over: Json = {}, by = guest()) => by.post('/site-api/waiting-list', {appointment: 'intro-call', name: 'Maria', email: 'maria@example.test', timezone: 'UTC', from: day(400), until: day(401), ...over});
    const entry = () => db.waitlistEntry.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {name: true, timezone: true, fromDate: true}});

    it('a stranger neither changes an entry nor fills its inbox, from however many places', async () => {
      await service({waitMin: 30});
      expect((await join()).status).toBe(201);
      const before = await entry();
      const more = [];
      for (let i = 1; i <= 5; i++) more.push((await join({name: 'BUY NOW', timezone: 'Asia/Tokyo', from: day(410 + i), until: day(411 + i)})).status);
      expect(more).toEqual([201, 201, 429, 429, 429]);
      expect(await entry()).toEqual(before);
      // One when they joined, one more that says which days they have.
      const sent = emails.filter(e => e.to === 'maria@example.test');
      expect(sent).toHaveLength(2);
      expect(JSON.stringify(sent)).not.toContain('BUY NOW');
      // Waiting never uses up the bookings an address may make.
      expect((await book()).status).toBe(201);
    });

    it('an account changes its own days', async () => {
      await service({waitMin: 30});
      const maria = await signedIn(app, 'maria@example.test', undefined, '203.0.113.9');
      expect((await join({}, maria)).status).toBe(201);
      expect((await join({name: 'Maria L', from: day(420), until: day(421)}, maria)).status).toBe(201);
      expect(await entry()).toMatchObject({name: 'Maria L', fromDate: new Date(`${day(420)}T00:00:00Z`)});
    });
  });

  describe('clients’ addresses, for staff who see them masked', () => {
    it('a guest’s own calendar file, by any link staff are given, names nobody; the client’s still lists the guests', async () => {
      await service();
      expect((await book({guests: ['ann@example.test']})).status).toBe(201);
      await runEffectsJob(db, {});
      const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
      const links = await host.get(`/site-api/bookings/admin/${id}/guests/links`);
      expect(JSON.stringify(links.json)).not.toContain('ann@example.test');
      const [link] = links.json.guests as Json[];
      const file = await guest().get(new URL(link!.calendarUrl).pathname);
      expect(file.status).toBe(200);
      expect(String(file.json.text)).toContain('BEGIN:VEVENT');
      expect(String(file.json.text)).not.toContain('ann@');
      const mail = emails.find(e => e.to === 'maria@example.test' && e.path?.startsWith('/book/manage/'))!;
      const own = await guest().get(`/site-api/bookings/by-token/${mail.path!.split('/')[3]}/invite.ics`);
      expect(String(own.json.text).replace(/\r\n /g, '')).toContain('mailto:ann@example.test');
    });

    it('the details sent to a thank-you page: turned on, and pointed elsewhere, only by who may see addresses', async () => {
      const page = 'https://shop.example.com/thanks';
      const refused = await host.post('/site-api/appointments/manage', {title: 'X', durationMin: 60, timezone: 'UTC', weeklyHours: allWeek, questions: [], confirmationRedirectUrl: page, redirectDetails: true});
      expect([refused.status, Object.keys(refused.json.fields as object)]).toEqual([422, ['redirectDetails']]);
      const {id} = await service({confirmationRedirectUrl: page});
      const patch = (body: Json, by = host) => by.request('PATCH', `/site-api/appointments/manage/${id}`, body);
      expect((await patch({redirectDetails: true})).status).toBe(422);
      expect((await patch({redirectDetails: true}, owner)).status).toBe(200);
      // The host's form sends both back as they are: that, and turning it off, stay theirs.
      expect((await patch({title: 'Intro', confirmationRedirectUrl: page, redirectDetails: true})).status).toBe(200);
      const moved = await patch({confirmationRedirectUrl: 'https://mine.example.com/log'});
      expect([moved.status, Object.keys(moved.json.fields as object)]).toEqual([422, ['confirmationRedirectUrl']]);
      expect((await patch({confirmationRedirectUrl: 'https://mine.example.com/log', redirectDetails: false})).status).toBe(200);
      expect((await patch({redirectDetails: true})).status).toBe(422);
      await giveRole('host@example.test', 'trusted', ['site:booking:emails']);
      expect((await patch({redirectDetails: true})).status).toBe(200);
    });

    it('an email to the host leaves out an address given as an answer, unless its writer may see them; a number stays', async () => {
      const made = await service({questions: [{label: 'Partner', kind: 'email', required: false}, {label: 'Mobile', kind: 'phone', required: false}]});
      const [partner, mobile] = made.questions as Json[];
      const rule = (by: Browser, subject: string) =>
        by.post('/site-api/automations', {appointmentId: made.id, trigger: 'booked', offsetMin: 0, recipient: 'host', subject, body: `P: {{answer_${partner!.id}}} M: {{answer_${mobile!.id}}}`, answerFallback: 'not said'});
      const results = [await rule(host, 'By the host'), await rule(owner, 'By the owner')];
      expect(results.map(r => r.status), JSON.stringify(results.map(r => r.json))).toEqual([201, 201]);
      expect((await book({answers: {[partner!.id]: 'secret.partner@example.test', [mobile!.id]: '+44 20 7946 0000'}})).status).toBe(201);
      await runEffectsJob(db, {});
      const text = (subject: string) => emails.find(e => e.to === 'host@example.test' && e.subject === subject)!.text!;
      expect(text('By the host')).toContain('P: not said');
      expect(text('By the host')).toContain('7946 0000');
      expect(text('By the owner')).toContain('P: secret.partner@example.test');
    });

    it('a webhook moved while its client details are turned off takes no message written before with it', async () => {
      const realFetch = webhookDeps.fetch;
      const posts: {url: string; body: string}[] = [];
      let status = 500;
      webhookDeps.fetch = (async (url: string, init?: RequestInit) => {
        posts.push({url: String(url), body: String(init?.body)});
        return new Response('', {status});
      }) as typeof webhookDeps.fetch;
      try {
        await signedIn(app, 'member@example.test', undefined, '203.0.113.3').then(async member => {
          await giveRole('member@example.test', 'integrator', ['site:webhook:manage']);
          await service();
          const made = await owner.post('/site-api/webhooks', {url: 'https://hooks.example.com/real', events: ['booking.created'], includeClient: true});
          const plain = await owner.post('/site-api/webhooks', {url: 'https://plain.example.com/x', events: ['booking.created']});
          const ids = [made, plain].map(r => (r.json.subscription as Json).id as number);
          expect((await book()).status).toBe(201);
          await runEffectsJob(db, {});
          expect(posts.some(p => p.url.includes('/real') && p.body.includes('maria@example.test'))).toBe(true);
          expect(await db.webhookDelivery.count()).toBe(2);
          status = 200;
          for (const id of ids) expect((await member.request('PATCH', `/site-api/webhooks/${id}`, {url: 'https://mine.example.com/x', includeClient: false})).status).toBe(200);
          await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 minute'`;
          posts.length = 0;
          await drainWebhooks(db);
          // The plain one's waiting message still goes: it never said who booked.
          expect(posts.map(p => p.url)).toEqual(['https://mine.example.com/x']);
          expect(JSON.stringify(posts)).not.toContain('maria@example.test');
        });
      } finally {
        webhookDeps.fetch = realFetch;
      }
    });
  });

  describe('invitations to a role', () => {
    const invite = async (by: Browser, slug: string, email: string) => {
      const made = await by.post(`/site-api/role-access/${slug}/invites`, {email});
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      return String(made.json.path).split('#')[1]!;
    };
    const accept = (by: Browser, token: string) => by.post('/site-api/role-access/invites/accept', {token});

    it('end with the access of whoever sent them, and when the role grows past it', async () => {
      const lead = await signedIn(app, 'lead@example.test', undefined, '203.0.113.5');
      const friend = await signedIn(app, 'friend@example.test', undefined, '203.0.113.6');
      const leadRole = await giveRole('lead@example.test', 'lead', ['site:user:update', 'site:user:read', 'site:role:read', ...HOST]);
      const leadId = await userId('lead@example.test');
      const token = await invite(lead, 'host', 'friend@example.test');
      const has = async () => (await db.userRole.count({where: {user: {email: 'friend@example.test'}, role: {slug: 'host'}}})) === 1;

      await db.user.update({where: {id: leadId}, data: {status: 'suspended'}});
      expect((await accept(friend, token)).status).toBe(404);
      await db.user.update({where: {id: leadId}, data: {status: 'active'}});
      await db.userRole.deleteMany({where: {userId: leadId, roleId: leadRole}});
      expect((await accept(friend, token)).status).toBe(404);
      await db.userRole.create({data: {userId: leadId, roleId: leadRole}});
      const more = await db.permission.findFirstOrThrow({where: {codename: 'site:booking:emails'}, select: {id: true}});
      const {id: hostRole} = await db.role.findUniqueOrThrow({where: {slug: 'host'}, select: {id: true}});
      await db.rolePermission.create({data: {roleId: hostRole, permissionId: more.id}});
      expect((await accept(friend, token)).status).toBe(404);
      expect(await has()).toBe(false);
      await db.rolePermission.deleteMany({where: {roleId: hostRole, permissionId: more.id}});
      expect((await accept(friend, token)).status).toBe(200);
      expect(await has()).toBe(true);
      expect((await accept(friend, token)).status).toBe(404);
      // The owner's work too.
      const other = await signedIn(app, 'other@example.test', undefined, '203.0.113.7');
      expect((await accept(other, await invite(owner, 'host', 'other@example.test'))).status).toBe(200);
    });
  });
});
