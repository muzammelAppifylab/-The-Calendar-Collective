import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runEffectsJob} from '../../src/server/effects';
import {bookBest, bookEndedPolls, tellEndedPolls} from '../../src/server/poll-booking';
import {voteMessage} from '../../src/server/polls';
import {signedRef} from '../../src/server/signed-ref';
import {addDays} from '../../src/server/slots';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, meetingCalls, meetings, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** A poll people may have answered already is changed, opened again, and its maker hears when a time is theirs to choose. */
const at = (hour: number, days = 3) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
type Json = Record<string, unknown>;
type Poll = {id: number; path: string; state: string; closesAt: string | null; bookingId: number | null; autoBook: boolean; title: string; timeList: {id: number}[]};

describe.skipIf(!DATABASE_URL)('changing a meeting poll (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    appEmailMode.current = 'ok';
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    // The owner signs in through the platform: their emails go to the address they gave.
    await db.platformSetting.upsert({where: {id: 1}, update: {ownerEmail: 'boss@example.test'}, create: {id: 1, ownerEmail: 'boss@example.test'}});
  });

  const make = async (over: Json = {}, by = owner) => {
    const r = await by.request('POST', '/site-api/polls', {title: 'Summer event', durationMin: 60, location: {kind: 'IN_PERSON', value: '1 High Street'}, timezone: 'UTC', times: [at(10), at(12), at(14)], showNames: false, keepFree: false, ...over}, key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.poll as Poll;
  };
  const send = (p: Poll, name: string, times: number[], over: Json = {}) =>
    guest().request('POST', `/site-api/polls/by-link/${p.path.replace(/^\/poll\/|\/$/g, '')}/votes`, {name, email: `${name.toLowerCase()}@example.test`, timezone: 'UTC', timeIds: times.map(i => p.timeList[i]!.id), ...over}, key());
  const change = (p: Poll, over: Json, by = owner) => by.request('PATCH', `/site-api/polls/${p.id}`, over);
  const close = (p: Poll, over: Json) => owner.post(`/site-api/polls/${p.id}/close`, over);
  const end = (p: Poll) => db.$executeRaw`UPDATE "meeting_polls" SET "closes_at" = now() - interval '1 minute' WHERE "id" = ${p.id}`;
  const fields = (r: {status: number; json: Json}) => [r.status, Object.keys((r.json.fields ?? {}) as Json)];
  const mail = () => emails.filter(e => e.to === 'boss@example.test').map(e => e.subject);

  it('more days and more people: answers go on, and those given stay', async () => {
    const poll = await make({closesOn: at(23, 1), maxAnswers: 2});
    await send(poll, 'Maria', [0]);
    await send(poll, 'Ben', [0, 1]);
    expect((await send(poll, 'Zoe', [1])).status).toBe(409);
    expect((await change(poll, {maxAnswers: 3})).json.poll).toMatchObject({maxAnswers: 3, answers: 2, closesAt: at(23, 1)});
    expect((await send(poll, 'Zoe', [1])).status).toBe(200);
    await end(poll);
    expect((await send(poll, 'Kim', [1])).status).toBe(409);
    // Nothing else makes sense until it has a new last day, or none.
    expect(fields(await change(poll, {maxAnswers: 5}))).toEqual([422, ['closesOn']]);
    expect((await change(poll, {maxAnswers: null, closesOn: at(23, 2)})).json.poll).toMatchObject({state: 'open', maxAnswers: null, answers: 3});
    expect((await send(poll, 'Kim', [1])).status).toBe(200);
    expect((await change(poll, {closesOn: null})).json.poll).toMatchObject({state: 'open', closesAt: null});
    // Its name can be put right too; the answers stay.
    expect((await change(poll, {title: ' Winter event '})).json.poll).toMatchObject({title: 'Winter event', answers: 4});
    expect(fields(await change(poll, {title: ' '}))).toEqual([422, ['title']]);
  });

  it('what the answers given don’t allow is refused, and says why', async () => {
    const poll = await make();
    for (const name of ['Maria', 'Ben', 'Zoe']) await send(poll, name, [0, 1]);
    const r = await change(poll, {maxAnswers: 2, oneEach: true});
    expect(fields(r)).toEqual([422, ['maxAnswers', 'oneEach']]);
    expect((r.json.fields as Json).maxAnswers).toBe('3 people answered already. Choose at least 3.');
    expect(fields(await change(poll, {autoBook: true}))).toEqual([422, ['closesOn']]);
    expect(fields(await change(poll, {autoBook: true, closesOn: at(23, 5)}))).toEqual([422, ['closesOn']]);
    for (const [over, field] of [[{maxAnswers: 31}, 'maxAnswers'], [{closesOn: '2020-01-01'}, 'closesOn'], [{oneEach: 'yes'}, 'oneEach']] as const) expect(fields(await change(poll, over))).toEqual([422, [field]]);
    expect(await db.meetingPoll.findFirst({select: {maxAnswers: true, oneEach: true, autoBook: true, closesAt: true}})).toEqual({maxAnswers: null, oneEach: false, autoBook: false, closesAt: null});
    // One time each fits a poll where nobody chose two, and can always be turned off.
    const one = await make({title: 'Second'});
    await send(one, 'Maria', [0]);
    expect((await change(one, {oneEach: true})).json.poll).toMatchObject({oneEach: true});
    expect((await send(one, 'Ben', [0, 1])).status).toBe(422);
    expect((await change(one, {oneEach: false})).json.poll).toMatchObject({oneEach: false});
  });

  it('given more days, it doesn’t book itself until they are over; then it does', async () => {
    const poll = await make({autoBook: true, closesOn: at(23, 1)});
    await send(poll, 'Maria', []);
    await end(poll);
    await bookBest(db, poll.id);
    expect(mail()).toEqual(['No time was booked: Summer event']);
    expect((await change(poll, {closesOn: at(23, 2)})).json.poll).toMatchObject({state: 'open', autoBook: true, autoFailed: false});
    await send(poll, 'Ben', [1]);
    await bookBest(db, poll.id);
    expect(await db.booking.count()).toBe(0);
    await end(poll);
    await bookEndedPolls(db);
    expect(await db.booking.count()).toBe(1);
    expect((await change(poll, {closesOn: null, autoBook: false})).status).toBe(409);
  });

  it('opened again after its last day, it asks for a new one', async () => {
    const poll = await make({closesOn: at(23, 1)});
    await close(poll, {closed: true});
    await end(poll);
    expect(fields(await close(poll, {closed: false}))).toEqual([422, ['closesOn']]);
    expect((await close(poll, {closed: false, closesOn: at(23, 2)})).json.poll).toMatchObject({state: 'open', closesAt: at(23, 2)});
    expect((await send(poll, 'Maria', [0])).status).toBe(200);
    // Every time has passed: there is nothing to answer.
    await close(poll, {closed: true});
    await db.$executeRaw`UPDATE "poll_times" SET "starts_at" = "starts_at" - interval '10 days'`;
    expect((await close(poll, {closed: false})).status).toBe(409);
    expect((await change(poll, {closesOn: null})).status).toBe(409);
  });

  it('its maker is told once that voting ended, or that it is full, and the email opens that poll', async () => {
    const poll = await make({closesOn: at(23, 1)});
    await tellEndedPolls(db);
    expect(mail()).toEqual([]);
    await send(poll, 'Maria', [0]);
    await end(poll);
    await Promise.all([tellEndedPolls(db), bookEndedPolls(db)]);
    await tellEndedPolls(db);
    expect(mail()).toEqual(['Voting ended, choose a time: Summer event']);
    expect(emails.at(-1)!.text).toContain(`/dashboard/appointments?poll=${poll.id}`);
    expect(emails.at(-1)!.text).not.toContain('maria@');
    // Given more days: its next end is news again.
    await change(poll, {closesOn: at(23, 2)});
    await tellEndedPolls(db);
    expect(mail()).toHaveLength(1);
    await db.$executeRaw`UPDATE "meeting_polls" SET "closes_at" = now() - interval '2 minutes' WHERE "id" = ${poll.id}`;
    await tellEndedPolls(db);
    expect(mail()).toHaveLength(2);

    const full = await make({title: 'Full', maxAnswers: 2, closesOn: at(23, 1)});
    const auto = await make({title: 'Auto', maxAnswers: 2, closesOn: at(23, 1), autoBook: true});
    for (const p of [full, auto]) for (const name of ['Maria', 'Ben']) await send(p, name, [0]);
    await tellEndedPolls(db);
    await end(full);
    await tellEndedPolls(db);
    // One that books itself waits for its last day: answers can still change.
    await bookBest(db, auto.id);
    expect(mail().slice(2)).toEqual(['Your poll is full, choose a time: Full']);
    expect(await db.booking.count()).toBe(0);
  });

  it('not told: closed, booked, every time passed, or long ago; a refused email is tried again', async () => {
    const [closed, passed, old, late] = [await make({closesOn: at(23, 1)}), await make({closesOn: at(23, 1)}), await make({closesOn: at(23, 1)}), await make({title: 'Late', closesOn: at(23, 1)})];
    await close(closed, {closed: true});
    for (const p of [closed, passed, late]) await end(p);
    await db.$executeRaw`UPDATE "poll_times" SET "starts_at" = "starts_at" - interval '10 days' WHERE "poll_id" = ${passed.id}`;
    await db.$executeRaw`UPDATE "meeting_polls" SET "closes_at" = now() - interval '5 days' WHERE "id" = ${old.id}`;
    appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
    await tellEndedPolls(db);
    expect(await db.meetingPoll.count({where: {endedToldAt: {not: null}}})).toBe(0);
    appEmailMode.current = 'ok';
    emails.length = 0;
    await tellEndedPolls(db);
    expect(mail()).toEqual(['Voting ended, nobody chose a time: Late']);
  });

  it('an online meeting of more than ten: whoever has no place in the booking joins from their own page, by itself and by hand', async () => {
    for (const auto of [true, false]) {
      const poll = await make({location: {kind: 'PLATFORM_MEETING', value: null}, closesOn: at(23, 1), autoBook: auto, times: auto ? [at(10), at(12)] : [at(16), at(18)]});
      meetingCalls.length = 0;
      for (let i = 0; i < 12; i++) await db.pollVote.create({data: {pollId: poll.id, name: `P ${i}`, email: `p${i}@example.test`, timezone: 'UTC', times: {create: [{timeId: poll.timeList[0]!.id}]}}});
      if (auto) {
        await end(poll);
        await bookBest(db, poll.id);
      } else expect((await owner.post(`/site-api/polls/${poll.id}/choose`, {timeId: poll.timeList[0]!.id})).status).toBe(200);
      await runEffectsJob(db, {});
      expect((await owner.get(`/site-api/polls/${poll.id}`)).json.poll).toMatchObject({state: 'booked'});
      // Room for the host, everybody who comes and a few more devices.
      expect(meetingCalls.find(c => c.method === 'POST' && c.path === '')!.body!.maxParticipants).toBe(16);
      const link = `/site-api/polls/by-link/${poll.path.replace(/^\/poll\/|\/$/g, '')}`;
      const voteOf = async (name: string) => {
        const {id} = await db.pollVote.findFirstOrThrow({where: {pollId: poll.id, name}, select: {id: true}});
        return (await signedRef(id, voteMessage(id)))!;
      };
      const [guestOf, extra] = [await voteOf('P 9'), await voteOf('P 11')];
      expect((await guest().post(`${link}/mine`, {vote: guestOf})).json.mine).toMatchObject({joinHere: false, joinUrl: expect.stringContaining('/join')});
      expect((await guest().post(`${link}/mine`, {vote: extra})).json.mine).toMatchObject({joinHere: true, joinUrl: null, calendarUrl: null});
      expect(emails.find(e => e.to === 'p11@example.test' && e.text!.includes(poll.path))!.text).toContain('The joining link is on your page');
      const join = (vote: string | null) => guest().post(`${link}/join`, {vote});
      expect((await join(extra)).json).toMatchObject({error: 'not_live'});
      for (const meeting of meetings.values()) meeting.status = 'live';
      expect((await join(extra)).json.url).toContain('/room/');
      // Without a link of their own, or with one in the booking already: nothing here.
      expect([(await join(null)).status, (await join(guestOf)).status]).toEqual([404, 404]);
    }
  });

  it('somebody else’s poll is a 404; booking by itself only for who may book', async () => {
    const role = async (email: string, codenames: string[], address: string) => {
      const browser = await signedIn(app, email, undefined, address);
      const made = await db.role.create({data: {slug: email.split('@')[0]!, name: email}, select: {id: true}});
      const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
      await db.rolePermission.createMany({data: perms.map(p => ({roleId: made.id, permissionId: p.id}))});
      await db.userRole.create({data: {userId: await userId(email), roleId: made.id}});
      return browser;
    };
    const planner = await role('planner@example.test', ['site:appointment:manage_own', 'site:booking:read_own'], '203.0.113.4');
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.5');
    const theirs = await make({}, planner);
    const mine = await make();
    expect((await change(mine, {maxAnswers: 5}, planner)).status).toBe(404);
    expect((await change(theirs, {maxAnswers: 5}, client)).status).toBe(403);
    expect((await change(theirs, {maxAnswers: 5}, planner)).status).toBe(200);
    expect((await change(theirs, {autoBook: true, closesOn: at(23, 1)}, planner)).status).toBe(403);
    expect((await change(theirs, {autoBook: true, closesOn: at(23, 1)})).json.poll).toMatchObject({autoBook: true, maxAnswers: 5});
  });
});
