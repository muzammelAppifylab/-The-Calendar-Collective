import {describe, expect, it} from 'vitest';

import {byKind, kindWords, sameTag} from '../src/lib/host-tags';
import {canMatch, matchAnswer, matchOf, matchOption} from '../src/server/match';
import type {LiveAppointment} from '../src/server/routes/appointments';
import {parseMatch, parseTag} from '../src/server/routes/host-tags';

const question = (over: Record<string, unknown> = {}) => ({id: 7, label: 'Which language?', kind: 'select' as const, required: true, options: ['French', 'Greek'], showIf: null, ...over});

describe('host tags', () => {
  it('a kind in a sentence is in small letters, but MBA stays MBA', () => {
    expect(['Language', 'MBA', 'MBA Topic', 'tax'].map(kindWords)).toEqual(['language', 'MBA', 'MBA topic', 'tax']);
  });

  it('a tag needs a kind, a name and people from the list', () => {
    expect(parseTag({kind: ' Language ', name: 'Swiss   German', people: [3, 3, 4]})).toEqual({input: {kind: 'Language', name: 'Swiss German', people: [3, 4]}, fields: {}});
    expect(Object.keys(parseTag({}).fields)).toEqual(['kind', 'name']);
    expect(parseTag({kind: 'x'.repeat(41), name: 'y'.repeat(61)}).fields).toMatchObject({kind: expect.any(String), name: expect.any(String)});
    for (const people of ['3', [0], ['3'], [1.5], Array.from({length: 501}, (_, i) => i + 1)]) expect(parseTag({kind: 'a', name: 'b', people}).fields).toHaveProperty('people');
  });

  it('how a service matches: off, or a question, a kind and what to do when nobody fits', () => {
    expect(parseMatch({match: null})).toEqual({match: null, fields: {}});
    expect(parseMatch({match: {questionId: 7, kind: 'Language', nobody: 'ANYONE'}}).fields).toEqual({});
    expect(parseMatch({match: {questionId: 7, kind: 'Language', nobody: 'MESSAGE', text: ' '}}).fields).toHaveProperty('text');
    expect(Object.keys(parseMatch({match: {}}).fields)).toEqual(['questionId', 'kind', 'nobody']);
    expect(parseMatch({match: {questionId: 7, kind: 'a', nobody: 'ANYONE', text: 'x'.repeat(301)}}).fields).toHaveProperty('text');
  });

  it('only a question with one answer out of a list, asked of everybody, can pick', () => {
    expect(canMatch(question())).toBe(true);
    expect(canMatch(question({kind: 'radio'}))).toBe(true);
    for (const over of [{kind: 'checkboxes'}, {kind: 'text'}, {showIf: {position: 0, answer: 'Yes'}}]) expect(canMatch(question(over))).toBe(false);
    const row = {assignment: 'ROUND_ROBIN', matchQuestionId: 7, matchKind: 'Language', matchNobody: 'ANYONE', matchText: ''};
    expect(matchOf(row, [question()])).toMatchObject({questionId: 7, options: ['French', 'Greek']});
    expect(matchOf({...row, assignment: 'SINGLE'}, [question()])).toBeNull();
    expect(matchOf(row, [question({id: 8})])).toBeNull();
    expect(matchOf(row, [question({kind: 'text'})])).toBeNull();
  });

  it('the answer, by the form and by its place in the list', () => {
    const a = {match: {questionId: 7, options: ['French', 'Greek'], kind: 'Language', nobody: 'ANYONE', text: ''}} as unknown as LiveAppointment;
    expect(matchAnswer(a, [{questionId: 3, value: 'x'}, {questionId: 7, value: 'Greek'}])).toBe('Greek');
    expect(matchAnswer(a, [])).toBeNull();
    expect([matchOption(a, 1), matchOption(a, 2), matchOption(a, null)]).toEqual(['Greek', null, null]);
    expect(matchOption({} as LiveAppointment, 0)).toBeNull();
  });

  it('kinds are one whatever the letters', () => {
    expect(byKind([{kind: 'Skill', n: 1}, {kind: 'Language', n: 2}, {kind: 'skill', n: 3}]).map(g => [g.kind, g.tags.length])).toEqual([['Skill', 2], ['Language', 1]]);
    expect(sameTag(' french', 'French')).toBe(true);
  });
});
