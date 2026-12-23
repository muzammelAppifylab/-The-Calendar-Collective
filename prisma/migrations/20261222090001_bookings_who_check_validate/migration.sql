-- Checks the rows already there against the wider `bookings_who_check` (every one passes: the old rule was
-- stricter). On its own: it reads the whole table, but only takes a lock that bookings don't wait on.
ALTER TABLE "bookings" VALIDATE CONSTRAINT "bookings_who_check";
