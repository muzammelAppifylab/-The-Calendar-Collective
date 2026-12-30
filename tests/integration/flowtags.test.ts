import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {syncNotices} from '../../src/server/automations';
import {runContactAction} from '../../src/server/contact-actions';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Automations that change the client's contact: what each does, once, for whom, and who may make them. */

const slot = (hour = 10, days = 2) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('automations that change the contact (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let other: Browser;
  let editor: Browser;
  let service: number;
  let vip: number;

  const make = async (who: Browser, action: unknown, over: Record<string, unknown> = {}) => who.post('/site-api/automations', {appointmentId: null, trigger: 'booked', offsetMin: 0, action, ...over});
  const made = async (action: unknown, over: Record<string, unknown> = {}) => {
    const res = await make(owner, action, over);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (res.json.rule as {id: number}).id;
  };
  let ip = 10;
  const book = async (email: string, over: Record<string, unknown> = {}) => {
    const res = await new Browser(app, `198.51.100.${ip++}`).post('/site-api/bookings', {
      appointment: 'intro-call', start: slot(ip % 20), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email, answers: {}, ...over,
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({where: {email}, select: {id: true}, orderBy: {id: 'desc'}})).id;
  };
  const known = async (email: string) => (await db.contact.create({data: {email, firstName: 'Maria', source: 'manual'}, select: {id: true}})).id;
  /** Everything waiting runs, as if its time had come. */
  const run = async () => {
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
    return (await runEffectsJob(db, {})).notices;
  };
  const onList = async (list = vip) => (await db.contactListMember.findMany({where: {listId: list}, select: {contactId: true}})).map(m => m.contactId);
  const noticeOf = (bookingId: number, ruleId: number) => db.bookingNotice.findUniqueOrThrow({where: {bookingId_ruleId: {bookingId, ruleId}}, select: {id: true, status: true, actedAt: true}});
  /** Armed again, as a drain or a moved start would. */
  const again = async (bookingId: number, ruleId: number) => {
    await db.bookingNotice.update({where: {bookingId_ruleId: {bookingId, ruleId}}, data: {status: 'pending', attempts: 0, sentAt: null}});
    await run();
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    editor = await signedIn(app, 'editor@example.test', undefined, '203.0.113.6');
    await owner.get('/site-api/me');
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'host', own);
    // Edits every rule, but no contact.
    await giveRole('editor@example.test', 'editor', ['site:appointment:manage', 'site:booking:read']);
    const res = await host.post('/site-api/appointments/manage', {
      title: 'Intro call', durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', questions: [],
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    service = (res.json.appointment as {id: number}).id;
    vip = (await owner.post('/site-api/contacts/setup/lists', {name: 'VIP'})).json.id as number;
  }, 60_000);

  it('puts a client on a list and takes them off another, once per booking; sends nothing and is no yes to news', async () => {
    const old = (await owner.post('/site-api/contacts/setup/lists', {name: 'Leads'})).json.id as number;
    const add = await made({kind: 'list_add', listId: vip});
    await made({kind: 'list_remove', listId: old});
    const maria = await known('maria@example.test');
    await db.contactListMember.create({data: {contactId: maria, listId: old}});
    const booking = await book('maria@example.test');
    const before = emails.length;
    await run();
    expect([await onList(), await onList(old)]).toEqual([[maria], []]);
    expect(await noticeOf(booking, add)).toMatchObject({status: 'sent', actedAt: expect.any(Date)});
    expect(emails.slice(before).filter(e => !e.path?.startsWith('/book/manage/') && e.to === 'maria@example.test')).toEqual([]);
    expect(await db.emailConsent.count()).toBe(0);
    // Staff took them off: the same booking never puts them back.
    await db.contactListMember.deleteMany({where: {contactId: maria}});
    await again(booking, add);
    expect(await onList()).toEqual([]);
    // The rule as it is answered.
    const items = (await owner.get('/site-api/automations')).json.items as Record<string, unknown>[];
    expect(items[0]).toMatchObject({id: add, action: {kind: 'list_add', listId: vip}, recipient: 'host', subject: '', body: ''});
  });

  it('a reminder is the host’s, due in N days, once: two runs at once, a retry and a moved booking make one', async () => {
    const rule = await made({kind: 'reminder', days: 3, text: '  Call   back '}, {trigger: 'before_start', offsetMin: 60});
    const maria = await known('maria@example.test');
    const booking = await book('maria@example.test');
    const {id} = await noticeOf(booking, rule);
    const at = {noticeId: id, bookingId: booking, hostId: await userId('host@example.test'), service: 'Intro call'};
    const action = {kind: 'reminder' as const, days: 3, text: 'Call back'};
    expect(await Promise.all([runContactAction(db, action, at), runContactAction(db, action, at), runContactAction(db, action, at)])).toEqual(['done', 'done', 'done']);
    await run();
    const [reminder, ...more] = await db.contactReminder.findMany();
    expect(more).toEqual([]);
    expect(reminder).toMatchObject({contactId: maria, userId: at.hostId, body: 'Call back', byEmail: false});
    expect(Math.abs(reminder!.dueAt.getTime() - Date.now() - 3 * 86_400_000)).toBeLessThan(60_000);
    // Moved: the rule is armed for the new start, and finds it was done.
    await db.booking.update({where: {id: booking}, data: {startsAt: new Date(slot(3, 6)), endsAt: new Date(slot(4, 6)), version: {increment: 1}}});
    const b = await db.booking.findUniqueOrThrow({where: {id: booking}});
    expect(await syncNotices(db, b)).toMatchObject({armed: 1});
    await run();
    expect(await db.contactReminder.count()).toBe(1);
  });

  it('a deal: made for who has none, moved for who has one; nothing while deals are off', async () => {
    expect((await make(owner, {kind: 'deal', stageId: 1})).status).toBe(422);
    const stages = ((await owner.request('PUT', '/site-api/contacts/setup/deals', {on: true})).json as {deals: {stages: {id: number}[]}}).deals.stages;
    await made({kind: 'deal', stageId: stages[2]!.id});
    const [maria, sam] = [await known('maria@example.test'), await known('sam@example.test')];
    const deal = await db.deal.create({data: {contactId: sam, stageId: stages[0]!.id, title: 'Website', createdById: 1}});
    await book('maria@example.test');
    await book('sam@example.test');
    await run();
    const hostId = await userId('host@example.test');
    expect(await db.deal.findMany({where: {contactId: maria}})).toMatchObject([{title: 'Intro call', stageId: stages[2]!.id, ownerId: hostId, createdById: hostId}]);
    expect(await db.deal.findMany({where: {contactId: sam}})).toMatchObject([{id: deal.id, title: 'Website', stageId: stages[2]!.id, version: 2}]);
    await owner.request('PUT', '/site-api/contacts/setup/deals', {on: false});
    await known('ana@example.test');
    await book('ana@example.test');
    expect(await run()).toMatchObject({retrying: 0});
    expect(await db.deal.count()).toBe(2);
  });

  it('a deal that was won stays won: a new one is made, but not at every visit', async () => {
    const stages = ((await owner.request('PUT', '/site-api/contacts/setup/deals', {on: true})).json as {deals: {stages: {id: number; name: string}[]}}).deals.stages;
    const won = stages.find(s => s.name === 'Won')!;
    const sam = await known('sam@example.test');
    const old = await db.deal.create({data: {contactId: sam, stageId: won.id, title: 'Website', createdById: 1}});
    await db.appointment.update({where: {id: service}, data: {allowRepeat: true}});
    const deals = () => db.deal.findMany({where: {contactId: sam}, orderBy: {id: 'asc'}, select: {id: true, stageId: true}});
    const act = async (stageId: number) => {
      await made({kind: 'deal', stageId});
      await book('sam@example.test');
      await run();
    };
    await act(won.id);
    expect(await deals()).toEqual([{id: old.id, stageId: won.id}]);
    await db.notificationRule.deleteMany({});
    // Cancelled → Lost: the won deal isn't touched, and no lost one is made beside it.
    await act(stages.find(s => s.name === 'Lost')!.id);
    expect(await deals()).toHaveLength(1);
    await db.notificationRule.deleteMany({});
    await act(stages[0]!.id);
    expect(await deals()).toEqual([{id: old.id, stageId: won.id}, {id: expect.any(Number), stageId: stages[0]!.id}]);
  });

  it('a first-time guest is saved in Contacts, as staff would, for a list, a reminder and a deal; coming off a list saves nobody', async () => {
    const off = await made({kind: 'list_remove', listId: vip});
    const first = await book('first@example.test');
    await run();
    expect([(await noticeOf(first, off)).status, await db.contact.count()]).toEqual(['skipped', 0]);
    await db.notificationRule.deleteMany({});
    const stages = ((await owner.request('PUT', '/site-api/contacts/setup/deals', {on: true})).json as {deals: {stages: {id: number}[]}}).deals.stages;
    // Three at once, one person: one row.
    const rules = [await made({kind: 'list_add', listId: vip}), await made({kind: 'reminder', days: 0, text: 'Call', byEmail: true}), await made({kind: 'deal', stageId: stages[0]!.id})];
    const guest = await book('guest@example.test');
    await run();
    for (const rule of rules) expect((await noticeOf(guest, rule)).status).toBe('sent');
    const hostId = await userId('host@example.test');
    const [contact, ...more] = await db.contact.findMany();
    expect(more).toEqual([]);
    expect(contact).toMatchObject({email: 'guest@example.test', userId: null, source: 'booking', createdById: hostId});
    expect(await onList()).toEqual([contact!.id]);
    expect(await db.contactReminder.findMany()).toMatchObject([{contactId: contact!.id, userId: hostId, byEmail: true}]);
    expect(await db.deal.findMany()).toMatchObject([{contactId: contact!.id, stageId: stages[0]!.id}]);
    expect(await db.emailConsent.count()).toBe(0);
    // The list says what became of the runs.
    const runs = async () => ((await owner.get('/site-api/automations')).json.items as {runs: unknown}[]).map(r => r.runs);
    expect(await runs()).toEqual(rules.map(() => ({lastAt: expect.any(String), of: 1, skipped: 0})));
    // Erased before it ran: nobody to save.
    await db.notificationRule.deleteMany({});
    const later = await made({kind: 'list_add', listId: vip}, {trigger: 'before_start', offsetMin: 60});
    const gone = await book('gone@example.test');
    await db.booking.update({where: {id: gone}, data: {erasedAt: new Date(), email: null}});
    await run();
    expect([(await noticeOf(gone, later)).status, await db.contact.count()]).toEqual(['skipped', 1]);
    expect(await runs()).toEqual([{lastAt: null, of: 1, skipped: 1}]);
  });

  it('nothing, without failing: a deleted list, an erased client, a condition that is not met', async () => {
    const add = await made({kind: 'list_add', listId: vip});
    const paid = await made({kind: 'list_add', listId: vip}, {conditions: [{kind: 'price', is: 'paid'}]});
    await known('maria@example.test');
    const erased = await book('maria@example.test');
    await run();
    expect((await noticeOf(erased, paid)).status).toBe('skipped');
    await db.bookingNotice.updateMany({where: {bookingId: erased}, data: {actedAt: null}});
    await db.booking.update({where: {id: erased}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect((await owner.post(`/site-api/contacts/g${erased}/erase`, {})).status).toBe(200);
    await again(erased, add);
    expect([await db.contact.count(), await onList()]).toEqual([0, []]);

    const sam = await known('sam@example.test');
    const booking = await book('sam@example.test');
    expect((await owner.request('DELETE', `/site-api/contacts/setup/lists/${vip}`)).status).toBe(200);
    expect(await run()).toMatchObject({retrying: 0});
    expect(await db.contactListMember.count({where: {contactId: sam}})).toBe(0);
    expect((await noticeOf(booking, add)).status).not.toBe('failed');
  });

  it('a signed-in client without a contact row gets one', async () => {
    const add = await made({kind: 'list_add', listId: vip});
    const client = await userId('other@example.test');
    const start = new Date(slot(9, 3));
    const b = await db.booking.create({data: {appointmentId: service, hostId: await userId('host@example.test'), userId: client, startsAt: start, endsAt: new Date(start.getTime() + 1_800_000), firstName: 'Olga', lastName: 'Ray', status: 'CONFIRMED'}});
    expect(await syncNotices(db, b)).toMatchObject({armed: 1});
    await run();
    const [contact] = await db.contact.findMany();
    expect(contact).toMatchObject({userId: client, email: null, source: 'booking'});
    expect(await onList()).toEqual([contact!.id]);
    expect((await noticeOf(b.id, add)).status).toBe('sent');
  });

  it('a closed stage is known by its own flag: renamed, its deals stay; the owner sets it on any stage', async () => {
    type Stage = {id: number; name: string; closed: string | null};
    const setup = async () => ((await owner.get('/site-api/contacts/setup')).json as {deals: {stages: Stage[]}}).deals.stages;
    await owner.request('PUT', '/site-api/contacts/setup/deals', {on: true});
    expect((await setup()).map(s => s.closed)).toEqual([null, null, null, 'won', 'lost']);
    const [fresh, , , won] = await setup();
    const stage = (id: number, body: object) => owner.request('PATCH', `/site-api/contacts/setup/stages/${id}`, body);
    expect((await stage(won!.id, {name: 'Signed'})).status).toBe(200);
    expect((await stage(won!.id, {closed: 'maybe'})).status).toBe(422);
    const added = await owner.post('/site-api/contacts/setup/stages', {name: 'Archive', closed: 'lost'});
    expect(added.status).toBe(201);
    expect((await setup()).slice(3).map(s => [s.name, s.closed])).toEqual([['Signed', 'won'], ['Lost', 'lost'], ['Archive', 'lost']]);
    const sam = await known('sam@example.test');
    const old = await db.deal.create({data: {contactId: sam, stageId: won!.id, title: 'Website', createdById: 1}});
    await made({kind: 'deal', stageId: fresh!.id});
    await book('sam@example.test');
    await run();
    expect((await db.deal.findUniqueOrThrow({where: {id: old.id}})).stageId).toBe(won!.id);
    expect(await db.deal.count()).toBe(2);
    // Open again: it moves.
    await stage(won!.id, {closed: null});
    expect((await setup()).find(s => s.id === won!.id)!.closed).toBeNull();
  });

  it('a removed stage takes its automations to where its deals go; no other rule changes', async () => {
    const stages = ((await owner.request('PUT', '/site-api/contacts/setup/deals', {on: true})).json as {deals: {stages: {id: number}[]}}).deals.stages;
    const [a, b, c] = stages.map(s => s.id) as [number, number, number];
    const rules = [await made({kind: 'deal', stageId: a}), await made({kind: 'deal', stageId: c}), await made({kind: 'list_add', listId: vip})];
    expect((await owner.request('DELETE', `/site-api/contacts/setup/stages/${a}?moveTo=${b}`)).status).toBe(200);
    const now = await db.notificationRule.findMany({where: {id: {in: rules}}, orderBy: {id: 'asc'}, select: {action: true}});
    expect(now.map(r => r.action)).toEqual([{kind: 'deal', stageId: b}, {kind: 'deal', stageId: c}, {kind: 'list_add', listId: vip}]);
  });

  it('the activity says it changes contacts', async () => {
    const id = await made({kind: 'list_add', listId: vip});
    await owner.request('PATCH', `/site-api/automations/${id}`, {active: false});
    await owner.request('DELETE', `/site-api/automations/${id}`);
    const events = await db.auditEvent.findMany({where: {targetId: String(id), action: {startsWith: 'automation_'}}, orderBy: {id: 'asc'}, select: {action: true, meta: true}});
    expect(events).toMatchObject(['automation_created', 'automation_off', 'automation_deleted'].map(action => ({action, meta: {action: 'list_add'}})));
  });

  it('checks what is sent; a message and a change never become each other; messages are as they were', async () => {
    const fields = async (action: unknown, over = {}) => {
      const res = await make(owner, action, over);
      expect(res.status, JSON.stringify(res.json)).toBe(422);
      return Object.keys(res.json.fields as object);
    };
    expect(await fields({})).toEqual(['action']);
    expect(await fields({kind: 'list_add'})).toEqual(['listId']);
    expect(await fields({kind: 'list_add', listId: 99_999})).toEqual(['listId']);
    expect((await fields({kind: 'reminder', days: 400, text: ' '})).sort()).toEqual(['days', 'text']);
    expect(await fields({kind: 'list_add', listId: vip}, {subject: 'Hi'})).toEqual(['action']);
    const id = await made({kind: 'list_add', listId: vip});
    const patch = (rule: number, body: object, who = owner) => who.request('PATCH', `/site-api/automations/${rule}`, body);
    expect((await patch(id, {subject: 'Hi'})).status).toBe(422);
    expect((await patch(id, {action: {kind: 'reminder', days: 0, text: 'Call'}, active: false})).json.rule).toMatchObject({action: {kind: 'reminder', days: 0, text: 'Call'}, active: false});
    const message = await owner.post('/site-api/automations', {appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', subject: 'Hi', body: 'Hello'});
    expect(message.status).toBe(201);
    expect(message.json.rule).not.toHaveProperty('action');
    expect((await patch((message.json.rule as {id: number}).id, {action: {kind: 'list_add', listId: vip}})).status).toBe(422);
    expect((await owner.post('/site-api/automations', {appointmentId: null, trigger: 'booked', offsetMin: 0})).status).toBe(422);
  });

  it('a host’s copy of a template keeps the change and its “only if”; one about an answer stays behind', async () => {
    const res = await owner.post('/site-api/appointments/manage', {title: 'Shared call', durationMin: 30, timezone: 'UTC', status: 'DRAFT', isTemplate: true, questions: [{label: 'Budget', kind: 'text', required: false}], weeklyHours: []});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const template = (res.json.appointment as {id: number}).id;
    const {id: question} = await db.inviteeQuestion.findFirstOrThrow({where: {appointmentId: template}, select: {id: true}});
    const first = [{kind: 'visit', is: 'first'}];
    await made({kind: 'list_add', listId: vip}, {appointmentId: template, conditions: first});
    await made({kind: 'list_add', listId: vip}, {appointmentId: template, conditions: [{kind: 'answer', questionId: question, is: true, value: 'Big'}]});
    const shared = await owner.request('PUT', `/site-api/templates/${template}`, {locks: ['title'], groupId: null, forGroup: false, hostIds: [await userId('host@example.test')], startLive: true});
    expect(shared.status, JSON.stringify(shared.json)).toBe(200);
    expect(await db.notificationRule.findMany({where: {appointment: {templateId: template}}})).toMatchObject([{action: {kind: 'list_add', listId: vip}, conditions: first, recipient: 'host'}]);
  });

  it('needs both rights: the rule’s and the contacts’', async () => {
    const add = {kind: 'list_add', listId: vip};
    const global = await made(add);
    const status = async (who: Browser, method: string, id: number, body?: object) => (await who.request(method, `/site-api/automations/${id}`, body)).status;
    // Every rule, no contact.
    expect((await make(editor, add)).status).toBe(403);
    expect([await status(editor, 'PATCH', global, {active: false}), await status(editor, 'DELETE', global)]).toEqual([403, 403]);
    // Their own service: yes. Every service, or somebody else's: as if it weren't there.
    const mine = await make(host, add, {appointmentId: service});
    expect(mine.status).toBe(201);
    const id = (mine.json.rule as {id: number}).id;
    expect((await make(host, add)).status).toBe(404);
    expect((await make(other, add, {appointmentId: service})).status).toBe(404);
    expect([await status(other, 'PATCH', id, {active: false}), await status(other, 'DELETE', id)]).toEqual([404, 404]);
    expect([await status(host, 'PATCH', id, {active: false}), await status(host, 'DELETE', id)]).toEqual([200, 200]);
  });
});
