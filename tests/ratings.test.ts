import {describe, expect, it} from 'vitest';

import {averageText, rateState, starsText} from '../src/lib/ratings';

const DAY = 86_400_000;
const now = Date.parse('2027-03-10T12:00:00Z');
const at = (days: number) => new Date(now + days * DAY);

describe('ratings', () => {
  it('can be given from the end of the visit for 60 days, and changed for 7', () => {
    const state = (ends: number, rated: number | null = null) => rateState({endsAt: at(ends), ratedAt: rated === null ? null : at(rated)}, now);
    expect([state(0.1), state(0), state(-59), state(-60)]).toEqual(['early', 'open', 'open', 'over']);
    expect([state(-59, -6.9), state(-64, -6.9), state(-10, -7)]).toEqual(['open', 'open', 'over']);
  });

  it('reads in words', () => {
    expect([averageText(4.76), averageText(5), averageText(3.04)]).toEqual(['4.8', '5', '3']);
    expect([averageText(4.76, 'de'), averageText(5, 'fr'), averageText(4.76, 'ar-u-ca-gregory-nu-latn')]).toEqual(['4,8', '5', '4.8']);
    expect(starsText(2)).toBe('2 of 5 · Not good');
  });
});
