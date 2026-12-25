-- A small CSV comes straight to the browser now, with no row in `booking_exports` to count: `booking_attempts.kind` gains
-- `export` (one staff account's files an hour).
--
-- Locks: the CHECK is read again over `booking_attempts`, which holds one day of rows.
BEGIN;

ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar', 'message', 'hold', 'unfinished', 'start', 'export'));

COMMIT;
