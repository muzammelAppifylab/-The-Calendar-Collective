import {describe, expect, it} from 'vitest';

import {packageState} from '../src/lib/sales';

const now = Date.parse('2027-03-10T12:00:00Z');
const later = new Date(now + 1);
const passed = new Date(now);

describe('what a package is now', () => {
  it('a package can be used until its last visit, its last moment, or its refund', () => {
    const pack = {visitsLeft: 2, expiresAt: later, refundedAt: null};
    expect(packageState(pack, now)).toBe('open');
    expect(packageState({...pack, expiresAt: passed}, now)).toBe('expired');
    expect(packageState({...pack, visitsLeft: 0, expiresAt: passed}, now)).toBe('used');
    expect(packageState({...pack, visitsLeft: 0, refundedAt: passed}, now)).toBe('refunded');
  });
});
