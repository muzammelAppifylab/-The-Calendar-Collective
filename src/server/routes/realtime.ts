import {Hono} from 'hono';

import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {connectionToken} from '../../platform/realtime';
import {hostChannel, requestChannel, requestIdOf} from '../connect';
import {PERMISSIONS} from '../permissions';

/** A token for one channel (docs/agent/realtime.md); null: no Realtime pack, or it doesn't answer. The page then asks by itself. */
async function tokenFor(requestUrl: string, sub: string, channel: string): Promise<{token: string} | null> {
  const made = await connectionToken(requestUrl, {sub, channels: [channel], ttlSeconds: 3600}).catch(() => null);
  return made?.ok ? {token: made.token} : null;
}

const OFF = problem('not_enabled', 'Live updates are off for this site.');

/**
 * Live updates for the dashboard (docs/API.md).
 *
 *   POST /site-api/realtime/token          {token} for the viewer's own channel ("somebody wants to talk now"); 404 while Realtime is off
 *   POST /site-api/realtime/connect/:ref   {token} for one "Talk now" waiting page, by its own signed link
 *
 * Mounted before `csrf` (app.ts): the platform's browser half asks with a plain `fetch`. They change nothing, `sameOrigin`
 * has let the request in, and another site can't read the answer.
 */
export const realtimeRoutes = new Hono().post('/token', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
  c.header('Cache-Control', 'private, no-store');
  const me = c.var.viewer.id!;
  const made = await tokenFor(c.req.url, `user-${me}`, hostChannel(me));
  return made ? c.json(made) : c.json(OFF, 404);
})

  .post('/connect/:ref', async c => {
    c.header('Cache-Control', 'private, no-store');
    const id = await requestIdOf(c.req.param('ref'));
    const made = id && (await tokenFor(c.req.url, `request-${id}`, requestChannel(id)));
    return made ? c.json(made) : c.json(OFF, 404);
  });
