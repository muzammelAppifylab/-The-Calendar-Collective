-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Reusable schedules + host time off (docs/CALENDLY-PARITY-DESIGN.md §3, step 1.2).
-- A schedule (`availability_schedules`) is a host's named set of weekly hours and date overrides in
-- one time zone. Appointments LINK to one (`appointments.schedule_id`, decision 8): editing it changes
-- every appointment that uses it. `schedule_id` NULL = the appointment's own hours, as before.
-- `busy_blocks` is time a host can't be booked (for now: time off). The slot read and the booking
-- check subtract it, read on its GiST index for that host only.
BEGIN;

CREATE TABLE "availability_schedules" (
    "id" SERIAL NOT NULL,
    -- The host it belongs to (`users.id`, no foreign key, as `appointments.host_id`).
    "owner_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "availability_schedules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "availability_schedules_owner_id_id_idx" ON "availability_schedules"("owner_id", "id");
-- One default schedule per host. Partial unique index: Prisma's schema can't hold it; never let a
-- later migration drop it.
CREATE UNIQUE INDEX "availability_schedules_owner_default_key" ON "availability_schedules"("owner_id") WHERE "is_default";
ALTER TABLE "availability_schedules" ADD CONSTRAINT "availability_schedules_name_check" CHECK (length(btrim("name")) > 0);

-- Weekly hours and date overrides now belong to an appointment (its own hours) OR a schedule.
ALTER TABLE "weekly_hours" ALTER COLUMN "appointment_id" DROP NOT NULL, ADD COLUMN "schedule_id" INTEGER;
ALTER TABLE "date_overrides" ALTER COLUMN "appointment_id" DROP NOT NULL, ADD COLUMN "schedule_id" INTEGER;
CREATE INDEX "weekly_hours_schedule_id_weekday_idx" ON "weekly_hours"("schedule_id", "weekday");
CREATE INDEX "date_overrides_schedule_id_date_idx" ON "date_overrides"("schedule_id", "date");
ALTER TABLE "weekly_hours" ADD CONSTRAINT "weekly_hours_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "availability_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "date_overrides" ADD CONSTRAINT "date_overrides_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "availability_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "weekly_hours" ADD CONSTRAINT "weekly_hours_owner_check" CHECK (num_nonnulls("appointment_id", "schedule_id") = 1);
ALTER TABLE "date_overrides" ADD CONSTRAINT "date_overrides_owner_check" CHECK (num_nonnulls("appointment_id", "schedule_id") = 1);

-- The schedule an appointment uses; NULL = its own hours. Restrict: a schedule in use can't be deleted.
ALTER TABLE "appointments" ADD COLUMN "schedule_id" INTEGER;
CREATE INDEX "appointments_schedule_id_idx" ON "appointments"("schedule_id");
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "availability_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Time a host can't be booked. `host_id` is the key `booking_hosts` uses: the host's `users.id`, or
-- minus the appointment's id for an appointment with no host. `kind` 1 = time off (2 and 3 are kept for
-- outside calendars, step 1.5). No foreign key to `users`, as `booking_hosts`.
CREATE TABLE "busy_blocks" (
    "id" BIGSERIAL NOT NULL,
    "host_id" INTEGER NOT NULL,
    "kind" SMALLINT NOT NULL DEFAULT 1,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "note" VARCHAR(80),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "busy_blocks_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "busy_blocks" ADD CONSTRAINT "busy_blocks_range_check" CHECK ("ends_at" > "starts_at");
ALTER TABLE "busy_blocks" ADD CONSTRAINT "busy_blocks_kind_check" CHECK ("kind" BETWEEN 1 AND 3);
-- The slot read and the booking check: "this host's blocks between X and Y", that host's rows only
-- (btree_gist, from 20261217120000). Expression index: Prisma's schema can't hold it; never let a
-- later migration drop it.
CREATE INDEX "busy_blocks_host_range_idx" ON "busy_blocks" USING gist ("host_id", tstzrange("starts_at", "ends_at"));

-- Backfill: every hosted appointment links to a schedule of its host holding the same hours, so its
-- slots stay the same. Appointments of one host with the same zone, weekly hours and date overrides
-- share ONE schedule (that is the point of linking: edit once, every one of them follows). A host's
-- first set is "Working hours", their default; any other set is named after its first appointment.
-- Appointments with no host (sample data) keep their own hours (schedule_id NULL): a schedule belongs
-- to a person. The appointments' own rows are COPIED, not moved: the code still running during the
-- deploy reads them, and they are the hours again if the appointment is unlinked. ONE statement (the
-- ids are taken up front so the copies and the links know them), bounded by the number of
-- appointments (a site has hundreds).
-- BACKFILL BEGIN
WITH own AS MATERIALIZED (
  SELECT a."id" AS appointment_id, a."host_id" AS owner_id, a."timezone", left(btrim(a."title"), 60) AS title,
    a."timezone" || '|' ||
      COALESCE((SELECT string_agg(w."weekday" || ':' || w."start_min" || '-' || w."end_min", ',' ORDER BY w."weekday", w."start_min", w."end_min")
                FROM "weekly_hours" w WHERE w."appointment_id" = a."id"), '') || '|' ||
      COALESCE((SELECT string_agg(o."date" || ':' || COALESCE(o."start_min"::text, '') || '-' || COALESCE(o."end_min"::text, ''), ','
                  ORDER BY o."date", o."start_min" NULLS FIRST, o."end_min")
                FROM "date_overrides" o WHERE o."appointment_id" = a."id"), '') AS hours
  FROM "appointments" a
  WHERE a."host_id" IS NOT NULL AND a."schedule_id" IS NULL
),
sets AS MATERIALIZED (
  SELECT DISTINCT ON (owner_id, hours) owner_id, hours, appointment_id AS first_id, "timezone", title
  FROM own
  ORDER BY owner_id, hours, appointment_id
),
numbered AS MATERIALIZED (
  SELECT s.owner_id, s.hours, s.first_id, s."timezone", s.title,
    nextval(pg_get_serial_sequence('"availability_schedules"', 'id'))::int AS schedule_id,
    row_number() OVER (PARTITION BY s.owner_id ORDER BY s.first_id) AS n
  FROM sets s
),
schedules AS (
  INSERT INTO "availability_schedules" ("id", "owner_id", "name", "timezone", "is_default", "updated_at")
  SELECT n.schedule_id, n.owner_id,
    CASE WHEN n.n = 1 THEN 'Working hours' WHEN n.title = '' THEN 'Hours ' || n.n ELSE n.title END,
    n."timezone", n.n = 1, CURRENT_TIMESTAMP
  FROM numbered n
  RETURNING "id"
),
weekly AS (
  INSERT INTO "weekly_hours" ("schedule_id", "weekday", "start_min", "end_min", "updated_at")
  SELECT n.schedule_id, w."weekday", w."start_min", w."end_min", CURRENT_TIMESTAMP
  FROM numbered n JOIN "weekly_hours" w ON w."appointment_id" = n.first_id
  RETURNING "id"
),
overrides AS (
  INSERT INTO "date_overrides" ("schedule_id", "date", "start_min", "end_min", "updated_at")
  SELECT n.schedule_id, o."date", o."start_min", o."end_min", CURRENT_TIMESTAMP
  FROM numbered n JOIN "date_overrides" o ON o."appointment_id" = n.first_id
  RETURNING "id"
)
UPDATE "appointments" a SET "schedule_id" = n.schedule_id
FROM own o JOIN numbered n ON n.owner_id = o.owner_id AND n.hours = o.hours
WHERE a."id" = o.appointment_id;
-- BACKFILL END

COMMIT;
