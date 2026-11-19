import {createMiddleware} from 'hono/factory';

import {getAccess} from '../platform/auth';
import {problem} from '../platform/guards';
import type {Viewer} from '../platform/types';

/** The store preview's read-only demo admin (`prisma/demo-login.sql`, docs/agent/store-apps.md). */
export const DEMO_ROLE = 'demo-read-only';

/**
 * Refuses the demo role on a write that only needs "signed in" (booking, cancelling your own booking, starting a
 * checkout): those have no write permission for the demo role to lack. Put it after `withViewer`.
 */
export const refuseDemo = createMiddleware<{Variables: {viewer: Viewer}}>(async (c, next) => {
  if (c.var.viewer.state === 'user') {
    const {roles} = await getAccess(c.req.raw);
    if (roles.includes(DEMO_ROLE)) return c.json(problem('forbidden', 'The demo account is read-only.'), 403);
  }
  await next();
});
