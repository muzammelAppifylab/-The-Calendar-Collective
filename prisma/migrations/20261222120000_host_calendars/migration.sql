-- Google Calendar for hosts (src/server/calendar-sync.ts; docs/EVERYDAY-BOOKING-CASES.md, job 16).
-- `host_calendars`: the one calendar a host connected (`users.id`, no foreign key, like `host_profiles`). No token is
-- ever kept: the site reads and writes with the owner's own key (a site secret), and the host shares the calendar with
-- it. A calendar belongs to one host here (`host_calendars_calendar_id_key`): nobody connects a colleague's.
-- Its busy times are `busy_blocks` of kind 2 (kept for this since that table was made); a booking's event is a
-- `booking_syncs` row with target `google_event`.
-- `booking_attempts.kind` gains `calendar` (one account's tries to connect a calendar). A CHECK swap on a table that is
-- swept daily: short.
BEGIN;

CREATE TABLE "host_calendars" (
    "host_id" INTEGER NOT NULL,
    "calendar_id" VARCHAR(254) NOT NULL,
    "can_write" BOOLEAN NOT NULL DEFAULT false,
    "problem" VARCHAR(16),
    "checked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "host_calendars_pkey" PRIMARY KEY ("host_id"),
    CONSTRAINT "host_calendars_problem_check" CHECK ("problem" IN ('key', 'api_off', 'not_shared'))
);
CREATE UNIQUE INDEX "host_calendars_calendar_id_key" ON "host_calendars" ("calendar_id");
-- The sync job takes the ones read longest ago first.
CREATE INDEX "host_calendars_checked_at_idx" ON "host_calendars" ("checked_at");

ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar'));

COMMIT;
