import {createMiddleware} from 'hono/factory';

import {deviceIdHash, deviceIdOf, isTokenClient} from './bearer';
import {ACCESS_TOKEN_TTL_SECONDS} from './jwt';
import type {Env, TokenClient} from './kit';

/**
 * The part of a phone app's sign-in (`token.ts`) that turns a sign-in route's answer into tokens.
 * No database and no platform imports, so it runs as is in the Workers runtime tests
 * (`tests/workerd-token.test.ts`).
 */

const problem = (error: string, message: string) => ({error, message});

export const DEVICE_REQUIRED = problem('device_required', 'Send this app install\'s id in the X-Device-Id header (16 to 128 letters, digits, "-" or "_").');
const SIGNED_OUT = problem('signed_out', 'Sign in again.');
const OWNER_ACCOUNT = problem('owner_account', 'The owner opens the admin from the dashboard. Sign in with another account.');

export const tokenBody = (issued: {accessToken: string; refreshToken: string}) => ({
  accessToken: issued.accessToken,
  refreshToken: issued.refreshToken,
  tokenType: 'Bearer' as const,
  expiresIn: ACCESS_TOKEN_TTL_SECONDS,
});

/**
 * Wraps a sign-in route (login, two-step, code, sign-up code) so it serves an app: `startSession`
 * binds the session to this install and leaves the tokens here instead of setting cookies; this
 * adds them to the route's own answer and drops every `Set-Cookie`.
 */
export const asTokenClient = createMiddleware<Env>(async (c, next) => {
  const deviceId = deviceIdOf(c.req.raw);
  if (!deviceId) return c.json(DEVICE_REQUIRED, 400);
  const client: TokenClient = {deviceIdHash: await deviceIdHash(deviceId)};
  c.set('tokenClient', client);
  await next();

  try {
    // Hono copies the old answer's headers onto a new one: no cookie, no stale length.
    c.res.headers.delete('set-cookie');
    c.res.headers.delete('content-length');
  } catch {
    // An immutable response carries no cookies of ours.
  }
  if (client.refused === 'owner_account') {
    c.res = new Response(JSON.stringify(OWNER_ACCOUNT), {status: 403, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});
    return;
  }
  const {status} = c.res;
  if (status < 200 || status >= 300 || status === 202) return;
  if (!client.issued) {
    // The account's sessions ended while this sign-in was checked: sign in again.
    c.res = new Response(JSON.stringify(SIGNED_OUT), {status: 401, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});
    return;
  }
  const answer = (await c.res.clone().json().catch(() => ({}))) as Record<string, unknown>;
  // `next` is where a browser goes after signing in: nothing for an app.
  delete answer.next;
  c.res = new Response(JSON.stringify({...answer, ...tokenBody(client.issued)}), {
    status,
    headers: {'content-type': 'application/json', 'cache-control': 'no-store'},
  });
});


/**
 * A signed-in route that starts a new session (change password): served as `asTokenClient` when an app
 * calls it, so the app gets its new tokens back instead of cookies it never keeps.
 */
export const asTokenClientIfApp = createMiddleware<Env>(async (c, next) =>
  isTokenClient(c.req.raw) ? asTokenClient(c, next) : next()
);
