-- Whether the client is told when staff cancel their booking: chosen in the dialog, kept with the booking so the outbox, a
-- retry and a delayed automation all read the same answer. Null = nobody chose, the service's own setting decides (every
-- booking so far, a client's own cancel, the public API).
--
-- Locks: `bookings` gains one nullable column without a default (no rewrite, a brief ACCESS EXCLUSIVE lock).
BEGIN;

ALTER TABLE "bookings" ADD COLUMN "cancel_tell_client" BOOLEAN;

COMMIT;
