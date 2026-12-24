import {describe, expect, it} from 'vitest';

import {carriedValues, type Condition, firstRule, holds, keptAnswers, opLabel, opsFor, ruleText} from '../src/lib/routing';
import {parseCondition, parseForm, parseRule} from '../src/server/routes/routing';

const is = (question: number, ...values: string[]): Condition => ({question, op: values.length > 1 ? 'one_of' : 'is', values});
const q = (label: string, kind: string, options: string[] = []) => ({label, kind, required: false, options, showIf: null}) as never;

describe('a condition', () => {
  it('compares words in any case, and one of several answers is enough', () => {
    expect(holds(is(0, 'french'), [['French ']], 'select')).toBe(true);
    expect(holds(is(0, 'French', 'Greek'), [['Tax', 'greek']], 'checkboxes')).toBe(true);
    expect(holds({question: 0, op: 'contains', values: ['tax']}, [['My TAX bill']], 'long_text')).toBe(true);
    expect(holds({question: 0, op: 'is_not', values: ['Tax']}, [['Law']], 'select')).toBe(true);
    expect(holds({question: 0, op: 'is_not', values: ['Tax']}, [['Law', 'Tax']], 'checkboxes')).toBe(false);
  });

  it('numbers as numbers, dates as dates', () => {
    const more = (value: string): Condition => ({question: 0, op: 'more_than', values: [value]});
    expect(holds(more('9'), [['10']], 'number')).toBe(true);
    expect(holds(more('2.5'), [['2,6']], 'number')).toBe(true);
    expect(holds(more('10'), [['10']], 'number')).toBe(false);
    expect(holds({question: 0, op: 'less_than', values: ['-1']}, [['-2']], 'number')).toBe(true);
    expect(holds(more('2026-03-14'), [['2026-10-01']], 'date')).toBe(true);
    expect(holds(more('5'), [['many']], 'number')).toBe(false);
  });

  it('a question nobody answered only passes "is not"', () => {
    for (const said of [[null], [[]], [['']]]) {
      expect(holds(is(0, 'x'), said, 'text')).toBe(false);
      expect(holds({question: 0, op: 'more_than', values: ['1']}, said, 'number')).toBe(false);
      expect(holds({question: 0, op: 'less_than', values: ['1']}, said, 'number')).toBe(false);
      expect(holds({question: 0, op: 'is_not', values: ['x']}, said, 'text')).toBe(true);
    }
  });
});

describe('the rules', () => {
  const kinds = [{kind: 'select' as const}, {kind: 'number' as const}];
  const both = [is(0, 'Tax'), {question: 1, op: 'more_than' as const, values: ['10']}];
  it('the first that holds wins; all or any; none = otherwise', () => {
    const rules = [{matchAll: true, conditions: both}, {matchAll: false, conditions: both}];
    expect(firstRule(rules, [['Tax'], ['11']], kinds)).toBe(0);
    expect(firstRule(rules, [['Tax'], ['1']], kinds)).toBe(1);
    expect(firstRule(rules, [['Law'], ['1']], kinds)).toBeNull();
    // A rule without conditions would send everybody: it never holds.
    expect(firstRule([{matchAll: true, conditions: []}], [['Tax'], ['11']], kinds)).toBeNull();
  });
  it('reads as a sentence', () => {
    expect(ruleText({matchAll: false, conditions: both}, [{label: 'Topic', kind: 'select'}, {label: 'Staff', kind: 'number'}])).toBe('Topic is Tax or Staff is more than 10');
    expect(opLabel('more_than', 'date')).toBe('is after');
    expect(opsFor('checkbox')).toEqual(['is']);
  });
});

