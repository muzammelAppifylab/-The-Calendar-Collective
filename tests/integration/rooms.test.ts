import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, meetingMode, meetings, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** A room without a booking (K63): one room per press, a personal link per visitor, and only while it is open. */
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
type Room = {id: number; title: string; path: string};

describe.skipIf(!DATABASE_URL)('rooms without a booking (integration, real Postgres)', () => {
  let owner: Browser;
  const guest = () => new Browser(app, '198.51.100.9');
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
  });
  const start = (by = owner, headers = key(), body: Record<string, unknown> = {title: 'Quick call', durationMin: 30}) => by.request('POST', '/site-api/rooms', body, headers);
  const refOf = (r: Room) => r.path.replace(/^\/room-invite\/|\/$/g, '');
  const join = (r: Room, name = 'Maria') => guest().post(`/site-api/rooms/by-link/${refOf(r)}/join`, {name});

  it('starts one room however often it is pressed; each visitor gets a link of their own; it ends for everybody', async () => {
    const headers = key();
    const [first, second] = [await start(owner, headers), await start(owner, headers)];
    expect([first.status, second.status], JSON.stringify(first.json)).toEqual([201, 201]);
    const room = first.json.room as Room;
    expect(second.json.room).toMatchObject({id: room.id});
    expect(meetings.size).toBe(1);
    expect((await guest().get(`/site-api/rooms/by-link/${refOf(room)}`)).json).toEqual({title: 'Quick call', host: null, open: true});
    const urls = [(await join(room)).json.url, (await join(room)).json.url];
    expect(new Set(urls).size).toBe(2);
    expect((await join(room, ' ')).status).toBe(422);
    expect((await owner.post(`/site-api/rooms/${room.id}/open`)).json.url).toContain('host=user-');

    expect((await owner.post(`/site-api/rooms/${room.id}/end`)).status).toBe(200);
    expect((await owner.post(`/site-api/rooms/${room.id}/end`)).status).toBe(200);
    expect((await join(room)).status).toBe(410);
    expect((await guest().get(`/site-api/rooms/by-link/${refOf(room)}`)).json).toMatchObject({open: false});
    expect((await owner.get('/site-api/rooms')).json.rooms).toEqual([]);
    expect((await owner.post(`/site-api/rooms/${room.id}/open`)).status).toBe(404);
  });

  it('is for people who host, each their own; a made-up link opens nothing; a room over its time is closed', async () => {
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.6');
    expect((await start(client)).status).toBe(403);
    expect((await start(guest())).status).toBe(401);
    const host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    const made = await db.role.create({data: {slug: 'host', name: 'host'}, select: {id: true}});
    const p = await db.permission.findUniqueOrThrow({where: {codename: 'site:booking:manage_own'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: made.id, permissionId: p.id}});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: made.id}});
    const room = (await start(host)).json.room as Room;
    expect((await owner.get('/site-api/rooms')).json.rooms).toEqual([]);
    expect((await owner.post(`/site-api/rooms/${room.id}/end`)).status).toBe(404);
    expect((await guest().get(`/site-api/rooms/by-link/${refOf(room).replace(/.$/, x => (x === 'A' ? 'B' : 'A'))}`)).status).toBe(404);
    await db.quickRoom.updateMany({data: {endsAt: new Date(Date.now() - 1000)}});
    expect((await join(room)).status).toBe(410);
    for (let i = 0; i < 3; i++) expect((await start(host)).status).toBe(201);
    expect((await start(host)).json.error).toBe('too_many_rooms');
  });

  it('no package, or a platform that doesn’t answer: plain words, no room, and trying again works', async () => {
    meetingMode.current = 'needs_package';
    const headers = key();
    expect((await start(owner, headers)).json.error).toBe('needs_package');
    expect((await owner.get('/site-api/rooms')).json).toEqual({rooms: [], ready: false});
    meetingMode.current = 'down';
    expect((await start(owner, headers)).status).toBe(503);
    expect((await owner.get('/site-api/rooms')).json.ready).toBeNull();
    meetingMode.current = 'ok';
    expect((await owner.get('/site-api/rooms')).json.ready).toBe(true);
    const room = (await start(owner, headers)).json.room as Room;
    meetingMode.current = 'needs_package';
    const refused = await join(room);
    expect([refused.status, JSON.stringify(refused.json)]).toEqual([503, expect.not.stringMatching(/package|minutes/i)]);
    expect((await start(owner, key(), {title: 'x', durationMin: 31})).json.fields).toHaveProperty('durationMin');
  });
});
