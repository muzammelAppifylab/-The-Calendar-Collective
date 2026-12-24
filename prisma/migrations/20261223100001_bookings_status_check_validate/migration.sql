-- Checks the rows already there against the wider rules (every one passes: the old rules were narrower). ALONE, without
-- BEGIN: it only takes a lock that lets bookings go on.
ALTER TABLE "bookings" VALIDATE CONSTRAINT "bookings_status_check";
ALTER TABLE "booking_attempts" VALIDATE CONSTRAINT "booking_attempts_kind_check";
