import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn} from './support/harness';

/** "More tools" (src/lib/extras.ts) against a real Postgres: the bigger tools show only once the owner turned them on. */
describe.skipIf(!DATABASE_URL)('more tools (integration, real Postgres)', () => {
  const PATH = '/site-api/booking-settings/extras';
  let owner: Browser;
  let member: Browser;
  const set = (by: Browser, body: object) => by.request('PUT', PATH, body as Record<string, unknown>);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.2');
  });

  it('none to begin with; the owner turns them on one at a time, two at once lose neither', async () => {
    expect((await owner.get(PATH)).json).toEqual({on: []});
    const both = await Promise.all([set(owner, {name: 'routing', on: true}), set(owner, {name: 'events', on: true})]);
    expect(both.map(r => r.status)).toEqual([200, 200]);
    // Twice is once, always in the same order.
    expect((await set(owner, {name: 'events', on: true})).json).toEqual({on: ['events', 'routing']});
    expect((await set(owner, {name: 'routing', on: false})).json).toEqual({on: ['events']});
    expect((await member.get(PATH)).json).toEqual({on: ['events']});
    // Never in the answer every visitor reads.
    expect(JSON.stringify((await new Browser(app).get('/site-api/booking-settings')).json)).not.toContain('events');
  });

  it('only who may change the settings, and only the tools there are', async () => {
    expect((await new Browser(app).get(PATH)).status).toBe(401);
    expect((await set(member, {name: 'events', on: true})).status).toBe(403);
    expect((await set(owner, {name: 'magic', on: true})).status).toBe(422);
    expect((await set(owner, {name: 'events', on: 'yes'})).status).toBe(422);
    expect((await owner.get(PATH)).json).toEqual({on: []});
  });
});
