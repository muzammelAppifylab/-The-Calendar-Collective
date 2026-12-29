import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {weekdaySpan} from '../../src/lib/booking-window';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn} from './support/harness';

/** "The next N weekdays" as a service's window (`window_weekdays`), against a real Postgres. */

const today = () => new Date().toISOString().slice(0, 10);
const allDay = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const service = (over: Record<string, unknown> = {}) => ({title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allDay, questions: [], ...over});

let n = 1;
const visitor = () => new Browser(app, `198.51.100.${(n = (n % 250) + 1)}`);
const book = (slug: string, start: string) =>
  visitor().post('/site-api/bookings', {appointment: slug, start, timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `guest${n}@example.test`, answers: {}});
const daysOf = async (slug: string): Promise<string[]> => {
  const res = await visitor().get(`/site-api/appointments/${slug}/slots?from=${today()}&to=${addDays(today(), 20)}&tz=UTC`);
  expect(res.status).toBe(200);
  return (res.json.days as {date: string}[]).map(d => d.date);
};

describe.skipIf(!DATABASE_URL)('a window counted in weekdays (integration, real Postgres)', () => {
  let owner: Browser;
  const path = (id: number) => `/site-api/appointments/manage/${id}`;
  const create = async (over: Record<string, unknown> = {}) => {
    const res = await owner.post('/site-api/appointments/manage', service(over));
    expect([res.status, res.json]).toEqual([201, expect.anything()]);
    return res.json.appointment as {id: number; slug: string; windowWeekdays: boolean; bookingWindowDays: number};
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
  });

  it('is off by default; on, times, bookings and the reason why not all stop at the same day', async () => {
    const plain = await create({bookingWindowDays: 6});
    expect(plain.windowWeekdays).toBe(false);
    expect((await daysOf(plain.slug)).at(-1)).toBe(addDays(today(), 6));

    // 6 weekdays always hold a weekend: more calendar days than 6.
    const on = await owner.request('PATCH', path(plain.id), {windowWeekdays: true});
    expect([on.status, on.json]).toMatchObject([200, {appointment: {windowWeekdays: true, bookingWindowDays: 6}}]);
    const last = addDays(today(), weekdaySpan(today(), 6));
    const days = await daysOf(plain.slug);
    // Just after midnight the last day may have no whole start left in it.
    expect([last, addDays(last, -1)]).toContain(days.at(-1));
    expect(days.length).toBeGreaterThan(7);
    expect(days.some(d => new Date(d).getUTCDay() === 6)).toBe(true);
    expect((await visitor().get(`/site-api/appointments/${plain.slug}`)).json.appointment).toMatchObject({windowWeekdays: true, bookingWindowDays: 6, timezone: 'UTC'});

    const inside = `${addDays(last, -1)}T10:00:00.000Z`;
    const outside = `${addDays(last, 1)}T10:00:00.000Z`;
    const why = await owner.get(`/site-api/why-not?service=${plain.id}&start=${encodeURIComponent(outside)}`);
    expect(why.json).toMatchObject({offered: false});
    expect((why.json.reasons as {closes?: string}[]).find(r => r.closes)?.closes?.slice(0, 10)).toBe(last);
    expect((await book(plain.slug, outside)).status).toBeGreaterThanOrEqual(400);
    expect((await book(plain.slug, inside)).status).toBe(201);
  });

  it('refuses more weekdays than fit in a year, whichever of the two is sent', async () => {
    const wrong = {status: 422, json: {fields: {bookingWindowDays: expect.stringContaining('260')}}};
    expect(await owner.post('/site-api/appointments/manage', service({windowWeekdays: true, bookingWindowDays: 261}))).toMatchObject(wrong);
    expect(await owner.post('/site-api/appointments/manage', service({windowWeekdays: 'yes'}))).toMatchObject({status: 422});
    const long = await create({bookingWindowDays: 365});
    expect(await owner.request('PATCH', path(long.id), {windowWeekdays: true})).toMatchObject(wrong);
    expect((await owner.request('PATCH', path(long.id), {windowWeekdays: true, bookingWindowDays: 260})).status).toBe(200);
    expect(await owner.request('PATCH', path(long.id), {bookingWindowDays: 300})).toMatchObject(wrong);
    expect((await owner.request('PATCH', path(long.id), {windowWeekdays: false, bookingWindowDays: 300})).status).toBe(200);
  });

  it('is not for somebody without the right to change the service', async () => {
    const a = await create();
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.6');
    expect([403, 404]).toContain((await member.request('PATCH', path(a.id), {windowWeekdays: true})).status);
    expect(await db.appointment.findUnique({where: {id: a.id}, select: {windowWeekdays: true}})).toEqual({windowWeekdays: false});
  });
});
