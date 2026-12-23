import {Hono} from 'hono';

import {problem, withAuthCore} from '../guards';
import {audit} from './audit';
import {deviceIdHash, deviceIdOf} from './bearer';
import {signAccessToken} from './jwt';
import {body, type Env, keysFor, settledSessionVersion, text} from './kit';
import {revokeByToken, rotate} from './refresh';
import {refreshStore} from './store';
import {DEVICE_REQUIRED, tokenBody} from './token-client';


/**
 * Sign-in for a PHONE APP (docs/agent/mobile-api.md): the same accounts, the same checks, the
 * same rate limits as the browser's sign-in, with the session handed back as tokens instead of
 * cookies. Every call sends `X-Device-Id` (the app install's random id); the refresh token works
 * only with that id.
 *
 *   POST /token                {email, password}   → tokens, or 202 {twoFactor, challenge}
 *   POST /token/two-factor     {challenge, code}   → tokens (the second step)
 *   POST /token/code           {email}             emails a 6-digit code (as /code)
 *   POST /token/code/verify    {email, code}       → tokens, or 202 {twoFactor, challenge}
 *   POST /token/register/verify {email, code}      the sign-up code → the account, and tokens
 *   POST /token/refresh        {refreshToken}      → new tokens (the old refresh token is used up)
 *   POST /token/revoke         {refreshToken}      signs this app install out
 *
 * Tokens: `{accessToken, refreshToken, tokenType: 'Bearer', expiresIn}`. The access token lasts
 * 10 minutes and goes in `Authorization: Bearer`; the refresh token rotates on every use, and a
 * used one coming back ends the sign-in (`refresh.ts`). Only their hashes are stored. A token
 * never makes the site's owner: the owner comes only from "View as admin" in the dashboard.
 */

const SIGNED_OUT = problem('signed_out', 'Sign in again.');

const refreshBody = body((v, c) => {
  const refreshToken = text(v.refreshToken, 64);
  return /^[A-Za-z0-9_-]{43}$/.test(refreshToken) ? {refreshToken} : c.json(SIGNED_OUT, 401);
});

/** `/token/refresh` and `/token/revoke`. The sign-in routes add `/token…` next to their own paths. */
export function tokenRoutes() {
  return new Hono<Env>()
    .post('/token/refresh', refreshBody, withAuthCore, async c => {
      const deviceId = deviceIdOf(c.req.raw);
      if (!deviceId) return c.json(DEVICE_REQUIRED, 400);
      const db = c.var.db;
      const store = refreshStore(db);
      const {ipHash} = await keysFor(c, null);
      const hash = await deviceIdHash(deviceId);
      const result = await rotate(store, c.req.valid('json').refreshToken, {
        userAgent: c.req.header('user-agent') ?? null,
        ipHash,
        deviceIdHash: hash,
      });
      if (result.kind === 'race') {
        // Another call from this app refreshed a moment ago: it holds the new tokens.
        return c.json(problem('refresh_race', 'Already refreshed. Use the newest tokens and retry.'), 409);
      }
      if (result.kind === 'reuse') {
        await audit(db, {actorUserId: null, action: 'refresh_reuse_detected', target: ['user', result.userId], ipHash, meta: {family: result.familyId}});
      }
      if (result.kind !== 'ok') return c.json(SIGNED_OUT, 401);

      // An `endAccess` may have been running while the new token went in: wait for it, then look again.
      await settledSessionVersion(db, result.userId);
      if (await store.familyRevoked(result.familyId)) {
        await store.revokeFamily(result.familyId, new Date(), 'password');
        return c.json(SIGNED_OUT, 401);
      }
      const user = await db.user.findUnique({
        where: {id: result.userId},
        select: {id: true, status: true, sessionVersion: true, platformOwnerId: true},
      });
      // An app's sign-in never belongs to the owner; one that somehow did ends here.
      if (!user || user.status !== 'active' || user.platformOwnerId) {
        await store.revokeFamily(result.familyId, new Date(), 'suspended');
        return c.json(SIGNED_OUT, 401);
      }
      const accessToken = await signAccessToken(c.var.secret, {userId: user.id, familyId: result.familyId, sessionVersion: user.sessionVersion});
      return c.json({ok: true, ...tokenBody({accessToken, refreshToken: result.token})});
    })

    .post('/token/revoke', refreshBody, withAuthCore, async c => {
      const deviceId = deviceIdOf(c.req.raw);
      if (!deviceId) return c.json(DEVICE_REQUIRED, 400);
      // The same answer whatever the token was: signing out never tells anything.
      await revokeByToken(refreshStore(c.var.db), c.req.valid('json').refreshToken, new Date(), {deviceIdHash: await deviceIdHash(deviceId)});
      return c.json({ok: true});
    });
}
