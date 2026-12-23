-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Outbox + platform meetings (docs/CALENDLY-PARITY-DESIGN.md §3, §4, step 1.3).
-- `booking_fx_queue` is the outbox: the booking's own statement upserts one row per booking (keyed by
-- the booking, so repeated changes collapse into one), a keyed kick and an every-minute schedule drain
-- it (`src/server/effects.ts`). A drain claims due rows with FOR UPDATE SKIP LOCKED and pushes
-- `next_at` out by the back-off in the same statement. `booking_syncs` records each external write a
-- booking made (for now its platform meeting); its calendar columns wait for steps 1.5 / 1.6.
-- `bookings.effects_version` is the newest version whose effects finished. No backfill: older rows
-- keep 0, and only a booking queued after this release is looked at by the drain.
BEGIN;

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "effects_version" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "booking_fx_queue" (
    "booking_id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_fx_queue_pkey" PRIMARY KEY ("booking_id")
);

-- CreateTable
CREATE TABLE "booking_syncs" (
    "id" BIGSERIAL NOT NULL,
    "booking_id" INTEGER NOT NULL,
    "host_id" INTEGER NOT NULL,
    "target" VARCHAR(16) NOT NULL,
    "calendar_id" INTEGER,
    "external_id" VARCHAR(1024),
    "ext_key" CHAR(32),
    "join_url" VARCHAR(500),
    "conference_id" VARCHAR(128),
    "applied_version" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "last_error" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "booking_syncs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "booking_fx_queue_next_at_idx" ON "booking_fx_queue"("next_at");

-- CreateIndex
CREATE UNIQUE INDEX "booking_syncs_booking_id_host_id_target_key" ON "booking_syncs"("booking_id", "host_id", "target");

-- AddForeignKey
ALTER TABLE "booking_fx_queue" ADD CONSTRAINT "booking_fx_queue_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_syncs" ADD CONSTRAINT "booking_syncs_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Small fixed sets (the code's allow-lists).
ALTER TABLE "booking_syncs" ADD CONSTRAINT "booking_syncs_target_check"
  CHECK ("target" IN ('platform_meeting', 'google_event', 'ms_event'));
ALTER TABLE "booking_syncs" ADD CONSTRAINT "booking_syncs_status_check"
  CHECK ("status" IN ('active', 'cancelled', 'skipped', 'failed'));
ALTER TABLE "booking_fx_queue" ADD CONSTRAINT "booking_fx_queue_attempts_check" CHECK ("attempts" >= 0);
-- Calendar sync (steps 1.5 / 1.6) finds our own events by (calendar, ext_key). Partial: empty until
-- then, so it costs no insert now. Prisma's schema can't hold it; never let a later migration drop it.
CREATE INDEX "booking_syncs_calendar_ext_key_idx" ON "booking_syncs"("calendar_id", "ext_key") WHERE "calendar_id" IS NOT NULL;

COMMIT;
