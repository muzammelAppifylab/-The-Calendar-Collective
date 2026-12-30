-- The day a paused service takes bookings again: the first moment of that day, in the service's zone. Empty for every service
-- there is, so a pause goes on until it is taken off, as before.
--
-- Locks: `appointments` gains one column without a default (no rewrite), a moment's ACCESS EXCLUSIVE lock. Nothing to check: the
-- day means something only beside `paused` (src/server/paused.ts), so there is no wrong pair of the two.
BEGIN;

ALTER TABLE "appointments" ADD COLUMN "paused_until" TIMESTAMPTZ(3);

COMMIT;
