import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {MyBooking} from '../../src/lib/booking';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, letHost, meetingRecordings, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Your bookings" also has what was booked with my address without my account (a guest's, or staff's), once the address is verified: src/server/my-bookings.ts. */

const day = (n: number) => addDays(new Date().toISOString().slice(0, 10), n);
const slot = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const HOUR = 3_600_000;

describe.skipIf(!DATABASE_URL)('my bookings made without the account (integration, real Postgres)', () => {
  let owner: Browser;
  let ana: Browser;
  let ben: Browser;
  let service: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    ana = await signedIn(app, 'ana@example.test', undefined, '203.0.113.2');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.3');
    await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await letHost(await userId('host@example.test'));
    const made = await owner.post('/site-api/appointments/manage', {title: 'Lesson', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], hostId: await userId('host@example.test'), allowRepeat: true, allowGuests: true, recordMeeting: true, recordingFor: 'CLIENT'});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    service = (made.json.appointment as {id: number}).id;
  });

  /** Nobody signed in, with Ana's address, typed with capitals. */
  const asGuest = async (hour = 10) => {
    const res = await new Browser(app, '198.51.100.7').post('/site-api/bookings', {appointment: 'lesson', start: slot(hour), timezone: 'UTC', firstName: 'Ana', lastName: 'Ray', email: 'Ana@Example.test', answers: {}});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({where: {userId: null, email: 'ana@example.test'}, orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const list = async (who: Browser, query = 'when=upcoming') => {
    const res = await who.get(`/site-api/bookings/mine?${query}`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.items as unknown as MyBooking[];
  };
  const month = `from=${day(-10)}&to=${day(10)}`;
  /** Every way to use one of mine. */
  const all = (who: Browser, id: number) =>
    [
      ['join', () => who.get(`/site-api/bookings/mine/${id}/join`)],
      ['slots', () => who.get(`/site-api/bookings/mine/${id}/slots?from=${day(3)}&to=${day(4)}&tz=UTC`)],
      ['guests', () => who.request('PUT', `/site-api/bookings/mine/${id}/guests`, {guests: ['friend@example.test']})],
      ['move', () => who.post(`/site-api/bookings/mine/${id}/reschedule`, {start: slot(15), timezone: 'UTC'})],
      ['cancel', () => who.post(`/site-api/bookings/mine/${id}/cancel`, {})],
    ] as const;
  const statuses = async (who: Browser, id: number) => {
    const out: Record<string, number> = {};
    for (const [name, run] of all(who, id)) out[name] = (await run()).status;
    return out;
  };

  it('is there and works to the end once the address is verified', async () => {
    const id = await asGuest();
    expect((await list(ana)).map(b => b.id)).toEqual([id]);
    expect(await list(ana, month)).toMatchObject([{id, canMove: true, canCancel: true, canEditGuests: true, fromMembership: false, appointment: {bookAgain: true}}]);
    // 409: theirs, but three days early (`not_live`).
    expect(await statuses(ana, id)).toEqual({join: 409, slots: 200, guests: 200, move: 200, cancel: 200});
    // It stays the guest's booking: only who may see it is wider.
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {userId: true, status: true, startsAt: true, cancelReason: true}})).toEqual({userId: null, status: 'CANCELLED', startsAt: new Date(slot(15)), cancelReason: 'invitee'});
    expect((await list(ana, 'when=past')).map(b => b.id)).toEqual([id]);
  });

  it('has the ones staff booked with that address', async () => {
    const res = await owner.request('POST', '/site-api/bookings/admin', {appointmentId: service, start: slot(9), timezone: 'UTC', firstName: 'Ana', email: 'ana@example.test'}, {'idempotency-key': `staff-${crypto.randomUUID()}`});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(await list(ana)).toHaveLength(1);
    expect(await list(ben)).toEqual([]);
  });

  it('is a 404 for another person, and for the same address while it is not verified', async () => {
    const id = await asGuest();
    const no = {join: 404, slots: 404, guests: 404, move: 404, cancel: 404};
    expect(await statuses(ben, id)).toEqual(no);
    await db.user.update({where: {id: await userId('ana@example.test')}, data: {emailVerifiedAt: null}});
    expect(await statuses(ana, id)).toEqual(no);
    expect([...(await list(ana)), ...(await list(ana, month)), ...(await list(ana, 'when=past')), ...(await list(ben, month))]).toEqual([]);
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, version: true}})).toEqual({status: 'CONFIRMED', version: 1});
    // Their own account's still are theirs without it.
    const own = (await db.booking.create({data: {appointmentId: service, userId: await userId('ana@example.test'), startsAt: new Date(slot(20)), endsAt: new Date(slot(21)), status: 'CONFIRMED'}, select: {id: true}})).id;
    expect((await list(ana)).map(b => b.id)).toEqual([own]);
  });

  it('never has an erased one, nor another account’s that carries the address', async () => {
    const [erased, other] = [await asGuest(8), await asGuest(12)];
    await db.booking.update({where: {id: erased}, data: {erasedAt: new Date()}});
    await db.booking.update({where: {id: other}, data: {userId: await userId('ben@example.test')}});
    expect(await list(ana, month)).toEqual([]);
    expect(await statuses(ana, erased)).toEqual({join: 404, slots: 404, guests: 404, move: 404, cancel: 404});
    expect((await ana.post(`/site-api/bookings/mine/${other}/cancel`, {})).status).toBe(404);
  });

  it('opens its recording for the verified address only', async () => {
    const id = await asGuest();
    const sync = await db.bookingSync.findFirstOrThrow({where: {bookingId: id, target: 'platform_meeting'}, select: {externalId: true}});
    await db.booking.update({where: {id}, data: {startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR)}});
    meetingRecordings.set(Number(sync.externalId), {status: 'saved', videoId: 'vid_abcdefgh'});
    const watch = (who: Browser) => who.post(`/site-api/recordings/mine/${id}`, {});
    expect((await watch(ana)).json).toMatchObject({state: 'play'});
    expect((await watch(ben)).status).toBe(404);
    await db.user.update({where: {id: await userId('ana@example.test')}, data: {emailVerifiedAt: null}});
    expect((await watch(ana)).status).toBe(404);
  });

  it('says every time a request offers, and that a membership includes it; an approved one can be paid', async () => {
    const id = await asGuest();
    const times = [slot(10), slot(14), slot(16)];
    await db.booking.update({where: {id}, data: {status: 'PENDING_APPROVAL', holdExpiresAt: new Date(slot(16)), membershipUseId: 1, offers: {create: times.map((t, i) => ({position: i + 1, startsAt: new Date(t)}))}}});
    expect(await list(ana)).toMatchObject([{offers: times, fromMembership: true}]);
    // Answered: one time again.
    await db.booking.update({where: {id}, data: {status: 'PENDING_PAYMENT', payAskedAt: new Date(), holdExpiresAt: new Date(Date.now() + HOUR)}});
    const [b] = await list(ana);
    expect(b).not.toHaveProperty('offers');
    expect(b).toMatchObject({payUntil: expect.any(String), canCancel: true});
  });

  it('is found by the indexes, not by reading every booking', async () => {
    await db.$executeRaw`INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "email", "status", "updated_at")
      SELECT ${service}, now() - make_interval(hours => n), now() - make_interval(hours => n) + interval '30 minutes', 'p' || n || '@example.test', 'CANCELLED', now() FROM generate_series(1, 20000) n`;
    await db.$executeRaw`ANALYZE "bookings"`;
    const plan = await db.$queryRaw<{'QUERY PLAN': string}[]>`EXPLAIN SELECT "id" FROM "bookings"
      WHERE (("user_id" = 5) OR ("user_id" IS NULL AND "email" = 'ana@example.test' AND "erased_at" IS NULL)) ORDER BY "starts_at" DESC, "id" DESC LIMIT 26`;
    const text = plan.map(p => p['QUERY PLAN']).join('\n');
    expect(text).toContain('BitmapOr');
    expect(text).not.toContain('Seq Scan');
  });
});
