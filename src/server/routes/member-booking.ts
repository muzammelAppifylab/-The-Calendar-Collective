import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {memberRulesOf, type MyMembership} from '../../lib/members';
import {requireAuth, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {LISTED} from '../listed-services';
import {memberFrom, memberPlanChoices, memberSelect, membershipFor, visitsLeft} from '../member-booking';
import {membershipCards} from '../member-cards';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';

/**
 * Services for members (src/server/member-booking.ts, docs/API.md "Members").
 *
 *   GET /site-api/member-booking/mine?appointment=<slug>   what the visitor's own membership gives them there
 *   GET /site-api/member-booking/memberships               the visitor's own memberships: status, date, visits left
 *   GET /site-api/member-booking/plans                     staff (services or payments): the memberships on sale
 */
const mineQuery = validator('query', value => ({appointment: typeof value.appointment === 'string' ? value.appointment.slice(0, 120) : ''}));

/** The Payments screen lists them too, so whoever sees that may read them; else whoever sees services. */
const seesServices = requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true});
const seesPlans = createMiddleware(async (c, next) => ((await can(c, PERMISSIONS.PAYMENTS_VIEW)) || (await can(c, PERMISSIONS.PAYMENTS_MANAGE)) ? next() : seesServices(c, next)));

export const memberBookingRoutes = new Hono()
  .get('/mine', mineQuery, withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    const slug = c.req.valid('query').appointment;
    const row = await db.appointment.findFirst({where: {slug, status: 'LIVE'}, select: {id: true, ...memberSelect}});
    const rules = row && memberRulesOf(row);
    // The same answer for a service that isn't there: it tells nobody that one exists.
    const mine = rules ? await membershipFor(db, c.var.viewer, row.id) : null;
    const answer: MyMembership = {member: mine !== null, included: mine && rules?.free ? {left: visitsLeft(rules, mine.used)} : null, ...(mine && rules?.free && rules.visits !== null ? {until: mine.until} : {})};
    return c.json(answer);
  })

  .get('/memberships', withViewer, requireAuth, withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({memberships: await membershipCards(c.var.db, c.req.url, memberFrom(c.var.viewer), null, LISTED)});
  })

  .get('/plans', withViewer, requireAuth, seesPlans, withDb, async c => c.json(await memberPlanChoices(c.var.db, c.req.url)));
