-- A request nobody answers is refused by itself when its time comes: the host is reminded of it once before that.
-- `request_reminded_at`: when that was; null = not yet. Found by the index on (`status`, `hold_expires_at`) that ends them.
--
-- Locks: a column without a default (no rewrite).
BEGIN;

ALTER TABLE "bookings" ADD COLUMN "request_reminded_at" TIMESTAMPTZ(3);

COMMIT;
