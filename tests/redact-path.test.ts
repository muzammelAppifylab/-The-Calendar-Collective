import {describe, expect, it} from 'vitest';

import {redactPath} from '../src/server/app';

describe('redactPath', () => {
  it('never logs a manage token', () => {
    const token = 'A'.repeat(43);
    expect(redactPath(`/site-api/bookings/by-token/${token}/cancel`)).toBe('/site-api/bookings/by-token/[token]/cancel');
    expect(redactPath(`/site-api/bookings/by-token/${token}`)).toBe('/site-api/bookings/by-token/[token]');
    expect(redactPath(`/site-api/pay/12.${token}/checkout`)).toBe('/site-api/pay/[token]/checkout');
    expect(redactPath(`/site-api/news/12.${token}`)).toBe('/site-api/news/[token]');
    expect(redactPath('/site-api/pay-links/12')).toBe('/site-api/pay-links/12');
    expect(redactPath('/site-api/jobs/abc')).toBe('/site-api/jobs/abc');
  });
});
