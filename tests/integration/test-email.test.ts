import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {appEmailMode, Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Send me a test" of a booking email: the text in the form, to nobody but whoever asks. */
const URL = '/site-api/automations/test';
const draft = {subject: 'Hi {{invitee_first_name}}', body: 'See you {{when}}\n\nYou said {{answer_12}}', recipient: 'guest', answerFallback: 'nothing'};

describe.skipIf(!DATABASE_URL)('a test of a booking email (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let member: Browser;

  beforeAll(() => configureEnv());
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    const role = await db.role.create({data: {slug: 'host', name: 'Host'}, select: {id: true}});
    const own = await db.permission.findUniqueOrThrow({where: {codename: 'site:appointment:manage_own'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: own.id}});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    emails.length = 0;
  });

  it('goes to my own address with the preview’s words, whatever address the request names, and leaves nothing behind', async () => {
    const seen = (await host.post('/site-api/automations/preview', draft)).json.preview as {subject: string; text: string};
    expect(emails).toHaveLength(0);
    const audits = await db.auditEvent.count();
    const res = await host.post(URL, {...draft, to: 'else@example.test', email: 'else@example.test'});
    expect([res.status, res.json]).toEqual([200, {to: 'host@example.test', test: false}]);
    expect(emails.map(e => [e.to, e.subject, e.text])).toEqual([['host@example.test', `[Test] ${seen.subject}`, seen.text]]);
    expect(seen).toMatchObject({subject: 'Hi Maria', text: expect.stringContaining('You said nothing')});
    expect([await db.notificationRule.count({where: {subject: draft.subject}}), await db.booking.count(), await db.bookingNotice.count(), await db.auditEvent.count()]).toEqual([0, 0, 0, audits]);
  });

  it('the owner’s goes to the address in Booking settings, for news too; without one it says so', async () => {
    const news = {subject: 'News', body: 'Hello'};
    for (const [url, body] of [[URL, draft], ['/site-api/contacts/emails/test', news]] as const) {
      const none = await owner.post(url, body);
      expect([none.status, none.json.error]).toEqual([409, 'no_address']);
    }
    expect((await owner.request('PUT', '/site-api/booking-settings', {ownerEmail: 'boss@example.test'})).status).toBe(200);
    for (const [url, body] of [[URL, draft], ['/site-api/contacts/emails/test', news]] as const) expect((await owner.post(url, body)).json.to).toBe('boss@example.test');
    expect(emails.map(e => e.to)).toEqual(['boss@example.test', 'boss@example.test']);
  });

  it('only for who may edit these emails, with a text that can be sent', async () => {
    expect((await member.post(URL, draft)).status).toBe(403);
    expect((await new Browser(app).post(URL, draft)).status).toBe(401);
    const bad = await host.post(URL, {...draft, subject: 'Hi {{nobody}}', body: ''});
    expect([bad.status, Object.keys(bad.json.fields as object).sort()]).toEqual([422, ['body', 'subject']]);
    expect(emails).toHaveLength(0);
  });

  it('says why it was not sent, and tells the owner of no problem', async () => {
    appEmailMode.current = 'E_EMAIL_NOT_SET_UP';
    const off = await host.post(URL, draft);
    expect(off.status).toBe(409);
    expect(JSON.stringify(off.json)).toContain('Email isn’t set up yet');
    appEmailMode.current = 'E_EMAIL_DAILY_LIMIT';
    expect(JSON.stringify((await host.post(URL, draft)).json)).toContain('Try again tomorrow');
    expect((await db.platformSetting.findUnique({where: {id: 1}, select: {emailProblem: true}}))?.emailProblem ?? null).toBeNull();
  });

  it('30 an hour for each person', async () => {
    const answers = await Promise.all(Array.from({length: 30}, (_, i) => host.post(URL, {...draft, subject: `Try ${i}`})));
    expect(answers.every(r => r.status === 200)).toBe(true);
    expect((await host.post(URL, {...draft, subject: 'One more'})).status).toBe(429);
    expect(emails).toHaveLength(30);
    await owner.request('PUT', '/site-api/booking-settings', {ownerEmail: 'boss@example.test'});
    expect((await owner.post(URL, draft)).status).toBe(200);
  });
});
