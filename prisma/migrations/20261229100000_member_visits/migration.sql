-- Included visits that come back into the billing period of now, and staff's corrections (src/server/member-booking.ts).
--
-- `membership_uses.used` may go below zero: a visit given back into a period that took none yet, or one staff added, leaves the
--   member one more than the service includes (left = included - used). Before, the count stopped at zero and that visit was lost.
--
-- Locks: a CHECK swapped on a small table (one row a membership, service and period), checked at once; no rewrite, no data changed.
BEGIN;

ALTER TABLE "membership_uses"
  DROP CONSTRAINT "membership_uses_used_check",
  ADD CONSTRAINT "membership_uses_used_check" CHECK ("used" >= -1000);

COMMIT;
