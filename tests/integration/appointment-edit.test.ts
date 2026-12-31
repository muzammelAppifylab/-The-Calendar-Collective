import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {isSlugTaken} from '../../src/server/routes/appointments';
import {lockAll} from '../../src/server/host-locks';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Editing an appointment against a real Postgres: edits at once (the row lock), questions keeping their
 * ids, and a new host taking over the bookings still to come (their locks, their time, their effects).
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});

type Question = {id: number; label: string; kind: string; required: boolean; options: string[]};

describe.skipIf(!DATABASE_URL)('appointment edits (integration, real Postgres)', () => {
  let admin: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await letHost(await userId('host@example.test'));
  });

  const make = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', appointment(over));
    expect(made.status).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const questionsOf = async (id: number) => ((await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment as {questions: Question[]}).questions;

  it('a save made on an older copy is refused, whatever of it changed since; without `seen` nothing is checked', async () => {
    type Read = {updatedAt: string; title: string};
    const id = await make();
    const read = async () => (await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment as Read;
    const patch = (body: object) => admin.request('PATCH', `/site-api/appointments/manage/${id}`, body);
    const changes: Record<string, object> = {
      title: {title: 'New title'},
      questions: {questions: [{label: 'Topic', kind: 'text'}]},
      hours: {weeklyHours: allWeek.slice(0, 3)},
      dates: {dateOverrides: [{date: addDays(today(), 9), closed: true}]},
      places: {locations: [{kind: 'PHONE_INVITEE'}]},
      hosts: {assignment: 'ROUND_ROBIN', hosts: [{userId: await userId('admin@example.test')}, {userId: await userId('host@example.test')}]},
    };
    for (const [what, change] of Object.entries(changes)) {
      const seen = (await read()).updatedAt;
      const saved = await patch(change);
      expect(saved.status, what).toBe(200);
      const now = await read();
      expect(now.updatedAt).toBe((saved.json.appointment as Read).updatedAt);
      const stale = await patch({title: 'Older copy', description: 'Only this was meant', seen});
      expect([what, stale.status, stale.json.error]).toEqual([what, 409, 'changed']);
      expect(await read()).toEqual(now);
    }
    const {updatedAt: seen} = await read();
    const both = await Promise.all([patch({title: 'One', seen}), patch({title: 'Two', seen})]);
    expect(both.map(r => r.status).sort()).toEqual([200, 409]);
    const mine = both.find(r => r.status === 200)!.json.appointment as Read;
    expect((await patch({title: 'Again', seen: mine.updatedAt})).status).toBe(200);
    expect((await patch({title: 'Unchecked'})).status).toBe(200);
  });

  it('edits at once: each one whole, in turn (no clash, no "address taken", no duplicate rows)', async () => {
    const id = await make({questions: [{label: 'Topic', kind: 'text'}], locations: [{kind: 'PHONE_INVITEE'}]});
    const PLACES = [{kind: 'PLATFORM_MEETING'}, {kind: 'PHONE_INVITEE'}, {kind: 'IN_PERSON', value: '1 Example Street, London'}, {kind: 'LINK', value: 'https://meet.example.test/room'}];
    const edit = (i: number) => ({
      weeklyHours: Array.from({length: 1 + (i % 7)}, (_, weekday) => ({weekday, start: `0${i % 10}:00`, end: '18:00'})),
      questions: Array.from({length: 1 + (i % 4)}, (_, n) => ({label: `Question ${i}.${n}`, kind: 'text', required: n === 0})),
      locations: PLACES.slice(0, 1 + (i % 4)).reverse(),
      dateOverrides: [{date: addDays(today(), 3 + i), closed: true}],
    });
    for (let round = 0; round < 3; round++) {
      const sent = Array.from({length: 8}, (_, i) => edit(round * 8 + i));
      const answers = await Promise.all(sent.map(body => admin.request('PATCH', `/site-api/appointments/manage/${id}`, body)));
      expect(answers.map(a => a.status)).toEqual(sent.map(() => 200));
      const stored = await db.appointment.findUniqueOrThrow({
        where: {id},
        select: {
          weeklyHours: {select: {weekday: true, startMin: true}, orderBy: {weekday: 'asc'}},
          questions: {select: {label: true}, orderBy: {position: 'asc'}},
          locations: {select: {kind: true}, orderBy: {position: 'asc'}},
          dateOverrides: {select: {date: true}},
        },
      });
      // The final state is exactly one of the edits, every list from the same one.
      const winner = sent.find(s => JSON.stringify(s.questions.map(q => q.label)) === JSON.stringify(stored.questions.map(q => q.label)));
      expect(winner).toBeDefined();
      expect(stored.weeklyHours.map(h => h.weekday)).toEqual(winner!.weeklyHours.map(h => h.weekday));
      expect(stored.locations.map(l => l.kind)).toEqual(winner!.locations.map(l => l.kind));
      expect(stored.dateOverrides.map(o => o.date.toISOString().slice(0, 10))).toEqual(winner!.dateOverrides.map(o => o.date));
    }
  });

  it('a slug clash is still "address taken"; any other unique clash is not', async () => {
    const id = await make();
    await make({title: 'Other call'});
    const taken = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {slug: 'other-call'});
    expect(taken.status).toBe(409);
    expect(Object.keys(taken.json.fields as object)).toEqual(['slug']);
    // Told apart by the index's name, as Prisma 7 reports it.
    const clash = (index: string) => ({code: 'P2002', meta: {driverAdapterError: {cause: {kind: 'UniqueConstraintViolation', constraint: {index}}}}});
    expect(isSlugTaken(clash('appointments_slug_key'))).toBe(true);
    expect(isSlugTaken(clash('appointment_prices_pkey'))).toBe(false);
    expect(isSlugTaken(clash('appointment_locations_pkey'))).toBe(false);
  });

  it('editing one question keeps every question id; ids, moves and new questions too', async () => {
    const id = await make({questions: [{label: 'Topic', kind: 'text', required: true}, {label: 'Company', kind: 'text'}, {label: 'Phone', kind: 'phone'}]});
    const [topic, company, phone] = await questionsOf(id);
    // A guest opened the booking page before the edits: their answers are keyed by these ids.
    const edited = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {
      questions: [{label: 'Topic', kind: 'text', required: true}, {label: 'Company name', kind: 'text'}, {label: 'Phone', kind: 'phone'}],
    });
    expect(edited.status).toBe(200);
    expect((await questionsOf(id)).map(q => [q.id, q.label])).toEqual([
      [topic!.id, 'Topic'],
      [company!.id, 'Company name'],
      [phone!.id, 'Phone'],
    ]);

    // Without ids: a moved question keeps its id (matched by label), a dropped one goes, a new one is added.
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {questions: [{label: 'Phone', kind: 'phone'}, {label: 'Topic', kind: 'long_text', required: true}, {label: 'Goal', kind: 'text'}]})).status).toBe(200);
    const moved = await questionsOf(id);
    expect(moved.map(q => [q.label, q.kind])).toEqual([['Phone', 'phone'], ['Topic', 'long_text'], ['Goal', 'text']]);
    expect(moved.slice(0, 2).map(q => q.id)).toEqual([phone!.id, topic!.id]);
    expect([topic!.id, company!.id, phone!.id]).not.toContain(moved[2]!.id);
    expect(await db.inviteeQuestion.count({where: {appointmentId: id}})).toBe(3);

    // With ids: renamed and moved, matched by id; an id this appointment doesn't have is a new question.
    const goal = moved[2]!;
    const byId = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {
      questions: [{id: goal.id, label: 'Your goal', kind: 'text'}, {id: topic!.id, label: 'Subject', kind: 'text', required: true}, {id: 999999, label: 'Budget', kind: 'number'}],
    });
    expect(byId.status).toBe(200);
    const after = await questionsOf(id);
    expect(after.map(q => q.label)).toEqual(['Your goal', 'Subject', 'Budget']);
    expect(after.slice(0, 2).map(q => q.id)).toEqual([goal.id, topic!.id]);
    expect(after[2]!.id).not.toBe(999999);
    expect(await db.inviteeQuestion.count({where: {id: phone!.id}})).toBe(0);
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {questions: [{id: 'x', label: 'Bad', kind: 'text'}]})).status).toBe(422);

    // The guest's answer, keyed by the id they loaded, is still the topic's.
    const booked = await new Browser(app, '198.51.100.7').post('/site-api/bookings', guest({answers: {[topic!.id]: 'Pricing'}}));
    expect(booked.status).toBe(201);
    const stored = await db.booking.findFirstOrThrow({select: {answers: true}});
    expect(stored.answers).toEqual([{questionId: topic!.id, label: 'Subject', kind: 'text', value: 'Pricing'}]);
  });

  it('a new host takes over upcoming bookings under both hosts’ locks, queues their effects, and never onto time off', async () => {
    const id = await make();
    expect((await new Browser(app, '198.51.100.8').post('/site-api/bookings', guest())).status).toBe(201);
    const booking = await db.booking.findFirstOrThrow({select: {id: true, version: true}});
    const hostId = await userId('host@example.test');
    const adminId = await userId('admin@example.test');

    // Time off on the new host over that booking: refused, nothing moves.
    const off = await db.busyBlock.create({data: {hostId, startsAt: new Date(slot(9)), endsAt: new Date(slot(11))}, select: {id: true}});
    const busy = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hostId, title: 'Renamed'});
    expect(busy.status).toBe(409);
    expect(Object.keys(busy.json.fields as object)).toEqual(['hostId']);
    expect(await db.appointment.findUniqueOrThrow({where: {id}, select: {hostId: true, title: true}})).toEqual({hostId: adminId, title: 'Intro call'});
    expect((await db.bookingHost.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(adminId);
    await db.busyBlock.delete({where: {id: off.id}});

    // Someone holds the new host's lock (a booking in progress): the edit waits for it.
    await db.$executeRaw`DELETE FROM "booking_fx_queue"`;
    let settled = false;
    let edit: Promise<{status: number}> | undefined;
    await db.$transaction(async tx => {
      await tx.$executeRaw(lockAll([hostId]));
      edit = admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hostId}).finally(() => (settled = true));
      await new Promise(r => setTimeout(r, 500));
      expect(settled).toBe(false);
    });
    expect((await edit!).status).toBe(200);
    // Moved at a new version, and its effects (the platform meeting for the new host) queued with the move
    // and worked by the kick after the answer (the queue row is gone, the version applied).
    const moved = await db.booking.findUniqueOrThrow({where: {id: booking.id}, select: {hostId: true, version: true, effectsVersion: true}});
    expect(moved).toEqual({hostId, version: booking.version + 1, effectsVersion: booking.version + 1});
    expect((await db.bookingHost.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(hostId);
    expect(await db.$queryRaw`SELECT "booking_id" FROM "booking_fx_queue"`).toEqual([]);
  });

  it('Activity: a save says what changed, and names the hosts only when they did', async () => {
    const hostId = await userId('host@example.test');
    const adminId = await userId('admin@example.test');
    const id = await make();
    const save = async (body: object) => {
      await db.auditEvent.deleteMany({where: {targetType: 'appointment'}});
      expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, body)).status).toBe(200);
      return (await db.auditEvent.findMany({where: {targetType: 'appointment'}, orderBy: {id: 'asc'}, select: {action: true, meta: true}})).map(e => [e.action, (e.meta as {parts?: string[]} | null)?.parts]);
    };
    const same = {...appointment(), hosts: []};
    expect(await save(same)).toEqual([]);
    expect(await save({...same, title: 'Longer call', recordMeeting: true, questions: [{label: 'Topic', kind: 'text'}]})).toEqual([['appointment_changed', ['name', 'recording', 'questions']]]);
    const pool = {assignment: 'ROUND_ROBIN', hosts: [{userId: hostId}, {userId: adminId}]};
    expect((await save(pool)).map(([action]) => action)).toEqual(['appointment_pool_changed']);
    expect(await save({...pool, hosts: [...pool.hosts].reverse()})).toEqual([]);
    expect(await save({...pool, minNoticeMin: 60})).toEqual([['appointment_changed', ['hours']]]);
  });

  it('a pool change never moves a booking: it stays with the host it was given to', async () => {
    const hostId = await userId('host@example.test');
    const adminId = await userId('admin@example.test');
    const id = await make({assignment: 'ROUND_ROBIN', hosts: [{userId: hostId}]});
    expect((await new Browser(app, '198.51.100.9').post('/site-api/bookings', guest())).status).toBe(201);
    const before = await db.bookingHost.findFirstOrThrow({select: {bookingId: true, hostId: true, active: true}});
    expect(before.hostId).toBe(hostId);
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hosts: [{userId: adminId}]})).status).toBe(200);
    expect(await db.bookingHost.findMany({select: {bookingId: true, hostId: true, active: true}})).toEqual([before]);
    expect((await db.booking.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(hostId);
  });
});
