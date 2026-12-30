import {describe, expect, it} from 'vitest';

import {redactPath} from '../src/server/app';

describe('redactPath', () => {
  it('never logs a manage token', () => {
    const token = 'A'.repeat(43);
    expect(redactPath(`/site-api/bookings/by-token/${token}/cancel`)).toBe('/site-api/bookings/by-token/[token]/cancel');
    expect(redactPath(`/site-api/bookings/by-token/${token}`)).toBe('/site-api/bookings/by-token/[token]');
    expect(redactPath(`/site-api/events/by-link/12.${token}/checkout`)).toBe('/site-api/events/by-link/[token]/checkout');
    expect(redactPath(`/site-api/news/12.${token}`)).toBe('/site-api/news/[token]');
    expect(redactPath('/site-api/sales/12/refunded')).toBe('/site-api/sales/12/refunded');
    expect(redactPath('/site-api/jobs/abc')).toBe('/site-api/jobs/abc');
  });
});
