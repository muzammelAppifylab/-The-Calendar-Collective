-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Analytics (docs/CALENDLY-PARITY-DESIGN.md step 2.7, src/server/analytics.ts).
-- `booking_daily_stats`: what happened to bookings on one day (in the site's analytics zone,
-- `STATS_TIMEZONE` in src/lib/analytics.ts), per appointment and per host: bookings made (`created`),
-- cancelled by the invitee or a host (`cancelled`), moved (`rescheduled`) and marked no-show (`no_show`).
-- `host_id` 0 = the appointment's row for every host (each booking once: the totals); a host's own row
-- counts the bookings they were booked with (a collective booking counts for each of its hosts).
-- Written ONLY by the `stats-rollup` schedule (one statement per batch of days, upserted, rerun = the
-- same rows); the analytics read counts the days after `platform_settings.stats_through` live from
-- `bookings`. Kept for good (about 90 bytes a row). PK `(day, appointment_id, host_id)`: the rollup's
-- upsert and a range read; `(host_id, day)`: a host's own numbers and the totals (host 0).
-- `bookings.rescheduled_at`: when it was last moved (set by the reschedule statement), so the rollup
-- can count moves; NULL for bookings never moved (and for moves before this migration).
-- The four event times get an index each, so the rollup and the live read of today are range scans:
-- partial on the nullable ones (most bookings are never cancelled, moved or missed).
-- `platform_settings.stats_from` / `stats_through`: the first and the last day the rollup has built
-- (NULL = never ran: the first run builds the last 90 days).
BEGIN;

CREATE TABLE "booking_daily_stats" (
    "day" DATE NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "host_id" INTEGER NOT NULL,
    "created" INTEGER NOT NULL DEFAULT 0,
    "cancelled" INTEGER NOT NULL DEFAULT 0,
    "rescheduled" INTEGER NOT NULL DEFAULT 0,
    "no_show" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "booking_daily_stats_pkey" PRIMARY KEY ("day", "appointment_id", "host_id"),
    CONSTRAINT "booking_daily_stats_host_check" CHECK ("host_id" >= 0),
    CONSTRAINT "booking_daily_stats_counts_check" CHECK ("created" >= 0 AND "cancelled" >= 0 AND "rescheduled" >= 0 AND "no_show" >= 0)
);

CREATE INDEX "booking_daily_stats_host_id_day_idx" ON "booking_daily_stats"("host_id", "day");

ALTER TABLE "bookings" ADD COLUMN "rescheduled_at" TIMESTAMPTZ(3);

CREATE INDEX "bookings_created_at_idx" ON "bookings"("created_at");
-- Partial: Prisma's schema can't hold them; never let a later migration drop them.
CREATE INDEX "bookings_cancelled_at_idx" ON "bookings"("cancelled_at") WHERE "cancelled_at" IS NOT NULL;
CREATE INDEX "bookings_rescheduled_at_idx" ON "bookings"("rescheduled_at") WHERE "rescheduled_at" IS NOT NULL;
CREATE INDEX "bookings_no_show_at_idx" ON "bookings"("no_show_at") WHERE "no_show_at" IS NOT NULL;

ALTER TABLE "platform_settings" ADD COLUMN "stats_from" DATE, ADD COLUMN "stats_through" DATE;

COMMIT;
