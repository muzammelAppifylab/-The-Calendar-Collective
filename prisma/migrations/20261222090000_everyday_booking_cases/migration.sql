-- The everyday cases of docs/EVERYDAY-BOOKING-CASES.md that need the database. Nullable columns, or ones with a
-- constant default: catalogue only, no rewrite.
-- `bookings.created_by_id`: the staff member who made it for the client (`users.id`, no foreign key); null =
-- the client booked it themselves. Such a booking may have no email (a client who phoned and has none).
-- `bookings.handed_from_host_id`: the host it was with before it changed hands, until the emails about it have
-- gone (`booking-notices.ts`), then null again.
-- `bookings.refunded_at`: its payment went back (the provider said so, or staff marked it).
-- `bookings.erased_at`: the client's details were erased when they asked; the booking stays for the numbers.
-- `bookings_who_check` lets the first and the last through: added NOT VALID here (no scan of the live table under
-- this lock), validated in the next migration.
-- `appointments.allow_repeat`: one person may have several upcoming bookings of it (each is made already released
-- from the "one upcoming booking per person" indexes).
-- `platform_settings.contact_email` / `contact_phone`: how clients reach the business; replies to booking emails go there.
-- `booking_attempts.kind` gains `staffBook` (one staff account's bookings for clients), `findLink` (an IP asking for
-- its booking links again) and `findEmail` (an address they are asked for).
BEGIN;

ALTER TABLE "bookings"
  ADD COLUMN "created_by_id" INTEGER,
  ADD COLUMN "handed_from_host_id" INTEGER,
  ADD COLUMN "refunded_at" TIMESTAMPTZ(3),
  ADD COLUMN "erased_at" TIMESTAMPTZ(3);

ALTER TABLE "bookings" DROP CONSTRAINT "bookings_who_check";
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_who_check"
  CHECK ("user_id" IS NOT NULL OR "email" IS NOT NULL OR "created_by_id" IS NOT NULL OR "erased_at" IS NOT NULL) NOT VALID;

ALTER TABLE "appointments" ADD COLUMN "allow_repeat" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "platform_settings"
  ADD COLUMN "contact_email" VARCHAR(254),
  ADD COLUMN "contact_phone" VARCHAR(32);

ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail'));

-- The ready-made "Host" role: their own services, hours, page and bookings, nobody else's. A site that already has a
-- role with this slug keeps it as it is. The permissions a NEW site doesn't have yet are granted when they are first
-- added (`roles: ['host']` in src/server/permissions.ts); a site already running gets them here. Not a system role:
-- the owner may change or delete it.
WITH r AS (
  INSERT INTO "roles" ("slug", "name", "description", "is_system", "updated_at")
  VALUES ('host', 'Host', 'Takes bookings: their own services, hours, page and clients.', false, CURRENT_TIMESTAMP)
  ON CONFLICT ("slug") DO NOTHING
  RETURNING "id"
)
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id" FROM r JOIN "permissions" p ON p."codename" IN (
  'site:appointment:manage_own', 'site:schedule:manage_own', 'site:host_profile:manage_own',
  'site:booking:read_own', 'site:booking:manage_own'
)
ON CONFLICT DO NOTHING;

-- An administrator may only give, take or suspend what they hold themselves: without the hosts' own permissions they
-- could neither make somebody a Host nor suspend one. Only where they hold the same permission for everybody's.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", own."id" FROM "roles" r
JOIN "role_permissions" rp ON rp."role_id" = r."id"
JOIN "permissions" every ON every."id" = rp."permission_id"
JOIN "permissions" own ON own."codename" = every."codename" || '_own'
WHERE r."slug" = 'admin' AND own."codename" IN (
  'site:appointment:manage_own', 'site:schedule:manage_own', 'site:host_profile:manage_own',
  'site:booking:read_own', 'site:booking:manage_own'
)
ON CONFLICT DO NOTHING;

COMMIT;
