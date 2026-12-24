import {describe, expect, it} from 'vitest';

import {type ConditionFacts, conditionsMet, describeConditions, describeWhen, parseConditions, templateProblem} from '../src/lib/automations';
import {noticePlan, noticeVerdict} from '../src/server/automations';
import {parseRule} from '../src/server/routes/automations';

/** Automations' pure parts (step 2.2): tags, which triggers a booking's state arms, when a claimed notice goes. */

const start = new Date('2026-12-20T10:00:00Z');
const booking = (over: Record<string, unknown> = {}) => ({
  id: 1,
  status: 'CONFIRMED',
  startsAt: start,
  confirmationSentAt: new Date('2026-12-18T10:00:00Z'),
  cancelReason: null,
  lastNotice: `confirmed:${start.getTime()}`,
  ...over,
});

describe('templateProblem', () => {
  it('takes known tags, with or without spaces, and refuses unknown tags and lone braces', () => {
    expect(templateProblem('Hi {{invitee_name}}, {{ when }}')).toBeNull();
    expect(templateProblem('No tags at all')).toBeNull();
    expect(templateProblem('Hi {{password}}')).toContain('{{password}}');
    expect(templateProblem('Hi {{')).not.toBeNull();
    expect(templateProblem('Hi }}')).not.toBeNull();
    expect(templateProblem('{{event}} {{nope}}')).toContain('{{nope}}');
  });
});

describe('noticePlan', () => {
  it('a fresh booking arms booked and the timed ones; a moved one rescheduled; a settled one only the timed ones', () => {
    expect(noticePlan(booking({confirmationSentAt: null, lastNotice: null})).arms.sort()).toEqual(['at_start', 'before_start', 'booked', 'ended']);
    expect(noticePlan(booking({lastNotice: 'confirmed:1'})).arms.sort()).toEqual(['at_start', 'before_start', 'ended', 'rescheduled']);
    expect(noticePlan(booking()).arms.sort()).toEqual(['at_start', 'before_start', 'ended']);
    expect(noticePlan(booking({lastNotice: `rescheduled:${start.getTime()}`})).arms).not.toContain('rescheduled');
  });

  it('a cancel arms cancelled only when someone was told of the booking; a no-show arms no_show', () => {
    expect(noticePlan(booking({status: 'CANCELLED'}))).toEqual({applies: ['cancelled'], arms: ['cancelled']});
    expect(noticePlan(booking({status: 'CANCELLED', confirmationSentAt: null, cancelReason: 'payment_timeout'}))).toEqual({applies: [], arms: []});
    expect(noticePlan(booking({status: 'CANCELLED', confirmationSentAt: null, cancelReason: 'invitee'})).arms).toEqual(['cancelled']);
    expect(noticePlan(booking({status: 'NO_SHOW'}))).toEqual({applies: ['no_show'], arms: ['no_show']});
    expect(noticePlan(booking({status: 'PENDING_PAYMENT'}))).toEqual({applies: [], arms: []});
  });
});

describe('"paid online"', () => {
  it('is said of an online payment only, when it is booked', () => {
    const b = {id: 1, status: 'CONFIRMED', startsAt: new Date('2027-01-04T10:00:00Z'), confirmationSentAt: null, cancelReason: null, lastNotice: null};
    expect(noticePlan({...b, checkoutId: 'pcs_1'}).arms).toContain('paid');
    // Free, with a package, or to pay at the location: no checkout.
    expect(noticePlan({...b, checkoutId: null}).arms).not.toContain('paid');
    // Not again when it moves.
    expect(noticePlan({...b, checkoutId: 'pcs_1', confirmationSentAt: new Date()}).arms).not.toContain('paid');
  });
});