describe('what goes along to the booking form', () => {
  const answers = [
    {questionId: 5, label: 'Your name', kind: 'text', value: 'Ann Lee'},
    {questionId: 6, label: 'Email', kind: 'email', value: 'ann@example.test'},
    {questionId: 7, label: 'Topic', kind: 'select', value: 'Tax'},
    {questionId: 8, label: 'Notes', kind: 'text', value: ''},
  ];
  it('name, email, and the questions with the same words', () => {
    expect(carriedValues(answers, [{label: 'Company'}, {label: 'topic '}])).toEqual({name: 'Ann Lee', email: 'ann@example.test', a2: 'Tax'});
  });
  it('keeps for the host only what the service doesn’t ask itself', () => {
    expect(keptAnswers(answers, [{label: 'TOPIC'}]).map(a => [a.questionId, a.label])).toEqual([[0, 'Your name'], [0, 'Email']]);
  });
});

describe('a form as sent', () => {
  const questions = [q('Topic', 'select', ['Tax', 'Law']), q('Staff', 'number'), q('Day', 'date')] as never[];
  it('a condition fits its question', () => {
    expect(parseCondition({question: 0, op: 'is', values: ['Tax']}, questions)).toEqual({question: 0, op: 'is', values: ['Tax']});
    for (const bad of [
      {question: 9, op: 'is', values: ['Tax']},
      {question: -1, op: 'is', values: ['Tax']},
      {question: 0, op: 'contains', values: ['Tax']},
      {question: 0, op: 'is', values: ['Cars']},
      {question: 0, op: 'is', values: ['Tax', 'Law']},
      {question: 0, op: 'one_of', values: []},
      {question: 1, op: 'more_than', values: ['ten']},
      {question: 2, op: 'more_than', values: ['2026-02-31']},
      {question: 1, op: 'is', values: [5]},
      null,
    ]) expect(typeof parseCondition(bad, questions), JSON.stringify(bad)).toBe('string');
  });

  it('a rule leads somewhere real', () => {
    const conditions = [{question: 0, op: 'is', values: ['Tax']}];
    const good = parseRule({conditions, to: 'LINK', toText: 'https://example.com/x'}, questions, false);
    expect(good).toMatchObject({to: 'LINK', toId: null, toText: 'https://example.com/x', matchAll: true, tags: [], nobody: 'ANYONE'});
    for (const bad of [
      {conditions, to: 'LINK', toText: 'http://example.com'},
      {conditions, to: 'LINK', toText: 'javascript:alert(1)'},
      {conditions, to: 'MESSAGE', toText: ' '},
      {conditions, to: 'SERVICE'},
      {conditions, to: 'SERVICE', toId: '3'},
      {conditions, to: 'NOWHERE'},
      {conditions: [], to: 'MESSAGE', toText: 'Hi'},
      {conditions: Array(6).fill(conditions[0]), to: 'MESSAGE', toText: 'Hi'},
      {conditions, to: 'SERVICE', toId: 3, tags: [1, 2, 3, 4, 5, 6]},
      {conditions, to: 'SERVICE', toId: 3, tags: [1], nobody: 'MESSAGE', nobodyText: ''},
    ]) expect(typeof parseRule(bad, questions, false), JSON.stringify(bad)).toBe('string');
    // Tags mean nothing anywhere but on a service.
    expect(parseRule({conditions, to: 'HOST', toId: 3, tags: [1], nobody: 'MESSAGE'}, questions, false)).toMatchObject({tags: [], nobody: 'ANYONE'});
  });

  it('names each mistake', () => {
    const last = {to: 'MESSAGE', toText: 'Bye'};
    expect(parseForm({title: 'A', questions: [], rules: [], last}).fields).toEqual({});
    expect(parseForm({title: '', slug: 'Bad Slug', intro: 'x'.repeat(1001), rules: Array(21).fill({}), last: null}).fields).toEqual({title: expect.any(String), slug: expect.any(String), intro: expect.any(String), rules: expect.any(String), last: expect.any(String)});
    expect(parseForm({title: 'A', live: true, questions: [], last}).fields).toHaveProperty('questions');
    expect(parseForm({title: 'A', questions: Array.from({length: 11}, (_, i) => ({label: `Q${i}`, kind: 'text', required: false})), last}).fields).toHaveProperty('questions');
    expect(parseForm({title: 'A', slug: 'carry', last}).fields).toHaveProperty('slug');
  });
});
