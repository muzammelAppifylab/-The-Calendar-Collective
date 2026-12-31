import {describe, expect, it} from 'vitest';

import {describeMoment, NEWS_PROBLEMS, newsProblem, newsTextProblem} from '../src/lib/news';

/** The words and checks of emails to contacts (src/lib/news.ts). */
describe('newsTextProblem', () => {
  it('lets the first name in, however it is spaced, and nothing else that looks like a tag', () => {
    for (const fine of ['Hello', 'Hi {{first_name}}!', '{{ first_name }}, {{first_name}}', 'a { b } c']) expect(newsTextProblem(fine), fine).toBeNull();
    for (const bad of ['{{email}}', 'Hi {{first_name', 'first_name}}', '{{first_name}} {{', '{{First_Name}}', '{{{{first_name}}}}']) expect(newsTextProblem(bad), bad).toMatch(/first_name/);
  });
});

describe('describeMoment', () => {
  it('says when in one line', () => {
    expect(describeMoment({moment: 'after_last', days: 30, field: null})).toBe('30 days after their last appointment');
    expect(describeMoment({moment: 'after_first', days: 1, field: null})).toBe('1 day after their first appointment');
    expect(describeMoment({moment: 'date_field', days: 0, field: 'Birthday'})).toBe('Every year on “Birthday”');
    expect(describeMoment({moment: 'date_field', days: 0, field: null})).toBe('Every year on “a date”');
  });
});

describe('newsProblem', () => {
  it('our own words for each problem, never the code', () => {
    expect(newsProblem(null)).toBeNull();
    for (const [code, words] of Object.entries(NEWS_PROBLEMS)) expect(newsProblem(code)).toBe(words);
    expect(newsProblem('something_new')).not.toContain('something_new');
  });
});
