import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup, siteLink} from '../../src/server/booking-notices';
import {runEffectsJob} from '../../src/server/effects';
import {ratePath, tellLowRatings} from '../../src/server/ratings';
import {addDays} from '../../src/server/slots';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Ratings (K52): off by default; one email after the visit, 1 to 5 from its link, changeable for 7 days; never public words. */
const HOUR = 3_600_000;
const slot = (hour: number) => `${addDays(new Date().toISOString().slice(0, 10), 2)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

describe.skipIf(!DATABASE_URL)('ratings (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let ips = 0;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.2');
    const role = await db.role.create({data: {slug: 'host', name: 'Host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    await service(host, 'Massage');
  });

  const service = async (by: Browser, title: string) => {
    const made = await by.post('/site-api/appointments/manage', {title, durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}))});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const guest = () => new Browser(app, `198.51.100.${++ips % 250}`);
  const set = (body: Record<string, unknown>, by = owner) => by.request('PUT', '/site-api/booking-settings', body);
  const book = async (hour = 10, appointment = 'massage') => {
    const made = await guest().post('/site-api/bookings', {appointment, start: slot(hour), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `maria${hour}@example.test`, answers: {}});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const ended = (id: number, hoursAgo = 1) => db.booking.update({where: {id}, data: {startsAt: new Date(Date.now() - (hoursAgo + 0.5) * HOUR), endsAt: new Date(Date.now() - hoursAgo * HOUR)}});
  const api = async (id: number) => `/site-api/ratings/${(await ratePath(id))!.split('/')[2]}`;
  const rate = async (id: number, stars: unknown, comment?: string) => guest().post(await api(id), {stars, ...(comment === undefined ? {} : {comment})});
  const visited = async (hour = 10) => {
    const id = await book(hour);
    await ended(id);
    return id;
  };
  const lowMails = () => emails.filter(e => e.subject?.startsWith('A low rating'));
  const rule = () => db.notificationRule.findFirst({where: {askRating: true}, select: {id: true, active: true, trigger: true, offsetMin: true, recipient: true}});

  it('is offered in "Your bookings" once the visit is over, only while ratings are on', async () => {
    const maria = await signedIn(app, 'maria10@example.test', undefined, '203.0.113.9');
    const mine = async (when: string) => ((await maria.get(`/site-api/bookings/mine?when=${when}`)).json.items as {id: number; rate?: unknown; calendar?: unknown}[])[0];
    const id = await book(10);
    expect((await set({ratingsEnabled: true})).status).toBe(200);
    const ahead = await mine('upcoming');
    expect(ahead).toMatchObject({id, calendar: {title: expect.any(String)}});
    expect(ahead).not.toHaveProperty('rate');
    await ended(id);
    expect(await mine('past')).toMatchObject({id, rate: {path: await ratePath(id), stars: null}});
    expect(await mine('past')).not.toHaveProperty('calendar');
    expect((await rate(id, 4)).status).toBe(200);
    expect(await mine('past')).toMatchObject({rate: {stars: 4}});
    expect((await set({ratingsEnabled: false})).status).toBe(200);
    expect(await mine('past')).not.toHaveProperty('rate');
  });

  it('off: no email, no page, nothing on the booking page; only who may change settings turns it on', async () => {
    const id = await visited();
    expect((await guest().get(await api(id))).status).toBe(404);
    expect((await rate(id, 5)).status).toBe(404);
    expect((await guest().get('/site-api/appointments/massage')).json.appointment).toMatchObject({rating: null});
    expect((await set({ratingsEnabled: true}, host)).status).toBe(403);
    expect((await set({ratingsEnabled: 'yes'})).json.fields).toHaveProperty('ratingsEnabled');
    expect(await rule()).toBeNull();
  });

  it('on: one email after the visit with that visit’s own link; off again: it is not sent', async () => {
    // Pressed twice at the same moment: one email all the same.
    expect((await Promise.all([set({ratingsEnabled: true}), set({ratingsEnabled: true})])).map(r => r.status)).toEqual([200, 200]);
    expect(await db.notificationRule.count({where: {askRating: true}})).toBe(1);
    expect(await rule()).toMatchObject({active: true, trigger: 'ended', offsetMin: 60, recipient: 'guest'});
    const first = await book(10);
    const second = await book(12);
    await runEffectsJob(db, {});
    const due = (id: number) => db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "booking_id" = ${id} AND "status" = 'pending'`;
    await due(first);
    await runEffectsJob(db, {});
    await runEffectsJob(db, {});
    const asked = emails.filter(e => e.subject === 'How was Massage?');
    expect(asked.map(e => e.to)).toEqual(['maria10@example.test']);
    const path = await ratePath(first);
    expect(asked[0]!.text).toContain(`Rate your appointment: ${siteLink(path!)}`);
    expect(asked[0]!.sent?.html).toContain('{{rating_url}}');

    expect((await set({ratingsEnabled: false})).status).toBe(200);
    expect(await rule()).toMatchObject({active: false});
    await due(second);
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.subject === 'How was Massage?')).toHaveLength(1);
    expect(await db.bookingNotice.count({where: {status: 'pending'}})).toBe(0);
  });

  it('the email is the site’s own: staff change its words, never who gets it; it goes with the switch', async () => {
    await set({ratingsEnabled: true});
    const {id} = (await rule())!;
    const listed = (await owner.get('/site-api/automations')).json.items as {id: number; askRating: boolean}[];
    expect(listed.find(r => r.id === id)?.askRating).toBe(true);
    const path = `/site-api/automations/${id}`;
    expect((await owner.request('PATCH', path, {subject: 'Your visit, {{invitee_first_name}}', offsetMin: 120})).status).toBe(200);
    expect((await owner.request('PATCH', path, {recipient: 'host'})).json.fields).toHaveProperty('recipient');
    expect((await owner.request('DELETE', path)).json.error).toBe('ratings_on');
    expect((await host.request('PATCH', path, {subject: 'Mine'})).status).toBe(404);
    await set({ratingsEnabled: false});
    expect((await owner.request('PATCH', path, {active: true})).json.error).toBe('ratings_off');
    // On again: the same one, with staff's words.
    await set({ratingsEnabled: true});
    expect(await db.notificationRule.findUniqueOrThrow({where: {id}, select: {active: true, subject: true}})).toEqual({active: true, subject: 'Your visit, {{invitee_first_name}}'});
    // No room for one more automation: said, and nothing half done.
    await set({ratingsEnabled: false});
    expect((await owner.request('DELETE', path)).status).toBe(200);
    await db.notificationRule.createMany({data: Array.from({length: 20}, (_, position) => ({trigger: 'booked', recipient: 'guest', subject: 'Hi', body: 'Hi', position}))});
    const full = await set({ratingsEnabled: true});
    expect([full.status, Object.keys(full.json.fields as object)]).toEqual([422, ['ratingsEnabled']]);
    expect((await guest().get('/site-api/booking-settings')).json.settings).toMatchObject({ratingsEnabled: false});
  });

  it('1 to 5 and a few words, once per visit, changeable for 7 days', async () => {
    await set({ratingsEnabled: true});
    const id = await visited();
    const page = await guest().get(await api(id));
    expect(page.json).toMatchObject({title: 'Massage', state: 'open', rating: null});
    expect(JSON.stringify(page.json)).not.toMatch(/maria|lopez/i);
    for (const bad of [0, 6, 4.5, '5', null]) expect((await rate(id, bad)).status, String(bad)).toBe(422);
    expect((await rate(id, 5, 'x'.repeat(1001))).json.fields).toHaveProperty('comment');
    // Two windows at once: one rating.
    expect((await Promise.all([rate(id, 4, 'Lovely'), rate(id, 5, 'Lovely')])).map(r => r.status)).toEqual([200, 200]);
    expect(await db.bookingRating.count()).toBe(1);
    expect((await rate(id, 3, '  Late start\r\n ')).status).toBe(200);
    expect((await guest().get(await api(id))).json).toMatchObject({state: 'open', rating: {stars: 3, comment: 'Late start'}});
    await db.bookingRating.update({where: {bookingId: id}, data: {createdAt: new Date(Date.now() - 8 * 24 * HOUR)}});
    expect((await guest().get(await api(id))).json).toMatchObject({state: 'over', rating: {stars: 3}});
    expect((await rate(id, 5)).json.error).toBe('rating_over');
    expect((await db.bookingRating.findFirstOrThrow({select: {stars: true}})).stars).toBe(3);
  });

  it('only a visit that took place: not one ahead, missed, cancelled, long ago or with a wrong link', async () => {
    await set({ratingsEnabled: true});
    const id = await book();
    const refused = async () => [(await guest().get(await api(id))).status, (await rate(id, 5)).status];
    expect(await refused()).toEqual([404, 404]);
    await ended(id);
    for (const status of ['NO_SHOW', 'CANCELLED', 'PENDING_APPROVAL'] as const) {
      await db.booking.update({where: {id}, data: {status, ...(status === 'NO_SHOW' ? {noShowAt: new Date()} : {})}});
      expect(await refused(), status).toEqual([404, 404]);
    }
    await db.booking.update({where: {id}, data: {status: 'CONFIRMED', noShowAt: null}});
    await ended(id, 61 * 24);
    expect((await rate(id, 5)).json.error).toBe('rating_over');
    await ended(id);
    const ref = (await api(id)).split('/').pop()!;
    for (const wrong of [`${id + 1}.${ref.split('.')[1]}`, `${id}.${'A'.repeat(43)}`, String(id), 'x']) expect((await guest().post(`/site-api/ratings/${wrong}`, {stars: 5})).status, wrong).toBe(404);
    expect(await db.bookingRating.count()).toBe(0);
  });

  it('a low rating tells the hosts once, without the words; a failed email goes later', async () => {
    await set({ratingsEnabled: true});
    const id = await visited();
    await rate(id, 3);
    expect(lowMails()).toHaveLength(0);
    await rate(id, 2, 'Secret words');
    await expect.poll(() => lowMails().length).toBe(1);
    await rate(id, 1, 'Secret words');
    await tellLowRatings(db);
    expect(lowMails().map(e => e.to)).toEqual(['host@example.test']);
    expect(lowMails()[0]!.text).toContain('2 of 5');
    expect(`${lowMails()[0]!.text}${lowMails()[0]!.html}`).not.toContain('Secret');

    const next = await visited(12);
    await db.bookingRating.create({data: {bookingId: next, appointmentId: 1, stars: 1}});
    appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
    await tellLowRatings(db, next);
    expect(lowMails()).toHaveLength(1);
    expect((await db.bookingRating.findUniqueOrThrow({where: {bookingId: next}, select: {toldAt: true}})).toldAt).toBeNull();
    appEmailMode.current = 'ok';
    // The cleanup leaves one of a moment ago to its own request.
    await tellLowRatings(db);
    expect(lowMails()).toHaveLength(1);
    await db.$executeRaw`UPDATE "booking_ratings" SET "updated_at" = now() - interval '6 minutes' WHERE "booking_id" = ${next}`;
    await Promise.all([tellLowRatings(db), tellLowRatings(db)]);
    expect(lowMails()).toHaveLength(2);
  });

  it('a host who turned low ratings off gets none, and nobody else gets it instead', async () => {
    await set({ratingsEnabled: true, contactEmail: 'studio@example.test'});
    expect((await host.get('/site-api/notice-choices')).json).toMatchObject({ratings: true, choices: {lowRating: true}});
    expect((await host.request('PUT', '/site-api/notice-choices', {lowRating: false})).status).toBe(200);
    await rate(await visited(), 1);
    await tellLowRatings(db);
    await expect.poll(async () => (await db.bookingRating.findFirstOrThrow({select: {toldAt: true}})).toldAt).not.toBeNull();
    expect(lowMails()).toHaveLength(0);
    expect((await host.request('PUT', '/site-api/notice-choices', {lowRating: true})).status).toBe(200);
    await rate(await visited(12), 1);
    await expect.poll(() => lowMails().map(e => e.to)).toEqual(['host@example.test']);
  });

  it('somebody who comes often is asked at most once in 90 days', async () => {
    await set({ratingsEnabled: true});
    const asked = () => emails.filter(e => e.subject === 'How was Massage?').length;
    const drain = async () => {
      await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
      await runEffectsJob(db, {});
    };
    const again = async (hour: number) => {
      const id = await book(hour);
      await db.booking.update({where: {id}, data: {email: 'maria@example.test', releasedAt: new Date()}});
      return id;
    };
    // Two visits whose emails are due at once: one email.
    const [first, second] = [await again(10), await again(12)];
    await runEffectsJob(db, {});
    await drain();
    expect(asked()).toBe(1);
    expect((await db.bookingNotice.findMany({where: {bookingId: {in: [first, second]}}, select: {status: true}})).map(n => n.status).sort()).toEqual(['sent', 'skipped']);
    await again(14);
    await runEffectsJob(db, {});
    await drain();
    expect(asked()).toBe(1);
    // Somebody else is asked as ever.
    await book(16);
    await runEffectsJob(db, {});
    await drain();
    expect(asked()).toBe(2);
    // The cleanup keeps what says they were asked, and 91 days later they are asked again.
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '80 days', "sent_at" = now() - interval '80 days' WHERE "status" = 'sent'`;
    await runBookingCleanup(db);
    expect(await db.bookingNotice.count({where: {status: 'sent'}})).toBe(2);
    await db.$executeRaw`UPDATE "booking_notices" SET "sent_at" = now() - interval '91 days' WHERE "status" = 'sent'`;
    const late = await again(18);
    await runEffectsJob(db, {});
    await drain();
    expect(asked()).toBe(3);
    // One who rated a visit lately isn't asked either.
    await db.$executeRaw`UPDATE "booking_notices" SET "sent_at" = now() - interval '91 days' WHERE "status" = 'sent'`;
    await db.bookingRating.create({data: {bookingId: late, appointmentId: 1, stars: 5}});
    await again(20);
    await runEffectsJob(db, {});
    await drain();
    expect(asked()).toBe(3);
  });

  it('staff read it on the booking, in the file and in Analytics; a host only their own', async () => {
    await set({ratingsEnabled: true});
    await service(owner, 'Yoga');
    const mine = await visited(10);
    const theirs = await book(12, 'yoga');
    await ended(theirs);
    await rate(mine, 2, 'Too cold');
    await rate(theirs, 5);
    expect((await host.get(`/site-api/bookings/admin/${mine}`)).json.booking).toMatchObject({rating: {stars: 2, comment: 'Too cold'}});
    expect((await host.get(`/site-api/bookings/admin/${theirs}`)).status).toBe(404);
    const all = (await owner.get('/site-api/analytics/ratings')).json.ratings as {average: number; count: number; low: number; services: unknown[]; hosts: unknown[]};
    expect(all).toMatchObject({average: 3.5, count: 2, low: 1});
    expect([all.services.length, all.hosts.length]).toEqual([2, 2]);
    const hostId = await userId('host@example.test');
    expect((await host.get('/site-api/analytics/ratings')).json.ratings).toMatchObject({average: 2, count: 1, services: [{name: 'Massage', average: 2, count: 1}], hosts: [{id: hostId, average: 2, count: 1}], said: [{id: mine, stars: 2, comment: 'Too cold', service: 'Massage'}]});
    expect((await host.get(`/site-api/analytics/ratings?hostId=${hostId + 100}`)).status).toBe(404);
    expect((await owner.get(`/site-api/analytics/ratings?hostId=${hostId}`)).json.ratings).toMatchObject({count: 1});
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
    expect((await member.get('/site-api/analytics/ratings')).status).toBe(403);
    // Marked as missed afterwards: it doesn't count.
    await db.booking.update({where: {id: theirs}, data: {status: 'NO_SHOW', noShowAt: new Date()}});
    expect((await owner.get('/site-api/analytics/ratings')).json.ratings).toMatchObject({count: 1, average: 2});
  });

  it('the booking page shows the average from 5 on, only when the owner ticked it, and never the words', async () => {
    await set({ratingsEnabled: true});
    const shown = async () => ((await guest().get('/site-api/appointments/massage')).json.appointment as {rating: unknown}).rating;
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push(await book(8 + i));
    for (const [i, id] of ids.entries()) await ended(id, 1 + i);
    await set({ratingsPublic: true});
    for (const id of ids.slice(0, 4)) await rate(id, 5, 'Words');
    expect(await shown()).toBeNull();
    await rate(ids[4]!, 4, 'Words');
    expect(await shown()).toEqual({average: 4.8, count: 5});
    // A changed one is seen at once.
    await rate(ids[4]!, 2);
    expect(await shown()).toEqual({average: 4.4, count: 5});
    await set({ratingsPublic: false});
    expect(await shown()).toBeNull();
    await set({ratingsPublic: true, ratingsEnabled: false});
    expect(await shown()).toBeNull();
  });

  it('one client who rated five visits is one client: no average yet', async () => {
    await set({ratingsEnabled: true, ratingsPublic: true});
    const shown = async () => ((await guest().get('/site-api/appointments/massage')).json.appointment as {rating: unknown}).rating;
    const ids: number[] = [];
    for (let i = 0; i < 9; i++) ids.push(await book(8 + i));
    await db.booking.updateMany({where: {id: {in: ids.slice(0, 5)}}, data: {email: 'maria@example.test', releasedAt: new Date()}});
    for (const [i, id] of ids.entries()) await ended(id, 1 + i);
    for (const id of ids.slice(0, 8)) await rate(id, 5);
    expect(await shown()).toBeNull();
    await rate(ids[8]!, 5);
    expect(await shown()).toEqual({average: 5, count: 9});
  });

  it('erasing the client clears their words and closes the link', async () => {
    await set({ratingsEnabled: true});
    const id = await visited();
    await rate(id, 4, 'Private words');
    const contact = ((await owner.get('/site-api/contacts')).json.items as {handle?: string; id?: string; email: string}[]).find(p => p.email === 'maria10@example.test')!;
    const erased = await owner.post(`/site-api/contacts/${contact.handle ?? contact.id}/erase`, {});
    expect(erased.status, JSON.stringify(erased.json)).toBe(200);
    expect(await db.bookingRating.findFirstOrThrow({select: {stars: true, comment: true}})).toEqual({stars: 4, comment: ''});
    expect((await guest().get(await api(id))).status).toBe(404);
    expect((await rate(id, 5, 'Again')).status).toBe(404);
  });
});
