import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, meetingCalls, meetings, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * A group appointment (capacity > 1) on the platform's meetings: everyone booked at the same time meets
 * in ONE room, which is cancelled only when the last of them cancels.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const creates = () => meetingCalls.filter(c => c.method === 'POST' && c.path === '');
const manageToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  if (!mail) throw new Error(`no confirmation email to ${to}`);
  return mail.path!.split('/')[3]!;
};

describe.skipIf(!DATABASE_URL)('group meetings (integration, real Postgres)', () => {
  let admin: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const made = await admin.post('/site-api/appointments/manage', {title: 'Workshop', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], capacity: 5});
    expect(made.status).toBe(201);
  });

  const book = (n: number, start = slot()) =>
    new Browser(app, `198.51.100.${60 + n}`).post('/site-api/bookings', {appointment: 'workshop', start, timezone: 'UTC', firstName: `P${n}`, lastName: 'Q', email: `p${n}@example.test`, answers: {}});
  const rooms = async () => (await db.bookingSync.findMany({where: {target: 'platform_meeting', status: 'active'}, select: {externalId: true}})).map(s => s.externalId);
  const cancel = (n: number) => new Browser(app, `198.51.100.${60 + n}`).post(`/site-api/bookings/by-token/${manageToken(`p${n}@example.test`)}/cancel`);

  it('everyone booked at the same time shares one room; it is cancelled only when the last one leaves', async () => {
    for (const n of [1, 2, 3]) expect((await book(n)).status).toBe(201);
    expect(creates()).toHaveLength(1);
    expect(creates()[0]!.body?.externalRef).toMatch(/^seat-\d+-\d+-60$/);
    const [room] = await rooms();
    expect(await rooms()).toEqual([room, room, room]);

    // Another time of the same appointment: its own room.
    expect((await book(4, slot(14))).status).toBe(201);
    expect(creates()).toHaveLength(2);

    expect((await cancel(1)).status).toBe(200);
    expect((await cancel(2)).status).toBe(200);
    expect(meetingCalls.some(c => c.path === `/${room}/cancel`)).toBe(false);
    expect(meetings.get(Number(room))?.status).toBe('scheduled');
    expect((await cancel(3)).status).toBe(200);
    expect(meetings.get(Number(room))?.status).toBe('cancelled');

    // Someone books that time again: a new room, never the cancelled one.
    expect((await book(5)).status).toBe(201);
    const again = (await db.bookingSync.findFirstOrThrow({where: {booking: {email: 'p5@example.test'}, target: 'platform_meeting'}, select: {externalId: true, status: true}}));
    expect(again.status).toBe('active');
    expect(again.externalId).not.toBe(room);
    expect(meetings.get(Number(again.externalId))?.status).toBe('scheduled');
  });
});
