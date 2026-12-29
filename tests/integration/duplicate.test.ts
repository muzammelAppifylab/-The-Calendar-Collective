import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {copyAnswers, copyTitle} from '../../src/server/routes/duplicate';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Duplicate" (src/server/routes/duplicate.ts), against a real Postgres. */
const OWN = ['site:appointment:manage_own', 'site:booking:read_own'];
const key = () => ({'idempotency-key': `duplicate-${crypto.randomUUID()}`});
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 30,
  durationOptions: [30, 60],
  timezone: 'Europe/London',
  status: 'LIVE',
  locations: [{kind: 'IN_PERSON', value: '1 Main Street'}, {kind: 'PHONE_INVITEE'}],
  weeklyHours: [{weekday: 1, start: '09:00', end: '12:00'}, {weekday: 1, start: '13:00', end: '17:00'}],
  dateOverrides: [{date: '2030-01-07', closed: true}, {date: '2030-01-08', start: '10:00', end: '11:00'}],
  description: 'A first talk.',
  maxPerDay: 4,
  cancelCutoffMin: 120,
  emailRule: 'BLOCK',
  emailDomains: ['spam.example'],
  bookingFrom: '2030-01-01',
  bookingUntil: '2030-03-01',
  texts: {description: {es: 'Una primera charla.'}},
  questions: [
    {label: 'Size', kind: 'select', required: true, options: ['Small', 'Large']},
    {label: 'How large?', kind: 'text', required: false, showIf: {position: 0, answer: 'Large'}, texts: {label: {es: '¿Cuánto?'}}},
  ],
  ...over,
});

describe('a copy’s words', () => {
  it('cuts a long title to fit, and names the copy’s own questions', () => {
    expect(copyTitle('Intro call')).toBe('Intro call (copy)');
    expect(copyTitle('x'.repeat(120))).toBe(`${'x'.repeat(113)} (copy)`);
    expect(copyTitle(`${'x'.repeat(112)}😀 and more`)).toBe(`${'x'.repeat(112)} (copy)`);
    expect(copyAnswers('{{answer_1}} {{ answer_2 }} {{answer_9}} {{when}}', new Map([[1, 2], [2, 3]]))).toBe('{{answer_2}} {{answer_3}} {{answer_9}} {{when}}');
  });
});

