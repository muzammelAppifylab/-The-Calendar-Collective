-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Host page + unlisted appointments (docs/CALENDLY-PARITY-DESIGN.md §3, step 1.4).
-- `host_profiles` (from step 1.1, the host's meeting limits) gains the public page: `slug` (`/u/<slug>/`),
-- `bio`, `avatar_file_id` (a platform file id; no upload yet) and the `timezone` the page shows times in.
-- The host's default hours stay their `is_default` schedule (step 1.2): no `default_schedule_id`.
-- `appointments.visibility`: PUBLIC (listed on the host page and in /sitemap.xml) or UNLISTED (only people
-- with its link: left out of both, `noindex`). `appointments.position`: its place on the host page.
BEGIN;

ALTER TABLE "host_profiles"
  -- NULL = no public page yet (the host picks an address on the Profile screen). Unique, below.
  ADD COLUMN "slug" VARCHAR(60),
  ADD COLUMN "bio" VARCHAR(500) NOT NULL DEFAULT '',
  ADD COLUMN "avatar_file_id" VARCHAR(64),
  ADD COLUMN "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC';
-- The same rule as the route (src/server/routes/hosts.ts `HOST_SLUG_RE`): 3 to 60 lower-case letters,
-- digits and single dashes, no dash at either end.
ALTER TABLE "host_profiles" ADD CONSTRAINT "host_profiles_slug_check" CHECK (
  "slug" IS NULL OR ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("slug") BETWEEN 3 AND 60)
);

-- Every host gets a profile row: a user who hosts an appointment or keeps a schedule.
INSERT INTO "host_profiles" ("user_id", "updated_at")
SELECT h."user_id", now()
FROM (
  SELECT "host_id" AS "user_id" FROM "appointments" WHERE "host_id" IS NOT NULL
  UNION
  SELECT "owner_id" FROM "availability_schedules"
) h
JOIN "users" u ON u."id" = h."user_id"
ON CONFLICT ("user_id") DO NOTHING;

-- The page's time zone: the host's default schedule's, else UTC.
UPDATE "host_profiles" hp SET "timezone" = s."timezone"
FROM "availability_schedules" s
WHERE s."owner_id" = hp."user_id" AND s."is_default";

-- Slugs, deterministic and unique: the name as a slug (`Maria López` → `maria-l-pez`, at most 40
-- characters) when it is unique among hosts, 3+ characters, not reserved and not ending in `-<digits>`;
-- otherwise that base + `-<user id>`. Unique because a suffixed slug ends in its own user id and an
-- unsuffixed one never ends in `-<digits>`. The reserved words are the route's `RESERVED_HOST_SLUGS`.
WITH named AS (
  SELECT hp."user_id",
    COALESCE(NULLIF(btrim(left(btrim(regexp_replace(lower(u."name"), '[^a-z0-9]+', '-', 'g'), '-'), 40), '-'), ''), 'host') AS base
  FROM "host_profiles" hp
  JOIN "users" u ON u."id" = hp."user_id"
  WHERE hp."slug" IS NULL
), counted AS (
  SELECT "user_id", base, count(*) OVER (PARTITION BY base) AS same FROM named
)
UPDATE "host_profiles" hp
SET "slug" = CASE
  WHEN c.same = 1 AND length(c.base) >= 3 AND c.base !~ '-[0-9]+$'
    AND c.base NOT IN ('admin', 'api', 'site-api', 'sitemap', 'manage', 'account', 'dashboard', 'portal', 'book',
      'embed', 'checkout', 'thanks', 'blog', 'new', 'edit', 'settings', 'login', 'register', 'logout', 'help',
      'support', 'about', 'privacy', 'terms', 'host', 'hosts', 'owner', 'staff', 'www', 'null', 'undefined')
  THEN c.base
  ELSE c.base || '-' || c."user_id"
END
FROM counted c
WHERE c."user_id" = hp."user_id";

CREATE UNIQUE INDEX "host_profiles_slug_key" ON "host_profiles"("slug");

ALTER TABLE "appointments"
  ADD COLUMN "visibility" VARCHAR(8) NOT NULL DEFAULT 'PUBLIC',
  ADD COLUMN "position" SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_visibility_check" CHECK ("visibility" IN ('PUBLIC', 'UNLISTED'));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_position_check" CHECK ("position" BETWEEN 0 AND 9999);

-- Today's order on each host's page: oldest first (as they were made).
UPDATE "appointments" a SET "position" = LEAST(o.n, 9999)
FROM (SELECT "id", row_number() OVER (PARTITION BY "host_id" ORDER BY "id") - 1 AS n FROM "appointments") o
WHERE o."id" = a."id" AND o.n > 0;

COMMIT;