describe('noticeVerdict', () => {
  const at = start.getTime();
  it('sends a due notice for the start it was armed for; waits when the booking moved; settles the rest', () => {
    const n = {trigger: 'before_start' as const, active: true, armedFor: start};
    expect(noticeVerdict(n, {status: 'CONFIRMED', startsAt: start}, at - 3600_000)).toBeNull();
    expect(noticeVerdict(n, {status: 'CONFIRMED', startsAt: new Date(at + 3600_000)}, at - 3600_000)).toBe('wait');
    expect(noticeVerdict(n, {status: 'CANCELLED', startsAt: start}, at - 3600_000)).toBe('cancelled');
    expect(noticeVerdict({...n, active: false}, {status: 'CONFIRMED', startsAt: start}, at - 3600_000)).toBe('cancelled');
    expect(noticeVerdict(n, {status: 'CONFIRMED', startsAt: start}, at + 1)).toBe('skipped');
    expect(noticeVerdict({...n, trigger: 'at_start'}, {status: 'CONFIRMED', startsAt: start}, at + 60_000)).toBeNull();
    expect(noticeVerdict({trigger: 'cancelled', active: true, armedFor: null}, {status: 'CANCELLED', startsAt: start}, at + 1)).toBeNull();
    expect(noticeVerdict({trigger: 'no_show', active: true, armedFor: null}, {status: 'CONFIRMED', startsAt: start}, at + 1)).toBe('cancelled');
  });
});

describe('parseRule', () => {
  it('checks a create field by field and keeps trigger and appointment fixed on an edit', () => {
    expect(parseRule({trigger: 'booked', subject: ' Hi ', body: 'Thanks\r\nagain'}, false)).toEqual({
      input: {appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', addressId: null, subject: 'Hi', body: 'Thanks\nagain', active: true},
      fields: {},
    });
    expect(Object.keys(parseRule({trigger: 'nope', recipient: 'boss', subject: '', body: 'x'.repeat(4001), offsetMin: -1}, false).fields).sort()).toEqual([
      'body',
      'offsetMin',
      'recipient',
      'subject',
      'trigger',
    ]);
    expect(Object.keys(parseRule({trigger: 'ended', appointmentId: 3}, true).fields).sort()).toEqual(['appointmentId', 'trigger']);
    expect(parseRule({active: false}, true)).toEqual({input: {active: false}, fields: {}});
  });
});

describe('describeWhen', () => {
  it('says when in words', () => {
    expect(describeWhen({trigger: 'before_start', offsetMin: 60})).toBe('1 hour before it starts');
    expect(describeWhen({trigger: 'before_start', offsetMin: 2880})).toBe('2 days before it starts');
    expect(describeWhen({trigger: 'ended', offsetMin: 0})).toBe('When it ends');
    expect(describeWhen({trigger: 'booked', offsetMin: 0})).toBe('When it is booked');
  });
});

describe('only if', () => {
  const facts: ConditionFacts = {appointmentId: 1, hostIds: [7, 8], minutes: 30, place: 'LINK', paid: false, byStaff: false, coming: false, came: false, again: false, answers: [{questionId: 4, value: 'Tax ', values: null}, {questionId: 5, value: '', values: ['Red', 'Blue']}]};
  const met = (...conditions: Parameters<typeof conditionsMet>[0]) => conditionsMet(conditions, facts);

  it('is true only when every condition is, and never for one it does not know', () => {
    expect(met()).toBe(true);
    expect(met({kind: 'host', ids: [8]}, {kind: 'visit', is: 'first'})).toBe(true);
    expect(met({kind: 'host', ids: [8]}, {kind: 'visit', is: 'again'})).toBe(false);
    expect(met({kind: 'answer', questionId: 4, is: true, value: 'tax'})).toBe(true);
    expect(met({kind: 'answer', questionId: 5, is: true, value: 'blue'})).toBe(true);
    // Not answered is "is not".
    expect(met({kind: 'answer', questionId: 9, is: false, value: 'x'})).toBe(true);
    expect(met({kind: 'moon'} as never)).toBe(false);
  });

  it('is stored clean, and said in words', () => {
    expect(parseConditions([{kind: 'service', ids: [2, 2], more: 1}], false)).toEqual({conditions: [{kind: 'service', ids: [2]}]});
    expect(parseConditions([{kind: 'length', minutes: [0]}], false)).toHaveProperty('error');
    expect(parseConditions([{kind: 'price', is: 'cheap'}], false)).toHaveProperty('error');
    const names = {service: () => 'Intro call', host: () => undefined, question: () => 'Topic'};
    expect(describeConditions([{kind: 'visit', is: 'first'}, {kind: 'answer', questionId: 1, is: false, value: 'tax'}], names)).toBe('only if it is their first visit and “Topic” is not “tax”');
    expect(describeConditions([], names)).toBe('');
  });
});
