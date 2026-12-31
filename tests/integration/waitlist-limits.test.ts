import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {addDays, weekOf} from '../../src/server/slots';
import {offerTimes, waitPath} from '../../src/server/waitlist';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** A time kept from a waiting-list offer takes a place under every limit a booking would, for everybody but who it is kept for. */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const on = (date: string, hour: number) => `${date}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const at = (hour: number, days = 3) => on(day(days), hour);
const hours = Array.from({length: 7}, (_, weekday) => ({weekday, start: '09:00', end: '17:00'}));
const key = () => ({'idempotency-key': `wait-${crypto.randomUUID()}`});

describe.skipIf(!DATABASE_URL)('waiting-list offers and meeting limits (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let ip = 0;
  type Service = {id: number; slug: string};
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  const service = async (over: Json = {}): Promise<Service> => {
    const made = await host.post('/site-api/appointments/manage', {title: 'Yoga', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 365, status: 'LIVE', weeklyHours: hours, questions: [], waitMin: 30, ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as Service;
  };
  const waits = async (s: Service, name: string, from = day(), until = from) =>
    (await db.waitlistEntry.create({data: {appointmentId: s.id, name, email: `${name.toLowerCase()}@example.test`, timezone: 'UTC', fromDate: new Date(from), untilDate: new Date(until)}, select: {id: true}})).id;
  const book = (s: Service, start: string, email: string, over: Json = {}) =>
    guest().post('/site-api/bookings', {appointment: s.slug, start, timezone: 'UTC', firstName: 'A', lastName: 'B', email, answers: {}, ...over});
  const free = async (s: Service, from = day(), until = from) =>
    ((await guest().get(`/site-api/appointments/${s.slug}/slots?from=${from}&to=${until}&tz=UTC`)).json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(x => x.start));
  const page = async (entry: number) => (await guest().get(`/site-api/waiting-list/by-link/${(await waitPath(entry))!.split('/')[2]}`)).json as Json;
  const offered = async (entry: number): Promise<string | null> => (await page(entry)).offer?.start ?? null;
  const heldBy = async (entry: number) => /#held=([^.]+)\./.exec((await page(entry)).offer.path)![1]!;
  const cancel = async (email: string) => {
    const b = await db.booking.findFirstOrThrow({where: {email, status: 'CONFIRMED'}, select: {id: true}});
    expect((await host.post(`/site-api/bookings/admin/${b.id}/cancel`, {})).status).toBe(200);
    await runEffectsJob(db, {});
  };
  const runOut = async () => {
    await db.$executeRaw`UPDATE "waitlist_entries" SET "offer_until" = now() - interval '1 second' WHERE "offer_until" IS NOT NULL`;
    await db.$executeRaw`UPDATE "slot_holds" SET "expires_at" = now() - interval '1 second'`;
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    expect((await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, clientLanguage: 'en'})).status).toBe(200);
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    const role = await db.role.create({data: {slug: 'host', name: 'Host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    emails.length = 0;
  });

  it('one a day: only the first who waits is offered it, nobody else can take the day, and they book it', async () => {
    const s = await service({maxPerDay: 1});
    expect((await book(s, at(9), 'ana@example.test')).status).toBe(201);
    const [ben, cleo] = [await waits(s, 'Ben'), await waits(s, 'Cleo')];
    await cancel('ana@example.test');
    expect([await offered(ben), await offered(cleo)]).toEqual([at(9), null]);
    expect(emails.filter(e => e.subject?.startsWith('A time opened')).map(e => e.to)).toEqual(['ben@example.test']);
    expect(await free(s)).toEqual([]);
    expect((await free(s, day(4))).length).toBe(8);
    expect((await book(s, at(11), 'thief@example.test')).status).toBe(409);
    expect((await book(s, at(9), 'ben@example.test', {hold: await heldBy(ben)})).status).toBe(201);
    await runEffectsJob(db, {});
    expect(await offered(cleo)).toBeNull();
    expect(await db.booking.count({where: {status: 'CONFIRMED'}})).toBe(1);
  });

  it('an offer that runs out, or is declined, gives the place to the next one', async () => {
    const s = await service({maxPerDay: 1});
    const [ben, cleo] = [await waits(s, 'Ben'), await waits(s, 'Cleo')];
    expect(await offerTimes(db, s.id)).toBe(1);
    await runOut();
    // Nobody has it for a moment: the day is open.
    expect((await free(s)).length).toBe(8);
    expect(await offerTimes(db, s.id)).toBe(1);
    expect([await offered(ben), await offered(cleo)]).toEqual([null, at(9)]);
    expect(await free(s)).toEqual([]);
    expect((await guest().post(`/site-api/waiting-list/by-link/${(await waitPath(cleo))!.split('/')[2]}/leave`)).status).toBe(200);
    await offerTimes(db, s.id);
    expect(await offered(ben)).toBe(at(9));
    expect(await free(s)).toEqual([]);
  });

  it.each([['maxPerWeek', 7], ['maxPerMonth', 31], ['maxPerYear', 366]] as const)('%s: the next one gets a day of the next period', async (limit, away) => {
    const first = limit === 'maxPerWeek' ? addDays(weekOf(day()), 7) : limit === 'maxPerMonth' ? `${addDays(`${day().slice(0, 7)}-01`, 31).slice(0, 7)}-01` : day();
    const s = await service({[limit]: 1});
    const [ben, cleo] = [await waits(s, 'Ben', first, addDays(first, 1)), await waits(s, 'Cleo', first, addDays(first, limit === 'maxPerYear' ? 1 : away))];
    await offerTimes(db, s.id);
    expect(await offered(ben)).toBe(on(first, 9));
    const next = await offered(cleo);
    if (limit === 'maxPerYear') {
      // The next year may begin inside their two days.
      if (next) expect(next.slice(0, 4)).not.toBe(first.slice(0, 4));
    } else expect(next! >= on(addDays(first, limit === 'maxPerWeek' ? 7 : 28), 9)).toBe(true);
    const second = addDays(first, 1);
    if (second.slice(0, 4) === first.slice(0, 4)) {
      expect(await free(s, second)).toEqual([]);
      expect((await book(s, on(second, 12), 'thief@example.test')).status).toBe(409);
    }
    expect((await book(s, on(first, 9), 'ben@example.test', {hold: await heldBy(ben)})).status).toBe(201);
  });

  it('minutes a day, and the host’s own limit over all their services', async () => {
    const s = await service({maxMinutesPerDay: 90, bufferAfterMin: 15});
    const other = await service({title: 'Talk', waitMin: 0});
    const ben = await waits(s, 'Ben');
    await waits(s, 'Cleo');
    expect(await offerTimes(db, s.id)).toBe(1);
    expect(await free(s)).toEqual([]);
    expect((await free(other)).length).toBeGreaterThan(0);
    expect((await book(s, at(14), 'thief@example.test')).status).toBe(409);
    const hostId = await userId('host@example.test');
    await db.$executeRaw`INSERT INTO "host_profiles" ("user_id", "max_per_day", "updated_at") VALUES (${hostId}, 1, now()) ON CONFLICT ("user_id") DO UPDATE SET "max_per_day" = 1`;
    const later = await service({title: 'Later', waitMin: 0});
    expect(await free(later)).toEqual([]);
    expect((await book(later, at(14), 'thief@example.test')).status).toBe(409);
    expect((await book(s, at(9), 'ben@example.test', {hold: await heldBy(ben)})).status).toBe(201);
  });

  it('a limit over several services: two lists at once, one offer', async () => {
    const [a, b] = [await service(), await service({title: 'Demo'})];
    expect((await host.post('/site-api/limit-groups', {services: [a.id, b.id], maxPerDay: 1})).status).toBe(201);
    const [ben, cleo] = [await waits(a, 'Ben'), await waits(b, 'Cleo')];
    const made = await Promise.all([offerTimes(db, a.id), offerTimes(db, b.id)]);
    expect(made[0]! + made[1]!).toBe(1);
    expect([await free(a), await free(b)]).toEqual([[], []]);
    const [who, theirs, rest] = made[0] ? [ben, a, b] : [cleo, b, a];
    expect((await book(rest, at(15), 'thief@example.test')).status).toBe(409);
    expect((await book(theirs, (await offered(who))!, 'mine@example.test', {hold: await heldBy(who)})).status).toBe(201);
  });

  it('at once: who it is kept for gets it, however many others press', async () => {
    const s = await service({maxPerDay: 1});
    const ben = await waits(s, 'Ben');
    expect((await Promise.all([offerTimes(db, s.id), offerTimes(db, s.id)])).reduce((x, y) => x + y)).toBe(1);
    const hold = await heldBy(ben);
    const [mine, ...others] = await Promise.all([book(s, at(9), 'ben@example.test', {hold}), book(s, at(11), 'x@example.test'), book(s, at(13), 'y@example.test')]);
    expect([mine!.status, ...others.map(r => r.status)]).toEqual([201, 409, 409]);
  });

  it('two places a day: two offers, and never a third', async () => {
    const s = await service({maxPerDay: 2});
    for (const name of ['Ben', 'Cleo', 'Dan']) await waits(s, name);
    expect(await offerTimes(db, s.id)).toBe(2);
    expect(await offerTimes(db, s.id)).toBe(0);
    expect(await free(s)).toEqual([]);
  });

  it('a group session is one meeting: everybody offered a seat in it can book', async () => {
    const s = await service({maxPerDay: 1, capacity: 3});
    const people = [await waits(s, 'Ben'), await waits(s, 'Cleo')];
    expect(await offerTimes(db, s.id)).toBe(2);
    expect(await free(s)).toEqual([at(9)]);
    expect((await book(s, at(11), 'x@example.test')).status).toBe(409);
    for (const [i, p] of people.entries()) expect((await book(s, at(9), `p${i}@example.test`, {hold: await heldBy(p)})).status).toBe(201);
    expect((await book(s, at(9), 'x@example.test')).status).toBe(201);
  });

  it('somebody filling the form in keeps their minutes only, never the day', async () => {
    const s = await service({maxPerDay: 1, holdMin: 10});
    expect((await guest().post('/site-api/bookings/hold', {appointment: s.slug, start: at(9)})).json.hold).toEqual(expect.any(String));
    expect(await free(s)).toHaveLength(7);
    expect((await book(s, at(11), 'x@example.test')).status).toBe(201);
  });

  it('staff are asked before another time of that day takes the place; taken, the offer is over', async () => {
    const s = await service({maxPerDay: 1});
    const ben = await waits(s, 'Ben');
    await offerTimes(db, s.id);
    const staff = (over: Json = {}) => host.request('POST', '/site-api/bookings/admin', {appointmentId: s.id, start: at(13), firstName: 'Zoe', email: 'zoe@example.test', ...over}, key());
    const slots = (await host.get(`/site-api/bookings/admin/services/${s.id}/slots?from=${day()}&to=${day(4)}&tz=UTC`)).json as Json;
    expect(slots.kept).toHaveLength(8);
    expect(slots.kept).toContainEqual(expect.objectContaining({start: at(13), name: 'Ben'}));
    expect((await staff()).json).toMatchObject({error: 'time_kept', fields: {kept: 'Ben'}});
    // Ben himself, at another time: his place is his.
    expect((await host.get(`/site-api/bookings/admin/services/${s.id}/slots?from=${day()}&to=${day()}&tz=UTC&waiting=${ben}`)).json.kept).toBeUndefined();
    expect((await staff({takeKept: true})).status).toBe(201);
    expect(await db.slotHold.count()).toBe(0);
    expect(await offered(ben)).toBeNull();
    expect(await db.waitlistEntry.findUniqueOrThrow({where: {id: ben}})).toMatchObject({offers: 0});
  });

  it('hosts who take turns: a place each; staff who take one end that host’s offer only', async () => {
    await signedIn(app, 'two@example.test', undefined, '203.0.113.12');
    const users = [await userId('host@example.test'), await userId('two@example.test')];
    await db.userRole.create({data: {userId: users[1]!, roleId: (await db.role.findFirstOrThrow({where: {slug: 'host'}})).id}});
    const made = await owner.post('/site-api/appointments/manage', {title: 'Turns', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: hours, questions: [], waitMin: 30, maxPerDay: 1, assignment: 'ROUND_ROBIN', hostId: users[0], hosts: users.map(userId => ({userId}))});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const s = (made.json as Json).appointment as Service;
    const staff = (over: Json = {}) => owner.request('POST', '/site-api/bookings/admin', {appointmentId: s.id, start: at(13), firstName: 'Zoe', email: 'zoe@example.test', ...over}, key());
    const ben = await waits(s, 'Ben');
    expect(await offerTimes(db, s.id)).toBe(1);
    // The other host has the day free: everybody may still book, and staff take nobody's place.
    expect(await free(s)).toHaveLength(8);
    const cleo = await waits(s, 'Cleo');
    await waits(s, 'Dan');
    expect(await offerTimes(db, s.id)).toBe(1);
    expect(await free(s)).toEqual([]);
    expect((await staff()).json.error).toBe('time_kept');
    const taken = await staff({takeKept: true});
    expect(taken.status, JSON.stringify(taken.json)).toBe(201);
    const on = (await db.booking.findUniqueOrThrow({where: {id: (taken.json as Json).id}})).hostId;
    const left = await db.slotHold.findMany();
    expect(left).toHaveLength(1);
    expect(left[0]!.hostId).not.toBe(on);
    const still = (await Promise.all([ben, cleo].map(async p => ((await offered(p)) ? p : 0)))).filter(Boolean);
    expect(still).toHaveLength(1);
    expect((await book(s, (await offered(still[0]!))!, 'kept@example.test', {hold: await heldBy(still[0]!)})).status).toBe(201);
  });

  it('staff book the host with a place to spare', async () => {
    await signedIn(app, 'two@example.test', undefined, '203.0.113.12');
    const users = [await userId('host@example.test'), await userId('two@example.test')];
    await db.userRole.create({data: {userId: users[1]!, roleId: (await db.role.findFirstOrThrow({where: {slug: 'host'}})).id}});
    const made = await owner.post('/site-api/appointments/manage', {title: 'Turns', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: hours, questions: [], waitMin: 30, maxPerDay: 1, assignment: 'ROUND_ROBIN', hostId: users[0], hosts: users.map(userId => ({userId}))});
    const s = (made.json as Json).appointment as Service;
    const ben = await waits(s, 'Ben');
    await offerTimes(db, s.id);
    const held = (await db.slotHold.findFirstOrThrow()).hostId;
    // Priority alone would send it to the host whose day is kept.
    await db.$executeRaw`UPDATE "appointment_hosts" SET "priority" = 5 WHERE "user_id" = ${held}`;
    const one = await owner.request('POST', '/site-api/bookings/admin', {appointmentId: s.id, start: at(13), firstName: 'Zoe', email: 'zoe@example.test'}, key());
    expect(one.status, JSON.stringify(one.json)).toBe(201);
    expect((await db.booking.findUniqueOrThrow({where: {id: (one.json as Json).id}})).hostId).not.toBe(held);
    expect((await book(s, (await offered(ben))!, 'ben@example.test', {hold: await heldBy(ben)})).status).toBe(201);
  });
});
