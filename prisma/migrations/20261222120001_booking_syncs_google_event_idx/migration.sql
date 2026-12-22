-- "Is this Google event one of our own bookings?" (a calendar read never counts those as busy). Only the google rows, and
-- none exist yet. CONCURRENTLY: bookings go on meanwhile (a statement of its own, no transaction).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "booking_syncs_google_event_idx" ON "booking_syncs" ("external_id") WHERE "target" = 'google_event';
