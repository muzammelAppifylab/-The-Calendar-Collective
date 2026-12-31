import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {Prisma} from '../../src/generated/prisma/client';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, letHost, resetDatabase, signedIn, userId} from './support/harness';

/** A formatted description: whole on its booking page, plain words in every list, whatever language it is in. */

const LONG = `https://example.com/${'y'.repeat(900)}`;

describe.skipIf(!DATABASE_URL)('formatted descriptions (integration, real Postgres)', () => {
  let maya: number;
  const make = (slug: string, description: string, over: Partial<Prisma.AppointmentUncheckedCreateInput> = {}) =>
    db.appointment.create({
      data: {slug, title: slug, description, durationMin: 45, durationOptions: [45], status: 'LIVE', visibility: 'PUBLIC', type: 'STANDARD', hostId: maya, createdBy: maya, ...over},
      select: {id: true},
    });
  const get = async (path: string) => {
    const res = await new Browser(app, '192.0.2.60').get(`/site-api${path}`);
    expect(res.status, path).toBe(200);
    return res.json;
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    await signedIn(app, 'maya@example.test', undefined, '203.0.113.1');
    maya = await userId('maya@example.test');
    await letHost(maya);
    await db.hostProfile.upsert({where: {userId: maya}, create: {userId: maya, slug: 'maya', timezone: 'UTC'}, update: {slug: 'maya'}});
  });

  it('lists show plain words, cut after the marks are gone; the booking page gets it as typed', async () => {
    const marked = `**Bring**:\n- *shoes*\n- [our page](${LONG}) ${'a'.repeat(300)}`;
    const plain = `Bring:\n• shoes\n• our page ${'a'.repeat(300)}`.slice(0, 200);
    await make('marked', marked, {texts: {description: {es: `[Página](${LONG})`}}});
    await make('stray', `5 * 3 [a\nb ${'c'.repeat(300)}`, {position: 1});
    await make('numbers', `Then\n1.\t${'d'.repeat(300)}`, {position: 2});
    await make('plain', `😀 Plain\n\ntext ${'e'.repeat(300)}`, {position: 3});
    const want = [plain, `5 * 3 [a\nb ${'c'.repeat(300)}`.slice(0, 200), `Then\n1. ${'d'.repeat(300)}`.slice(0, 200), [...`😀 Plain\n\ntext ${'e'.repeat(300)}`].slice(0, 200).join('')];

    for (const listed of [(await get('/services')).services, (await get('/hosts/maya')).host.appointments] as {description: string; texts?: unknown}[][]) {
      expect(listed.map(s => s.description)).toEqual(want);
      expect(listed[0]!.texts).toEqual({description: {es: 'Página'}});
    }
    expect((await get('/appointments/marked')).appointment).toMatchObject({description: marked, texts: {description: {es: `[Página](${LONG})`}}});
  });
});
