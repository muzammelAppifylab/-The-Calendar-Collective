-- Erasing a client's details (src/server/erase.ts) also takes them off the bookings they were a guest of: found by
-- address. CONCURRENTLY: no lock on the live table (a statement of its own, no transaction).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "booking_guests_email_idx" ON "booking_guests" ("email");
