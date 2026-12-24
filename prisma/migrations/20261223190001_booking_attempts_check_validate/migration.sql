-- Checks the rows already there against the wider rule (every one passes: the old rule was narrower). ALONE, without BEGIN: it
-- only takes a lock that lets bookings go on.
ALTER TABLE "booking_attempts" VALIDATE CONSTRAINT "booking_attempts_kind_check";
