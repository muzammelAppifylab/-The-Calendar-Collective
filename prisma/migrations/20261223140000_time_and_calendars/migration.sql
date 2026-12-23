-- Time, limits and calendars (docs/FEATURE-LIST.md: C22, C25, C26, K17-K23, K25, K27). Everything is off until somebody
-- sets it: a new table without rows, or a column whose default is what happened before.
--
-- `schedule_trips`          K18: days a schedule's hours are read in another zone.
-- `extra_hours`             K19: a team service's own windows, on top of its schedule.
-- `appointments`            K20 `start_times` (STEP as before, or FIT); K21 minutes a day/week/month, meetings a year.
-- `host_profiles`           K21, over everything the host does.
-- `limit_groups`, `limit_group_services`   K22: one limit over some of a host's services.
-- `busy_blocks`             K17 `cover_host_id` (time off: who to book instead); C25 `calendar_ref` (which calendar a block is from).
-- `connected_calendars`     C25, C26, K25: every calendar of a host, a Google one or a link. Takes over from `host_calendars`
--                           (one a host), whose rows are copied; that table is only written by the version before this one.
-- `calendar_skips`          K27: a service this calendar does not block.
-- `booking_syncs.calendar_id` (there, unused, since that table was made): the calendar a booking's event is in.
--
-- Locks: columns that are nullable or have a constant default (no rewrite); the CHECKs scan small tables.
BEGIN;

CREATE TABLE "schedule_trips" (
    "id" SERIAL NOT NULL,
    "schedule_id" INTEGER NOT NULL,
    "from_date" DATE NOT NULL,
    "until_date" DATE NOT NULL,
    "timezone" VARCHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_trips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "schedule_trips_dates_check" CHECK ("until_date" >= "from_date"),
    CONSTRAINT "schedule_trips_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "availability_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "schedule_trips_schedule_id_from_date_idx" ON "schedule_trips" ("schedule_id", "from_date");

CREATE TABLE "extra_hours" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "start_min" INTEGER NOT NULL,
    "end_min" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extra_hours_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "extra_hours_minutes_check" CHECK ("start_min" >= 0 AND "end_min" <= 1440 AND "start_min" < "end_min"),
    CONSTRAINT "extra_hours_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "extra_hours_appointment_id_date_idx" ON "extra_hours" ("appointment_id", "date");

ALTER TABLE "appointments"
    ADD COLUMN "start_times" VARCHAR(4) NOT NULL DEFAULT 'STEP',
    ADD COLUMN "max_minutes_per_day" INTEGER,
    ADD COLUMN "max_minutes_per_week" INTEGER,
    ADD COLUMN "max_minutes_per_month" INTEGER,
    ADD COLUMN "max_per_year" INTEGER;
ALTER TABLE "appointments"
    ADD CONSTRAINT "appointments_start_times_check" CHECK ("start_times" IN ('STEP', 'FIT')),
    ADD CONSTRAINT "appointments_more_limits_check" CHECK (
      "max_minutes_per_day" BETWEEN 5 AND 1440 AND "max_minutes_per_week" BETWEEN 5 AND 10080
      AND "max_minutes_per_month" BETWEEN 5 AND 44640 AND "max_per_year" BETWEEN 1 AND 9999);

ALTER TABLE "host_profiles"
    ADD COLUMN "max_minutes_per_day" INTEGER,
    ADD COLUMN "max_minutes_per_week" INTEGER,
    ADD COLUMN "max_minutes_per_month" INTEGER,
    ADD COLUMN "max_per_year" INTEGER;
ALTER TABLE "host_profiles"
    ADD CONSTRAINT "host_profiles_more_limits_check" CHECK (
      "max_minutes_per_day" BETWEEN 5 AND 1440 AND "max_minutes_per_week" BETWEEN 5 AND 10080
      AND "max_minutes_per_month" BETWEEN 5 AND 44640 AND "max_per_year" BETWEEN 1 AND 9999);

CREATE TABLE "limit_groups" (
    "id" SERIAL NOT NULL,
    "host_id" INTEGER NOT NULL,
    "max_per_day" INTEGER,
    "max_per_week" INTEGER,
    "max_per_month" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "limit_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "limit_groups_max_check" CHECK (
      "max_per_day" BETWEEN 1 AND 9999 AND "max_per_week" BETWEEN 1 AND 9999 AND "max_per_month" BETWEEN 1 AND 9999
      AND num_nonnulls("max_per_day", "max_per_week", "max_per_month") > 0)
);
CREATE INDEX "limit_groups_host_id_id_idx" ON "limit_groups" ("host_id", "id");

