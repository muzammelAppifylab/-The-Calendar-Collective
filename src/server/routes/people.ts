import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import {CORE, getAccess, SYSTEM_ROLES} from '../../platform/auth';
import {maskEmail} from '../../platform/auth/admin';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {AdminUser, Viewer} from '../../platform/types';

/**
 * `/site-api/people` (site:user:read): the People screen's search by NAME. The managed `GET /admin/users` finds one account
 * by its whole address, for the owner alone; this answers the same rows, for anybody who may see that list:
 *
 *   GET /people?name=&status=&staff=&before=
 *     name    part of the name, at most 80 characters; may be empty with `staff`
 *     staff   1: only people with a role beside the one every client gets (member), and the owner
 *     status  active | suspended
 *     before  keyset: the last id of the previous page
 *
 * An address is whole only for its own user and the owner, as in `/admin/users`, and the search never reads one.
 */

type Env = {Variables: {db: PrismaClient; viewer: Viewer}};

const PAGE = 25;
const NAME_MAX = 80;

export const peopleRoutes = new Hono<Env>().get(
  '/',
  validator('query', (value, c) => {
    const name = typeof value.name === 'string' ? value.name.trim().replace(/\s+/g, ' ') : '';
    const before = typeof value.before === 'string' && /^[1-9]\d{0,9}$/.test(value.before) ? Number(value.before) : null;
    const status = value.status === 'active' || value.status === 'suspended' ? value.status : null;
    const staff = value.staff === '1';
    if ((!name && !staff) || name.length > NAME_MAX) {
      const message = `Type part of a name, at most ${NAME_MAX} characters.`;
      return c.json({...problem('invalid_input', message), fields: {name: message}}, 422);
    }
    return {name, before, status, staff};
  }),
  withViewer,
  requireAuth,
  requirePermission(CORE.USER_READ),
  withDb,
  async c => {
    const {name, before, status, staff} = c.req.valid('query');
    const {roles} = await getAccess(c.req.raw);
    const owner = roles.includes('owner');
    const me = c.var.viewer.id;
    const where: Prisma.UserWhereInput = {
      // `\`, `%` and `_` match themselves.
      ...(name ? {name: {contains: name.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive'}} : {}),
      ...(staff ? {OR: [{platformOwnerId: {not: null}}, {roles: {some: {role: {slug: {not: SYSTEM_ROLES.MEMBER}}}}}]} : {}),
      ...(status ? {status} : {}),
      ...(before ? {id: {lt: before}} : {}),
    };
    const rows = await c.var.db.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        platformOwnerId: true,
        name: true,
        status: true,
        emailVerifiedAt: true,
        createdAt: true,
        lastLoginAt: true,
        totpEnabledAt: true,
        roles: {select: {role: {select: {slug: true}}}, take: 20},
      },
      orderBy: {id: 'desc'},
      take: PAGE + 1,
    });
    const users = rows.slice(0, PAGE).map(
      (row): AdminUser => ({
        id: row.id,
        // The owner's account holds only a placeholder address.
        email: row.platformOwnerId ? '' : owner || row.id === me ? row.email : maskEmail(row.email),
        platformOwner: row.platformOwnerId !== null,
        name: row.name,
        status: row.status,
        emailVerified: row.emailVerifiedAt !== null,
        roles: row.roles.map(r => r.role.slug),
        createdAt: row.createdAt.toISOString(),
        lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
        twoFactor: row.totpEnabledAt !== null,
      })
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json({users, nextBefore: rows.length > PAGE ? users.at(-1)!.id : null});
  }
);
