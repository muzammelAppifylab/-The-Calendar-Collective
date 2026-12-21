-- The cleanup's "confirmation never went" look-up (booking-notices.ts runBookingCleanup): only confirmed bookings
-- whose confirmation is still unsent, by when they were made, so it reads a handful of rows instead of scanning every
-- confirmed booking every 15 minutes. ALONE and CONCURRENTLY, no BEGIN (docs/agent/database.md "Big live tables");
-- partial, so it lives here only.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "bookings_unconfirmed_created_at_idx" ON "bookings" ("created_at")
  WHERE "status" = 'CONFIRMED' AND "confirmation_sent_at" IS NULL;
