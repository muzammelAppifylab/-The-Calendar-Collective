import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {pollCleanup} from '../../src/server/polls';
import {addDays} from '../../src/server/slots';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Meeting polls (C8): who may answer and change an answer, one meeting whoever presses, and everybody who answered is told. */
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
type Json = Record<string, unknown>;
type Poll = {id: number; path: string; state: string; answers: number; bookingId: number | null; chosen: string | null; timeList: {id: number; startsAt: string; count: number; names: string[]}[]; votes: {id: number; name: string; email: string; timeIds: number[]}[]};
type Page = {state: string; answers: number; chosen: string | null; times: {id: number; count: number; names: string[] | null}[]; mine: null | {name: string; email: string; timeIds: number[]; calendarUrl: string | null; joinUrl: string | null}};

describe.skipIf(!DATABASE_URL)('meeting polls (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
  });

  const body = (over: Json = {}) => ({title: 'Summer event', durationMin: 60, location: {kind: 'IN_PERSON', value: '1 High Street'}, timezone: 'UTC', times: [at(12), at(10), at(14)], showNames: false, keepFree: false, ...over});
  const make = async (over: Json = {}, by = owner) => {
    const r = await by.request('POST', '/site-api/polls', body(over), key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.poll as Poll;
  };
  const refOf = (p: Poll) => p.path.replace(/^\/poll\/|\/$/g, '');
  const link = (p: Poll) => `/site-api/polls/by-link/${refOf(p)}`;
  const send = (p: Poll, name: string, times: number[], over: Json = {}, headers = key()) =>
    guest().request('POST', `${link(p)}/votes`, {name, email: `${name.split(' ')[0]!.toLowerCase()}@example.test`, timezone: 'Europe/Paris', timeIds: times, ...over}, headers);
  const answer = async (p: Poll, name: string, times: number[]) => {
    const r = await send(p, name, times);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return r.json.vote as string;
  };
  const mine = async (p: Poll, vote: string) => (await guest().post(`${link(p)}/mine`, {vote})).json as unknown as Page;
  const choose = (p: Poll, i: number, by = owner) => by.post(`/site-api/polls/${p.id}/choose`, {timeId: p.timeList[i]!.id});
  const one = async (p: Poll) => (await owner.get(`/site-api/polls/${p.id}`)).json.poll as Poll;
  const role = async (email: string, codenames: string[], address: string) => {
    const browser = await signedIn(app, email, undefined, address);
    const made = await db.role.create({data: {slug: email.split('@')[0]!, name: email}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
    expect(perms).toHaveLength(codenames.length);
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: made.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId(email), roleId: made.id}});
    return browser;
  };

  it('everybody ticks their times; the page says how many, never who; only their own link changes an answer', async () => {
    const poll = await make();
    expect(poll.timeList.map(t => t.startsAt)).toEqual([at(10), at(12), at(14)]);
    const [a, b, c] = poll.timeList.map(t => t.id) as [number, number, number];
    const maria = await answer(poll, 'Maria Lopez', [a, b]);
    await answer(poll, 'Ben Ode', [b]);
    const open = (await guest().get(link(poll))).json as unknown as Page;
    expect(open).toMatchObject({state: 'open', answers: 2, mine: null, times: [{count: 1, names: null}, {count: 2, names: null}, {count: 0, names: null}]});
    expect(JSON.stringify(open)).not.toMatch(/maria|ben|High Street/i);
    // Her own link: her answer, and the change replaces it.
    expect((await mine(poll, maria)).mine).toMatchObject({name: 'Maria Lopez', email: 'maria@example.test', timeIds: [a, b]});
    expect((await send(poll, 'Maria Lopez', [c], {vote: maria})).status).toBe(200);
    expect((await one(poll)).votes.map(v => v.timeIds)).toEqual([[c], [b]]);
    // Somebody else with her address, without her link.
    const other = await send(poll, 'Maria Lopez', [a]);
    expect([other.status, other.json.error]).toEqual([409, 'already_answered']);
    // A made-up link, a changed one, another poll's.
    const second = await make({title: 'Other'});
    expect((await mine(second, maria)).mine).toBeNull();
    expect((await mine(poll, maria.replace(/.$/, x => (x === 'A' ? 'B' : 'A')))).mine).toBeNull();
    expect((await guest().get(link(poll).replace(/.$/, x => (x === 'A' ? 'B' : 'A')))).status).toBe(404);
    // Times of another poll, and none at all ("none of these suit me").
    expect((await send(poll, 'Zoe', [second.timeList[0]!.id])).status).toBe(422);
    expect((await send(poll, 'Zoe', [])).status).toBe(200);
    expect((await one(poll)).answers).toBe(3);
  });

  it('a double click is one answer, and names show only where staff chose it', async () => {
    const poll = await make({showNames: true});
    const headers = key();
    const both = await Promise.all([send(poll, 'Maria Lopez', [poll.timeList[0]!.id], {}, headers), send(poll, 'Maria Lopez', [poll.timeList[0]!.id], {}, headers)]);
    expect(both.map(r => r.status)).toEqual([200, 200]);
    expect(both[0]!.json.vote).toBe(both[1]!.json.vote);
    expect((await one(poll)).answers).toBe(1);
    expect(((await guest().get(link(poll))).json as unknown as Page).times[0]).toMatchObject({count: 1, names: ['Maria Lopez']});
  });

  it('two people press at once: one meeting; everybody who answered is told once, each with their own link', async () => {
    const poll = await make();
    const [a, b] = poll.timeList.map(t => t.id) as [number, number];
    const maria = await answer(poll, 'Maria Lopez', [a, b]);
    const ben = await answer(poll, 'Ben Ode', [b]);
    const zoe = await answer(poll, 'Zoe Kim', [a]);
    const pressed = await Promise.all([choose(poll, 1), choose(poll, 1)]);
    expect(pressed.map(r => r.status)).toEqual([200, 200]);
    const [booking, ...more] = await db.booking.findMany({include: {guests: {orderBy: {position: 'asc'}}}});
    expect(more).toEqual([]);
    expect(booking).toMatchObject({email: null, firstName: 'Maria Lopez', lastName: 'and 1 more', status: 'CONFIRMED', startsAt: new Date(at(12))});
    expect(booking!.guests.map(g => g.email)).toEqual(['maria@example.test', 'ben@example.test']);
    expect(await one(poll)).toMatchObject({state: 'booked', bookingId: booking!.id, chosen: at(12)});
    // Another time now: no second meeting.
    expect((await choose(poll, 0)).status).toBe(409);

    await runEffectsJob(db, {});
    await runEffectsJob(db, {});
    const told = emails.filter(e => e.subject === 'The time is set: Summer event');
    expect(told.map(e => e.to).sort()).toEqual(['ben@example.test', 'maria@example.test', 'zoe@example.test']);
    const to = (name: string) => told.find(e => e.to === `${name}@example.test`)!;
    expect(to('maria').text).toContain('1 High Street');
    expect(to('maria').text).toContain('Europe/Paris');
    expect(to('maria').text).toContain(`${poll.path}#${maria}`);
    expect(to('zoe').text).toContain('you are not expected');
    // Nobody reads somebody else's address.
    expect(to('maria').text).not.toMatch(/ben@|zoe@/);

    // Their page: the calendar file for who is coming, nothing for who isn't.
    const page = await mine(poll, ben);
    expect(page).toMatchObject({state: 'booked', chosen: at(12), mine: {joinUrl: null}});
    const file = await guest().get(new URL(page.mine!.calendarUrl!).pathname);
    expect(file.status).toBe(200);
    expect((await mine(poll, zoe)).mine).toMatchObject({calendarUrl: null, joinUrl: null});
    // No more answers.
    expect((await send(poll, 'Late', [a])).json.error).toBe('poll_closed');
  });

  it('more people than a booking has places for: all of them hear the time, a move and a cancellation', async () => {
    const poll = await make();
    const {id: pollId} = poll;
    const time = poll.timeList[0]!.id;
    for (let i = 0; i < 12; i++) await db.pollVote.create({data: {pollId, name: `P ${i}`, email: `p${i}@example.test`, timezone: 'UTC', times: {create: [{timeId: time}]}}});
    await answer(poll, 'Zoe Kim', []);
    const {bookingId} = (await choose(poll, 0)).json.poll as Poll;
    await runEffectsJob(db, {});
    expect(await db.bookingGuest.count({where: {bookingId: bookingId!}})).toBe(10);
    const of = (subject: string) => emails.filter(e => e.subject === `${subject}: Summer event`);
    expect(of('The time is set')).toHaveLength(13);
    expect(of('The time is set').filter(e => e.text!.includes('not expected')).map(e => e.to)).toEqual(['zoe@example.test']);
    expect(of('The time is set').find(e => e.to === 'p11@example.test')!.text).toContain('1 High Street');
    expect((await owner.post(`/site-api/bookings/admin/${bookingId}/move`, {start: at(16), outside: true})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(of('New time').map(e => e.to)).toContain('p11@example.test');
    expect(of('New time')).toHaveLength(12);
    expect((await owner.post(`/site-api/bookings/admin/${bookingId}/cancel`, {reason: 'other'})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(of('Cancelled')).toHaveLength(12);
  });

  it('a move and a cancellation reach who was coming; then another time can be chosen', async () => {
    const poll = await make();
    const [a, b] = poll.timeList.map(t => t.id) as [number, number];
    await answer(poll, 'Maria Lopez', [a, b]);
    await answer(poll, 'Ben Ode', [a, b]);
    await answer(poll, 'Zoe Kim', []);
    const {bookingId} = (await choose(poll, 0)).json.poll as Poll;
    await runEffectsJob(db, {});
    emails.length = 0;
    expect((await owner.post(`/site-api/bookings/admin/${bookingId}/move`, {start: at(16), outside: true})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.subject === 'New time: Summer event').map(e => e.to).sort()).toEqual(['ben@example.test', 'maria@example.test']);
    emails.length = 0;
    const cancelled = await owner.post(`/site-api/bookings/admin/${bookingId}/cancel`, {reason: 'other'});
    expect(cancelled.status, JSON.stringify(cancelled.json)).toBe(200);
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.subject === 'Cancelled: Summer event').map(e => e.to).sort()).toEqual(['ben@example.test', 'maria@example.test']);
    expect((await one(poll)).state).toBe('cancelled');
    emails.length = 0;
    const again = await choose(poll, 1);
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.subject === 'The time is set: Summer event')).toHaveLength(3);
  });

  it('a host without a schedule: its meeting moves to a free time, Monday to Friday, 9 to 5', async () => {
    const poll = await make();
    await answer(poll, 'Maria Lopez', [poll.timeList[0]!.id]);
    const {bookingId} = (await choose(poll, 0)).json.poll as Poll;
    expect(await db.availabilitySchedule.count()).toBe(0);
    const free = (await owner.get(`/site-api/bookings/admin/${bookingId}/slots?from=${day(4)}&to=${day(17)}&tz=UTC`)).json as {days: {date: string; slots: {start: string}[]}[]};
    const open = free.days.filter(d => d.slots.length);
    expect(open).toHaveLength(10);
    expect(open.every(d => ![0, 6].includes(new Date(d.date).getUTCDay()))).toBe(true);
    expect(open[0]!.slots[0]!.start).toBe(`${open[0]!.date}T09:00:00.000Z`);
    const moved = await owner.post(`/site-api/bookings/admin/${bookingId}/move`, {start: open[0]!.slots[0]!.start});
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
  });

  it('staff read that everybody who can come is emailed, and who they are by name; not for one client, nor a guest they add', async () => {
    type Seen = {everybodyEmailed: boolean; guestList: {name: string | null; email: string}[]};
    const detail = async (id: number, who = owner) => (await who.get(`/site-api/bookings/admin/${id}`)).json.booking as Seen;
    const row = async (id: number) => ((await owner.get('/site-api/bookings/admin?when=all')).json.items as (Seen & {id: number})[]).find(b => b.id === id)!;
    const onCalendar = async (id: number) => ((await owner.get(`/site-api/bookings/admin/calendar?from=${day(0)}&to=${day(9)}&tz=UTC`)).json.items as {id: number; emailed: boolean}[]).find(b => b.id === id)!;
    const poll = await make();
    const [a, b] = poll.timeList.map(t => t.id) as [number, number];
    await answer(poll, 'Maria Lopez', [a, b]);
    await answer(poll, 'Max Lee', [a, b]);
    const id = ((await choose(poll, 0)).json.poll as Poll).bookingId!;
    expect((await owner.post(`/site-api/bookings/admin/${id}/guests`, {add: ['new@example.test'], remove: []})).status).toBe(200);
    expect(await detail(id)).toMatchObject({everybodyEmailed: true, guestList: [{name: 'Maria Lopez'}, {name: 'Max Lee'}, {name: null, email: 'new@example.test'}]});
    expect(await row(id)).toMatchObject({everybodyEmailed: true});
    expect(await onCalendar(id)).toMatchObject({emailed: true});
    // Without the right to see addresses: the names tell two masked ones apart.
    const reader = await role('reader@example.test', ['site:booking:read'], '203.0.113.7');
    expect((await detail(id, reader)).guestList.slice(0, 2)).toMatchObject([{name: 'Maria Lopez', email: 'm•••@example.test'}, {name: 'Max Lee', email: 'm•••@example.test'}]);
    // The guest staff added hears nothing.
    await runEffectsJob(db, {});
    expect(emails.some(e => e.to === 'new@example.test')).toBe(false);
    // Taken off: the booking is named after who still comes, and a guest staff added is nobody's name.
    const named = async () => (await db.booking.findUniqueOrThrow({where: {id}, select: {firstName: true, lastName: true}}));
    expect(await named()).toEqual({firstName: 'Maria Lopez', lastName: 'and 1 more'});
    expect((await owner.post(`/site-api/bookings/admin/${id}/guests`, {add: [], remove: [0]})).status).toBe(200);
    expect(await named()).toEqual({firstName: 'Max Lee', lastName: ''});
    // Called off, and another time chosen: only the meeting the poll is now.
    await owner.post(`/site-api/bookings/admin/${id}/cancel`, {});
    const next = ((await choose(poll, 1)).json.poll as Poll).bookingId!;
    expect([(await detail(id)).everybodyEmailed, (await detail(next)).everybodyEmailed]).toEqual([false, true]);
    // One person who can come is an ordinary client.
    const single = await make({title: 'Single', times: [at(10, 5), at(12, 5)]});
    await answer(single, 'Maria Lopez', [single.timeList[0]!.id]);
    expect((await detail(((await choose(single, 0)).json.poll as Poll).bookingId!)).everybodyEmailed).toBe(false);
  });

  it('one person who can come is an ordinary client, with the ordinary emails', async () => {
    const poll = await make();
    await answer(poll, 'Maria Lopez', [poll.timeList[0]!.id]);
    expect((await choose(poll, 1)).status).toBe(422);
    expect((await choose(poll, 0)).status).toBe(200);
    expect(await db.booking.findFirstOrThrow({include: {guests: true}})).toMatchObject({email: 'maria@example.test', firstName: 'Maria', lastName: 'Lopez', guests: []});
    await runEffectsJob(db, {});
    const hers = emails.filter(e => e.to === 'maria@example.test');
    expect(hers).toHaveLength(1);
    expect(hers[0]!.text).toContain('/book/manage/');
  });

  it('an email that can’t go now goes with the cleanup, once', async () => {
    const poll = await make();
    await answer(poll, 'Maria Lopez', [poll.timeList[0]!.id]);
    await answer(poll, 'Ben Ode', [poll.timeList[0]!.id]);
    // Before it is chosen: its emails start going at once.
    appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
    await choose(poll, 0);
    await runEffectsJob(db, {}).catch(() => {});
    appEmailMode.current = 'ok';
    expect(emails.filter(e => e.subject?.startsWith('The time is set'))).toHaveLength(0);
    await db.$executeRaw`UPDATE "bookings" SET "updated_at" = now() - interval '10 minutes'`;
    await pollCleanup(db);
    await pollCleanup(db);
    expect(emails.filter(e => e.subject?.startsWith('The time is set'))).toHaveLength(2);
  });

  it('cancelled without an email: nobody who was coming is told', async () => {
    const poll = await make();
    const a = poll.timeList[0]!.id;
    await answer(poll, 'Maria Lopez', [a]);
    await answer(poll, 'Ben Ode', [a]);
    const {bookingId} = (await choose(poll, 0)).json.poll as Poll;
    await runEffectsJob(db, {});
    emails.length = 0;
    expect((await owner.post(`/site-api/bookings/admin/${bookingId}/cancel`, {emailClient: false})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.to === 'maria@example.test' || e.to === 'ben@example.test')).toEqual([]);
  });

  it('opened again, it keeps its times again, and says which were booked meanwhile', async () => {
    const poll = await make({keepFree: true});
    const close = (closed: boolean) => owner.post(`/site-api/polls/${poll.id}/close`, {closed});
    await close(true);
    expect(await db.slotHold.count()).toBe(0);
    const again = await close(false);
    expect(again.json).not.toHaveProperty('taken');
    expect(await db.slotHold.count()).toBe(3);
    await close(true);
    const host = await userId((await db.user.findFirstOrThrow({select: {email: true}})).email!);
    await db.$executeRaw`INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "updated_at") VALUES (${host}, 1, ${new Date(at(12))}, ${new Date(at(13))}, now())`;
    const partly = await close(false);
    expect([partly.status, partly.json.taken]).toEqual([200, [at(12)]]);
    expect((await db.slotHold.findMany({orderBy: {blockedFrom: 'asc'}})).map(h => h.blockedFrom.toISOString())).toEqual([at(10), at(14)]);
  });

  it('kept times are nobody else’s until the poll is closed or booked', async () => {
    const service = await owner.post('/site-api/appointments/manage', {title: 'Massage', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', visibility: 'PUBLIC', weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), questions: []});
    expect(service.status, JSON.stringify(service.json)).toBe(201);
    const book = (hour: number) => guest().post('/site-api/bookings', {appointment: 'massage', start: at(hour), timezone: 'UTC', firstName: 'Kim', lastName: 'Doe', email: `kim${hour}${ip}@example.test`, answers: {}});
    const poll = await make({keepFree: true});
    expect((await book(12)).status).toBe(409);
    await answer(poll, 'Maria Lopez', [poll.timeList[0]!.id]);
    expect((await owner.post(`/site-api/polls/${poll.id}/close`, {closed: true})).json.poll).toMatchObject({state: 'closed'});
    expect((await book(12)).status).toBe(201);
    // Something else is there now: the poll can't take it.
    const full = await owner.request('POST', '/site-api/polls', body({keepFree: true}), key());
    expect([full.status, full.json.error]).toEqual([409, 'slot_unavailable']);
    expect(await db.meetingPoll.count()).toBe(1);
    // Its own kept time is no obstacle to itself.
    const second = await make({keepFree: true, times: [at(10, 4), at(12, 4)], title: 'Second'});
    await answer(second, 'Maria Lopez', [second.timeList[0]!.id]);
    expect((await choose(second, 0)).status).toBe(200);
    expect(await db.slotHold.count()).toBe(0);
  });

  it('a host sees and books only their own; nobody without the permission; the demo masks addresses', async () => {
    const host = await role('host@example.test', ['site:appointment:manage_own', 'site:booking:manage_own', 'site:booking:read_own'], '203.0.113.4');
    const viewer = await role('viewer@example.test', ['site:setup:read'], '203.0.113.5');
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.6');
    const theirs = await make();
    const own = await make({title: 'Mine'}, host);
    await answer(own, 'Maria Lopez', [own.timeList[0]!.id]);
    expect(((await host.get('/site-api/polls')).json.items as Poll[]).map(p => p.id)).toEqual([own.id]);
    expect((await host.get(`/site-api/polls/${theirs.id}`)).status).toBe(404);
    expect((await choose(theirs, 0, host)).status).toBe(404);
    expect((await host.request('DELETE', `/site-api/polls/${theirs.id}`)).status).toBe(404);
    expect((await host.request('POST', '/site-api/polls', body({hostId: await userId('client@example.test')}), key())).status).toBe(403);
    expect((await choose(own, 0, host)).status).toBe(200);

    const seen = (await viewer.get(`/site-api/polls/${own.id}`)).json.poll as Poll;
    expect(seen.votes[0]!.email).not.toBe('maria@example.test');
    expect((await viewer.post(`/site-api/polls/${theirs.id}/close`, {closed: true})).status).toBe(403);
    expect((await client.get('/site-api/polls')).status).toBe(403);
    expect((await guest().get('/site-api/polls')).status).toBe(401);
    // Booked: it stays. Not booked: it goes with its service, and its link stops.
    expect((await owner.request('DELETE', `/site-api/polls/${own.id}`)).status).toBe(409);
    expect((await owner.request('DELETE', `/site-api/polls/${theirs.id}`)).status).toBe(200);
    expect((await guest().get(link(theirs))).status).toBe(404);
    expect(await db.appointment.count()).toBe(1);
  });

  it('free times are the host’s; bad polls are refused; its own service isn’t in the lists', async () => {
    const free = (await owner.get(`/site-api/polls/free?from=${day(0)}&to=${day(13)}&tz=UTC&durationMin=60`)).json as {days: {date: string; slots: {start: string}[]}[]};
    expect(free.days.some(d => d.slots.length > 0)).toBe(true);
    for (const [over, field] of [
      [{times: [at(10)]}, 'times'],
      [{times: [at(10), at(10)]}, 'times'],
      [{times: [at(10), '2020-01-01T10:00:00Z']}, 'times'],
      [{title: ' '}, 'title'],
      [{location: {kind: 'PHONE_INVITEE', value: null}}, 'location'],
      [{closesOn: '2020-01-01T10:00:00Z'}, 'closesOn'],
    ] as const) {
      const r = await owner.request('POST', '/site-api/polls', body(over), key());
      expect([r.status, Object.keys(r.json.fields as Json)]).toEqual([422, [field]]);
    }
    await make();
    for (const type of ['', 'ONE_OFF']) expect((await owner.get(`/site-api/appointments/manage?type=${type}`)).json.items).toEqual([]);
    expect((await guest().get('/site-api/appointments')).json.appointments ?? []).toEqual([]);
  });

  it('a forgotten client’s answer goes, and old answers aren’t kept', async () => {
    const poll = await make();
    await answer(poll, 'Maria Lopez', [poll.timeList[0]!.id]);
    await db.$executeRaw`UPDATE "poll_times" SET "starts_at" = "starts_at" - interval '100 days'`;
    await pollCleanup(db);
    expect(await db.pollVote.count()).toBe(1);
    await db.$executeRaw`UPDATE "poll_votes" SET "created_at" = now() - interval '100 days'`;
    await pollCleanup(db);
    expect(await db.pollVote.count()).toBe(0);
  });
});
