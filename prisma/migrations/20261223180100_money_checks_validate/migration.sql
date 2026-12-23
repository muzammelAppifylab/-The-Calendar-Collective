-- Checks the bookings already there against the new rule (every one passes: the columns are empty). ALONE, without BEGIN: it
-- only takes a lock that lets bookings go on.
ALTER TABLE "bookings" VALIDATE CONSTRAINT "bookings_due_check";
