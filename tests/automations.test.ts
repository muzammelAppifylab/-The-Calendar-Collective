import {describe, expect, it} from 'vitest';

import {type ConditionFacts, conditionsMet, DEFAULT_TEXTS, describeConditions, describeWhen, isReadyText, offsetUnit, parseConditions, readableTags, RATING_TEXT, READY_TEXTS, standardText, templateProblem, TRIGGERS} from '../src/lib/automations';
import {BUILT_IN_EMAILS, EMAIL_GROUPS, secondEmail} from '../src/lib/built-in-emails';
import {LANGS} from '../src/lib/i18n/languages';
import {noticePlan, noticeVerdict, ruleText} from '../src/server/automations';
import {clientLanguage} from '../src/server/client-language';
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

describe('what a new automation starts with', () => {
  const booking = {firstName: 'Ana', lastName: ''};
  const tags = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]).sort();

  it('fits its moment and its reader, and only holds tags we know', () => {
    for (const trigger of TRIGGERS)
      for (const reader of ['guest', 'host'] as const) {
        const {subject, body} = READY_TEXTS[reader][trigger];
        expect([templateProblem(subject), templateProblem(body), subject.length <= 150], `${reader} ${trigger}`).toEqual([null, null, true]);
      }
    expect(READY_TEXTS.guest.before_start).toBe(DEFAULT_TEXTS.guest);
    expect(new Set(TRIGGERS.map(t => READY_TEXTS.guest[t].body)).size).toBe(TRIGGERS.length);
    expect(new Set(TRIGGERS.map(t => READY_TEXTS.host[t].subject)).size).toBe(TRIGGERS.length);
  });

  it('reaches each client in their own language while nobody rewrote it, with the same tags', () => {
    for (const trigger of TRIGGERS) {
      const rule = {recipient: 'guest', ...READY_TEXTS.guest[trigger]};
      expect(ruleText({rule, booking}, clientLanguage('en'))).toEqual({subject: rule.subject, body: rule.body, written: 'en'});
      for (const lang of LANGS.filter(l => l !== 'en')) {
        const said = ruleText({rule, booking}, clientLanguage(lang));
        expect([said.written, tags(said.subject), tags(said.body)], `${lang} ${trigger}`).toEqual([lang, tags(rule.subject), tags(rule.body)]);
        expect([said.subject === rule.subject, said.body === rule.body], `${lang} ${trigger}`).toEqual([false, false]);
      }
    }
    // What ours said before the words of a no-show were kinder is still nobody's own.
    const before = 'Hi {{invitee_name}},\n\nYou were marked as not attending {{event}} on {{when}}.\nYou can book another time any day.\n{{booking_url}}';
    expect([isReadyText('body', before), ruleText({rule: {recipient: 'guest', subject: 'Mine', body: before}, booking}, clientLanguage('de')).body]).toEqual([true, ruleText({rule: {recipient: 'guest', ...READY_TEXTS.guest.no_show}, booking}, clientLanguage('de')).body]);
    // The reminder's words on another moment (as they were made before) are still ours; the owner's own never change.
    expect(ruleText({rule: {recipient: 'guest', ...DEFAULT_TEXTS.guest}, booking}, clientLanguage('es')).subject).toBe('Recordatorio: {{event}}');
    expect(ruleText({rule: {recipient: 'guest', subject: 'Mine', body: READY_TEXTS.guest.ended.body}, booking}, clientLanguage('de'))).toEqual({subject: 'Mine', body: 'Guten Tag {{invitee_name}},\n\nVielen Dank für Ihren Termin: {{event}}.', written: 'de'});
  });
});

it('goes back to the standard text only from words that are not ours, and to those of its own moment and reader', () => {
  const rule = {trigger: 'booked', recipient: 'guest', askRating: false, ...READY_TEXTS.guest.booked} as const;
  expect(standardText(rule)).toBeNull();
  expect(standardText({...rule, body: `${rule.body}\n`})).toBeNull();
  expect(standardText({...rule, body: 'Mine'})).toBe(READY_TEXTS.guest.booked);
  expect(standardText({...rule, subject: ''})).toBe(READY_TEXTS.guest.booked);
  for (const recipient of ['host', 'address'] as const) {
    expect(standardText({...rule, recipient, ...READY_TEXTS.host.booked})).toBeNull();
    expect(standardText({...rule, recipient, subject: 'Mine'})).toBe(READY_TEXTS.host.booked);
  }
  // The reminder's words on another moment, as some were made before, are ours too.
  expect(standardText({...rule, ...DEFAULT_TEXTS.guest})).toBeNull();
  // The rating email has its own; a change to the contact has none.
  expect(standardText({...rule, trigger: 'ended', askRating: true, ...RATING_TEXT})).toBeNull();
  expect(standardText({...rule, trigger: 'ended', askRating: true, ...RATING_TEXT, body: 'Mine'})).toBe(RATING_TEXT);
  expect(standardText({...rule, subject: '', body: '', action: {kind: 'list_add', listId: 1}})).toBeNull();
});

