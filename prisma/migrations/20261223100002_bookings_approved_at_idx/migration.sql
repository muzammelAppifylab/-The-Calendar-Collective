-- Analytics reads the requests approved in a range of days. ALONE, without BEGIN: bookings go on while it is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "bookings_approved_at_idx" ON "bookings" ("approved_at") WHERE "approved_at" IS NOT NULL;
