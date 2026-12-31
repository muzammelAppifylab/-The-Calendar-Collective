import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {audit, canDelegate, CORE, getAccess, grants, normalizeEmail, SYSTEM_ROLES} from '../../platform/auth';
import {randomBytes, sha256Hex, toBase64Url} from '../../platform/auth/encoding';
import {subjectHash} from '../../platform/auth/keys';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, requireVerified, withAuthCore, withViewer} from '../../platform/guards';

/**
 * Who has a role, and invitations to it (the Roles screen). Role CRUD and the Users screen live in the
 * managed `/site-api/admin/*`; this adds what they lack.
 *
 *   GET    /:slug/members?before=          site:role:read   people with the role (names only)
 *   POST   /:slug/members  {userId}        site:user:update give the role to someone
 *   DELETE /:slug/members/:userId          site:user:update take it away
 *   GET    /:slug/invites                  site:role:read   pending invitations (masked address)
 *   POST   /:slug/invites  {email}         site:user:update create one: the one-time link comes back ONCE
 *   DELETE /invites/:id                    site:user:update revoke one
 *   POST   /invites/accept {token}         signed in + verified: take the role the link names
 *
 * Same anti-escalation as the admin API: you only give, take or act on access you hold yourself,
 * `owner` is never handed out here, nobody gives themselves a role. An invitation stores only the
 * token's SHA-256 and a keyed hash of the address (never the address); accepting needs the
 * signed-in account whose verified address matches, so a leaked link alone grants nothing. Whoever
 * invited must still be active and able to give the role as it is NOW: their leaving ends their invitations.
 */

type Env = {Variables: {db: PrismaClient; secret: string; viewer: import('../../platform/types').Viewer}};

const PAGE = 25;
const MAX_PENDING = 50;
const INVITE_HOURS = 7 * 24;
const SLUG_RE = /^[a-z][a-z0-9-]{1,47}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;

const idOf = (value: string) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const forbidden = (c: import('hono').Context, message: string) => c.json(problem('forbidden', message), 403);
const notFound = (c: import('hono').Context, message = 'No such role.') => c.json(problem('not_found', message), 404);
const OWNER_IS_MANAGED = 'The site owner role comes from the dashboard, and is not given here.';

const maskEmail = (email: string) => {
  const at = email.lastIndexOf('@');
  return at <= 0 ? '•••' : `${email[0]}•••${email.slice(at)}`.slice(0, 80);
};

/** The role (by slug) with the codenames it grants. */
async function loadRole(db: PrismaClient, slug: string) {
  if (!SLUG_RE.test(slug)) return null;
  const role = await db.role.findUnique({
    where: {slug},
    select: {id: true, slug: true, name: true, permissions: {select: {permission: {select: {codename: true}}}, take: 500}},
  });
  return role && {id: role.id, slug: role.slug, name: role.name, codenames: role.permissions.map(p => p.permission.codename)};
}

async function permissionsOfUser(db: PrismaClient, userId: number): Promise<Set<string>> {
  const rows = await db.userRole.findMany({
    where: {userId},
    select: {role: {select: {permissions: {select: {permission: {select: {codename: true}}}, take: 500}}}},
    take: 50,
  });
  return new Set(rows.flatMap(r => r.role.permissions.map(p => p.permission.codename)));
}

/** Whoever invited could still give this role now: an active account that may, with everything the role holds today. */
async function inviterStillMay(db: PrismaClient, invitedBy: number | null, codenames: string[]): Promise<boolean> {
  if (!invitedBy) return false;
  const [inviter, permissions] = await Promise.all([db.user.findFirst({where: {id: invitedBy, status: 'active'}, select: {id: true}}), permissionsOfUser(db, invitedBy)]);
  return inviter !== null && grants(permissions, CORE.USER_UPDATE) && canDelegate(permissions, codenames);
}

const held = async (c: import('hono').Context) => new Set((await getAccess(c.req.raw)).permissions);