describe('the emails a booking sends by itself', () => {
  const on = {cancelled: true, noShow: true};
  const rule = (trigger: (typeof TRIGGERS)[number], recipient: 'guest' | 'host' | 'address' = 'guest', offsetMin = 0) => ({trigger, recipient, offsetMin});

  it('every moment is in one group, and every group has a place for ours', () => {
    expect(EMAIL_GROUPS.flatMap(g => g.triggers).sort()).toEqual([...TRIGGERS].sort());
    expect(EMAIL_GROUPS.every(g => BUILT_IN_EMAILS.some(b => b.group === g.value))).toBe(true);
  });

  it('says when an own email would be the second one for the same person', () => {
    expect(secondEmail(rule('booked'), on)).toContain('confirmation');
    expect(secondEmail(rule('cancelled', 'host'), on)).toContain('Cancelled');
    // Nothing of ours goes then, or not to them, or much earlier.
    expect([secondEmail(rule('ended'), on), secondEmail(rule('no_show', 'host'), on), secondEmail(rule('booked', 'address'), on), secondEmail(rule('booked', 'guest', 1440), on)]).toEqual([null, null, null, null]);
    // The client's is turned off; the hosts' has no switch.
    expect([secondEmail(rule('cancelled'), {...on, cancelled: false}), secondEmail(rule('no_show'), {...on, noShow: false})]).toEqual([null, null]);
    expect(secondEmail(rule('cancelled', 'host'), {...on, cancelled: false})).not.toBeNull();
  });
});

describe('describeWhen', () => {
  it('shows minutes in the biggest unit that says them whole', () => {
    expect([0, 5, 60, 90, 120, 1440, 2880, 1500].map(offsetUnit)).toEqual([1, 1, 60, 1, 60, 1440, 1440, 60]);
  });

  it('says when in words', () => {
    expect(describeWhen({trigger: 'before_start', offsetMin: 60})).toBe('1 hour before it starts');
    expect(describeWhen({trigger: 'before_start', offsetMin: 2880})).toBe('2 days before it starts');
    expect(describeWhen({trigger: 'ended', offsetMin: 0})).toBe('When it ends');
    expect(describeWhen({trigger: 'booked', offsetMin: 0})).toBe('When it is booked');
    expect(describeWhen({trigger: 'booked', offsetMin: 1440})).toBe('1 day after it is booked');
    expect(describeWhen({trigger: 'requested', offsetMin: 120})).toBe('2 hours after a request comes in');
  });

  it('a subject reads without its tags', () => {
    expect(readableTags('Reminder: {{event}}')).toBe('Reminder: [appointment]');
    expect(readableTags('{{ answer_4 }} and {{answer_5}} {{nope}}', id => (id === 4 ? 'Topic' : undefined))).toBe('[Topic] and [their answer] {{nope}}');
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
    // Renamed since: a booking made before still has the old name.
    expect(met({kind: 'answer', questionId: 4, is: true, value: 'Taxes', was: ['Tax']})).toBe(true);
    expect(met({kind: 'answer', questionId: 4, is: false, value: 'Taxes', was: ['Tax']})).toBe(false);
    // Not answered is "is not".
    expect(met({kind: 'answer', questionId: 9, is: false, value: 'x'})).toBe(true);
    expect(met({kind: 'moon'} as never)).toBe(false);
  });

  it('is stored clean, and said in words', () => {
    expect(parseConditions([{kind: 'service', ids: [2, 2], more: 1}], false)).toEqual({conditions: [{kind: 'service', ids: [2]}]});
    expect(parseConditions([{kind: 'answer', questionId: 1, value: 'Taxes', was: ['Tax', 3, '']}], true)).toEqual({conditions: [{kind: 'answer', questionId: 1, is: true, value: 'Taxes', was: ['Tax']}]});
    expect(parseConditions([{kind: 'length', minutes: [0]}], false)).toHaveProperty('error');
    expect(parseConditions([{kind: 'price', is: 'cheap'}], false)).toHaveProperty('error');
    const names = {service: () => 'Intro call', host: () => undefined, question: () => 'Topic'};
    expect(describeConditions([{kind: 'visit', is: 'first'}, {kind: 'answer', questionId: 1, is: false, value: 'tax'}], names)).toBe('only if it is their first appointment and “Topic” is not “tax”');
    expect(describeConditions([], names)).toBe('');
  });
});