describe.skipIf(!DATABASE_URL)('duplicate a service (integration, real Postgres)', () => {
  let owner: Browser;
  let lena: Browser;
  let sara: Browser;
  let id: {lena: number; sara: number};

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    lena = await signedIn(app, 'lena@example.test', undefined, '203.0.113.2');
    sara = await signedIn(app, 'sara@example.test', undefined, '203.0.113.3');
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: OWN}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    id = {lena: await userId('lena@example.test'), sara: await userId('sara@example.test')};
    await db.userRole.createMany({data: [id.lena, id.sara].map(user => ({userId: user, roleId: role.id}))});
  }, 60_000);

  const make = async (who: Browser, over: Record<string, unknown> = {}) => {
    const made = await who.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; slug: string; questions: {id: number}[]};
  };
  const copy = (who: Browser, of: number, headers: Record<string, string> = key()) => who.request('POST', `/site-api/appointments/manage/${of}/duplicate`, {}, headers);
  const read = async (of: number) => (await owner.get(`/site-api/appointments/manage/${of}`)).json.appointment as Record<string, unknown> & {questions: {id: number}[]};

  it('copies everything that defines it, as a draft with its own address, and leaves the original as it was', async () => {
    const original = await make(owner, {assignment: 'ROUND_ROBIN', rrMode: 'EQUAL', hosts: [{userId: id.lena, priority: 5}, {userId: id.sara, priority: 2}], extraHours: [{date: '2030-01-09', start: '18:00', end: '19:00'}]});
    const [size, large] = original.questions.map(q => q.id) as [number, number];
    // What the form and other screens add: prices (no catalogue here), matching, a picture, counts, a rule with answers.
    await db.appointmentPrice.create({data: {appointmentId: original.id, priceKey: 'short-20', position: 0}});
    await db.appointmentLengthPrice.create({data: {appointmentId: original.id, durationMin: 60, priceKey: 'long-50'}});
    await db.bannerFile.create({data: {fileId: 'file_banner', uploadedBy: id.lena, url: 'https://files.example.test/b.png'}});
    await db.appointment.update({where: {id: original.id}, data: {matchQuestionId: size, matchKind: 'Size', matchNobody: 'MESSAGE', matchText: 'Nobody.', bannerFileId: 'file_banner', bannerUrl: 'https://files.example.test/b.png'}});
    await db.appointmentHost.updateMany({where: {appointmentId: original.id}, data: {rrCount: 7, lastAssignedAt: new Date()}});
    await db.oneOffLink.create({data: {appointmentId: original.id, tokenHash: 'a'.repeat(64), maxUses: 1, expiresAt: new Date('2031-01-01'), createdBy: id.lena}});
    await db.notificationRule.create({
      data: {
        appointmentId: original.id,
        trigger: 'booked',
        subject: `Size {{answer_${size}}}`,
        body: `{{answer_${large}}} at {{when}}`,
        texts: {subject: {es: `Talla {{answer_${size}}}`}},
        conditions: [{kind: 'answer', questionId: size, is: true, value: 'Large'}, {kind: 'service', ids: [original.id]}],
        position: 3,
      },
    });
    const before = await read(original.id);

    const made = await copy(owner, original.id);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json).toMatchObject({title: 'Intro call (copy)', slug: 'intro-call-copy', emailsLeftOut: 0});
    const it = await read(made.json.id as number);
    const bare = (a: Record<string, unknown>) => {
      const {id: _i, slug: _s, title: _t, status: _st, createdAt: _c, updatedAt: _u, banner: _b, questions, hosts, ...rest} = a;
      return {
        ...rest,
        questions: (questions as {id: number}[]).map(({id: _q, ...q}) => q),
        hosts: (hosts as Record<string, unknown>[] | undefined)?.map(({rrCount: _r, lastAssignedAt: _l, countsSince: _cs, ...h}) => h),
      };
    };
    expect(bare(it)).toEqual(bare(before));
    expect(it.status).toBe('DRAFT');
    const news = it.questions.map(q => q.id) as [number, number];
    expect(news).not.toContain(size);
    const row = await db.appointment.findUniqueOrThrow({where: {id: it.id as number}, include: {pool: true, automations: true, oneOffLinks: true, prices: true, lengthPrices: true, extraHours: true, dateOverrides: true}});
    expect(row).toMatchObject({matchQuestionId: news[0], matchKind: 'Size', matchNobody: 'MESSAGE', matchText: 'Nobody.', bannerFileId: null, bannerUrl: null, templateId: null, oneOffLinks: []});
    expect(row.pool.map(p => [p.rrCount, p.lastAssignedAt])).toEqual([[0, null], [0, null]]);
    expect([row.prices.length, row.lengthPrices.length, row.extraHours.length, row.dateOverrides.length]).toEqual([1, 1, 1, 2]);
    expect(row.automations.find(r => r.position === 3)).toMatchObject({
      subject: `Size {{answer_${news[0]}}}`,
      body: `{{answer_${news[1]}}} at {{when}}`,
      texts: {subject: {es: `Talla {{answer_${news[0]}}}`}},
      conditions: [{kind: 'answer', questionId: news[0], is: true, value: 'Large'}, {kind: 'service', ids: [row.id]}],
    });
    expect(await read(original.id)).toEqual(before);

    // A second copy: an address of its own.
    const again = await copy(owner, original.id);
    expect(again.status).toBe(201);
    expect(again.json.slug).toMatch(/^intro-call-copy-[0-9a-f]{6}$/);
  });

  it('a double click makes one; two at once with their own keys make two', async () => {
    const original = await make(owner);
    const same = key();
    const [a, b] = await Promise.all([copy(owner, original.id, same), copy(owner, original.id, same)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.json).toEqual(b.json);
    expect(await db.appointment.count()).toBe(2);
    const both = await Promise.all([copy(owner, original.id), copy(owner, original.id)]);
    expect(both.map(r => r.status)).toEqual([201, 201]);
    expect(await db.appointment.count()).toBe(4);
    const other = await make(owner, {title: 'Other'});
    expect((await copy(owner, other.id, same)).status).toBe(409);
    expect((await copy(owner, original.id, {})).status).toBe(400);
  });

  it('only a service they may manage, and only one they could make', async () => {
    const hers = await make(lena);
    expect((await copy(sara, hers.id)).status).toBe(404);
    expect((await copy(new Browser(app), hers.id)).status).toBe(401);
    expect((await copy(owner, 999_999)).status).toBe(404);
    expect((await owner.request('POST', '/site-api/appointments/manage/abc/duplicate', {}, key())).status).toBe(404);

    // An email to a fixed address is the admin's to set up.
    const address = await db.noticeAddress.create({data: {label: 'Desk', email: 'desk@example.test', confirmedAt: new Date(), createdById: id.sara}, select: {id: true}});
    await db.notificationRule.create({data: {appointmentId: hers.id, trigger: 'booked', recipient: 'address', addressId: address.id, showsContact: true, subject: 'New', body: 'New'}});
    const all = await copy(owner, hers.id);
    expect(all.json.emailsLeftOut).toBe(0);
    expect(await db.notificationRule.count({where: {appointmentId: all.json.id as number, addressId: address.id, showsContact: true}})).toBe(1);
    const mine = await copy(lena, hers.id);
    expect(mine.status, JSON.stringify(mine.json)).toBe(201);
    expect(mine.json.emailsLeftOut).toBe(1);
    expect(await db.notificationRule.count({where: {appointmentId: mine.json.id as number, recipient: 'address'}})).toBe(0);
    expect(await db.appointment.findUniqueOrThrow({where: {id: mine.json.id as number}, select: {hostId: true, createdBy: true}})).toEqual({hostId: id.lena, createdBy: id.lena});

    // Hers, with somebody else in its pool: she couldn't make that herself.
    const shared = await make(owner, {title: 'Shared', hostId: id.lena, assignment: 'COLLECTIVE', durationOptions: [], hosts: [{userId: id.lena}, {userId: id.sara}]});
    const count = await db.appointment.count();
    expect((await copy(lena, shared.id)).status).toBe(403);
    await db.user.update({where: {id: id.sara}, data: {status: 'suspended'}});
    const gone = await copy(owner, shared.id);
    expect([gone.status, gone.json.error]).toEqual([409, 'host_inactive']);
    expect(await db.appointment.count()).toBe(count);
  });

  it('a host’s copy of a template becomes their own; templates and one-off meetings are refused in words', async () => {
    const team = (await owner.post('/site-api/groups', {name: 'Sales', members: [{userId: id.lena, isAdmin: false}]})).json.group as {id: number};
    const template = await make(owner, {isTemplate: true, status: undefined});
    expect((await copy(owner, template.id)).status).toBe(409);
    const managed = await db.appointment.create({
      data: {title: 'Given', slug: 'given', durationMin: 30, hostId: id.lena, templateId: template.id, groupId: team.id, createdBy: id.lena, questions: {create: [{label: 'Company', sourceId: template.questions[0]!.id}]}},
      select: {id: true},
    });
    const made = await copy(lena, managed.id);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(await db.appointment.findUniqueOrThrow({where: {id: made.json.id as number}, select: {templateId: true, groupId: true, questions: {select: {label: true, sourceId: true}}}})).toEqual({
      templateId: null,
      groupId: null,
      questions: [{label: 'Company', sourceId: null}],
    });
    await db.appointment.update({where: {id: managed.id}, data: {templateId: null, oneOff: true, visibility: 'UNLISTED'}});
    const oneOff = await copy(lena, managed.id);
    expect([oneOff.status, oneOff.json.error]).toEqual([409, 'not_allowed']);
  });
});
