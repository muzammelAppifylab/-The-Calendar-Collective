import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {openerPolicy} from '../src/server/opener-policy';

const of = (path: string) => openerPolicy(new URL(path, 'https://shop.example'));

describe('openerPolicy', () => {
  it('keeps the payment window a page opens', () => {
    expect(of('/book/massage/')).toBe('same-origin-allow-popups');
    expect(of('/checkout/?id=pcs_1')).toBe('same-origin-allow-popups');
  });

  it('lets the page inside the payment window answer the one that opened it', () => {
    expect(of('/thanks/?checkout=pcs_1')).toBe('unsafe-none');
    expect(of('/thanks-provider/?ref=3&checkout=ppc_3')).toBe('unsafe-none');
    expect(of('/book/massage/?checkout=pcs_1')).toBe('unsafe-none');
  });

  it('never opens up the dashboard, the account pages or the API', () => {
    for (const path of ['/dashboard/bookings?checkout=x', '/account/login/?checkout=x', '/portal/?checkout=x', '/site-api/me?checkout=x']) expect(of(path)).toBe('same-origin-allow-popups');
  });

  it('is the same on prerendered pages (public/_headers)', () => {
    expect(readFileSync(new URL('../public/_headers', import.meta.url), 'utf8')).toContain(`Cross-Origin-Opener-Policy: ${of('/')}\n`);
  });
});
