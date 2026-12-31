import {Prisma} from '../generated/prisma/client';
import type {GroupPerson} from '../lib/groups';
import type {PrismaClient} from '../platform/db';

/** SQL: what lets somebody host: seeing bookings, their own at least (`mayHost` in lib/groups.ts is the same). */
const HOSTING = Prisma.sql`('*', 'site:*', 'site:booking:*', 'site:booking:read', 'site:booking:read_own')`;

/** SQL: the account `u` has a role that sees bookings, its own at least. */
export const CAN_HOST = Prisma.sql`EXISTS (
  SELECT 1 FROM "user_roles" ur JOIN "role_permissions" rp ON rp."role_id" = ur."role_id" JOIN "permissions" p ON p."id" = rp."permission_id"
  WHERE ur."user_id" = u."id" AND p."codename" IN ${HOSTING})`;

/** SQL: person `id` can be booked: an active account, with a role that hosts. The ONE rule for free times, booking and "Host has left". */
export const takesBookings = (id: Prisma.Sql) => Prisma.sql`EXISTS (SELECT 1 FROM "users" u WHERE u."id" = ${id} AND u."status" = 'active' AND ${CAN_HOST})`;

/** SQL: somebody can be booked for the service `a`: its host (one without a host is nobody's in particular), or one of its team. */
export const HAS_HOST = Prisma.sql`(CASE WHEN a."assignment" = 'SINGLE'
    THEN a."host_id" IS NULL OR ${takesBookings(Prisma.sql`a."host_id"`)}
    ELSE EXISTS (SELECT 1 FROM "appointment_hosts" lh WHERE lh."appointment_id" = a."id" AND lh."active" AND ${takesBookings(Prisma.sql`lh."user_id"`)})
  END)`;

/** Why somebody can't be chosen as a host. */
export const CANT_HOST = 'They need an active account and a role that lets them see their bookings.';

/** Those of `ids` who can be booked, by id. One read. */
export async function bookableHosts(db: Pick<PrismaClient, '$queryRaw'>, ids: readonly number[]): Promise<{id: number; name: string}[]> {
  if (!ids.length) return [];
  return db.$queryRaw<{id: number; name: string}[]>`
    SELECT u."id", u."name" FROM "users" u WHERE u."id" = ANY(${[...ids]}::int[]) AND u."status" = 'active' AND ${CAN_HOST} ORDER BY u."id"`;
}

/** Who has role `slug` (`userId`: that person only) and could not host any more without it, by name. */
export const hostsOnlyBy = (db: Pick<PrismaClient, '$queryRaw'>, slug: string, userId: number | null = null) =>
  db.$queryRaw<{id: number; name: string}[]>`
    SELECT u."id", u."name" FROM "users" u
    WHERE u."status" = 'active' AND ${CAN_HOST} AND (${userId}::int IS NULL OR u."id" = ${userId}::int)
      AND u."id" IN (SELECT x."user_id" FROM "user_roles" x JOIN "roles" r ON r."id" = x."role_id" WHERE r."slug" = ${slug})
      AND NOT EXISTS (
        SELECT 1 FROM "user_roles" x JOIN "roles" r ON r."id" = x."role_id" AND r."slug" <> ${slug}
        JOIN "role_permissions" rp ON rp."role_id" = x."role_id" JOIN "permissions" p ON p."id" = rp."permission_id"
        WHERE x."user_id" = u."id" AND p."codename" IN ${HOSTING})
    ORDER BY lower(u."name"), u."id" LIMIT 500`;

/** Who has role `slug` and is the host of a service, alone or with others: whose pages change with it. */
export const hostsWithRole = async (db: Pick<PrismaClient, '$queryRaw'>, slug: string): Promise<number[]> =>
  (
    await db.$queryRaw<{user_id: number}[]>`
      SELECT x."user_id" FROM "user_roles" x JOIN "roles" r ON r."id" = x."role_id"
      WHERE r."slug" = ${slug} AND x."user_id" IN (SELECT "host_id" FROM "appointments" WHERE "host_id" IS NOT NULL UNION SELECT "user_id" FROM "appointment_hosts")
      LIMIT 1000`
  ).map(r => r.user_id);

/** Everybody who hosts here or could, by name: from the hosts' tables and the roles, never every client's account. */
export const hostPeople = (db: Pick<PrismaClient, '$queryRaw'>) =>
  db.$queryRaw<GroupPerson[]>`
    SELECT u."id", u."name", ${CAN_HOST} AS "canHost" FROM "users" u
    WHERE u."status" = 'active' AND u."id" IN (
      SELECT "host_id" FROM "appointments" WHERE "host_id" IS NOT NULL
      UNION SELECT "user_id" FROM "appointment_hosts"
      UNION SELECT "owner_id" FROM "availability_schedules"
      UNION SELECT ur."user_id" FROM "user_roles" ur JOIN "role_permissions" rp ON rp."role_id" = ur."role_id" JOIN "permissions" p ON p."id" = rp."permission_id"
        WHERE p."codename" IN ${HOSTING}
    )
    ORDER BY lower(u."name"), u."id" LIMIT 500`;
