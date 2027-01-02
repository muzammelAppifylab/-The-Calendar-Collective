import {Hono} from 'hono';

import type {ComboChoice} from '../../lib/combos';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {comboWhere} from '../combo-settings';
import {PERMISSIONS} from '../permissions';
import {readReachOf, servicesOfHostSeen} from '../reach';
import {requireReadOr} from '../read-access';
import {hostQuery, limitsHost} from './appointments';

/** `GET /site-api/combos?hostId=`: a host's services that may be combined with one another (`chains.ts`), for the service form. */
export const comboRoutes = new Hono().get('/', hostQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
  const hostId = await limitsHost(c, c.var.db, c.req.valid('query').hostId, true);
  if (!hostId) return c.json(problem('not_found', 'No such host.'), 404);
  const rows = await c.var.db.appointment.findMany({where: {AND: [comboWhere(hostId, 0), servicesOfHostSeen(await readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE), hostId)]}, select: {id: true, title: true, durationMin: true, status: true, approval: true, offerTimes: true, requireAccount: true}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: 100});
  c.header('Cache-Control', 'private, no-store');
  return c.json({services: rows.map((r): ComboChoice => ({id: r.id, title: r.title, durationMin: r.durationMin, live: r.status === 'LIVE', asks: r.approval !== 'OFF' || r.offerTimes > 0, requireAccount: r.requireAccount}))});
});
