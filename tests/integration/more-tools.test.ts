import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {readFileSync} from 'node:fs';

import {EXTRAS} from '../../src/lib/extras';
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

  it('every tool there is can be turned on (the database’s own check knows them all)', async () => {
    for (const name of EXTRAS) expect((await set(owner, {name, on: true})).status, name).toBe(200);
    expect((await owner.get(PATH)).json).toEqual({on: [...EXTRAS]});
  });

  it('the update turns on what a site already uses, and nothing else', async () => {
    const update = /UPDATE "platform_settings" SET "extras" = "extras"[\s\S]+?;/.exec(readFileSync(new URL('../../prisma/migrations/20261228100000_more_extras/migration.sql', import.meta.url), 'utf8'))![0];
    await set(owner, {name: 'events', on: true});
    await db.$executeRawUnsafe(update);
    expect((await owner.get(PATH)).json).toEqual({on: ['events']});
    await db.package.create({data: {name: 'Five visits', visits: 5, priceKey: 'five', validFor: 6, validUnit: 'MONTHS', createdById: 1}});
    await db.platformSetting.update({where: {id: 1}, data: {newsEnabled: true}});
    await db.$executeRawUnsafe(update);
    expect((await owner.get(PATH)).json).toEqual({on: ['events', 'packages', 'news']});
  });

  it('a site paid through its own account keeps that tool: the update turns it on, and it can’t be hidden while in use', async () => {
    const update = /UPDATE "platform_settings" SET "extras"[\s\S]+?;/.exec(readFileSync(new URL('../../prisma/migrations/20261231090000_own_pay_extra/migration.sql', import.meta.url), 'utf8'))![0];
    await db.$executeRawUnsafe(update);
    expect((await owner.get(PATH)).json).toEqual({on: []});
    await db.providerSettings.create({data: {id: 1, provider: 'platform'}});
    await db.$executeRawUnsafe(update);
    expect((await owner.get(PATH)).json).toEqual({on: []});
    await db.providerSettings.update({where: {id: 1}, data: {provider: 'stripe'}});
    await db.$executeRawUnsafe(update);
    expect((await owner.get(PATH)).json).toEqual({on: ['ownpay']});
    const refused = await set(owner, {name: 'ownpay', on: false});
    expect(refused.status).toBe(409);
    expect(refused.json.error).toBe('in_use');
    expect((await owner.get(PATH)).json).toEqual({on: ['ownpay']});
    await db.providerSettings.update({where: {id: 1}, data: {provider: 'platform'}});
    expect((await set(owner, {name: 'ownpay', on: false})).json).toEqual({on: []});
  });

  it('only who may change the settings, and only the tools there are', async () => {
    expect((await new Browser(app).get(PATH)).status).toBe(401);
    expect((await set(member, {name: 'events', on: true})).status).toBe(403);
    expect((await set(owner, {name: 'magic', on: true})).status).toBe(422);
    expect((await set(owner, {name: 'events', on: 'yes'})).status).toBe(422);
    expect((await owner.get(PATH)).json).toEqual({on: []});
  });
});
