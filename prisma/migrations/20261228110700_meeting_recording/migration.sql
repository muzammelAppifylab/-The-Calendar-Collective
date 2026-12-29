-- "Record the meeting" of a service that meets in this site's own room, who may watch it, and how many people the room takes.
-- Off to begin with, so every service and every room stays as it was. A room keeps what its service said when it was made
-- (`booking_syncs.recording_for`; null = not recorded). The recording itself is the platform's: nothing of it is stored here.
--
-- Locks: columns that are null or have a constant default (no rewrite). The CHECKs on `appointments` read a small table (one
-- row per service). `booking_syncs` may be large: its CHECK is made NOT VALID (no scan under the lock); every row is null.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "record_meeting" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "recording_for" VARCHAR(6) NOT NULL DEFAULT 'STAFF',
  ADD COLUMN "room_people" SMALLINT,
  ADD CONSTRAINT "appointments_recording_for_check" CHECK ("recording_for" IN ('STAFF', 'CLIENT')),
  ADD CONSTRAINT "appointments_room_people_check" CHECK ("room_people" BETWEEN 2 AND 300);

ALTER TABLE "booking_syncs"
  ADD COLUMN "recording_for" VARCHAR(6),
  ADD CONSTRAINT "booking_syncs_recording_for_check" CHECK ("recording_for" IN ('STAFF', 'CLIENT')) NOT VALID;

COMMIT;
