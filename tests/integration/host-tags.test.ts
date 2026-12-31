import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Clients matched to hosts by what they speak or know (src/server/match.ts), against a real Postgres: every way to a booking. */

const day = (days = 2) => addDays(new Date().toISOString().slice(0, 10), days);
const slot = (hour = 10, days = 2) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '08:00', end: '18:00'}));
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('hosts matched by skill or language (integration, real Postgres)', () => {
  let admin: Browser;
  let lena: Browser;
  let id: Record<'lena' | 'sara' | 'bob', number>;
  let service: number;
  let question: number;
  let tags: Record<'French' | 'Greek', number>;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    lena = await signedIn(app, 'lena@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('lena@example.test', 'host', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own', 'site:host_profile:manage_own']);
    await db.user.createMany({data: ['sara', 'bob'].map(n => ({email: `${n}@example.test`, passwordHash: 'x', name: n}))});
    id = {lena: await userId('lena@example.test'), sara: await userId('sara@example.test'), bob: await userId('bob@example.test')};
    await letHost(id.sara, id.bob);
    service = await makeService();
    question = (await db.inviteeQuestion.findFirstOrThrow({where: {appointmentId: service, label: 'Language'}, select: {id: true}})).id;
    tags = {French: await tag('French', [id.sara]), Greek: await tag('Greek', [])};
  }, 60_000);

  const makeService = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {
      title: 'Team call',
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
      assignment: 'ROUND_ROBIN',
      hosts: [id.lena, id.sara, id.bob].map(userId => ({userId})),
      questions: [
        {label: 'Company', kind: 'text', required: false},
        {label: 'Language', kind: 'select', required: true, options: ['French', 'Greek', 'I don’t mind']},
      ],
      holdMin: 5,
      ...over,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const tag = async (name: string, people: number[], kind = 'Language') => {
    const made = await admin.post('/site-api/host-tags', {kind, name, people});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.tag as {id: number}).id;
  };
  const match = (over: Record<string, unknown> | null = {}, who = admin, on = service) =>
    who.request('PUT', `/site-api/host-tags/match/${on}`, {match: over && {questionId: question, kind: 'language', nobody: 'ANYONE', text: '', ...over}});
  const slots = async (query = '') => {
    const res = await visitor().get(`/site-api/appointments/team-call/slots?from=${day()}&to=${day()}&tz=UTC${query}`);
    expect(res.status).toBe(200);
    return {nobody: res.json.nobody, starts: (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start))};
  };
  const book = (language: string, over: Record<string, unknown> = {}, who = visitor()) =>
    who.post(
      '/site-api/bookings',
      {appointment: 'team-call', start: slot(), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `g${ip}@example.test`, answers: {[question]: language}, ...over}
    );
  const hostOf = async (email: string) => (await db.booking.findFirstOrThrow({where: {email}, orderBy: {id: 'desc'}, select: {id: true, hostId: true, matchTags: {select: {tagId: true}}}}));

  it('off until somebody turns it on: the page, the times and the bookings as before', async () => {
    const page = (await visitor().get('/site-api/appointments/team-call')).json.appointment as Record<string, unknown>;
    expect(page).not.toHaveProperty('match');
    for (let i = 0; i < 3; i++) expect((await book('French')).status).toBe(201);
    expect(await db.bookingMatchTag.count()).toBe(0);
    expect((await book('French')).status).toBe(409);
  });

  it('the answer leaves only the hosts who have it: the times, a kept time and a booking', async () => {
    expect((await match()).status).toBe(200);
    expect((await visitor().get('/site-api/appointments/team-call')).json.appointment).toMatchObject({match: {questionId: question}});
    expect((await book('French', {email: 'one@example.test'})).status).toBe(201);
    expect(await hostOf('one@example.test')).toMatchObject({hostId: id.sara, matchTags: [{tagId: tags.French}]});
    // Sara is taken at ten: a French speaker has no such time any more, everybody else has.
    expect((await slots('&match=0')).starts).not.toContain(slot());
    expect((await slots('&match=2')).starts).toContain(slot());
    expect((await slots()).starts).toContain(slot());
    // Sent straight to the server, past the page: refused all the same.
    expect(await book('French')).toMatchObject({status: 409, json: {error: 'slot_unavailable'}});
    const hold = (body: Record<string, unknown>) => visitor().post('/site-api/bookings/hold', {appointment: 'team-call', start: slot(), ...body});
    expect((await hold({match: 0})).status).toBe(409);
    expect((await hold({match: 0, start: slot(12)})).json.hold).toEqual(expect.any(String));
    expect(await db.slotHold.findMany({select: {hostId: true}})).toEqual([{hostId: id.sara}]);
    // An answer no tag is named after asks for nothing.
    expect((await book('I don’t mind', {email: 'two@example.test'})).status).toBe(201);
    expect(await hostOf('two@example.test')).toMatchObject({matchTags: []});
  });

  it('nobody has it: anybody, or the owner’s words and no booking', async () => {
    expect((await match()).status).toBe(200);
    expect((await slots('&match=1')).starts).toContain(slot());
    expect((await book('Greek', {email: 'three@example.test'})).status).toBe(201);
    expect(await hostOf('three@example.test')).toMatchObject({matchTags: []});
    expect((await match({nobody: 'MESSAGE', text: 'Our Greek speaker is back in May.'})).status).toBe(200);
    expect(await slots('&match=1')).toEqual({nobody: 'Our Greek speaker is back in May.', starts: []});
    expect(await book('Greek')).toMatchObject({status: 409, json: {error: 'no_match', message: 'Our Greek speaker is back in May.'}});
    expect((await visitor().post('/site-api/bookings/hold', {appointment: 'team-call', start: slot(12), match: 1})).json.error).toBe('no_match');
    // Somebody learns Greek, and it is so at once.
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.Greek}`, {kind: 'Language', name: 'Greek', people: [id.bob]})).status).toBe(200);
    expect((await book('Greek', {email: 'four@example.test', start: slot(13)})).status).toBe(201);
    expect(await hostOf('four@example.test')).toMatchObject({hostId: id.bob, matchTags: [{tagId: tags.Greek}]});
  });

  it('ten people who need French at once: one booking, with the one who speaks it', async () => {
    expect((await match()).status).toBe(200);
    const results = await Promise.all(Array.from({length: 10}, (_, i) => book('French', {email: `race${i}@example.test`})));
    expect(results.map(r => r.status).sort()).toEqual([201, ...Array.from({length: 9}, () => 409)]);
    expect(await db.booking.findMany({select: {hostId: true}})).toEqual([{hostId: id.sara}]);
  });

  it('a client who moves keeps a host who fits; staff may choose anybody', async () => {
    await admin.request('PUT', `/site-api/host-tags/${tags.French}`, {kind: 'Language', name: 'French', people: [id.sara, id.bob]});
    expect((await match()).status).toBe(200);
    expect((await book('French', {email: 'mover@example.test'})).status).toBe(201);
    const row = await hostOf('mover@example.test');
    const token = [...emails].reverse().find(e => e.to === 'mover@example.test' && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
    // Both French speakers are taken at noon, Lena is free: noon is not offered, and refused.
    for (const email of ['x@example.test', 'y@example.test']) expect((await book('French', {email, start: slot(12)})).status).toBe(201);
    const own = await visitor().get(`/site-api/bookings/by-token/${token}/slots?from=${day()}&to=${day()}&tz=UTC`);
    expect(own.status).toBe(200);
    const starts = (own.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
    expect(starts).toContain(slot(14));
    expect(starts).not.toContain(slot(12));
    expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(12)})).status).toBe(409);
    expect((await visitor().post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    expect([id.sara, id.bob]).toContain((await hostOf('mover@example.test')).hostId);
    const handed = await admin.post(`/site-api/bookings/admin/${row.id}/move`, {start: slot(12), hostId: id.lena});
    expect(handed.status, JSON.stringify(handed.json)).toBe(200);
  });

  it('a request approved later goes to a host who fits', async () => {
    expect((await match()).status).toBe(200);
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {approval: 'ALWAYS'})).status).toBe(200);
    expect((await book('French', {email: 'ask@example.test'})).status).toBe(201);
    const {id: booking} = await hostOf('ask@example.test');
    expect((await admin.post(`/site-api/bookings/admin/${booking}/approve`, {})).status).toBe(200);
    expect(await hostOf('ask@example.test')).toMatchObject({hostId: id.sara});
  });

  it('an edit of the questions keeps the match; the question gone, or one host only, ends it', async () => {
    expect((await match()).status).toBe(200);
    const edit = (body: Record<string, unknown>) => admin.request('PATCH', `/site-api/appointments/manage/${service}`, body);
    const language = {id: question, label: 'Your language', kind: 'select', required: true, options: ['French', 'Greek']};
    expect((await edit({questions: [language, {label: 'Company', kind: 'text'}]})).status).toBe(200);
    expect((await visitor().get('/site-api/appointments/team-call')).json.appointment).toMatchObject({match: {questionId: question}});
    expect((await edit({questions: []})).status).toBe(200);
    expect((await visitor().get('/site-api/appointments/team-call')).json.appointment).not.toHaveProperty('match');
    expect((await edit({questions: [{label: 'Language', kind: 'radio', required: true, options: ['French', 'Greek']}]})).status).toBe(200);
    const again = (await db.inviteeQuestion.findFirstOrThrow({where: {appointmentId: service}, select: {id: true}})).id;
    expect((await match({questionId: again})).status).toBe(200);
    expect((await edit({assignment: 'SINGLE'})).status).toBe(200);
    expect(await db.appointment.findUniqueOrThrow({where: {id: service}, select: {matchQuestionId: true}})).toEqual({matchQuestionId: null});
  });

  it('the settings: only a fitting question of this service, only by who manages it', async () => {
    const other = await makeService({title: 'Other call'});
    const theirs = (await db.inviteeQuestion.findFirstOrThrow({where: {appointmentId: other, label: 'Language'}, select: {id: true}})).id;
    expect(await match({questionId: theirs})).toMatchObject({status: 422, json: {fields: {questionId: expect.any(String)}}});
    const text = (await db.inviteeQuestion.findFirstOrThrow({where: {appointmentId: service, label: 'Company'}, select: {id: true}})).id;
    expect((await match({questionId: text})).status).toBe(422);
    expect((await match({kind: 'Region'})).json.fields).toHaveProperty('kind');
    expect((await match({}, lena)).status).toBe(404);
    expect((await lena.get(`/site-api/host-tags/match/${service}`)).status).toBe(404);
    expect((await visitor().get(`/site-api/host-tags/match/${service}`)).status).toBe(401);
    // Lena looks after a team: her team's service, not another.
    await admin.post('/site-api/groups', {name: 'Sales', members: [{userId: id.lena, isAdmin: true}, {userId: id.sara, isAdmin: false}]});
    const group = (await db.hostGroup.findFirstOrThrow({select: {id: true}})).id;
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {groupId: group})).status).toBe(200);
    expect((await match({}, lena)).status).toBe(200);
    expect((await match({questionId: theirs}, lena, other)).status).toBe(404);
    expect((await lena.get(`/site-api/host-tags/match/${service}`)).json).toMatchObject({match: {questionId: question, kind: 'Language'}, tags: [{name: 'French', hosts: 1}, {name: 'Greek', hosts: 0}]});
    expect((await match(null, lena)).json).toMatchObject({match: null});
  });

  it('"Ask clients": a question made from the list, once, and matched by at once', async () => {
    const ask = (who: Browser, id: number, kind = 'Language') => who.post(`/site-api/host-tags/match/${id}/ask`, {kind});
    // This one asks already, with the same names: its own question is used.
    expect((await ask(admin, service)).json).toMatchObject({match: {questionId: question, kind: 'Language', nobody: 'ANYONE'}});
    expect(await db.inviteeQuestion.count({where: {appointmentId: service}})).toBe(2);

    const bare = await makeService({title: 'Bare call', questions: [{label: 'Company', kind: 'text', required: false}]});
    expect((await ask(lena, bare)).status).toBe(404);
    expect((await ask(admin, bare, 'Region')).json.fields).toHaveProperty('kind');
    expect((await ask(admin, bare, 'language')).status).toBe(200);
    expect((await ask(admin, bare)).status).toBe(200);
    const questions = await db.inviteeQuestion.findMany({where: {appointmentId: bare}, orderBy: {position: 'asc'}, select: {id: true, label: true, kind: true, required: true, choices: true}});
    expect(questions).toMatchObject([{label: 'Company'}, {label: 'Which language would you like?', kind: 'select', required: true, choices: ['French', 'Greek', 'No preference']}]);
    expect((await admin.get(`/site-api/host-tags/match/${bare}`)).json).toMatchObject({match: {questionId: questions[1]!.id, kind: 'Language', nobody: 'ANYONE'}});
  });

  it('the list: unique whatever the letters, active people, only for who manages every host page', async () => {
    expect((await admin.post('/site-api/host-tags', {kind: 'LANGUAGE', name: 'french'})).status).toBe(409);
    expect((await admin.post('/site-api/host-tags', {kind: 'Skill', name: 'Tax', people: [999_999]})).status).toBe(422);
    await db.user.update({where: {id: id.bob}, data: {status: 'suspended'}});
    expect((await admin.post('/site-api/host-tags', {kind: 'Skill', name: 'Tax', people: [id.bob]})).status).toBe(422);
    expect((await admin.request('PUT', '/site-api/host-tags/999999', {kind: 'a', name: 'b'})).status).toBe(404);
    for (const [method, path] of [['POST', ''], ['PUT', `/${tags.French}`], ['DELETE', `/${tags.French}`]] as const) {
      expect((await lena.request(method, `/site-api/host-tags${path}`, {kind: 'Skill', name: 'Mine', people: [id.lena]})).status).toBe(403);
    }
    expect((await lena.get('/site-api/host-tags')).status).toBe(403);
    const both = await Promise.all([1, 2].map(() => admin.post('/site-api/host-tags', {kind: 'Skill', name: 'Tax'})));
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    // The kind written another way is written so everywhere.
    expect((await match()).status).toBe(200);
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.French}`, {kind: 'LANGUAGE', name: 'French', people: [id.sara]})).status).toBe(200);
    expect(await db.hostTag.count({where: {kind: 'LANGUAGE'}})).toBe(2);
    expect((await admin.get(`/site-api/host-tags/match/${service}`)).json).toMatchObject({match: {kind: 'LANGUAGE'}});
    expect((await admin.request('DELETE', `/site-api/host-tags/${tags.French}`)).status).toBe(200);
    // Its answer is gone from the question too.
    expect((await book('French', {email: 'after@example.test'})).status).toBe(422);
    expect((await book('Greek', {email: 'after@example.test'})).status).toBe(201);
    expect(await db.auditEvent.count({where: {action: {in: ['host_tag_created', 'host_tag_changed', 'host_tag_deleted', 'appointment_match_changed']}}})).toBeGreaterThanOrEqual(6);
  });

  it('a skill renamed or deleted: the questions services match by follow, and the last one ends the matching', async () => {
    const bare = await makeService({title: 'Bare call', questions: [{label: 'Company', kind: 'text', required: false}]});
    expect((await admin.post(`/site-api/host-tags/match/${bare}/ask`, {kind: 'Language'})).status).toBe(200);
    const asked = (await db.appointment.findUniqueOrThrow({where: {id: bare}, select: {matchQuestionId: true}})).matchQuestionId!;
    // A follow-on of each answer, one text of a choice in another language, and a question after them.
    await db.inviteeQuestion.update({where: {id: asked}, data: {texts: {'=French': {es: 'Francés'}}}});
    await db.inviteeQuestion.createMany({
      data: [
        {appointmentId: bare, label: 'Which dialect?', position: 2, showIfPosition: 1, showIfAnswer: 'French'},
        {appointmentId: bare, label: 'Athens?', position: 3, showIfPosition: 1, showIfAnswer: 'Greek'},
        {appointmentId: bare, label: 'Anything else?', position: 4},
      ],
    });
    expect((await match()).status).toBe(200);
    // One nobody matches by keeps its answers.
    const other = await makeService({title: 'Other call'});
    const questions = (of: number) => db.inviteeQuestion.findMany({where: {appointmentId: of}, orderBy: {position: 'asc'}, select: {label: true, position: true, choices: true, showIfPosition: true, showIfAnswer: true}});
    const shown = async () => ((await visitor().get('/site-api/appointments/bare-call')).json.appointment as {questions: {label: string; options: string[]}[]; match?: unknown});
    expect((await shown()).questions[1]!.options).toEqual(['French', 'Greek', 'No preference']);

    expect((await admin.request('PUT', `/site-api/host-tags/${tags.French}`, {kind: 'Language', name: 'Français', people: [id.sara]})).status).toBe(200);
    expect((await shown()).questions[1]!.options).toEqual(['Français', 'Greek', 'No preference']);
    expect(await questions(bare)).toMatchObject([{}, {}, {label: 'Which dialect?', showIfAnswer: 'Français'}, {showIfAnswer: 'Greek'}, {}]);
    expect((await db.inviteeQuestion.findUniqueOrThrow({where: {id: asked}, select: {texts: true}})).texts).toEqual({'=Français': {es: 'Francés'}});

    expect((await admin.request('DELETE', `/site-api/host-tags/${tags.French}`)).status).toBe(200);
    expect(await shown()).toMatchObject({match: {questionId: asked}, questions: [{}, {options: ['Greek', 'No preference']}, {}, {}]});
    expect(await questions(bare)).toMatchObject([{label: 'Company'}, {position: 1}, {label: 'Athens?', position: 2, showIfPosition: 1, showIfAnswer: 'Greek'}, {label: 'Anything else?', position: 3}]);
    expect((await questions(service))[1]!.choices).toEqual(['Greek', 'I don’t mind']);

    // Its kind renamed, as the only one left: still matched by.
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.Greek}`, {kind: 'Tongue', name: 'Greek', people: []})).status).toBe(200);
    expect((await admin.get(`/site-api/host-tags/match/${bare}`)).json).toMatchObject({match: {kind: 'Tongue'}});

    expect((await admin.request('DELETE', `/site-api/host-tags/${tags.Greek}`)).status).toBe(200);
    expect(await shown()).not.toHaveProperty('match');
    expect(await questions(bare)).toMatchObject([{label: 'Company', position: 0}, {label: 'Anything else?', position: 1}]);
    expect(await db.appointment.findMany({where: {id: {in: [bare, service]}}, select: {matchQuestionId: true, matchKind: true}})).toEqual([1, 2].map(() => ({matchQuestionId: null, matchKind: ''})));
    expect((await questions(other))[1]!.choices).toEqual(['French', 'Greek', 'I don’t mind']);
  });

  it('a service form opened before a skill was renamed doesn’t write the old name back', async () => {
    expect((await match()).status).toBe(200);
    const seen = async () => (await db.appointment.findUniqueOrThrow({where: {id: service}, select: {updatedAt: true}})).updatedAt.toISOString();
    const save = (at: string) => admin.request('PATCH', `/site-api/appointments/manage/${service}`, {seen: at, questions: [{id: question, label: 'Language', kind: 'select', required: true, options: ['French', 'Greek']}]});
    const opened = await seen();
    // Who has it is nothing the form shows.
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.French}`, {kind: 'Language', name: 'French', people: [id.bob]})).status).toBe(200);
    expect(await seen()).toBe(opened);
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.French}`, {kind: 'Language', name: 'Français', people: [id.bob]})).status).toBe(200);
    expect(await save(opened)).toMatchObject({status: 409, json: {error: 'changed'}});
    const again = await seen();
    expect((await admin.request('DELETE', `/site-api/host-tags/${tags.Greek}`)).status).toBe(200);
    expect(await save(again)).toMatchObject({status: 409, json: {error: 'changed'}});
    expect((await db.inviteeQuestion.findUniqueOrThrow({where: {id: question}, select: {choices: true}})).choices).toEqual(['Français', 'I don’t mind']);
  });

  it('automations that look at the answer: they follow a new name, and none goes to everybody once it is gone', async () => {
    expect((await match()).status).toBe(200);
    const follow = (await db.inviteeQuestion.create({data: {appointmentId: service, label: 'Which dialect?', kind: 'text', position: 2, showIfPosition: 1, showIfAnswer: 'French'}, select: {id: true}})).id;
    const rule = async (condition: Record<string, unknown>, on: number | null = service) =>
      (await db.notificationRule.create({data: {appointmentId: on, trigger: 'before_start', offsetMin: 60, recipient: 'guest', subject: 'Hi', body: 'Hi', conditions: [{kind: 'answer', questionId: question, is: true, value: 'French', ...condition}] as never}, select: {id: true}})).id;
    const [only, others, greek, dialect] = [await rule({}), await rule({is: false, value: 'french'}), await rule({is: false, value: 'Greek'}), await rule({questionId: follow, is: false, value: 'Quebec'})];
    const rules = async () => Object.fromEntries((await db.notificationRule.findMany({select: {id: true, active: true, conditions: true}})).map(r => [r.id, {active: r.active, ...(r.conditions as object[])[0]}]));
    expect((await book('Greek', {email: 'waits@example.test'})).status).toBe(201);
    const pending = (id: number) => db.bookingNotice.count({where: {ruleId: id, status: 'pending'}});
    expect(await pending(others)).toBe(1);

    const rename = (name: string) => admin.request('PUT', `/site-api/host-tags/${tags.French}`, {kind: 'Language', name, people: [id.sara]});
    expect((await rename('FRENCH')).status).toBe(200);
    expect((await rename('Français')).json).not.toHaveProperty('automationsOff');
    expect(await rules()).toMatchObject({
      [only]: {active: true, is: true, value: 'Français', was: ['FRENCH']},
      [others]: {active: true, is: false, value: 'Français', was: ['FRENCH']},
      [greek]: {active: true, value: 'Greek'},
      [dialect]: {active: true, value: 'Quebec'},
    });

    expect((await admin.get(`/site-api/host-tags/${tags.French}/uses`)).json).toEqual({services: 1, automations: 3, off: 2});
    // Reading it changed nothing.
    expect((await rules())[others]).toMatchObject({active: true});
    expect((await admin.get('/site-api/host-tags/999999/uses')).status).toBe(404);
    expect((await admin.request('DELETE', `/site-api/host-tags/${tags.French}`)).status).toBe(200);
    expect(await rules()).toMatchObject({[only]: {active: true}, [others]: {active: false}, [greek]: {active: true}, [dialect]: {active: false}});
    expect([await pending(others), await pending(greek)]).toEqual([0, 1]);
    // The question itself goes with its last answer but one.
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.Greek}`, {kind: 'Region', name: 'Greek', people: []})).status).toBe(200);
    expect((await rules())[greek]).toMatchObject({active: true});
    expect((await admin.request('DELETE', `/site-api/host-tags/${tags.Greek}`)).status).toBe(200);
    expect((await rules())[greek]).toMatchObject({active: false});
  });

  it('a change that reaches services needs whoever edits every appointment; any other doesn’t', async () => {
    const pia = await signedIn(app, 'pia@example.test', undefined, '203.0.113.9');
    await giveRole('pia@example.test', 'pages', ['site:host_profile:manage', 'site:appointment:manage_own']);
    const put = (name: string, people: number[] = [id.sara], kind = 'Language') => pia.request('PUT', `/site-api/host-tags/${tags.French}`, {kind, name, people});
    // No service matches by it yet.
    expect((await put('Francais')).status).toBe(200);
    expect((await put('French')).status).toBe(200);
    expect((await match()).status).toBe(200);
    const state = async () => [
      await db.hostTag.findMany({orderBy: {id: 'asc'}, select: {kind: true, name: true}}),
      await db.inviteeQuestion.findUniqueOrThrow({where: {id: question}, select: {choices: true}}),
      await db.appointment.findUniqueOrThrow({where: {id: service}, select: {matchKind: true, matchQuestionId: true}}),
    ];
    const before = await state();
    for (const refused of [await put('Français'), await put('French', [id.sara], 'LANGUAGE'), await put('French', [id.sara], 'Skill'), await pia.request('DELETE', `/site-api/host-tags/${tags.French}`)]) {
      expect(refused).toMatchObject({status: 403, json: {error: 'forbidden', message: expect.stringContaining('Manage appointments')}});
    }
    expect(await state()).toEqual(before);
    // Who has it is still theirs to say, and a tag that isn't among the answers.
    expect((await put('French', [id.bob])).status).toBe(200);
    const spare = await tag('Dutch', []);
    expect((await pia.request('DELETE', `/site-api/host-tags/${spare}`)).status).toBe(200);
  });

  it('a repeat: every visit with a host who has it, and its dates say so before', async () => {
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {allowRepeat: true, maxUpcoming: 5, seriesMax: 4})).status).toBe(200);
    expect((await match()).status).toBe(200);
    // Sara's only: her second week is taken.
    expect((await book('French', {email: 'first@example.test', start: slot(10, 9)})).status).toBe(201);
    const dates = async (place: string) => ((await visitor().get(`/site-api/repeat/team-call?start=${slot()}&every=WEEK&count=2${place}`)).json.visits as {state: string}[]).map(v => v.state);
    expect(await dates('')).toEqual(['free', 'free']);
    expect(await dates('&match=0')).toEqual(['free', 'taken']);
    const repeat = (starts: string[]) => ({email: 'again@example.test', repeat: {every: 'WEEK', starts}});
    expect((await book('French', repeat([slot(), slot(10, 9)]))).status).toBe(409);
    expect((await book('French', repeat([slot(), slot(10, 16)]))).status).toBe(201);
    const made = await db.booking.findMany({where: {email: 'again@example.test'}, select: {hostId: true, matchTags: {select: {tagId: true}}}});
    expect(made).toEqual([1, 2].map(() => ({hostId: id.sara, matchTags: [{tagId: tags.French}]})));
  });

  it('a host who is always there joins whoever is picked; no waiting list and no "talk now" where an answer picks', async () => {
    const hosts = [{userId: id.bob, fixed: true}, {userId: id.lena}, {userId: id.sara}];
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${service}`, {assignment: 'FIXED_ROTATING', hosts, waitMin: 30})).status).toBe(200);
    expect((await visitor().get('/site-api/appointments/team-call')).json.appointment).toMatchObject({waitMin: 30});
    expect((await match()).status).toBe(200);
    expect((await visitor().get('/site-api/appointments/team-call')).json.appointment).toMatchObject({waitMin: 0, match: {questionId: question}});
    expect((await book('French', {email: 'both@example.test'})).status).toBe(201);
    const row = await db.booking.findFirstOrThrow({where: {email: 'both@example.test'}, select: {hostId: true, hosts: {select: {hostId: true}}}});
    expect(row.hostId).toBe(id.sara);
    expect(row.hosts.map(h => h.hostId).sort()).toEqual([id.sara, id.bob].sort());
    // Bob speaks Greek, but his turn never comes: nobody to pick.
    expect((await admin.request('PUT', `/site-api/host-tags/${tags.Greek}`, {kind: 'Language', name: 'Greek', people: [id.bob]})).status).toBe(200);
    expect((await match({nobody: 'MESSAGE', text: 'Nobody yet.'})).status).toBe(200);
    expect((await book('Greek', {start: slot(14)})).json).toMatchObject({error: 'no_match', message: 'Nobody yet.'});
  });
});
