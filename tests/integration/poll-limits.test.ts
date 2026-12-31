import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {bookBest, bookEndedPolls} from '../../src/server/poll-booking';
import {addDays} from '../../src/server/slots';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** What a poll can be limited to: one time each, so many people, and the best time booked by itself after the last day. */
const at = (hour: number, days = 3) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
type Json = Record<string, unknown>;
type Poll = {id: number; path: string; state: string; answers: number; bookingId: number | null; chosen: string | null; oneEach: boolean; maxAnswers: number | null; autoBook: boolean; timeList: {id: number; count: number}[]};

describe.skipIf(!DATABASE_URL)('limits of a meeting poll (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    appEmailMode.current = 'ok';
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
  });

  const body = (over: Json = {}) => ({title: 'Summer event', durationMin: 60, location: {kind: 'IN_PERSON', value: '1 High Street'}, timezone: 'UTC', times: [at(10), at(12), at(14)], showNames: false, keepFree: false, ...over});
  const make = async (over: Json = {}, by = owner) => {
    const r = await by.request('POST', '/site-api/polls', body(over), key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.poll as Poll;
  };
  const link = (p: Poll) => `/site-api/polls/by-link/${p.path.replace(/^\/poll\/|\/$/g, '')}`;
  const send = (p: Poll, name: string, times: number[], over: Json = {}) =>
    guest().request('POST', `${link(p)}/votes`, {name, email: `${name.toLowerCase()}@example.test`, timezone: 'UTC', timeIds: times.map(i => p.timeList[i]!.id), ...over}, key());
  const one = async (p: Poll) => (await owner.get(`/site-api/polls/${p.id}`)).json.poll as Poll;
  const auto = (over: Json = {}, by = owner) => make({autoBook: true, closesOn: at(23, 1), ...over}, by);

  it('opened again after its last day, it needs a new one, and books itself only after that', async () => {
    const poll = await auto();
    expect((await owner.post(`/site-api/polls/${poll.id}/close`, {closed: true})).status).toBe(200);
    expect((await owner.post(`/site-api/polls/${poll.id}/close`, {closed: false})).json.poll).toMatchObject({autoBook: true});
    await owner.post(`/site-api/polls/${poll.id}/close`, {closed: true});
    await db.meetingPoll.update({where: {id: poll.id}, data: {closesAt: new Date(Date.now() - 60_000)}});
    expect((await owner.post(`/site-api/polls/${poll.id}/close`, {closed: false})).status).toBe(422);
    expect((await owner.post(`/site-api/polls/${poll.id}/close`, {closed: false, closesOn: null})).status).toBe(422);
    expect((await owner.post(`/site-api/polls/${poll.id}/close`, {closed: false, closesOn: at(23, 1)})).json.poll).toMatchObject({autoBook: true, state: 'open'});
    await bookBest(db, poll.id);
    expect(await db.booking.count()).toBe(0);
  });
  const end = (p: Poll) => db.$executeRaw`UPDATE "meeting_polls" SET "closes_at" = now() - interval '1 minute' WHERE "id" = ${p.id}`;
  const busy = async (hour: number) => {
    const {id} = await db.user.findFirstOrThrow({select: {id: true}});
    await db.$executeRaw`INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "updated_at") VALUES (${id}, 1, ${new Date(at(hour))}, ${new Date(at(hour + 1))}, now())`;
  };
  // The owner signs in through the platform: their emails go to the address they gave.
  const reachable = () => db.platformSetting.upsert({where: {id: 1}, update: {ownerEmail: 'boss@example.test'}, create: {id: 1, ownerEmail: 'boss@example.test'}});
  const told = () => emails.filter(e => e.subject === 'No time was booked: Summer event');

  it('says nothing: a poll is as it was', async () => {
    const poll = await make();
    expect(poll).toMatchObject({oneEach: false, maxAnswers: null, autoBook: false});
    expect((await send(poll, 'Maria', [0, 1])).status).toBe(200);
    expect((await guest().get(link(poll))).json).toMatchObject({oneEach: false, full: false});
    await db.$executeRaw`UPDATE "meeting_polls" SET "closes_at" = now() - interval '1 minute'`;
    await bookEndedPolls(db);
    await bookBest(db, poll.id);
    expect([await db.booking.count(), told().length]).toEqual([0, 0]);
  });

  it('one time each: two are refused, a change replaces it', async () => {
    const poll = await make({oneEach: true});
    expect((await guest().get(link(poll))).json).toMatchObject({oneEach: true});
    const two = await send(poll, 'Maria', [0, 1]);
    expect([two.status, two.json.message]).toEqual([422, 'Choose one time only.']);
    const first = await send(poll, 'Maria', [0]);
    expect(first.status).toBe(200);
    expect((await send(poll, 'Maria', [0, 1], {vote: first.json.vote})).status).toBe(422);
    expect((await send(poll, 'Maria', [1], {vote: first.json.vote})).status).toBe(200);
    expect((await send(poll, 'Ben', [])).status).toBe(200);
    expect((await one(poll)).timeList.map(t => t.count)).toEqual([0, 1, 0]);
  });

  it('at most three people, however many answer at once; who answered can still change it', async () => {
    const poll = await make({maxAnswers: 3});
    const first = await send(poll, 'Maria', [0]);
    const rush = await Promise.all(['Ben', 'Zoe', 'Kim', 'Ana', 'Tom', 'Lea'].map(name => send(poll, name, [1])));
    expect(rush.filter(r => r.status === 200)).toHaveLength(2);
    expect(rush.filter(r => r.status === 409 && r.json.error === 'poll_full')).toHaveLength(4);
    expect(await db.pollVote.count()).toBe(3);
    expect((await guest().get(link(poll))).json).toMatchObject({full: true, answers: 3});
    expect((await send(poll, 'Maria', [2], {vote: first.json.vote})).status).toBe(200);
    // A place given back is a place.
    await db.pollVote.deleteMany({where: {email: 'maria@example.test'}});
    expect((await send(poll, 'Late', [0])).status).toBe(200);
  });

  it('wrong limits are refused', async () => {
    for (const [over, field] of [
      [{maxAnswers: 1}, 'maxAnswers'],
      [{maxAnswers: 31}, 'maxAnswers'],
      [{maxAnswers: '5'}, 'maxAnswers'],
      [{autoBook: true}, 'closesOn'],
      [{autoBook: true, closesOn: at(23, 5)}, 'closesOn'],
    ] as const) {
      const r = await owner.request('POST', '/site-api/polls', body(over), key());
      expect([r.status, Object.keys(r.json.fields as Json)]).toEqual([422, [field]]);
    }
  });

  it('books the time most people can come, the earliest of two alike, once', async () => {
    const poll = await auto({keepFree: true});
    await send(poll, 'Maria', [0, 1, 2]);
    await send(poll, 'Ben', [1, 2]);
    // Voting goes on: nothing yet.
    await bookBest(db, poll.id);
    expect(await db.booking.count()).toBe(0);
    await end(poll);
    await Promise.all([bookBest(db, poll.id), bookBest(db, poll.id), bookEndedPolls(db)]);
    await bookBest(db, poll.id);
    expect(await db.booking.count()).toBe(1);
    expect(await one(poll)).toMatchObject({state: 'booked', chosen: at(12)});
    expect(await db.slotHold.count()).toBe(0);
    expect(told()).toHaveLength(0);
    expect(await db.auditEvent.count({where: {action: 'poll_chosen'}})).toBe(1);
    // Called off afterwards: staff's business, not booked again.
    expect((await owner.post(`/site-api/bookings/admin/${(await one(poll)).bookingId}/cancel`, {reason: 'other'})).status).toBe(200);
    await bookBest(db, poll.id);
    expect(await db.booking.count()).toBe(1);
  });

  it('the best time is taken: the next best; none is free: its maker is told once and decides', async () => {
    const poll = await auto();
    await send(poll, 'Maria', [0, 1]);
    await send(poll, 'Ben', [1]);
    await busy(12);
    await end(poll);
    await bookBest(db, poll.id);
    expect(await one(poll)).toMatchObject({state: 'booked', chosen: at(10)});

    await reachable();
    const second = await auto({times: [at(12), at(10)]});
    await send(second, 'Maria', [0, 1]);
    await end(second);
    await bookBest(db, second.id);
    await bookBest(db, second.id);
    await bookEndedPolls(db);
    expect(await one(second)).toMatchObject({state: 'over', bookingId: null, autoFailed: true});
    expect(told()).toHaveLength(1);
    expect(told()[0]!.to).toBe('boss@example.test');
    expect(told()[0]!.text).toContain('can be booked any more');
  });

  it('nobody answered: nothing is booked, its maker is told; a refused email is tried again', async () => {
    await reachable();
    const poll = await auto();
    await send(poll, 'Maria', []);
    await end(poll);
    appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
    await expect(bookBest(db, poll.id)).rejects.toThrow();
    appEmailMode.current = 'ok';
    await bookEndedPolls(db);
    await bookEndedPolls(db);
    expect(await db.booking.count()).toBe(0);
    expect(told()).toHaveLength(1);
    expect(told()[0]!.text).toContain('nobody chose a time');
    expect((await one(poll)).state).toBe('over');
  });

  it('staff chose or closed it first: nothing happens; both at once: one meeting', async () => {
    const chosen = await auto();
    await send(chosen, 'Maria', [0, 1]);
    expect((await owner.post(`/site-api/polls/${chosen.id}/choose`, {timeId: chosen.timeList[1]!.id})).status).toBe(200);
    await end(chosen);
    await bookBest(db, chosen.id);
    expect(await one(chosen)).toMatchObject({chosen: at(12)});

    const closed = await auto({times: [at(8), at(9)]});
    await send(closed, 'Maria', [0]);
    await owner.post(`/site-api/polls/${closed.id}/close`, {closed: true});
    await end(closed);
    await bookBest(db, closed.id);
    await bookEndedPolls(db);
    expect((await one(closed)).state).toBe('closed');

    const both = await auto({times: [at(16), at(18)]});
    await send(both, 'Maria', [0, 1]);
    await end(both);
    await Promise.all([owner.post(`/site-api/polls/${both.id}/choose`, {timeId: both.timeList[1]!.id}), bookBest(db, both.id)]);
    expect(await db.booking.count()).toBe(2);
    expect(told()).toHaveLength(0);
  });

  it('only who may book can have it booked by itself; somebody else’s poll is a 404', async () => {
    const role = async (email: string, codenames: string[], address: string) => {
      const browser = await signedIn(app, email, undefined, address);
      const made = await db.role.create({data: {slug: email.split('@')[0]!, name: email}, select: {id: true}});
      const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
      await db.rolePermission.createMany({data: perms.map(p => ({roleId: made.id, permissionId: p.id}))});
      await db.userRole.create({data: {userId: await userId(email), roleId: made.id}});
      return browser;
    };
    const planner = await role('planner@example.test', ['site:appointment:manage_own', 'site:booking:read_own'], '203.0.113.4');
    const host = await role('host@example.test', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'], '203.0.113.5');
    const refused = await planner.request('POST', '/site-api/polls', body({autoBook: true, closesOn: at(23, 1)}), key());
    expect(refused.status).toBe(403);
    await make({oneEach: true, maxAnswers: 5}, planner);
    const theirs = await auto({}, host);
    expect((await planner.get(`/site-api/polls/${theirs.id}`)).status).toBe(404);
  });
});
