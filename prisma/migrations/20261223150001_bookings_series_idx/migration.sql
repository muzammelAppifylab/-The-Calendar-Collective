-- The bookings of one series or chain. ALONE, without BEGIN: bookings go on while it is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "bookings_series_id_idx" ON "bookings" ("series_id", "series_position") WHERE "series_id" IS NOT NULL;
