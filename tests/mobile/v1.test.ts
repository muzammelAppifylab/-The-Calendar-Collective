import {describe, expect, it} from 'vitest';

import {mobileRoutes} from '../../src/server/mobile';

/**
 * Version 1 of the phone app's API (src/server/mobile/v1/, docs/api-contract-mobile-v1.md). Signed-in
 * routes are covered against a real database in tests/integration/app-token.test.ts.
 */
const call = (path: string, headers: Record<string, string> = {}) =>
  mobileRoutes.request(path, {headers: {'x-device-id': 'device-aaaaaaaaaaaaaaaa', ...headers}});

describe('phone app API v1', () => {
  it('GET /v1/status answers what the app said about itself, privately', async () => {
    const res = await call('/v1/status', {'x-app-version': '1.4.0+12', 'x-app-platform': 'Android'});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ok: true, apiVersion: 'v1', appVersion: '1.4.0+12', platform: 'android'});
    expect(res.headers.get('x-api-version')).toBe('v1');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('a malformed app version or platform is null, never echoed', async () => {
    const res = await call('/v1/status', {'x-app-version': '<script>', 'x-app-platform': 'a b'});
    expect(await res.json()).toMatchObject({appVersion: null, platform: null});
  });

  it('GET /v1/me without a sign-in is 401 signed_out', async () => {
    const res = await call('/v1/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({error: 'signed_out'});
  });

  it('an unknown version is not served', async () => {
    expect((await call('/v0/status')).status).toBe(404);
    expect((await call('/v9/status')).status).toBe(404);
  });
});
