import {describe, expect, it} from 'vitest';

import {allPrices, isPriced, keepOffered, lengthCosts, partlyFree, payLabel, pricesOf, priceText, type ShownPrice} from '../src/lib/prices';

const byKey = new Map<string, ShownPrice>([
  ['a', {key: 'a', name: 'A', amountCents: 2000, currency: 'GBP'}],
  ['b', {key: 'b', name: 'B', amountCents: 5000, currency: 'GBP'}],
]);
const service = (priceKeys: string[], lengthPrices: {minutes: number; priceKey: string}[] = []) => ({priceKeys, lengthPrices});

describe('prices', () => {
  it('a length with its own price has that one only; the others the service’s', () => {
    const a = service(['a'], [{minutes: 60, priceKey: 'b'}]);
    expect(pricesOf(a, 30)).toEqual(['a']);
    expect(pricesOf(a, 60)).toEqual(['b']);
    expect(allPrices(a, [30, 60])).toEqual(['a', 'b']);
  });

  it('a free service with one paid length asks for money, for that length only', () => {
    const a = service([], [{minutes: 60, priceKey: 'b'}]);
    expect(isPriced(a)).toBe(true);
    expect(pricesOf(a, 30)).toEqual([]);
    expect(partlyFree(a, [30, 60])).toBe(true);
    expect(isPriced(service([]))).toBe(false);
  });

  it('says it in a few words', () => {
    expect(priceText(service([]), [30], byKey)).toBe('Free');
    expect(priceText(service(['b']), [30], byKey)).toBe('£50.00');
    expect(priceText(service(['b', 'a']), [30], byKey)).toBe('From £20.00');
    expect(priceText(service(['b'], [{minutes: 30, priceKey: 'a'}]), [30, 60], byKey)).toBe('From £20.00');
    expect(priceText(service([], [{minutes: 60, priceKey: 'b'}]), [30, 60], byKey)).toBe('Free or £50.00');
    // The catalogue can't be read: never "Free".
    expect(priceText(service(['b']), [30], new Map())).toBe('Paid');
  });

  it('the button names the amount when there is one, and never asks for money for a free length', () => {
    const costs = lengthCosts(service([], [{minutes: 60, priceKey: 'b'}]), [30, 60], byKey);
    expect(costs).toEqual([{minutes: 30, text: 'Free', keys: []}, {minutes: 60, text: '£50.00', keys: ['b']}]);
    expect(costs.map(cost => payLabel(cost))).toEqual(['Confirm booking', 'Continue to payment · £50.00']);
    expect(payLabel(lengthCosts(service(['a', 'b']), [30], byKey)[0]!)).toBe('Continue to payment');
    expect(payLabel(lengthCosts(service(['a']), [30], new Map())[0]!)).toBe('Continue to payment');
  });

  it('keeps prices of offered lengths only, and none where there is no choice', () => {
    const list = [{minutes: 60, priceKey: 'b'}, {minutes: 90, priceKey: 'a'}];
    expect(keepOffered(list, [30, 60])).toEqual([{minutes: 60, priceKey: 'b'}]);
    expect(keepOffered(list, [60])).toEqual([]);
  });
});
