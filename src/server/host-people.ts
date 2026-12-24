import {Prisma} from '../generated/prisma/client';
import type {GroupPerson} from '../lib/groups';
import type {PrismaClient} from '../platform/db';

/** SQL: the account `u` has a role that sees bookings, its own at least. */
export const CAN_HOST = Prisma.sql`EXISTS (
  SELECT 1 FROM "user_roles" ur JOIN "role_permissions" rp ON rp."role_id" = ur."role_id" JOIN "permissions" p ON p."id" = rp."permission_id"
  WHERE ur."user_id" = u."id" AND p."codename" IN ('*', 'site:*', 'site:booking:*', 'site:booking:read', 'site:booking:read_own'))`;

/** Everybody who hosts here or could, by name: from the hosts' tables and the roles, never every client's account. */
export const hostPeople = (db: Pick<PrismaClient, '$queryRaw'>) =>
  db.$queryRaw<GroupPerson[]>`
    SELECT u."id", u."name", ${CAN_HOST} AS "canHost" FROM "users" u
    WHERE u."status" = 'active' AND u."id" IN (
      SELECT "host_id" FROM "appointments" WHERE "host_id" IS NOT NULL
      UNION SELECT "user_id" FROM "appointment_hosts"
      UNION SELECT "owner_id" FROM "availability_schedules"
      UNION SELECT ur."user_id" FROM "user_roles" ur JOIN "role_permissions" rp ON rp."role_id" = ur."role_id" JOIN "permissions" p ON p."id" = rp."permission_id"
        WHERE p."codename" IN ('*', 'site:*', 'site:booking:*', 'site:booking:read', 'site:booking:read_own')
    )
    ORDER BY lower(u."name"), u."id" LIMIT 500`;
