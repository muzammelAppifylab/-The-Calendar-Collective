import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import {app} from '../../src/server/app';
import {type Browser, configureEnv, DATABASE_URL, db, ORIGIN, ownerSignedIn, resetDatabase} from './support/harness';

/** What nobody types but anybody can send: said as a wrong request, never as our own fault. */
describe.skipIf(!DATABASE_URL)('odd input (integration, real Postgres)', () => {
  let owner: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
  });

  it('a character no text can hold is refused in words, in a search and in a name', async () => {
    const said = vi.spyOn(console, 'error');
    for (const path of ['/contacts?search=%00', '/bookings/admin?search=a%00b', '/people?name=%00']) {
      const res = await owner.get(`/site-api${path}`);
      expect([path, res.status, res.json.error]).toEqual([path, 422, 'invalid_input']);
    }
    expect((await owner.post('/site-api/contacts', {firstName: 'A\u0000', email: 'nul@example.test'})).status).toBe(422);
    expect(await db.contact.count()).toBe(0);
    expect(said).not.toHaveBeenCalled();
    said.mockRestore();
  });

  it('a body that isn’t JSON is refused in words', async () => {
    // The one booking route without a CSRF token: any client can post to it.
    const res = await app.request(`${ORIGIN}/site-api/embed-bookings`, {method: 'POST', headers: {'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin'}, body: '{bad'});
    expect([res.status, ((await res.json()) as {error: string}).error]).toEqual([422, 'invalid_input']);
  });
});
