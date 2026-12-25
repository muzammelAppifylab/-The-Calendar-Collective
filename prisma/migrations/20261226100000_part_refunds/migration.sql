-- A part of a payment that went back is shown to staff ("20 of it was given back"). Until now only a whole refund was.
--
-- `bookings.part_refund_minor`, `part_refund_currency`   how much of it went back so far, in minor units; null = nothing.
-- `sales.part_refund_minor`                              the same, in the sale's own currency.
--
-- Set only from what the payment company says (never by staff). A whole refund stays `refunded_at`, as before.
--
-- Locks: columns without a default (no rewrite).
BEGIN;

ALTER TABLE "bookings"
    ADD COLUMN "part_refund_minor" INTEGER,
    ADD COLUMN "part_refund_currency" CHAR(3);
ALTER TABLE "sales" ADD COLUMN "part_refund_minor" INTEGER;

COMMIT;
