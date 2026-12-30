import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {background} from '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Forms that send people to the right place (src/server/routes/routing.ts, start.ts), against a real Postgres. */

const day = (days = 2) => addDays(new Date().toISOString().slice(0, 10), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '08:00', end: '18:00'}));
const OWN = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

type Rule = Record<string, unknown> & {id?: number};
type Form = {id: number; slug: string; version: number; rules: Rule[]; last: Rule; questions: Record<string, unknown>[]};
type Sent = {to: string; slug?: string; token?: string; path?: string; url?: string; text?: string};

describe.skipIf(!DATABASE_URL)('forms that send people to the right place (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let lena: Browser;
  let id: Record<'lena' | 'sara' | 'bob', number>;
  let service: number;
  let french: number;
  let form: Form;
  let ask: Record<string, number>;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    lena = await signedIn(app, 'lena@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('lena@example.test', 'host', OWN);
    await db.user.createMany({data: ['sara', 'bob'].map(n => ({email: `${n}@example.test`, passwordHash: 'x', name: n}))});
    id = {lena: await userId('lena@example.test'), sara: await userId('sara@example.test'), bob: await userId('bob@example.test')};
    const made = await admin.post('/site-api/appointments/manage', {
      title: 'Tax call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, holdMin: 5,
      assignment: 'ROUND_ROBIN', hosts: [id.lena, id.sara, id.bob].map(userId => ({userId})),
      questions: [{label: 'Company', kind: 'text', required: false}, {label: 'Topic', kind: 'text', required: false}],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    service = (made.json.appointment as {id: number}).id;
    const tag = await admin.post('/site-api/host-tags', {kind: 'Language', name: 'French', people: [id.sara]});
    french = (tag.json.tag as {id: number}).id;
    const saved = await admin.post('/site-api/routing', body());
    expect(saved.status, JSON.stringify(saved.json)).toBe(201);
    form = saved.json.form as Form;
    ask = Object.fromEntries((await db.routingQuestion.findMany({where: {formId: form.id}, select: {id: true, label: true}})).map(q => [q.label, q.id]));
    emails.length = 0;
  }, 60_000);

  const to = (over: Record<string, unknown> = {}) => ({name: '', matchAll: true, conditions: [], to: 'MESSAGE', toId: null, toText: 'We will write to you.', tags: [], nobody: 'ANYONE', nobodyText: '', ...over});
  const body = (over: Record<string, unknown> = {}) => ({
    title: 'Get started',
    slug: 'get-started',
    intro: 'Three questions.',
    live: true,
    questions: [
      {label: 'Topic', kind: 'select', required: true, options: ['Tax', 'Law', 'Other'], showIf: null},
      {label: 'Language', kind: 'radio', required: false, options: ['French', 'English'], showIf: {position: 0, answer: 'Tax'}},
      {label: 'Email', kind: 'email', required: false, options: [], showIf: null},
      {label: 'Staff', kind: 'number', required: false, options: [], showIf: null},
    ],
    rules: [
      to({name: 'French tax', conditions: [{question: 0, op: 'is', values: ['Tax']}, {question: 1, op: 'is', values: ['French']}], to: 'SERVICE', toId: service, toText: '', tags: [french]}),
      to({name: 'Tax', conditions: [{question: 0, op: 'is', values: ['Tax']}], to: 'SERVICE', toId: service, toText: ''}),
      to({name: 'Big', matchAll: false, conditions: [{question: 3, op: 'more_than', values: ['100']}, {question: 0, op: 'is', values: ['Law']}], to: 'LINK', toText: 'https://example.com/law'}),
    ],
    last: to(),
    ...over,
  });
  const send = async (answers: Record<string, unknown>, who = visitor(), path = '/start') =>
    who.post(`/site-api${path}`, {form: 'get-started', answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [ask[k], v]))});
  const sent = async (answers: Record<string, unknown>) => {
    const res = await send(answers);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.answer as Sent;
  };
  const book = (started: string | null, over: Record<string, unknown> = {}, who = visitor(), headers?: Record<string, string>) =>
    who.request('POST', '/site-api/bookings', {appointment: 'tax-call', start: slot(), timezone: 'UTC', firstName: 'Ann', lastName: 'Lee', email: `g${ip}@example.test`, ...(started ? {started} : {}), ...over}, {'idempotency-key': crypto.randomUUID(), ...headers});
  const put = (over: Record<string, unknown>, version = form.version, who = admin) => who.request('PUT', `/site-api/routing/${form.id}`, {...body(), ...over, version});

  describe('for visitors', () => {
    it('the page shows the questions and nothing of the rules; a draft is not there', async () => {
      const page = await visitor().get('/site-api/start/get-started');
      expect(page.json.form).toMatchObject({title: 'Get started', questions: [{label: 'Topic'}, {label: 'Language', showIf: {position: 0, answer: 'Tax'}}, {label: 'Email'}, {label: 'Staff'}]});
      expect(JSON.stringify(page.json)).not.toMatch(/rule|French tax|example\.com|tags/);
      expect((await put({live: false})).status).toBe(200);
      expect((await visitor().get('/site-api/start/get-started')).status).toBe(404);
      expect((await send({Topic: 'Tax'})).status).toBe(404);
      expect((await visitor().get('/site-api/start/other')).status).toBe(404);
    });

    it('the first rule that fits decides; no rule, or a place that is gone: "otherwise"', async () => {
      expect(await sent({Topic: 'Tax', Language: 'French'})).toMatchObject({to: 'SERVICE', slug: 'tax-call', token: expect.any(String)});
      expect(await sent({Topic: 'Law'})).toEqual({to: 'LINK', url: 'https://example.com/law'});
      expect(await sent({Topic: 'Other', Staff: '101'})).toEqual({to: 'LINK', url: 'https://example.com/law'});
      expect(await sent({Topic: 'Other', Staff: '100'})).toEqual({to: 'MESSAGE', text: 'We will write to you.'});
      // Asked only about tax: an answer sent anyway counts for nothing.
      expect(await sent({Topic: 'Law', Language: 'French'})).toEqual({to: 'LINK', url: 'https://example.com/law'});
      const rows = await db.routingEntry.findMany({orderBy: {id: 'asc'}, select: {ruleName: true, toKind: true, tagIds: true, appointmentId: true}});
      expect(rows.map(r => [r.ruleName, r.toKind, r.tagIds, r.appointmentId])).toEqual([['French tax', 'SERVICE', [french], service], ['Big', 'LINK', [], null], ['Big', 'LINK', [], null], ['', 'MESSAGE', [], null], ['Big', 'LINK', [], null]]);
      // The service is a draft now.
      await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {status: 'DRAFT'});
      expect(await sent({Topic: 'Tax'})).toEqual({to: 'MESSAGE', text: 'We will write to you.'});
    });

    it('a host’s page and a team’s page, only while they are there', async () => {
      const group = await admin.post('/site-api/groups', {name: 'Sales', slug: 'sales', pageOn: true, members: [{userId: id.sara, isAdmin: false}]});
      const groupId = (group.json.group as {id: number}).id;
      await db.hostProfile.create({data: {userId: id.sara, slug: 'sara'}, select: {userId: true}});
      const hosts = (await admin.get('/site-api/routing/choices')).json.hosts as {id: number; pageOn: boolean}[];
      expect([id.sara, id.bob].map(who => hosts.find(h => h.id === who)?.pageOn)).toEqual([true, false]);
      const rule = (over: Record<string, unknown>) => to({conditions: [{question: 0, op: 'is', values: ['Tax']}], toText: '', ...over});
      expect((await put({rules: [rule({to: 'HOST', toId: id.sara}), to({conditions: [{question: 0, op: 'is', values: ['Law']}], to: 'GROUP', toId: groupId, toText: ''})]})).status).toBe(200);
      expect(await sent({Topic: 'Tax'})).toEqual({to: 'PAGE', path: '/u/sara/'});
      expect(await sent({Topic: 'Law'})).toEqual({to: 'PAGE', path: '/team/sales/'});
      expect((await admin.request('PUT', `/site-api/groups/${groupId}`, {name: 'Sales', slug: 'sales', pageOn: false, members: [{userId: id.sara, isAdmin: false}]})).status).toBe(200);
      await db.user.update({where: {id: id.sara}, data: {status: 'suspended'}, select: {id: true}});
      for (const Topic of ['Tax', 'Law']) expect(await sent({Topic})).toMatchObject({to: 'MESSAGE'});
      expect((await admin.delete(`/site-api/groups/${groupId}`)).status).toBe(200);
      expect(await sent({Topic: 'Law'})).toMatchObject({to: 'MESSAGE'});
    });

    it('checks the answers, and stops somebody who sends too many', async () => {
      expect((await send({})).json.fields).toHaveProperty(`answers.${ask.Topic}`);
      expect((await send({Topic: 'Cars', Email: 'no', Staff: 'x'})).json.fields).toMatchObject({[`answers.${ask.Topic}`]: expect.any(String), [`answers.${ask.Email}`]: expect.any(String), [`answers.${ask.Staff}`]: expect.any(String)});
      expect(await db.routingEntry.count()).toBe(0);
      const one = visitor();
      const all = [];
      for (let i = 0; i < 31; i++) all.push((await send({Topic: 'Law'}, one)).status);
      expect(all.filter(s => s === 200)).toHaveLength(30);
      expect(all.at(-1)).toBe(429);
    });
  });

  describe('on to the booking', () => {
    it('the answers fill the form in, narrow the hosts, and go with the booking', async () => {
      const {token} = await sent({Topic: 'Tax', Language: 'French', Email: 'Ann@Example.test'});
      const carry = async (t: string, appointment = 'tax-call', path = '/start/carry') => (await visitor().post(`/site-api${path}`, {token: t, appointment})).json.values;
      expect(await carry(token!)).toEqual({email: 'Ann@Example.test', a2: 'Tax'});
      expect(await carry(token!, 'tax-call', '/embed-bookings/carry')).toEqual({email: 'Ann@Example.test', a2: 'Tax'});
      // Another service, another token: nothing.
      expect(await carry(token!, 'other')).toEqual({});
      expect(await carry('a'.repeat(43))).toEqual({});

      // Only Sara speaks French, and she is taken at nine: that time is there for others, not for this visitor.
      await db.appointmentHost.updateMany({where: {appointmentId: service, userId: {not: id.sara}}, data: {active: false}});
      expect((await book(null, {start: slot(9), email: 'first@example.test'})).status).toBe(201);
      await db.appointmentHost.updateMany({where: {appointmentId: service}, data: {active: true}});
      await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {description: 'Read again'});
      const starts = async (headers?: Record<string, string>) => {
        const res = await visitor().request('GET', `/site-api/appointments/tax-call/slots?from=${day()}&to=${day()}&tz=UTC`, undefined, headers);
        return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
      };
      expect(await starts()).toContain(slot(9));
      expect(await starts({'x-booking-start': token!})).not.toContain(slot(9));
      expect(await starts({'x-booking-start': token!})).toContain(slot(10));
      expect((await book(token!, {start: slot(9)})).status).toBe(409);
      expect((await visitor().post('/site-api/bookings/hold', {appointment: 'tax-call', start: slot(9), started: token})).status).toBe(409);

      const questions = await db.inviteeQuestion.findMany({where: {appointmentId: service}, orderBy: {position: 'asc'}, select: {id: true}});
      expect((await book(token!, {email: 'ann@example.test', answers: {[questions[1]!.id]: 'Tax and more'}})).status).toBe(201);
      const row = await db.booking.findFirstOrThrow({where: {email: 'ann@example.test'}, select: {id: true, hostId: true, answers: true, matchTags: {select: {tagId: true}}}});
      expect(row).toMatchObject({hostId: id.sara, matchTags: [{tagId: french}]});
      // What the service asks itself is the client's last word; the rest comes from the form.
      expect((row.answers as {label: string; value: string}[]).map(a => [a.label, a.value])).toEqual([['Topic', 'Tax and more'], ['Language', 'French'], ['Email', 'Ann@Example.test']]);
      expect(await db.routingEntry.findFirstOrThrow({where: {bookingId: row.id}, select: {ruleName: true}})).toEqual({ruleName: 'French tax'});
    });

    it('nobody has the tag: the rule’s own words; and a token works once per booking, a few hours', async () => {
      const rules = body().rules;
      rules[0] = {...rules[0]!, nobody: 'MESSAGE', nobodyText: 'Our French speaker is away.'};
      expect((await put({rules})).status).toBe(200);
      const {token} = await sent({Topic: 'Tax', Language: 'French'});
      await db.hostTagPerson.deleteMany();
      expect(await book(token!)).toMatchObject({status: 409, json: {error: 'no_match', message: 'Our French speaker is away.'}});
      // Four hours later nobody's answers are carried any more: an ordinary booking.
      await db.routingEntry.updateMany({data: {createdAt: new Date(Date.now() - 5 * 3_600_000)}});
      expect((await book(token!, {email: 'late@example.test'})).status).toBe(201);
      expect(await db.routingEntry.count({where: {bookingId: {not: null}}})).toBe(0);
    });

    it('pressed twice: one booking, and the entry names it; another browser with the same token doesn’t take it over', async () => {
      const {token} = await sent({Topic: 'Tax'});
      const key = {'idempotency-key': crypto.randomUUID()};
      const who = visitor();
      const twice = await Promise.all([0, 1].map(() => book(token!, {email: 'twice@example.test'}, who, key)));
      expect(twice.map(r => r.status)).toEqual([201, 201]);
      const [first] = await db.booking.findMany({where: {email: 'twice@example.test'}, select: {id: true}});
      expect(await db.booking.count()).toBe(1);
      expect((await book(token!, {email: 'second@example.test', start: slot(12)})).status).toBe(201);
      expect((await db.routingEntry.findFirstOrThrow({select: {bookingId: true}})).bookingId).toBe(first!.id);
    });

    it('from inside another website: as nobody, with the same answers', async () => {
      const bare = visitor();
      const res = await bare.request('POST', '/site-api/embed-bookings/start', {form: 'get-started', answers: {[ask.Topic!]: 'Tax'}}, undefined);
      expect(res.json.answer).toMatchObject({to: 'SERVICE', slug: 'tax-call'});
      const token = (res.json.answer as Sent).token;
      expect((await bare.request('POST', '/site-api/embed-bookings', {appointment: 'tax-call', start: slot(), timezone: 'UTC', firstName: 'Ann', lastName: 'Lee', email: 'frame@example.test', started: token}, {'idempotency-key': crypto.randomUUID()})).status).toBe(201);
      expect((await db.routingEntry.findFirstOrThrow({select: {bookingId: true}})).bookingId).not.toBeNull();
    });
  });

  describe('for staff', () => {
    it('only whoever manages every service: a host, a team’s admin and a stranger get nothing', async () => {
      const group = await admin.post('/site-api/groups', {name: 'Sales', members: [{userId: id.lena, isAdmin: true}]});
      expect(group.status).toBe(201);
      const entry = await sent({Topic: 'Law'});
      expect(entry.to).toBe('LINK');
      const paths: [string, string, unknown?][] = [
        ['GET', ''], ['GET', '/choices'], ['GET', `/${form.id}`], ['POST', '', body({slug: 'mine'})], ['PUT', `/${form.id}`, {...body(), version: form.version}], ['DELETE', `/${form.id}`],
        ['POST', `/${form.id}/try`, {answers: {0: 'Tax'}}], ['GET', `/${form.id}/numbers`], ['GET', `/${form.id}/history`], ['GET', `/${form.id}/history.csv`],
      ];
      for (const [method, path, sentBody] of paths) {
        expect((await lena.request(method, `/site-api/routing${path}`, sentBody)).status, `${method} ${path}`).toBe(403);
        expect((await visitor().request(method, `/site-api/routing${path}`, sentBody)).status, `${method} ${path}`).toBeGreaterThanOrEqual(401);
      }
      // Services alone don't open what clients wrote; nor does reading it open the file.
      await giveRole('lena@example.test', 'services', ['site:appointment:manage']);
      expect((await lena.get(`/site-api/routing/${form.id}`)).status).toBe(200);
      expect((await lena.get(`/site-api/routing/${form.id}/history`)).status).toBe(403);
      await giveRole('lena@example.test', 'reader', ['site:booking:read']);
      expect((await lena.get(`/site-api/routing/${form.id}/history`)).status).toBe(200);
      expect((await lena.get(`/site-api/routing/${form.id}/history.csv`)).status).toBe(403);
      for (const method of ['GET', 'DELETE'] as const) expect((await admin.request(method, '/site-api/routing/999999')).status).toBe(404);
    });

    it('a change keeps the rules’ numbers, and a second save at once is told', async () => {
      await sent({Topic: 'Tax'});
      const [first, second, third] = form.rules;
      // The order turned round, one dropped, one new.
      const next = await put({rules: [third, {...second, name: 'Tax again'}, to({name: 'New', conditions: [{question: 0, op: 'one_of', values: ['Tax', 'Law']}]})], last: form.last});
      expect(next.status, JSON.stringify(next.json)).toBe(200);
      const saved = next.json.form as Form;
      expect(saved.rules.map(r => [r.id === third!.id || r.id === second!.id, r.name])).toEqual([[true, 'Big'], [true, 'Tax again'], [false, 'New']]);
      expect(saved.last.id).toBe(form.last.id);
      expect(await db.routingRule.count({where: {id: first!.id}})).toBe(0);
      const numbers = (await admin.get(`/site-api/routing/${form.id}/numbers`)).json.rules as {name: string; answered: number; booked: number}[];
      expect(numbers).toMatchObject([{name: 'Big', answered: 0}, {name: 'Tax again', answered: 1, booked: 0}, {name: 'New', answered: 0}, {name: 'Otherwise', answered: 0}]);
      expect(await put({title: 'Old'})).toMatchObject({status: 409, json: {error: 'changed'}});
      const both = await Promise.all(['One', 'Two'].map(title => put({title}, saved.version)));
      expect(both.map(r => r.status).sort()).toEqual([200, 409]);
      // Another form's rule is not taken over.
      const other = await admin.post('/site-api/routing', body({slug: 'other', title: 'Other', rules: [{...saved.rules[0]}], last: saved.last}));
      expect(other.status, JSON.stringify(other.json)).toBe(201);
      expect((other.json.form as Form).rules[0]!.id).not.toBe(saved.rules[0]!.id);
      expect(await db.routingRule.count({where: {formId: form.id}})).toBe(4);
    });

    it('names its mistakes: gone places, tags where they can’t work, addresses', async () => {
      const bad = async (over: Record<string, unknown>) => (await put(over)).json.fields;
      const conditions = [{question: 0, op: 'is', values: ['Tax']}];
      expect(await bad({rules: [to({conditions, to: 'SERVICE', toId: 999_999, toText: ''})]})).toHaveProperty(['rules.0']);
      expect(await bad({rules: [to({conditions, to: 'HOST', toId: 999_999, toText: ''})]})).toHaveProperty(['rules.0']);
      expect(await bad({last: to({to: 'GROUP', toId: 999_999, toText: ''})})).toHaveProperty('last');
      expect(await bad({rules: [to({conditions, to: 'SERVICE', toId: service, toText: '', tags: [999_999]})]})).toHaveProperty(['rules.0']);
      await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {assignment: 'SINGLE', hostId: id.sara});
      expect(await bad({rules: [to({conditions, to: 'SERVICE', toId: service, toText: '', tags: [french]})]})).toHaveProperty(['rules.0']);
      expect((await admin.post('/site-api/routing', body({rules: []}))).json.fields).toHaveProperty('slug');
      const made = await admin.post('/site-api/routing', body({slug: '', rules: []}));
      expect((made.json.form as Form).slug).toMatch(/^get-started-/);
      // A tag a rule asks for stays.
      expect(await admin.delete(`/site-api/host-tags/${french}`)).toMatchObject({status: 409, json: {error: 'tag_in_use'}});
      // Nothing was half saved.
      expect(await db.routingForm.findUniqueOrThrow({where: {id: form.id}, select: {version: true, _count: {select: {rules: true, questions: true}}}})).toEqual({version: form.version, _count: {rules: 4, questions: 4}});
    });

    it('at most fifty forms, two at once included', async () => {
      await db.routingForm.createMany({data: Array.from({length: 48}, (_, i) => ({title: `F${i}`, slug: `form-${i}`}))});
      const three = await Promise.all([1, 2, 3].map(i => admin.post('/site-api/routing', body({slug: `last-${i}`}))));
      expect(three.map(r => r.status).sort()).toEqual([201, 409, 409]);
    });

    it('"Try it" says which rule wins and who is left, and keeps nothing', async () => {
      const run = async (answers: Record<number, unknown>) => (await admin.post(`/site-api/routing/${form.id}/try`, {answers})).json.result;
      expect(await run({0: 'Tax', 1: 'French'})).toEqual({rule: 0, name: 'French tax', to: 'SERVICE', label: 'Tax call', gone: false, hosts: ['sara'], nobody: null});
      expect((await run({0: 'Tax'}) as {rule: number; hosts: string[]})).toMatchObject({rule: 1, hosts: expect.arrayContaining(['lena', 'sara', 'bob'])});
      expect(await run({0: 'Other'})).toMatchObject({rule: null, to: 'MESSAGE', label: 'We will write to you.', hosts: null});
      expect((await admin.post(`/site-api/routing/${form.id}/try`, {answers: {}})).json.fields).toHaveProperty(['answers.0']);
      await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {status: 'DRAFT'});
      expect(await run({0: 'Tax'})).toMatchObject({rule: 1, gone: true, to: 'MESSAGE'});
      expect(await db.routingEntry.count()).toBe(0);
      expect(await db.booking.count()).toBe(0);
      expect(emails).toEqual([]);
    });
  });

  describe('the history', () => {
    const history = async (query = '', who = admin) => (await who.get(`/site-api/routing/${form.id}/history${query}`)).json as {items: {id: string; rule: string; label: string; email: string | null; bookingId: number | null; answers: {label: string; value: string}[]}[]; nextBefore: string | null};

    it('a rule without a name goes by its place, never as "otherwise"', async () => {
      await db.routingRule.update({where: {id: form.rules[1]!.id}, data: {name: ''}});
      await sent({Topic: 'Tax', Email: 'ann@example.test'});
      await sent({Topic: 'Other'});
      expect((await history()).items.map(r => r.rule)).toEqual(['', 'Rule 2']);
    });

    it('who, which rule, where to, booked or not; filters, pages, numbers; addresses hidden without the permission', async () => {
      const {token} = await sent({Topic: 'Tax', Email: 'ann@example.test'});
      await sent({Topic: 'Law', Email: 'bea@example.test'});
      await sent({Topic: 'Other'});
      expect((await book(token!)).status).toBe(201);
      const all = await history('', owner);
      expect(all.items.map(r => [r.rule, r.label, r.bookingId !== null])).toEqual([['', 'A message', false], ['Big', 'https://example.com/law', false], ['Tax', 'Tax call', true]]);
      expect(all.items[2]).toMatchObject({email: 'ann@example.test', answers: [{label: 'Topic', value: 'Tax'}, {label: 'Email', value: 'ann@example.test'}]});
      expect((await history('?booked=yes')).items).toHaveLength(1);
      expect((await history('?booked=no')).items).toHaveLength(2);
      expect((await history(`?rule=${form.rules[1]!.id}`)).items.map(r => r.rule)).toEqual(['Tax']);
      expect((await history('?rule=last')).items.map(r => r.rule)).toEqual(['']);
      expect((await history(`?before=${all.items[1]!.id}`)).items.map(r => r.rule)).toEqual(['Tax']);
      expect((await admin.get(`/site-api/routing/${form.id}/history?rule=x`)).status).toBe(422);
      expect((await admin.get('/site-api/routing')).json.items).toEqual([{id: form.id, title: 'Get started', slug: 'get-started', live: true, questions: 4, rules: 3, answered: 3, booked: 1}]);

      await giveRole('lena@example.test', 'reader', ['site:appointment:manage', 'site:booking:read', 'site:booking:export']);
      const seen = JSON.stringify(await history('', lena));
      expect(seen).not.toContain('ann@example.test');
      expect(seen).not.toContain('bea@example.test');
      const file = async (who: Browser) => (await who.get(`/site-api/routing/${form.id}/history.csv`)).json.text as string;
      expect(await file(lena)).not.toContain('ann@example.test');
      const csv = await file(owner);
      expect(csv.split('\r\n')[0]).toContain('Topic,Language,Email,Staff');
      expect(csv).toContain('ann@example.test');
      expect(csv.trim().split('\r\n')).toHaveLength(4);
      expect(await db.auditEvent.count({where: {action: 'routing_history_exported'}})).toBe(2);

      // Fifty at a time.
      await db.routingEntry.createMany({data: Array.from({length: 60}, (_, i) => ({formId: form.id, tokenHash: String(i).padStart(64, '0'), toKind: 'MESSAGE'}))});
      const page = await history();
      expect(page.items).toHaveLength(50);
      expect((await history(`?before=${page.nextBefore}`)).items).toHaveLength(13);
    });

    it('goes after ninety days, when the client is erased, and with the form', async () => {
      const {token} = await sent({Topic: 'Tax', Email: 'other@example.test'});
      expect((await book(token!, {email: 'ann@example.test'})).status).toBe(201);
      await sent({Topic: 'Law', Email: 'ann@example.test'});
      await sent({Topic: 'Law', Email: 'bea@example.test'});
      await sent({Topic: 'Other'});
      const past = new Date(Date.now() - 3 * 86_400_000);
      const mine = await db.booking.findFirstOrThrow({select: {id: true}});
      await db.booking.update({where: {id: mine.id}, data: {startsAt: past, endsAt: new Date(past.getTime() + 3_600_000)}, select: {id: true}});
      expect((await admin.post(`/site-api/contacts/g${mine.id}/erase`, {})).status).toBe(200);
      expect((await db.routingEntry.findMany({orderBy: {id: 'asc'}, select: {email: true}})).map(e => e.email)).toEqual(['bea@example.test', null]);

      await db.routingEntry.updateMany({where: {email: 'bea@example.test'}, data: {createdAt: new Date(Date.now() - 91 * 86_400_000)}});
      expect((await history()).items).toHaveLength(1);
      await background.handlers['booking-cleanup']!({}, {} as never);
      expect(await db.routingEntry.count()).toBe(1);

      expect((await admin.delete(`/site-api/routing/${form.id}`)).status).toBe(200);
      expect(await db.routingEntry.count()).toBe(0);
      expect(await db.booking.count()).toBe(1);
      expect(await db.auditEvent.count({where: {action: 'routing_form_deleted'}})).toBe(1);
    });
  });
});
