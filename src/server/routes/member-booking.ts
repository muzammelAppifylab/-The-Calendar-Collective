import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {memberRulesOf, type MyMembership} from '../../lib/members';
import {requireAuth, withDb, withViewer} from '../../platform/guards';
import {memberPlanChoices, memberSelect, membershipFor, visitsLeft} from '../member-booking';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';

/**
 * Services for members (src/server/member-booking.ts, docs/API.md "Members").
 *
 *   GET /site-api/member-booking/mine?appointment=<slug>   what the visitor's own membership gives them there
 *   GET /site-api/member-booking/plans                     staff: the memberships a service can name
 */
const mineQuery = validator('query', value => ({appointment: typeof value.appointment === 'string' ? value.appointment.slice(0, 120) : ''}));

export const memberBookingRoutes = new Hono()
  .get('/mine', mineQuery, withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    const slug = c.req.valid('query').appointment;
    const row = await db.appointment.findFirst({where: {slug, status: 'LIVE'}, select: {id: true, ...memberSelect}});
    const rules = row && memberRulesOf(row);
    // The same answer for a service that isn't there: it tells nobody that one exists.
    const mine = rules ? await membershipFor(db, c.var.viewer, row.id) : null;
    const answer: MyMembership = {member: mine !== null, included: mine && rules?.free ? {left: visitsLeft(rules, mine.used)} : null};
    return c.json(answer);
  })

  .get('/plans', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => c.json(await memberPlanChoices(c.var.db, c.req.url)));
