import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {BOOKING_LIMITS as L, type MyBooking} from '../../src/lib/booking';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Your bookings" as a calendar: my own bookings on a range of days (`GET /site-api/bookings/mine?from=&to=&tz=`), against a real Postgres. */

const today = new Date().toISOString().slice(0, 10);
const day = (n: number) => addDays(today, n);

describe.skipIf(!DATABASE_URL)('my bookings calendar (integration, real Postgres)', () => {
  let ana: Browser;
  let ben: Browser;
  let anaId: number;
  let benId: number;
  let appointmentId: number;
  let hostId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    ana = await signedIn(app, 'ana@example.test', undefined, '203.0.113.2');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.3');
    await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    [anaId, benId, hostId] = [await userId('ana@example.test'), await userId('ben@example.test'), await userId('host@example.test')];
    await letHost(hostId);
    const weeklyHours = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
    const made = await owner.post('/site-api/appointments/manage', {title: 'Haircut', durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', visibility: 'PUBLIC', weeklyHours, questions: [], hostId});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    appointmentId = (made.json.appointment as {id: number}).id;
  });

  /** Written straight in: past ones can't be booked online. */
  const add = async (who: number, start: string, status: 'CONFIRMED' | 'CANCELLED' | 'NO_SHOW' = 'CONFIRMED') => {
    const startsAt = new Date(start);
    return (await db.booking.create({data: {appointmentId, hostId, userId: who, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status}, select: {id: true}})).id;
  };
  const read = async (who: Browser, from: string, to: string, tz = 'UTC') => {
    const res = await who.get(`/site-api/bookings/mine?from=${from}&to=${to}&tz=${encodeURIComponent(tz)}`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json as unknown as {items: MyBooking[]; nextCursor: null; truncated: boolean};
  };
  const ids = (answer: {items: MyBooking[]}) => answer.items.map(b => b.id);

  it('has mine on those days, past, cancelled and to come, the first one first, and nobody else’s', async () => {
    const next = await add(anaId, `${day(3)}T10:00:00Z`);
    const past = await add(anaId, `${day(-3)}T10:00:00Z`, 'NO_SHOW');
    const cancelled = await add(anaId, `${day(1)}T10:00:00Z`, 'CANCELLED');
    await add(anaId, `${day(-4)}T23:59:00Z`, 'NO_SHOW');
    await add(anaId, `${day(4)}T00:00:00Z`, 'CANCELLED');
    const other = await add(benId, `${day(2)}T10:00:00Z`);

    const mine = await read(ana, day(-3), day(3));
    expect(ids(mine)).toEqual([past, cancelled, next]);
    expect(mine).toMatchObject({nextCursor: null, truncated: false});
    expect(mine.items[1]).toMatchObject({status: 'CANCELLED', canCancel: false, canMove: false});
    expect(mine.items[2]).toMatchObject({status: 'CONFIRMED', canCancel: true, canMove: true, appointment: {title: 'Haircut'}});
    expect(ids(await read(ben, day(-3), day(3)))).toEqual([other]);
    expect((await new Browser(app, '198.51.100.9').get(`/site-api/bookings/mine?from=${day(-3)}&to=${day(3)}`)).status).toBe(401);
  });

  it('counts the days in the viewer’s own zone', async () => {
    const late = await add(anaId, `${day(5)}T22:30:00Z`);
    expect(ids(await read(ana, day(5), day(5)))).toEqual([late]);
    expect(ids(await read(ana, day(5), day(5), 'Asia/Dhaka'))).toEqual([]);
    expect(ids(await read(ana, day(6), day(6), 'Asia/Dhaka'))).toEqual([late]);
  });

  it('takes at most six weeks, and real dates and zones', async () => {
    await read(ana, day(0), day(L.calendarRangeDays - 1));
    for (const [query, field] of [
      [`from=${day(0)}&to=${day(L.calendarRangeDays)}`, 'to'],
      [`from=${day(1)}&to=${day(0)}`, 'to'],
      [`from=${day(0)}`, 'to'],
      [`to=${day(0)}`, 'from'],
      [`from=2026-02-30&to=2026-03-02`, 'from'],
      [`from=${day(0)}&to=${day(1)}&tz=Mars/Base`, 'tz'],
    ] as const) {
      const bad = await ana.get(`/site-api/bookings/mine?${query}`);
      expect([bad.status, Object.keys((bad.json.fields ?? {}) as object)], query).toEqual([422, [field]]);
    }
  });

  it('stops at its cap and says so; the list still pages through them', async () => {
    const at = Date.parse(`${day(-5)}T00:00:00Z`);
    await db.booking.createMany({
      data: Array.from({length: L.myCalendarMax + 1}, (_, i) => ({appointmentId, hostId, userId: anaId, startsAt: new Date(at + i * 60_000), endsAt: new Date(at + i * 60_000 + 60_000), status: 'CANCELLED' as const})),
    });
    const answer = await read(ana, day(-5), day(-4));
    expect([answer.items.length, answer.truncated]).toEqual([L.myCalendarMax, true]);
    const list = await ana.get('/site-api/bookings/mine?when=past');
    expect([(list.json.items as unknown[]).length, typeof list.json.nextCursor, 'truncated' in list.json]).toEqual([25, 'string', false]);
  });
});
