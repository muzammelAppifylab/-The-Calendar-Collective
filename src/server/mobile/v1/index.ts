import {mobileVersion} from '../../../platform/mobile-api';
import {requireAuth, withViewer} from '../../../platform/guards';

/**
 * Version 1 of the phone app's API: `/site-api/mobile/v1/*`. Contract: `docs/api-contract-mobile-v1.md`.
 *
 *   GET /status   the app can reach this backend; echoes what it said about itself
 *   GET /me       the signed-in person (`Authorization: Bearer`, the platform's sign-in)
 *
 * Add a feature as `./<name>.ts` (a `new Hono<MobileEnv>()`) and one `.route('/<name>', …)` line below.
 * Reuse the website's code by importing it (a service in `src/server/services/`, a helper in `src/lib/`);
 * never its routes, and never change the website's code from here. Same guards, validation and queries as any route (`site-api.md`).
 */
export const v1 = mobileVersion('v1')
  .get('/status', c => {
    const app = c.var.appClient;
    return c.json({ok: true, apiVersion: app.apiVersion, appVersion: app.appVersion, platform: app.platform});
  })
  .get('/me', withViewer, requireAuth, c => {
    const {id, name, email, emailVerified} = c.var.viewer;
    return c.json({user: {id, name, email, emailVerified}});
  });
