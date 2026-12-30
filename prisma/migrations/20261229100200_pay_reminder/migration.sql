-- "Approve first, then pay": when the client was reminded that their approved booking still has to be paid. One reminder for
-- each time they are asked to pay (src/server/booking-notices.ts); asked again (more time, another address) clears it.
--
-- Locks: a nullable column without a default (no rewrite of `bookings`).
BEGIN;

ALTER TABLE "bookings" ADD COLUMN "pay_reminded_at" TIMESTAMPTZ(3);

COMMIT;
