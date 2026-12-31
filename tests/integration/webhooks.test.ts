import {createHmac} from 'node:crypto';

import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {createDb} from '../../src/platform/db';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {runEffectsJob} from '../../src/server/effects';
import {eraseClient} from '../../src/server/erase';
import {addDays} from '../../src/server/slots';
import {loadForEmail} from '../../src/server/booking-notices';
import {drainWebhooks, webhookDeps, webhookStep} from '../../src/server/webhooks/deliver';
import {unlockSecret} from '../../src/server/webhooks/seal';
import {SLACK_SECRET} from '../../src/server/webhooks/slack';
import {env} from './support/cloudflare-workers';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Outgoing webhooks against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.6): who may manage them,
 * the secret shown once, URL refusals, each booking change announced once and signed (Standard Webhooks), a
 * retry with the same id and bytes, 410, 24 hours failing, two drains at once, the cleanup. No real outbound
 * call: `webhookDeps.fetch` is a fake receiver.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const RECEIVER = 'https://hooks.example.com/bookings/s3cr3t-path';
const PHONE = '+44 20 7946 0000';

interface Post {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const posts: Post[] = [];
/** The fake receiver's answer per post (default 200). */
let answer: (post: Post) => Response | Promise<Response> = () => new Response('ok', {status: 200});
const realFetch = webhookDeps.fetch;

const verify = (secret: string, p: Post) => {
  const mac = createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64'))
    .update(`${p.headers['webhook-id']}.${p.headers['webhook-timestamp']}.${p.body}`)
    .digest('base64');
  return p.headers['webhook-signature'] === `v1,${mac}`;
};
const payload = (p: Post) => JSON.parse(p.body) as {type: string; timestamp: string; data: Record<string, any>};
const deliveries = () =>
  db.webhookDelivery.findMany({
    select: {id: true, eventId: true, event: true, bookingId: true, status: true, attempts: true, responseCode: true, lastError: true, body: true},
    orderBy: {id: 'asc'},
  });
const confirmationToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  if (!mail) throw new Error(`no confirmation email to ${to}`);
  return mail.path!.split('/')[3]!;
};

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('outgoing webhooks (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let host: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => {
    webhookDeps.fetch = realFetch;
    delete env[SLACK_SECRET];
  });
  beforeEach(async () => {
    await resetDatabase();
    posts.length = 0;
    answer = () => new Response('ok', {status: 200});
    webhookDeps.fetch = async (url, init) => {
      const post: Post = {url, headers: Object.fromEntries(new Headers(init.headers).entries()), body: String(init.body)};
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      posts.push(post);
      return answer(post);
    };
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    await giveRole('host@example.test', 'host', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']);
    const made = await host.post('/site-api/appointments/manage', {
      title: 'Intro call',
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
      questions: [],
      locations: [{kind: 'PLATFORM_MEETING'}, {kind: 'PHONE_INVITEE'}],
    });
    expect(made.status).toBe(201);
  });

  const subscribe = async (browser: Browser, over: Record<string, unknown> = {}) => {
    const res = await browser.post('/site-api/webhooks', {url: RECEIVER, events: ['booking.created', 'booking.rescheduled', 'booking.cancelled', 'booking.no_show'], ...over});
    expect(res.status).toBe(201);
    return {id: (res.json.subscription as {id: number}).id, secret: res.json.secret as string};
  };
  const book = async (email = 'maria@example.test', hour = 10) => {
    const res = await new Browser(app, '198.51.100.7').post('/site-api/bookings', {
      appointment: 'intro-call',
      start: slot(hour),
      timezone: 'Europe/London',
      firstName: 'Maria',
      lastName: 'Lopez',
      email,
      answers: {},
      location: 1,
      phone: PHONE,
    });
    expect(res.status).toBe(201);
    return db.booking.findFirstOrThrow({where: {email}, select: {id: true, version: true}});
  };

  it('owner only: the secret once (a hint after), URL refusals, the cap of 20, edit, turn off, rotate, delete', async () => {
    // Nobody else holds it by default.
    expect((await member.get('/site-api/webhooks')).status).toBe(403);
    expect((await host.post('/site-api/webhooks', {url: RECEIVER, events: ['booking.created']})).status).toBe(403);
    expect((await new Browser(app).get('/site-api/webhooks')).status).toBe(401);

    for (const url of ['http://hooks.example.com/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://localhost/x', 'https://db.internal/x', 'https://box.local/x', 'https://1.2.3.4.nip.io/x', 'https://a.sslip.io/x']) {
      const res = await owner.post('/site-api/webhooks', {url, events: ['booking.created']});
      expect(res.status, url).toBe(422);
      expect(Object.keys(res.json.fields as object)).toEqual(['url']);
    }
    expect((await owner.post('/site-api/webhooks', {url: RECEIVER, events: []})).status).toBe(422);

    const {id, secret} = await subscribe(owner, {notifyEmail: 'Ops@Example.com'});
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    const listed = await owner.get('/site-api/webhooks');
    expect(listed.headers.get('cache-control')).toBe('private, no-store');
    const items = listed.json.items as Array<Record<string, unknown>>;
    expect(items).toEqual([
      expect.objectContaining({id, url: RECEIVER, status: 'active', secretHint: secret.slice(-5, -1), notifyEmail: 'ops@example.com', failingSince: null}),
    ]);
    expect(JSON.stringify(listed.json)).not.toContain(secret.slice(6, 30));
    const audit = await db.auditEvent.findFirst({where: {action: 'webhook_created'}, select: {meta: true}});
    expect(JSON.stringify(audit)).not.toContain(secret.slice(6, 30));

    // Edit, off, on.
    const edited = await owner.request('PATCH', `/site-api/webhooks/${id}`, {events: ['booking.cancelled'], url: 'https://other.example.com/in'});
    expect(edited.status).toBe(200);
    expect(edited.json.subscription).toMatchObject({events: ['booking.cancelled'], url: 'https://other.example.com/in'});
    expect((await owner.request('PATCH', `/site-api/webhooks/${id}`, {url: 'https://10.1.1.1/'})).status).toBe(422);
    expect((await owner.request('PATCH', `/site-api/webhooks/${id}`, {enabled: false})).json.subscription).toMatchObject({status: 'off'});
    await db.webhookSubscription.update({where: {id}, data: {failingSince: new Date()}});
    expect((await owner.request('PATCH', `/site-api/webhooks/${id}`, {enabled: true})).json.subscription).toMatchObject({status: 'active', failingSince: null});
    expect((await owner.request('PATCH', `/site-api/webhooks/999`, {enabled: true})).status).toBe(404);

    // Rotate: a new secret, once; the old one is gone.
    const rotated = await owner.post(`/site-api/webhooks/${id}/rotate`);
    expect(rotated.status).toBe(200);
    expect(rotated.json.secret).not.toBe(secret);
    const kept = await db.webhookSubscription.findUniqueOrThrow({where: {id}, select: {secret: true, secretHint: true}});
    // Locked in the database, and only this site opens it.
    expect(kept.secret).toMatch(/^v1\./);
    expect(kept.secretHint).toBe((rotated.json.subscription as {secretHint: string}).secretHint);
    expect(await unlockSecret(kept.secret)).toBe(rotated.json.secret);
    expect(await unlockSecret(`${kept.secret.slice(0, -3)}AAA`)).toBeNull();

    // The cap.
    for (let i = 1; i < 20; i++) await subscribe(owner, {url: `https://hooks.example.com/${i}`});
    const over = await owner.post('/site-api/webhooks', {url: RECEIVER, events: ['booking.created']});
    expect(over.status).toBe(409);
    expect(await db.webhookSubscription.count()).toBe(20);

    expect((await owner.delete(`/site-api/webhooks/${id}`)).status).toBe(200);
    expect((await owner.delete(`/site-api/webhooks/${id}`)).status).toBe(404);
    expect((await owner.get(`/site-api/webhooks/${id}/deliveries`)).status).toBe(404);
  });

  it('a booking’s life: created, ONE rescheduled with the old and new times, cancelled; signed; ids only; each once', async () => {
    const {id: subId, secret} = await subscribe(owner);
    const booking = await book();
    expect(posts).toHaveLength(1);
    const created = posts[0]!;
    expect(created.url).toBe(RECEIVER);
    expect(created.headers['content-type']).toBe('application/json');
    expect(created.headers['webhook-id']).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(Number(created.headers['webhook-timestamp'])).toBeGreaterThan(Date.now() / 1000 - 60);
    expect(verify(secret, created)).toBe(true);
    const c = payload(created);
    expect(c.type).toBe('booking.created');
    expect(c.data.booking).toMatchObject({
      id: booking.id,
      version: 1,
      status: 'CONFIRMED',
      startsAt: slot(),
      durationMin: 60,
      timezone: 'Europe/London',
      appointment: {slug: 'intro-call', title: 'Intro call'},
      hostIds: [await userId('host@example.test')],
      userId: null,
      guestCount: 0,
      location: {kind: 'PHONE_INVITEE'},
    });

    // Reschedule and cancel through the manage link.
    const token = confirmationToken('maria@example.test');
    const visitor = new Browser(app, '198.51.100.8');
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    expect(posts).toHaveLength(2);
    const r = payload(posts[1]!);
    expect(r.type).toBe('booking.rescheduled');
    expect(r.data.booking).toMatchObject({id: booking.id, version: 2, startsAt: slot(14)});
    expect(r.data.previous).toEqual({startsAt: slot(), endsAt: slot(11)});
    expect(posts[1]!.headers['webhook-id']).not.toBe(created.headers['webhook-id']);

    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`, {reason: 'Something came up at work'})).status).toBe(200);
    expect(posts).toHaveLength(3);
    const x = payload(posts[2]!);
    expect(x.type).toBe('booking.cancelled');
    expect(x.data.cancellation).toMatchObject({by: 'invitee'});

    // Never a token, an address, a phone number, a name or the cancel note.
    const tokens = emails.flatMap(e => [...(e.text ?? '').matchAll(/[A-Za-z0-9_-]{43}/g)].map(m => m[0]));
    expect(tokens.length).toBeGreaterThan(0);
    for (const p of posts) {
      for (const secretish of [token, ...tokens, 'maria@example.test', 'Maria', 'Lopez', '7946', 'Something came up', 'host@example.test', secret.slice(6)]) {
        expect(p.body).not.toContain(secretish);
      }
      expect(Object.values(p.headers).join(' ')).not.toContain(secret.slice(6));
    }

    // A drain that runs again announces nothing new; every row delivered once.
    await db.$executeRaw`INSERT INTO "booking_fx_queue" ("booking_id", "version") VALUES (${booking.id}, 3) ON CONFLICT DO NOTHING`;
    await runEffectsJob(db, {});
    expect(posts).toHaveLength(3);
    const rows = await deliveries();
    expect(rows.map(d => [d.event, d.status, d.attempts, d.responseCode])).toEqual([
      ['booking.created', 'delivered', 1, 200],
      ['booking.rescheduled', 'delivered', 1, 200],
      ['booking.cancelled', 'delivered', 1, 200],
    ]);
    // The log, newest first.
    const log = await owner.get(`/site-api/webhooks/${subId}/deliveries`);
    expect((log.json.items as Array<{event: string}>).map(d => d.event)).toEqual(['booking.cancelled', 'booking.rescheduled', 'booking.created']);
    expect(JSON.stringify(log.json)).not.toContain('"body"');
  });

  it('who booked, only where it is ticked: name, email and phone; gone with the client; nobody without the right turns it on or sends it elsewhere', async () => {
    await giveRole('member@example.test', 'integrator', ['site:webhook:manage']);
    expect((await member.post('/site-api/webhooks', {url: RECEIVER, events: ['booking.created'], includeClient: true})).status).toBe(403);
    const plain = await subscribe(member, {url: 'https://plain.example.com/x'});
    expect((await member.request('PATCH', `/site-api/webhooks/${plain.id}`, {includeClient: true})).status).toBe(403);
    const {id} = await subscribe(owner, {includeClient: true});
    // Theirs to edit, but not to send who booked to a place of their own.
    expect((await member.request('PATCH', `/site-api/webhooks/${id}`, {url: 'https://mine.example.com/x'})).status).toBe(403);
    expect((await member.request('PATCH', `/site-api/webhooks/${id}`, {url: 'https://mine.example.com/x', includeClient: true})).status).toBe(403);
    expect((await member.request('PATCH', `/site-api/webhooks/${id}`, {url: RECEIVER, includeClient: true, events: ['booking.created', 'booking.cancelled']})).status).toBe(200);
    expect((await member.request('PATCH', `/site-api/webhooks/${plain.id}`, {url: 'https://plain.example.com/y'})).status).toBe(200);
    expect((await member.request('PATCH', '/site-api/webhooks/999', {url: RECEIVER})).status).toBe(404);

    const booking = await book();
    const to = (url: string) => posts.find(p => p.url === url)!;
    expect(payload(to(RECEIVER)).data.booking).toMatchObject({id: booking.id, client: {name: 'Maria Lopez', email: 'maria@example.test', phone: '+442079460000'}});
    expect(payload(to('https://plain.example.com/y')).data.booking).not.toHaveProperty('client');

    // Erased: the kept messages go. A run that had already read the booking puts nothing back.
    await db.$executeRaw`UPDATE "bookings" SET "starts_at" = "starts_at" - interval '9 days', "ends_at" = "ends_at" - interval '9 days' WHERE "id" = ${booking.id}`;
    const loaded = (await loadForEmail(db, booking.id))!;
    expect(await eraseClient(db, {kind: 'g', id: booking.id})).toEqual({done: 1});
    expect(await db.webhookDelivery.count()).toBe(0);
    await db.$executeRaw`DELETE FROM "booking_syncs" WHERE "booking_id" = ${booking.id}`;
    expect(await webhookStep(db, loaded)).toBe(0);
    expect(await db.webhookDelivery.count()).toBe(0);
    // Off again by anybody who manages webhooks.
    expect((await member.request('PATCH', `/site-api/webhooks/${id}`, {url: 'https://mine.example.com/x', includeClient: false})).status).toBe(200);
  });

  it('Slack: off until its link is on the Secrets page; one line for booked, moved and cancelled, never who the client is; the same retries', async () => {
    const LINK = 'https://hooks.slack.com/services/T000/B000/s3cr3t';
    const slack = async () => (await owner.get('/site-api/webhooks')).json.slack;
    expect(await slack()).toMatchObject({link: 'missing', secretName: 'SLACK_WEBHOOK_URL', status: 'off'});
    expect((await owner.request('PUT', '/site-api/webhooks/slack', {on: true})).status).toBe(409);
    env[SLACK_SECRET] = 'https://hooks.slack.com.evil.example/services/T000/B000/s3cr3t';
    expect(await slack()).toMatchObject({link: 'invalid'});
    expect((await owner.request('PUT', '/site-api/webhooks/slack', {on: true})).status).toBe(409);
    env[SLACK_SECRET] = LINK;
    expect((await host.request('PUT', '/site-api/webhooks/slack', {on: true})).status).toBe(403);
    // Booked before it was on: not news.
    const old = await book('old@example.test', 18);
    await Promise.all([1, 2].map(() => owner.request('PUT', '/site-api/webhooks/slack', {on: true})));
    expect(await db.webhookSubscription.findMany({select: {kind: true, url: true, secret: true, status: true}})).toEqual([{kind: 'slack', url: '', secret: '', status: 'active'}]);
    await db.$executeRaw`INSERT INTO "booking_fx_queue" ("booking_id", "version") VALUES (${old.id}, 1)`;
    await runEffectsJob(db, {});
    expect(posts).toHaveLength(0);

    await db.appointment.updateMany({data: {title: 'Cut & <!channel>'}});
    const day = (at: string) => new Intl.DateTimeFormat('en-GB', {weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'}).format(new Date(at)).replace(',', '');
    const name = (await db.user.findUniqueOrThrow({where: {email: 'host@example.test'}, select: {name: true}})).name;
    const what = 'Cut &amp; &lt;!channel&gt;';
    answer = () => new Response('busy', {status: 503});
    await book();
    answer = () => new Response('ok');
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second'`;
    await drainWebhooks(db);
    const token = confirmationToken('maria@example.test');
    const visitor = new Browser(app, '198.51.100.8');
    await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)});
    await visitor.post(`/site-api/bookings/by-token/${token}/cancel`, {reason: 'Something came up'});
    expect(posts.every(p => p.url === LINK && !('webhook-signature' in p.headers))).toBe(true);
    const booked = {text: `New booking: ${what}, ${day(slot())} 10:00, with ${name}`};
    expect(posts.map(p => JSON.parse(p.body))).toEqual([
      booked,
      booked,
      {text: `Moved: ${what}, from ${day(slot())} 10:00 to ${day(slot())} 14:00, with ${name}`},
      {text: `Cancelled: ${what}, ${day(slot())} 14:00, with ${name}`},
    ]);

    // It isn't one of the webhooks: no list, edit or delete reaches it.
    const {id} = await db.webhookSubscription.findFirstOrThrow({select: {id: true}});
    expect((await owner.get('/site-api/webhooks')).json.items).toEqual([]);
    for (const res of [await owner.request('PATCH', `/site-api/webhooks/${id}`, {url: RECEIVER}), await owner.delete(`/site-api/webhooks/${id}`), await owner.post(`/site-api/webhooks/${id}/test`), await owner.post(`/site-api/webhooks/${id}/rotate`)]) expect(res.status).toBe(404);

    expect((await owner.post('/site-api/webhooks/slack/test')).json).toMatchObject({ok: true, status: 200});
    expect(JSON.parse(posts.at(-1)!.body).text).toContain('A test');
    expect((await owner.post('/site-api/webhooks/slack/test')).status).toBe(429);
    expect((await member.post('/site-api/webhooks/slack/test')).status).toBe(403);

    // The link was removed in Slack: off, and the owner told without it.
    await db.platformSetting.upsert({where: {id: 1}, create: {id: 1, ownerEmail: 'boss@example.test'}, update: {ownerEmail: 'boss@example.test'}});
    answer = () => new Response('gone', {status: 410});
    await book('second@example.test', 16);
    expect(await slack()).toMatchObject({status: 'gone'});
    const told = emails.filter(e => e.subject === 'Your Slack notices were turned off');
    expect(told.map(e => e.to)).toEqual(['boss@example.test']);
    expect(told[0]!.text).not.toContain('s3cr3t');
    expect((await owner.post('/site-api/webhooks/slack/test')).status).toBe(409);
  });

  it('Slack answers too late: it may have the message, so it isn’t sent again; not reached at all, it is', async () => {
    env[SLACK_SECRET] = 'https://hooks.slack.com/services/T000/B000/s3cr3t';
    await owner.request('PUT', '/site-api/webhooks/slack', {on: true});
    const again = async () => {
      await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
      await drainWebhooks(db);
    };
    answer = () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'});
    };
    await book();
    answer = () => new Response('ok');
    await again();
    expect(posts).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{status: 'failed', attempts: 1, lastError: 'timeout'}]);

    answer = () => {
      throw new TypeError('fetch failed');
    };
    await book('second@example.test', 15);
    answer = () => new Response('ok');
    await again();
    await again();
    expect(posts).toHaveLength(3);
    expect((await deliveries()).at(-1)).toMatchObject({status: 'delivered', attempts: 2});
  });

  it('only the events a subscription asked for; an off one gets nothing; a no-show is announced', async () => {
    await subscribe(owner, {events: ['booking.no_show']});
    const off = await subscribe(owner, {url: 'https://off.example.com/x'});
    expect((await owner.request('PATCH', `/site-api/webhooks/${off.id}`, {enabled: false})).status).toBe(200);
    const booking = await book();
    expect(posts).toHaveLength(0);
    // Its start passed: a host marks the no-show.
    await db.$executeRaw`UPDATE "bookings" SET "starts_at" = now() - interval '2 hours', "ends_at" = now() - interval '1 hour' WHERE "id" = ${booking.id}`;
    const res = await host.post(`/site-api/bookings/admin/${booking.id}/no-show`);
    expect(res.status).toBe(200);
    expect(posts.map(p => [p.url, payload(p).type])).toEqual([[RECEIVER, 'booking.no_show']]);
    expect(await db.webhookDelivery.count({where: {subscriptionId: off.id}})).toBe(0);
  });

  it('a retry keeps the webhook-id and the exact body; signed fresh each time', async () => {
    const {secret} = await subscribe(owner);
    answer = () => new Response('busy', {status: 503});
    await book();
    expect(posts).toHaveLength(1);
    let [row] = await deliveries();
    expect(row).toMatchObject({status: 'pending', attempts: 1, responseCode: 503, lastError: 'http'});
    const sub = await db.webhookSubscription.findFirstOrThrow({select: {failingSince: true, status: true}});
    expect(sub.status).toBe('active');
    expect(sub.failingSince).not.toBeNull();
    // Not due yet: nothing is posted.
    await drainWebhooks(db);
    expect(posts).toHaveLength(1);

    answer = () => new Response(null, {status: 204});
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second'`;
    const result = await drainWebhooks(db);
    expect(result).toMatchObject({delivered: 1, retrying: 0});
    expect(posts).toHaveLength(2);
    const [first, second] = posts;
    expect(second!.headers['webhook-id']).toBe(first!.headers['webhook-id']);
    expect(second!.body).toBe(first!.body);
    expect(second!.body).toBe(row!.body);
    expect(verify(secret, first!)).toBe(true);
    expect(verify(secret, second!)).toBe(true);
    [row] = await deliveries();
    expect(row).toMatchObject({status: 'delivered', attempts: 2, responseCode: 204, lastError: null});
    // A success clears the failing clock.
    expect((await db.webhookSubscription.findFirstOrThrow({select: {failingSince: true}})).failingSince).toBeNull();
  });

  it('a redirect is never followed, and a timeout or a network error is tried again; 8 tries or 24 hours and it is given up', async () => {
    await subscribe(owner);
    answer = () => new Response(null, {status: 302, headers: {location: 'https://127.0.0.1/'}});
    await book();
    expect(posts).toHaveLength(1);
    expect((await deliveries())[0]).toMatchObject({status: 'pending', responseCode: 302, lastError: 'redirect'});

    answer = () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'});
    };
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second'`;
    await drainWebhooks(db);
    expect((await deliveries())[0]).toMatchObject({status: 'pending', attempts: 2, lastError: 'timeout', responseCode: null});

    // The eighth try fails: given up.
    answer = () => new Response('no', {status: 500});
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second', "attempts" = 7`;
    await drainWebhooks(db);
    expect((await deliveries())[0]).toMatchObject({status: 'failed', attempts: 8, responseCode: 500});

    // Older than 24 hours: given up without a post.
    await book('second@example.test', 15);
    const before = posts.length;
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second', "created_at" = now() - interval '25 hours', "status" = 'pending' WHERE "status" = 'pending'`;
    await drainWebhooks(db);
    expect(posts).toHaveLength(before);
    expect((await deliveries()).every(d => d.status === 'failed')).toBe(true);
  });

  it('a secret from before they were locked still signs, and is locked then; a given-up message is sent again by hand, once', async () => {
    const {id, secret} = await subscribe(owner);
    await db.webhookSubscription.update({where: {id}, data: {secret, secretHint: null}});
    answer = () => new Response('no', {status: 500});
    await book();
    expect(verify(secret, posts[0]!)).toBe(true);
    const kept = await db.webhookSubscription.findUniqueOrThrow({where: {id}, select: {secret: true, secretHint: true}});
    expect(kept).toEqual({secret: expect.stringMatching(/^v1\./), secretHint: secret.slice(-5, -1)});

    const row = await db.webhookDelivery.findFirstOrThrow({select: {id: true, eventId: true, body: true}});
    const again = (by = owner, delivery: unknown = row.id) => by.post(`/site-api/webhooks/${id}/deliveries/${delivery}/again`);
    // It is still being tried.
    expect((await again()).status).toBe(409);
    await db.webhookDelivery.updateMany({data: {status: 'failed', claimedAt: null}});
    expect((await again(host)).status).toBe(403);
    expect((await again(owner, 999999)).status).toBe(409);
    answer = () => new Response('ok');
    const both = await Promise.all([again(), again()]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({body: row.body, headers: {'webhook-id': row.eventId}});
    expect(verify(secret, posts[1]!)).toBe(true);
    expect(await db.webhookDelivery.findFirstOrThrow({select: {status: true, attempts: true}})).toEqual({status: 'delivered', attempts: 2});
  });

  it('410 turns the subscription off at once and tells its maker; nothing more is queued for it', async () => {
    await giveRole('member@example.test', 'integrator', ['site:webhook:manage']);
    const {id} = await subscribe(member);
    answer = () => new Response('gone', {status: 410});
    await book();
    expect(posts).toHaveLength(1);
    expect(await db.webhookSubscription.findUniqueOrThrow({where: {id}, select: {status: true}})).toEqual({status: 'gone'});
    expect((await deliveries())[0]).toMatchObject({status: 'failed', responseCode: 410});
    const notice = emails.filter(e => e.subject === 'A webhook was turned off');
    expect(notice.map(e => e.to)).toEqual(['member@example.test']);
    expect(notice[0]!.text).toContain('hooks.example.com answered 410 Gone');
    // Never the URL's path (often itself a secret).
    expect(notice[0]!.text).not.toContain('s3cr3t-path');
    await book('other@example.test', 15);
    expect(posts).toHaveLength(1);
    expect(await db.webhookDelivery.count()).toBe(1);
    expect((await owner.get('/site-api/webhooks')).json.items).toEqual([expect.objectContaining({id, status: 'gone'})]);
  });

  it('failing for 24 hours turns it off and emails the owner’s address; other pending rows are not posted', async () => {
    const {id} = await subscribe(owner, {notifyEmail: 'ops@example.com'});
    answer = () => new Response('down', {status: 503});
    await book();
    await book('second@example.test', 15);
    expect(posts).toHaveLength(2);
    expect(emails.some(e => e.subject === 'A webhook was turned off')).toBe(false);
    // A day later, still failing.
    await db.$executeRaw`UPDATE "webhook_subscriptions" SET "failing_since" = now() - interval '25 hours'`;
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second' WHERE "booking_id" = (SELECT min("booking_id") FROM "webhook_deliveries")`;
    const result = await drainWebhooks(db);
    expect(result).toMatchObject({disabled: 1});
    expect(await db.webhookSubscription.findUniqueOrThrow({where: {id}, select: {status: true}})).toEqual({status: 'failing'});
    const notice = emails.filter(e => e.subject === 'A webhook was turned off');
    expect(notice.map(e => e.to)).toEqual(['ops@example.com']);
    expect(notice[0]!.text).toContain('failed for 24 hours');
    expect(notice[0]!.path).toBe('/dashboard/webhooks');
    // Its pending rows: cancelled when reached, never posted.
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "next_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
    await drainWebhooks(db);
    expect(posts).toHaveLength(3);
    expect((await deliveries()).map(d => d.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('the platform owner made it and saved no address: it is turned off and logged, no email', async () => {
    await subscribe(owner);
    answer = () => new Response('gone', {status: 410});
    await book();
    expect(await db.webhookSubscription.findFirstOrThrow({select: {status: true}})).toEqual({status: 'gone'});
    expect(emails.some(e => e.subject === 'A webhook was turned off')).toBe(false);
  });

  it('two drains at once never post the same row twice; a row another run holds is skipped', async () => {
    const {id} = await subscribe(owner);
    await db.$executeRaw`
      INSERT INTO "webhook_deliveries" ("subscription_id", "event_id", "event", "booking_id", "booking_version", "body")
      SELECT ${id}, '01ARZ3NDEKTSV4RRFFQ69G' || lpad(i::text, 4, '0'), 'booking.created', i, 1, '{"n":' || i || '}'
      FROM generate_series(1, 30) i`;
    const ids = (await deliveries()).map(d => d.id);
    answer = async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
      return new Response(null, {status: 200});
    };
    const one = createDb(DATABASE_URL);
    const two = createDb(DATABASE_URL);
    const holder = createDb(DATABASE_URL);
    try {
      let release!: () => void;
      const releasing = new Promise<void>(resolve => (release = resolve));
      let locked!: () => void;
      const lockedNow = new Promise<void>(resolve => (locked = resolve));
      const holding = holder.$transaction(
        async tx => {
          await tx.$queryRaw`SELECT "id" FROM "webhook_deliveries" WHERE "id" = ${ids[0]!} FOR UPDATE`;
          locked();
          await releasing;
        },
        {timeout: 20_000}
      );
      await lockedNow;
      const [a, b] = await Promise.all([drainWebhooks(one, {batch: 4, concurrency: 3}), drainWebhooks(two, {batch: 4, concurrency: 3})]);
      release();
      await holding;
      expect(a.delivered + b.delivered).toBe(29);
      expect(a.delivered).toBeGreaterThan(0);
      expect(b.delivered).toBeGreaterThan(0);
      const sent = posts.map(p => p.headers['webhook-id']);
      expect(sent).toHaveLength(29);
      expect(new Set(sent).size).toBe(29);
      expect(sent).not.toContain('01ARZ3NDEKTSV4RRFFQ69G0001');
      expect(await db.webhookDelivery.count({where: {status: 'delivered'}})).toBe(29);
      // The held row is next.
      await drainWebhooks(db);
      expect(posts.map(p => p.headers['webhook-id'])).toContain('01ARZ3NDEKTSV4RRFFQ69G0001');
      expect(posts).toHaveLength(30);
    } finally {
      await Promise.all([one.$disconnect(), two.$disconnect(), holder.$disconnect()]);
    }
  });

  it('a test send: signed, logged, never changes the failing clock, at most one every few seconds', async () => {
    const {id, secret} = await subscribe(owner);
    answer = () => new Response('nope', {status: 500});
    const res = await owner.post(`/site-api/webhooks/${id}/test`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ok: false, status: 500, error: 'http'});
    expect(posts).toHaveLength(1);
    expect(verify(secret, posts[0]!)).toBe(true);
    expect(payload(posts[0]!)).toMatchObject({type: 'webhook.test', data: {subscriptionId: id}});
    expect((await db.webhookSubscription.findUniqueOrThrow({where: {id}, select: {failingSince: true}})).failingSince).toBeNull();
    expect((await owner.post(`/site-api/webhooks/${id}/test`)).status).toBe(429);
    const log = await owner.get(`/site-api/webhooks/${id}/deliveries`);
    expect(log.json.items).toEqual([expect.objectContaining({event: 'webhook.test', status: 'failed', attempts: 1, responseCode: 500, bookingId: null})]);
    expect((await member.post(`/site-api/webhooks/${id}/test`)).status).toBe(403);
    expect((await owner.post('/site-api/webhooks/999/test')).status).toBe(404);
  });

  it('the cleanup purges deliveries 30 days old', async () => {
    const {id} = await subscribe(owner);
    await db.$executeRaw`
      INSERT INTO "webhook_deliveries" ("subscription_id", "event_id", "event", "booking_id", "booking_version", "body", "status", "created_at")
      VALUES (${id}, '01ARZ3NDEKTSV4RRFFQ69G5FAA', 'booking.created', 1, 1, '{}', 'delivered', now() - interval '31 days'),
             (${id}, '01ARZ3NDEKTSV4RRFFQ69G5FAB', 'booking.created', 2, 1, '{}', 'failed', now() - interval '29 days')`;
    await runBookingCleanup(db);
    expect((await deliveries()).map(d => d.eventId)).toEqual(['01ARZ3NDEKTSV4RRFFQ69G5FAB']);
  });
});
