-- Nobody misses a recording: where each recorded room's recording stands, when to ask the platform about it next, and who
-- was told (the host: it can be saved, it is deleted soon; the client: it can be watched). "Client can watch" may be set on
-- the booking itself (`recording_by_hand`): a room made again for a new time then keeps that choice.
--
-- Locks: columns that are null or have a constant default (no rewrite). `booking_syncs` may be large: its CHECK is made NOT
-- VALID (no scan under the lock; every row is null). The three indexes are partial and hold only recorded rooms, so they are
-- small; making them reads the table once. Rooms recorded before this are looked at within a quarter of an hour of their end.
BEGIN;

ALTER TABLE "booking_syncs"
  ADD COLUMN "recording_by_hand" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "recording_state" VARCHAR(6),
  ADD COLUMN "recording_deletes_at" TIMESTAMPTZ(3),
  ADD COLUMN "recording_check_at" TIMESTAMPTZ(3),
  ADD COLUMN "recording_told_at" TIMESTAMPTZ(3),
  ADD COLUMN "recording_warned_at" TIMESTAMPTZ(3),
  ADD COLUMN "recording_shared_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "booking_syncs_recording_state_check" CHECK ("recording_state" IN ('ready', 'saving', 'failed', 'saved', 'none', 'gone')) NOT VALID;

UPDATE "booking_syncs" s SET "recording_check_at" = b."ends_at" + interval '10 minutes'
FROM "bookings" b
WHERE b."id" = s."booking_id" AND s."recording_for" IS NOT NULL AND s."status" = 'active' AND b."status" IN ('CONFIRMED', 'NO_SHOW');

CREATE INDEX "booking_syncs_recording_check_idx" ON "booking_syncs" ("recording_check_at") WHERE "recording_check_at" IS NOT NULL;
CREATE INDEX "booking_syncs_recording_room_idx" ON "booking_syncs" ("external_id") WHERE "recording_for" IS NOT NULL;
CREATE INDEX "booking_syncs_recording_to_save_idx" ON "booking_syncs" ("booking_id") WHERE "recording_state" IN ('ready', 'failed');

COMMIT;
