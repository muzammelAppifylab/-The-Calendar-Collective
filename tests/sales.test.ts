import {describe, expect, it} from 'vitest';

import {packageState, renewsText, slotsText} from '../src/lib/sales';

const now = Date.parse('2027-03-10T12:00:00Z');
const later = new Date(now + 1);
const passed = new Date(now);

describe('what a package is now', () => {
  it('bought once: until its last slot or its refund, with no end', () => {
    const pack = {visitsLeft: 2, expiresAt: null, refundedAt: null};
    expect(packageState(pack, now)).toBe('open');
    expect(packageState(pack, now + 10 * 365 * 86_400_000)).toBe('open');
    // Sold with a last day, before they had none: it keeps it.
    expect([packageState({...pack, expiresAt: later}, now), packageState({...pack, expiresAt: passed}, now)]).toEqual(['open', 'ended']);
    expect(packageState({...pack, visitsLeft: 0}, now)).toBe('used');
    expect(packageState({...pack, visitsLeft: 0, refundedAt: passed}, now)).toBe('refunded');
  });

  it('a month of a subscription: open, all used, waiting for a payment, or ended', () => {
    const month = {visitsLeft: 2, expiresAt: later, refundedAt: null, membership: {status: 'active', accessEndsAt: null}};
    const of = (status: string, accessEndsAt: Date | null = null, over: object = {}) => packageState({...month, membership: {status, accessEndsAt}, ...over}, now);
    expect(['active', 'trialing', 'past_due'].map(s => of(s))).toEqual(['open', 'open', 'open']);
    expect(of('active', null, {visitsLeft: 0})).toBe('used');
    // Its month is over, and the next one hasn't come.
    expect(of('active', null, {expiresAt: passed})).toBe('late');
    expect(of('past_due', null, {expiresAt: passed, visitsLeft: 0})).toBe('late');
    // Cancelled: it goes on until its paid time ends.
    expect([of('canceled', later), of('canceled', passed), of('canceled')]).toEqual(['open', 'ended', 'ended']);
    expect(of('canceled', later.toISOString() as unknown as Date, {expiresAt: later.toISOString()})).toBe('open');
    expect(of('active', null, {refundedAt: passed})).toBe('refunded');
  });
});

describe('in words', () => {
  it('slots, once or every month', () => {
    expect([slotsText(1, false), slotsText(4, false), slotsText(1, true), slotsText(4, true)]).toEqual(['1 slot', '4 slots', '1 slot every month', '4 slots every month']);
    // In the visitor's language, with the text of the page.
    const say = Object.assign((key: string, values?: object) => `${key} ${JSON.stringify(values)}`, {tag: 'en'}) as unknown as Parameters<typeof slotsText>[2];
    expect([slotsText(4, false, say), slotsText(4, true, say)]).toEqual(['packs.slots {"count":4}', 'packs.slotsMonthly {"count":4}']);
  });

  it('what it costs, and how often', () => {
    expect(renewsText('£30.00', null)).toBe('£30.00');
    expect(renewsText('£30.00', {every: 'month', count: 1})).toBe('£30.00 a month');
    expect(renewsText('£300.00', {every: 'year', count: 1})).toBe('£300.00 a year');
    expect(renewsText('£80.00', {every: 'month', count: 3})).toBe('£80.00 every 3 months');
    expect(renewsText('£500.00', {every: 'year', count: 2})).toBe('£500.00 every 2 years');
  });
});
