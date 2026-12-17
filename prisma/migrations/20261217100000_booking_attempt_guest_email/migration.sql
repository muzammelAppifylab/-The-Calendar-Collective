-- The per-address guest limit (`guestEmail`) writes its own attempt kind; the old check let only `book` and `manage` in, so every guest booking failed.
BEGIN;

ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check" CHECK ("kind" IN ('book', 'manage', 'guestEmail'));

COMMIT;