/** The actor may hand out / take away this role (every permission in it is theirs). */
function mayManageRole(actor: Set<string>, role: {slug: string; codenames: string[]}) {
  if (role.slug === SYSTEM_ROLES.OWNER) return OWNER_IS_MANAGED;
  if (!canDelegate(actor, role.codenames)) return `You cannot give or remove the “${role.slug}” role.`;
  return null;
}

const ipHash = (c: import('hono').Context<Env>) =>
  subjectHash(c.var.secret, 'ip', c.req.header('cf-connecting-ip') ?? 'local');

export const roleAccessRoutes = new Hono<Env>()
  // ------------------------------------------------------------------ members
  .get(
    '/:slug/members',
    validator('query', v => ({before: typeof v.before === 'string' ? v.before : ''})),
    withViewer,
    requireAuth,
    requirePermission(CORE.ROLE_READ),
    withAuthCore,
    async c => {
      const role = await loadRole(c.var.db, c.req.param('slug'));
      if (!role) return notFound(c);
      const before = idOf(c.req.valid('query').before);
      const rows = await c.var.db.userRole.findMany({
        where: {roleId: role.id, ...(before ? {userId: {lt: before}} : {})},
        select: {userId: true, createdAt: true, user: {select: {name: true, status: true, platformOwnerId: true}}},
        orderBy: {userId: 'desc'},
        take: PAGE + 1,
      });
      const page = rows.slice(0, PAGE);
      return c.json({
        members: page.map(r => ({
          id: r.userId,
          name: r.user.name,
          suspended: r.user.status !== 'active',
          platformOwner: r.user.platformOwnerId !== null,
          self: r.userId === c.var.viewer.id,
          since: r.createdAt.toISOString(),
        })),
        nextBefore: rows.length > PAGE ? page.at(-1)!.userId : null,
      });
    }
  )

  .post(
    '/:slug/members',
    validator('json', (v, c) => {
      const userId = Number((v as {userId?: unknown} | null)?.userId);
      return Number.isSafeInteger(userId) && userId > 0 ? {userId} : c.json(problem('invalid_input', 'Pick a person.'), 422);
    }),
    withViewer,
    requireAuth,
    requirePermission(CORE.USER_UPDATE),
    withAuthCore,
    async c => {
      const db = c.var.db;
      const {userId} = c.req.valid('json');
      const role = await loadRole(db, c.req.param('slug'));
      if (!role) return notFound(c);
      const actor = await held(c);
      const blocked = mayManageRole(actor, role);
      if (blocked) return forbidden(c, blocked);
      if (userId === c.var.viewer.id) return forbidden(c, 'You cannot give yourself a role.');
      const target = await db.user.findUnique({where: {id: userId}, select: {id: true, platformOwnerId: true}});
      if (!target) return notFound(c, 'No such user.');
      if (target.platformOwnerId) return forbidden(c, 'The site owner is not changed here.');
      if (!canDelegate(actor, await permissionsOfUser(db, userId))) {
        return forbidden(c, 'You cannot change someone with more access than you.');
      }
      await db.userRole.createMany({data: [{userId, roleId: role.id, grantedBy: c.var.viewer.id}], skipDuplicates: true});
      await audit(db, {
        actorUserId: c.var.viewer.id,
        action: 'user_roles_changed',
        target: ['user', userId],
        ipHash: await ipHash(c),
        meta: {added: [role.slug], removed: []},
      });
      return c.json({ok: true});
    }
  )

  .delete('/:slug/members/:userId', withViewer, requireAuth, requirePermission(CORE.USER_UPDATE), withAuthCore, async c => {
    const db = c.var.db;
    const userId = idOf(c.req.param('userId'));
    const role = await loadRole(db, c.req.param('slug'));
    if (!role || !userId) return notFound(c);
    const actor = await held(c);
    const blocked = mayManageRole(actor, role);
    if (blocked) return forbidden(c, blocked);
    const target = await db.user.findUnique({where: {id: userId}, select: {id: true, platformOwnerId: true}});
    if (!target) return notFound(c, 'No such user.');
    if (target.platformOwnerId) return forbidden(c, 'The site owner is not changed here.');
    // Lowering your own access is allowed; acting on someone who out-ranks you is not.
    if (userId !== c.var.viewer.id && !canDelegate(actor, await permissionsOfUser(db, userId))) {
      return forbidden(c, 'You cannot change someone with more access than you.');
    }
    const {count} = await db.userRole.deleteMany({where: {userId, roleId: role.id}});
    if (count) {
      await audit(db, {
        actorUserId: c.var.viewer.id,
        action: 'user_roles_changed',
        target: ['user', userId],
        ipHash: await ipHash(c),
        meta: {added: [], removed: [role.slug]},
      });
    }
    return c.json({ok: true});
  })

  // ------------------------------------------------------------------ invitations
  // Every open invitation across roles (the Users screen's "Invitations" tab). Address masked, bounded.
  .get('/invites', withViewer, requireAuth, requirePermission(CORE.ROLE_READ), withAuthCore, async c => {
    const rows = await c.var.db.roleInvite.findMany({
      where: {acceptedAt: null, expiresAt: {gt: new Date()}},
      select: {id: true, emailMask: true, expiresAt: true, createdAt: true, role: {select: {slug: true, name: true}}},
      orderBy: {id: 'desc'},
      take: 100,
    });
    return c.json({
      invites: rows.map(r => ({
        id: r.id,
        email: r.emailMask,
        role: {slug: r.role.slug, name: r.role.name},
        expiresAt: r.expiresAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      })),
    });
  })

  .get('/:slug/invites', withViewer, requireAuth, requirePermission(CORE.ROLE_READ), withAuthCore, async c => {
    const role = await loadRole(c.var.db, c.req.param('slug'));
    if (!role) return notFound(c);
    const rows = await c.var.db.roleInvite.findMany({
      where: {roleId: role.id, acceptedAt: null, expiresAt: {gt: new Date()}},
      select: {id: true, emailMask: true, expiresAt: true, createdAt: true},
      orderBy: {id: 'desc'},
      take: MAX_PENDING,
    });
    return c.json({
      invites: rows.map(r => ({
        id: r.id,
        email: r.emailMask,
        expiresAt: r.expiresAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      })),
    });
  })

  .post(
    '/:slug/invites',
    validator('json', (v, c) => {
      const raw = (v as {email?: unknown} | null)?.email;
      const email = typeof raw === 'string' ? normalizeEmail(raw) : null;
      if (!email) {
        const message = 'Enter a valid email address.';
        return c.json({...problem('invalid_input', message), fields: {email: message}}, 422);
      }
      return {email};
    }),
    withViewer,
    requireAuth,
    requirePermission(CORE.USER_UPDATE),
    withAuthCore,
    async c => {
      const db = c.var.db;
      const {email} = c.req.valid('json');
      const role = await loadRole(db, c.req.param('slug'));
      if (!role) return notFound(c);
      const blocked = mayManageRole(await held(c), role);
      if (blocked) return forbidden(c, blocked);
      const pending = await db.roleInvite.count({where: {roleId: role.id, acceptedAt: null, expiresAt: {gt: new Date()}}});
      if (pending >= MAX_PENDING) {
        return c.json(problem('too_many', 'This role has too many open invitations. Revoke some first.'), 409);
      }
      const emailHash = await subjectHash(c.var.secret, 'email', email);
      const token = toBase64Url(randomBytes(32));
      const expiresAt = new Date(Date.now() + INVITE_HOURS * 3_600_000);
      // One open invitation per person and role: a new one replaces the old.
      await db.roleInvite.deleteMany({where: {roleId: role.id, emailHash, acceptedAt: null}});
      const row = await db.roleInvite.create({
        data: {
          roleId: role.id,
          emailHash,
          emailMask: maskEmail(email),
          tokenHash: await sha256Hex(token),
          invitedBy: c.var.viewer.id,
          expiresAt,
        },
        select: {id: true, emailMask: true, expiresAt: true, createdAt: true},
      });
      await audit(db, {
        actorUserId: c.var.viewer.id,
        action: 'role_invite_created',
        target: ['role', role.slug],
        ipHash: await ipHash(c),
      });
      // The link is shown to the inviter once, here; only its hash is kept. Its token rides in the
      // fragment so it never reaches a server log.
      return c.json(
        {
          invite: {id: row.id, email: row.emailMask, expiresAt: row.expiresAt.toISOString(), createdAt: row.createdAt.toISOString()},
          path: `/dashboard/invite#${token}`,
        },
        201
      );
    }
  )

  .delete('/invites/:id', withViewer, requireAuth, requirePermission(CORE.USER_UPDATE), withAuthCore, async c => {
    const id = idOf(c.req.param('id'));
    const invite = id
      ? await c.var.db.roleInvite.findUnique({
          where: {id},
          select: {id: true, role: {select: {id: true, slug: true, name: true, permissions: {select: {permission: {select: {codename: true}}}, take: 500}}}},
        })
      : null;
    if (!invite) return notFound(c, 'No such invitation.');
    const blocked = mayManageRole(await held(c), {
      slug: invite.role.slug,
      codenames: invite.role.permissions.map(p => p.permission.codename),
    });
    if (blocked) return forbidden(c, blocked);
    await c.var.db.roleInvite.deleteMany({where: {id: invite.id}});
    await audit(c.var.db, {
      actorUserId: c.var.viewer.id,
      action: 'role_invite_revoked',
      target: ['role', invite.role.slug],
      ipHash: await ipHash(c),
    });
    return c.json({ok: true});
  })

  .post(
    '/invites/accept',
    validator('json', (v, c) => {
      const token = (v as {token?: unknown} | null)?.token;
      return typeof token === 'string' && TOKEN_RE.test(token)
        ? {token}
        : c.json(problem('invalid_invite', 'This invitation link is not valid.'), 422);
    }),
    withViewer,
    requireAuth,
    requireVerified,
    withAuthCore,
    async c => {
      const db = c.var.db;
      const invalid = () => c.json(problem('invalid_invite', 'This invitation is not valid, has expired, or is for another account.'), 404);
      const email = c.var.viewer.email ? normalizeEmail(c.var.viewer.email) : null;
      if (!email) return invalid();
      const invite = await db.roleInvite.findUnique({
        where: {tokenHash: await sha256Hex(c.req.valid('json').token)},
        select: {
          id: true,
          emailHash: true,
          expiresAt: true,
          acceptedAt: true,
          invitedBy: true,
          role: {select: {id: true, slug: true, name: true, permissions: {select: {permission: {select: {codename: true}}}, take: 500}}},
        },
      });
      if (
        !invite ||
        invite.acceptedAt ||
        invite.expiresAt <= new Date() ||
        invite.emailHash !== (await subjectHash(c.var.secret, 'email', email)) ||
        invite.role.slug === SYSTEM_ROLES.OWNER ||
        !(await inviterStillMay(db, invite.invitedBy, invite.role.permissions.map(p => p.permission.codename)))
      ) {
        return invalid();
      }
      // Single use: only one request flips acceptedAt.
      const claimed = await db.roleInvite.updateMany({where: {id: invite.id, acceptedAt: null}, data: {acceptedAt: new Date()}});
      if (claimed.count !== 1) return invalid();
      await db.userRole.createMany({
        data: [{userId: c.var.viewer.id!, roleId: invite.role.id, grantedBy: null}],
        skipDuplicates: true,
      });
      await audit(db, {
        actorUserId: c.var.viewer.id,
        action: 'role_invite_accepted',
        target: ['role', invite.role.slug],
        ipHash: await ipHash(c),
        meta: {added: [invite.role.slug]},
      });
      return c.json({role: {slug: invite.role.slug, name: invite.role.name}});
    }
  );
