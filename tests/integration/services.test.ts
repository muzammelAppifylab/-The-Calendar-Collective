import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {serviceHosts, type ServiceListItem, SERVICES_MAX} from '../../src/lib/services';
import type {Prisma} from '../../src/generated/prisma/client';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, letHost, resetDatabase, signedIn, userId} from './support/harness';

/**
 * What a client can book (`GET /site-api/services`, `/services/`) against a real Postgres: only LIVE, PUBLIC,
 * STANDARD appointments an active user can take, whoever asks; a suspended host's services are gone at once.
 */

describe('serviceHosts', () => {
  it('names who a service is with', () => {
    expect(serviceHosts({assignment: 'SINGLE', hosts: ['Maya']})).toBe('Maya');
    expect(serviceHosts({assignment: 'COLLECTIVE', hosts: ['Maya', 'Sam', 'Priya']})).toBe('Maya, Sam and Priya');
    expect(serviceHosts({assignment: 'ROUND_ROBIN', hosts: []})).toBe('One of our team');
  });
});

describe.skipIf(!DATABASE_URL)('the services list (integration, real Postgres)', () => {
  let maya: number;
  let sam: number;

  const make = (slug: string, over: Partial<Prisma.AppointmentUncheckedCreateInput> = {}) =>
    db.appointment.create({
      data: {slug, title: slug, durationMin: 45, durationOptions: [45, 60], status: 'LIVE', visibility: 'PUBLIC', type: 'STANDARD', hostId: maya, createdBy: maya, ...over},
      select: {id: true},
    });
  const list = async () => {
    const res = await new Browser(app, '192.0.2.60').get('/site-api/services');
    expect(res.status).toBe(200);
    return res.json.services as ServiceListItem[];
  };
  const slugs = async () => (await list()).map(s => s.slug);
  const setStatus = (id: number, status: string) => db.user.update({where: {id}, data: {status}, select: {id: true}});

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await signedIn(app, 'maya@example.test', undefined, '203.0.113.1');
    await signedIn(app, 'sam@example.test', undefined, '203.0.113.2');
    maya = await userId('maya@example.test');
    sam = await userId('sam@example.test');
    await letHost(maya, sam);
    await db.user.update({where: {id: maya}, data: {name: 'Maya Okafor'}});
    await db.user.update({where: {id: sam}, data: {name: 'Sam Rivera'}});
  });

  it('lists only live, public services, with what a client needs and nothing private', async () => {
    const paid = await make('consultation', {position: 2, locationKind: 'ONLINE', meetingUrl: 'https://meet.example.test/secret'});
    await db.appointmentPrice.create({data: {appointmentId: paid.id, priceKey: 'consult-50'}});
    await make('coaching', {position: 1, tag: 3, description: 'x'.repeat(400), locationKind: 'IN_PERSON', locationText: '1 High Street'});
    await make('draft', {status: 'DRAFT'});
    await make('secret', {visibility: 'UNLISTED'});
    await make('nobody', {position: 3, hostId: null});

    const services = await list();
    expect(services).toEqual([
      {slug: 'coaching', title: 'coaching', tag: 3, description: 'x'.repeat(200), durationOptions: [45, 60], locationKinds: ['IN_PERSON'], capacity: 1, assignment: 'SINGLE', hosts: ['Maya Okafor'], priceKeys: [], lengthPrices: [], free: true, paused: false, membersOnly: false},
      {slug: 'consultation', title: 'consultation', tag: null, description: '', durationOptions: [45, 60], locationKinds: ['LINK'], capacity: 1, assignment: 'SINGLE', hosts: ['Maya Okafor'], priceKeys: ['consult-50'], lengthPrices: [], free: false, paused: false, membersOnly: false},
      // No host was set: it still books, so it is listed.
      {slug: 'nobody', title: 'nobody', tag: null, description: '', durationOptions: [45, 60], locationKinds: ['PLATFORM_MEETING'], capacity: 1, assignment: 'SINGLE', hosts: [], priceKeys: [], lengthPrices: [], free: true, paused: false, membersOnly: false},
    ]);
    expect(JSON.stringify(services)).not.toContain('meet.example.test');
  });

  it("a suspended host's services are gone at once, and back when they are", async () => {
    await make('coaching');
    await make('pottery', {hostId: sam});
    expect(await slugs()).toEqual(['coaching', 'pottery']);
    await setStatus(maya, 'suspended');
    expect(await slugs()).toEqual(['pottery']);
    await setStatus(maya, 'active');
    expect(await slugs()).toEqual(['coaching', 'pottery']);
  });

  it('a pooled service stays while one active host is left; only a collective one names them', async () => {
    const rr = await make('any-of-us', {assignment: 'ROUND_ROBIN', position: 1});
    const all = await make('both-of-us', {assignment: 'COLLECTIVE', position: 2});
    for (const {id} of [rr, all]) await db.appointmentHost.createMany({data: [{appointmentId: id, userId: maya}, {appointmentId: id, userId: sam}]});
    expect((await list()).map(s => [s.slug, s.hosts])).toEqual([['any-of-us', []], ['both-of-us', ['Maya Okafor', 'Sam Rivera']]]);

    // Maya (the organizer, `host_id`) leaves: Sam still takes both.
    await setStatus(maya, 'suspended');
    expect((await list()).map(s => [s.slug, s.hosts])).toEqual([['any-of-us', []], ['both-of-us', ['Sam Rivera']]]);
    // Sam is switched off in one pool: nobody is left there.
    await db.appointmentHost.update({where: {appointmentId_userId: {appointmentId: rr.id, userId: sam}}, data: {active: false}});
    expect(await slugs()).toEqual(['both-of-us']);
    await setStatus(sam, 'suspended');
    expect(await slugs()).toEqual([]);
  });

  it('is bounded', async () => {
    await db.appointment.createMany({
      data: Array.from({length: SERVICES_MAX + 5}, (_, i) => ({slug: `s-${i}`, title: `S ${i}`, durationMin: 30, status: 'LIVE', visibility: 'PUBLIC', type: 'STANDARD', hostId: maya, createdBy: maya})),
    });
    expect(await list()).toHaveLength(SERVICES_MAX);
  });
});
