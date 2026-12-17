import {config} from '../config';
import {getDb} from '../db';
import {scoped} from '../request-scope';
import type {Access, Viewer} from '../types';
import {bearerOf, deviceIdHash, deviceIdOf, isTokenClient} from './bearer';
import {SYSTEM_ROLES} from './codenames';
import {ACCESS_COOKIE, cookieName, readCookie, REFRESH_COOKIE} from './cookies';
import {reconcileOwnerSeat} from './owner-seat';
import {verifyAccessToken} from './jwt';

/**
 * WHO IS VISITING, from this site's own auth cookies. Once per request
 * (`request-scope.ts`): the layout, the page and every in-process Site API
 * call share the answer.
 *
 *   no auth cookie                → guest      (no crypto, no query)
 *   refresh cookie only           → returning  (the browser refreshes once)
 *   access JWT fails / expired    → returning when a refresh cookie is there, else guest
 *   JWT ok → a primary-key read of the user AND an indexed read of the
 *   token's sign-in (`sid`, its refresh family), in parallel:
 *     missing, suspended, or `session_version` ≠ the token's `sv` → guest
 *     that sign-in revoked (signed out on this device, reuse)  → returning
 *                                                    (the refresh then fails)
 *     otherwise                   → user
 *
 * Re-reading on every authenticated request is what makes a suspension, a
 * password change, "sign out everywhere" or signing out on ONE device take
 * effect at once instead of when the 10-minute token expires.
 *
 * A phone app (`Authorization: Bearer`, `bearer.ts`) is read from its token
 * ONLY, never from cookies, with the same checks, and its token must belong to
 * an app's sign-in (`/site-api/auth/token`). An expired token → `returning`
 * (the app refreshes once). A token never makes the site's owner.
 *
 * Never keep a viewer in a module variable, never trust a user id, role or
 * permission sent by the browser.
 */

export const GUEST: Viewer = {state: 'guest', id: null, name: null, email: null, emailVerified: false};
const RETURNING: Viewer = {...GUEST, state: 'returning'};
const NO_ACCESS: Access = {roles: [], permissions: []};

export function getViewer(request: Request): Promise<Viewer> {
  return scoped('viewer', () => resolveViewer(request));
}

async function resolveViewer(request: Request): Promise<Viewer> {
  if (isTokenClient(request)) return resolveBearer(request);
  const header = request.headers.get('cookie');
  const access = readCookie(header, cookieName(ACCESS_COOKIE, request.url));
  const refresh = readCookie(header, cookieName(REFRESH_COOKIE, request.url));
  if (!access && !refresh) return GUEST;
  if (!access) return RETURNING;

  const secret = config.jwtSecret;
  const db = getDb();
  if (!secret || !db) return GUEST;

  const verified = await verifyAccessToken(secret, access);
  if (!verified.ok) return refresh ? RETURNING : GUEST;

  const userId = Number(verified.claims.sub);
  const [user, signIn] = await Promise.all([
    db.user.findUnique({
      where: {id: userId},
      select: {id: true, name: true, email: true, platformOwnerId: true, status: true, emailVerifiedAt: true, sessionVersion: true},
    }),
    // A sign-in is live while its family has a token nobody revoked (`@@index([familyId])`).
    db.refreshToken.findFirst({
      where: {familyId: verified.claims.sid, userId, revokedAt: null},
      select: {id: true},
    }),
  ]);
  if (!user || user.status !== 'active' || user.sessionVersion !== verified.claims.sv) return GUEST;
  if (!signIn) return refresh ? RETURNING : GUEST;

  return {
    state: 'user',
    id: user.id,
    name: user.name,
    // The owner's account holds only a placeholder address: nothing to show.
    email: user.platformOwnerId ? '' : user.email,
    emailVerified: user.emailVerifiedAt !== null,
    platformOwner: user.platformOwnerId !== null,
  };
}

async function resolveBearer(request: Request): Promise<Viewer> {
  const token = bearerOf(request);
  if (!token) return GUEST;
  const secret = config.jwtSecret;
  const db = getDb();
  if (!secret || !db) return GUEST;

  const verified = await verifyAccessToken(secret, token);
  if (!verified.ok) return verified.reason === 'expired' ? RETURNING : GUEST;

  const userId = Number(verified.claims.sub);
  // A bearer token is bound to the app install it was issued to: no `X-Device-Id` (or a malformed one),
  // no viewer. Never skipped, so a token copied off a phone is useless without that install's id.
  const deviceId = deviceIdOf(request);
  if (!deviceId) return GUEST;
  const [user, signIn] = await Promise.all([
    db.user.findUnique({
      where: {id: userId},
      select: {id: true, name: true, email: true, platformOwnerId: true, status: true, emailVerifiedAt: true, sessionVersion: true},
    }),
    // Only an APP's sign-in (bound to a device): a browser's cookie token is not a bearer token.
    db.refreshToken.findFirst({
      where: {familyId: verified.claims.sid, userId, revokedAt: null, deviceIdHash: {not: null}},
      select: {deviceIdHash: true},
    }),
  ]);
  if (!user || user.status !== 'active' || user.sessionVersion !== verified.claims.sv) return GUEST;
  // The owner comes only from "View as admin" in the dashboard, never through a token.
  if (user.platformOwnerId) return GUEST;
  if (!signIn) return GUEST;
  // Sent from another install than the one it was issued to: not this app's token.
  if (signIn.deviceIdHash !== (await deviceIdHash(deviceId))) return GUEST;

  return {
    state: 'user',
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerifiedAt !== null,
    platformOwner: false,
    token: true,
  };
}

/**
 * The viewer's roles and every codename they grant, once per request. One
 * bounded query over `user_roles → roles → role_permissions → permissions`.
 */
export function getAccess(request: Request): Promise<Access> {
  return scoped('access', async () => {
    const viewer = await getViewer(request);
    const db = getDb();
    if (viewer.state !== 'user' || !db) return NO_ACCESS;
    // After a deploy that changed the owner list, a previous owner loses `owner` before this read.
    await reconcileOwnerSeat(db);
    const rows = await db.userRole.findMany({
      // A token never carries `owner` (owner only comes from "View as admin"), whatever the rows say.
      where: {userId: viewer.id!, ...(viewer.token ? {role: {slug: {not: SYSTEM_ROLES.OWNER}}} : {})},
      select: {
        role: {
          select: {
            slug: true,
            permissions: {select: {permission: {select: {codename: true}}}, take: 500},
          },
        },
      },
      take: 50,
    });
    const permissions = new Set<string>();
    for (const row of rows) for (const grant of row.role.permissions) permissions.add(grant.permission.codename);
    return {roles: rows.map(row => row.role.slug), permissions: [...permissions]};
  });
}
