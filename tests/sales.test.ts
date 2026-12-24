import {describe, expect, it} from 'vitest';

import {packageState, payLinkState} from '../src/lib/sales';

const now = Date.parse('2027-03-10T12:00:00Z');
const later = new Date(now + 1);
const passed = new Date(now);

describe('what a payment link or a package is now', () => {
  it('a link for one payment is done once paid; one for many stays open', () => {
    const link = {reusable: false, closedAt: null, validUntil: null, paid: 0, refunded: 0};
    expect(payLinkState(link, now)).toBe('open');
    expect(payLinkState({...link, paid: 1, closedAt: passed, validUntil: passed}, now)).toBe('paid');
    expect(payLinkState({...link, refunded: 1}, now)).toBe('refunded');
    expect(payLinkState({...link, reusable: true, paid: 9, refunded: 1}, now)).toBe('open');
    expect(payLinkState({...link, reusable: true, closedAt: passed, validUntil: later}, now)).toBe('stopped');
    expect([payLinkState({...link, validUntil: passed}, now), payLinkState({...link, validUntil: later}, now)]).toEqual(['expired', 'open']);
  });

  it('a package can be used until its last visit, its last moment, or its refund', () => {
    const pack = {visitsLeft: 2, expiresAt: later, refundedAt: null};
    expect(packageState(pack, now)).toBe('open');
    expect(packageState({...pack, expiresAt: passed}, now)).toBe('expired');
    expect(packageState({...pack, visitsLeft: 0, expiresAt: passed}, now)).toBe('used');
    expect(packageState({...pack, visitsLeft: 0, refundedAt: passed}, now)).toBe('refunded');
  });
});
