import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {ContactMemberships} from '../../lib/members';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {handleOf} from '../contact-queries';
import {contactScope, findPerson} from '../contact-store';
import {refuseDemo} from '../demo-guard';
import type {Member} from '../member-booking';
import {correctVisits, membershipCards} from '../member-cards';
import {PERMISSIONS} from '../permissions';
import {serviceSql} from '../reach';

/**
 * A person's membership on their contact card (docs/API.md "Members").
 *
 *   GET  /site-api/contacts/:id/memberships                      whoever may see the person; `_own`: only of the services they host
 *   POST /site-api/contacts/:id/memberships/:membership/visits   `site:payments:manage` (as for packages): {serviceId, visits: 1 | -1}
 */
const idOf = (value: unknown): number => (/^[1-9]\d{0,8}$/.test(String(value)) ? Number(value) : 0);

const visitsBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const serviceId = typeof v.serviceId === 'number' ? idOf(v.serviceId) : 0;
  if (!serviceId || (v.visits !== 1 && v.visits !== -1)) return c.json({...problem('invalid_input', 'Add or take one visit of one service.'), fields: {visits: 'Add or take one visit of one service.'}}, 422);
  return {serviceId, visits: v.visits as 1 | -1};
});

/** The person of `:id` as the viewer may see them, with the account they book with. */
async function holderOf(c: Context, db: PrismaClient) {
  const handle = handleOf(c.req.param('id') ?? '');
  if (!handle) return null;
  const scope = await contactScope(c, PERMISSIONS.BOOKING_READ);
  const person = await findPerson(db, handle, scope);
  if (!person) return null;
  const address = person.email?.toLowerCase() ?? null;
  const account = person.userId || address ? await db.user.findFirst({where: person.userId ? {id: person.userId} : {email: address!}, select: {id: true, email: true, emailVerifiedAt: true}}) : null;
  const who: Member | null = account ? {id: account.id, email: account.emailVerifiedAt ? account.email.toLowerCase() : null} : null;
  return {who, address, services: serviceSql(scope.reach)};
}

const cardsOf = async (c: Context, db: PrismaClient, p: NonNullable<Awaited<ReturnType<typeof holderOf>>>): Promise<ContactMemberships> => {
  const [memberships, sold, canCorrect] = await Promise.all([
    membershipCards(db, c.req.url, p.who, p.address, p.services),
    db.appointment.findFirst({where: {OR: [{membersOnly: true}, {memberFree: true}]}, select: {id: true}}),
    can(c, PERMISSIONS.PAYMENTS_MANAGE),
  ]);
  return {memberships: memberships.map(({subscriptionId: _, ...m}) => m), offered: sold !== null, canCorrect};
};

export const contactMembershipRoutes = new Hono()
  .get('/:id/memberships', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const person = await holderOf(c, c.var.db);
    return person ? c.json(await cardsOf(c, c.var.db, person)) : c.json(problem('not_found', 'No such contact.'), 404);
  })

  .post('/:id/memberships/:membership{[0-9]+}/visits', visitsBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const {serviceId, visits} = c.req.valid('json');
    const membership = idOf(c.req.param('membership'));
    const person = await holderOf(c, db);
    if (!person) return c.json(problem('not_found', 'No such contact.'), 404);
    if (!membership || !person.who || !(await correctVisits(db, membership, person.who, serviceId, visits, person.services))) {
      return c.json(problem('not_allowed', visits < 0 ? 'There is no visit left to take in this billing period.' : 'No visit could be added. Reload the page and look at the membership again.'), 409);
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'membership_corrected', target: ['membership', membership], meta: {visits, service: serviceId}});
    return c.json(await cardsOf(c, db, person));
  });