CREATE TABLE "limit_group_services" (
    "group_id" INTEGER NOT NULL,
    "appointment_id" INTEGER NOT NULL,

    CONSTRAINT "limit_group_services_pkey" PRIMARY KEY ("group_id", "appointment_id"),
    CONSTRAINT "limit_group_services_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "limit_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "limit_group_services_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "limit_group_services_appointment_id_idx" ON "limit_group_services" ("appointment_id");

CREATE TABLE "connected_calendars" (
    "id" SERIAL NOT NULL,
    "host_id" INTEGER NOT NULL,
    "kind" VARCHAR(6) NOT NULL,
    "calendar_id" VARCHAR(254),
    "link" VARCHAR(1000),
    "label" VARCHAR(60) NOT NULL DEFAULT '',
    "blocks" BOOLEAN NOT NULL DEFAULT true,
    "adds_bookings" BOOLEAN NOT NULL DEFAULT false,
    "cancel_on_delete" BOOLEAN NOT NULL DEFAULT false,
    "vanished" INTEGER,
    "can_write" BOOLEAN NOT NULL DEFAULT false,
    "problem" VARCHAR(16),
    "unread" INTEGER NOT NULL DEFAULT 0,
    "checked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connected_calendars_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "connected_calendars_kind_check" CHECK (
      ("kind" = 'GOOGLE' AND "calendar_id" IS NOT NULL AND "link" IS NULL)
      OR ("kind" = 'LINK' AND "calendar_id" IS NULL AND "link" IS NOT NULL AND NOT "adds_bookings" AND NOT "cancel_on_delete" AND NOT "can_write")),
    CONSTRAINT "connected_calendars_problem_check" CHECK ("problem" IN ('key', 'api_off', 'not_shared', 'link_gone', 'link_bad', 'link_big'))
);
CREATE INDEX "connected_calendars_host_id_id_idx" ON "connected_calendars" ("host_id", "id");
-- A Google calendar belongs to one host here: nobody connects a colleague's.
CREATE UNIQUE INDEX "connected_calendars_calendar_id_key" ON "connected_calendars" ("calendar_id");
-- Bookings are written into one calendar a host.
CREATE UNIQUE INDEX "connected_calendars_adds_key" ON "connected_calendars" ("host_id") WHERE "adds_bookings";
-- The sync job takes the ones read longest ago first.
CREATE INDEX "connected_calendars_checked_at_idx" ON "connected_calendars" ("checked_at");

CREATE TABLE "calendar_skips" (
    "calendar_ref" INTEGER NOT NULL,
    "appointment_id" INTEGER NOT NULL,

    CONSTRAINT "calendar_skips_pkey" PRIMARY KEY ("calendar_ref", "appointment_id"),
    CONSTRAINT "calendar_skips_calendar_ref_fkey" FOREIGN KEY ("calendar_ref") REFERENCES "connected_calendars"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "calendar_skips_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "calendar_skips_appointment_id_idx" ON "calendar_skips" ("appointment_id");

ALTER TABLE "busy_blocks"
    ADD COLUMN "cover_host_id" INTEGER,
    ADD COLUMN "calendar_ref" INTEGER;

-- The calendar each host has now keeps working as it did: it blocks, and bookings go in it.
INSERT INTO "connected_calendars" ("host_id", "kind", "calendar_id", "adds_bookings", "can_write", "problem", "checked_at", "synced_at", "created_at")
SELECT "host_id", 'GOOGLE', "calendar_id", true, "can_write", "problem", "checked_at", "synced_at", "created_at" FROM "host_calendars";
UPDATE "busy_blocks" b SET "calendar_ref" = c."id" FROM "connected_calendars" c WHERE b."kind" = 2 AND c."host_id" = b."host_id";
UPDATE "booking_syncs" s SET "calendar_id" = c."id" FROM "connected_calendars" c WHERE s."target" = 'google_event' AND c."host_id" = s."host_id";

COMMIT;
