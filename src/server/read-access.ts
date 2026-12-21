import type {Context} from 'hono';
import {createMiddleware} from 'hono/factory';

import {permissionScope, requirePermission} from '../platform/guards';

/**
 * GETs of an admin screen: holders of the area's READ codename (`site:setup:read`, `site:webhook:read`) see every
 * row, read-only; everyone else needs its manage codename as before (`orOwn`: `_own` holders see their own rows).
 * WRITES never use these: they keep `requirePermission(manage)` and the manage scope, so a read codename widens
 * what someone sees, never what they change (tests/integration/demo-read-only.test.ts).
 *
 *   .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE, {orOwn: true}), …)
 *   const scope = await readScope(c, PERMISSIONS.SETUP_READ, PERMISSIONS.SCHEDULE_MANAGE); // 'all' | 'own' | 'none'
 */
export const requireReadOr = (read: string, manage: string, options: {orOwn?: boolean} = {}) => {
  const manageGuard = requirePermission(manage, options);
  return createMiddleware(async (c, next) => {
    if ((await permissionScope(c, read)) === 'all') return next();
    return manageGuard(c, next);
  });
};

/** How much a GET shows: every row with the read codename, else the manage codename's own scope. */
export async function readScope(c: Context, read: string, manage: string): Promise<'all' | 'own' | 'none'> {
  return (await permissionScope(c, read)) === 'all' ? 'all' : permissionScope(c, manage);
}
