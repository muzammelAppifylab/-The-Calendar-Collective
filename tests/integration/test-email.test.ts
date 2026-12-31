import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {readyText} from '../../src/lib/automations';
import {app} from '../../src/server/app';
import {emailsGoOut, noteEmailProblem, noteEmailSent} from '../../src/server/email-status';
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

  it('has the button the real one has, with a link that answers for nobody; only a client’s email does', async () => {
    const reminder = {...draft, askAttending: true};
    const seen = (await host.post('/site-api/automations/preview', reminder)).json.preview as {text: string};
    expect(seen.text).toMatch(/Yes, I[’']m coming: https?:\/\/[^/]+\/$/);
    expect((await host.post(URL, reminder)).status).toBe(200);
    expect(emails.at(-1)!.text).toBe(seen.text);
    expect(emails.at(-1)!.html).toMatch(/<a href="https?:\/\/[^/"]+\/"[^>]*>Yes, I[^<]*m coming<\/a>/);
    expect(((await host.post('/site-api/automations/preview', {...draft, askRating: true})).json.preview as {text: string}).text).toContain('Rate your appointment: ');
    expect(((await host.post('/site-api/automations/preview', {...reminder, recipient: 'host'})).json.preview as {text: string}).text).not.toContain('coming');
  });

  it('reads as the client’s: their language, our words in it, and the owner’s own', async () => {
    expect((await owner.request('PUT', '/site-api/booking-settings', {clientLanguage: 'es', clientLanguages: ['fr']})).status).toBe(200);
    const ours = {...readyText('before_start', 'guest'), recipient: 'guest', askAttending: true};
    const read = async (body: object) => (await host.post('/site-api/automations/preview', body)).json.preview as {subject: string; text: string};
    const spanish = await read(ours);
    expect(spanish.subject).toContain('Recordatorio');
    expect(spanish.text).toMatch(/noviembre/);
    expect((await read({...ours, language: 'fr'})).text).toMatch(/novembre/);
    // One nobody is offered: the first.
    expect(await read({...ours, language: 'de'})).toEqual(spanish);
    const own = {...draft, texts: {body: {fr: 'À bientôt {{answer_12}}'}, answerFallback: {fr: 'rien'}}, language: 'fr'};
    expect((await read(own)).text).toBe('À bientôt rien');
    expect((await host.post(URL, own)).status).toBe(200);
    expect(emails.at(-1)!.text).toBe('À bientôt rien');
    // A host reads English.
    expect((await read({...draft, recipient: 'host'})).text).toContain('November');
    const wrong = await host.post(URL, {...draft, texts: {body: {fr: 'Hi {{nobody}}'}}});
    expect([wrong.status, Object.keys(wrong.json.fields as object)]).toEqual([422, ['texts.body.fr']]);
  });

  it('one that brings them back is tested as the news it is, and what stops it is told to the owner until news goes out', async () => {
    const back = {...draft, conditions: [{kind: 'not_rebooked'}]};
    expect((await host.post(URL, back)).status).toBe(200);
    expect((emails.at(-1)!.sent as {stream?: string}).stream).toBe('marketing');
    await host.post(URL, draft);
    expect((emails.at(-1)!.sent as {stream?: string}).stream).toBeUndefined();
    appEmailMode.current = 'E_EMAIL_MARKETING_NOT_SET_UP';
    const off = await host.post(URL, {...back, subject: 'Again'});
    expect([off.status, JSON.stringify(off.json)]).toEqual([409, expect.stringContaining('postal address')]);
    appEmailMode.current = 'ok';
    const told = async () => ((await owner.get('/site-api/booking-settings/email')).json.problem as {code: string} | null)?.code ?? null;
    await noteEmailProblem('marketing_not_set_up');
    expect([await told(), await emailsGoOut(db)]).toEqual(['marketing_not_set_up', true]);
    // Any other email went: it is still so. One that holds back all of them comes first.
    await noteEmailSent();
    expect(await told()).toBe('marketing_not_set_up');
    await noteEmailProblem('not_set_up');
    await noteEmailProblem('marketing_not_included');
    expect([await told(), await emailsGoOut(db)]).toEqual(['not_set_up', false]);
    await noteEmailSent();
    expect(await told()).toBeNull();
    await noteEmailProblem('marketing_not_included');
    expect((await host.post(URL, {...back, subject: 'Once more'})).status).toBe(200);
    expect(await told()).toBeNull();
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
