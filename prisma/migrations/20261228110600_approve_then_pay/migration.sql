-- "Approve first, then the client pays": a service paid online whose bookings wait for the host's yes before anything is
-- charged. Off for every service there is, so they all book as before.
--
-- `bookings.pay_asked_at` is when the host said yes: such a booking is PENDING_PAYMENT until it is paid or its hold ends.
-- `pay_gateway` and `pay_tries` belong to its checkout (src/server/approve-pay.ts).
--
-- Locks: new columns that are null or have a constant default (no rewrite of `bookings` or `appointments`). The CHECK is on
-- `appointments`, a small table, so it is made at once.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "approve_then_pay" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pay_within_hours" SMALLINT NOT NULL DEFAULT 24,
  ADD CONSTRAINT "appointments_pay_within_hours_check" CHECK ("pay_within_hours" IN (2, 12, 24, 48, 72));

ALTER TABLE "bookings"
  ADD COLUMN "pay_asked_at" TIMESTAMPTZ(3),
  ADD COLUMN "pay_gateway" VARCHAR(40),
  ADD COLUMN "pay_tries" SMALLINT NOT NULL DEFAULT 0;

COMMIT;
