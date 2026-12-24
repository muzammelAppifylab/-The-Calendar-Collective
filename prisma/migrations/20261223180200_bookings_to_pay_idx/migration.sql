-- The bookings still to pay at the location (the Bookings filter). ALONE, without BEGIN: bookings go on while it is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "bookings_to_pay_idx" ON "bookings" ("starts_at", "id") WHERE "due_minor" IS NOT NULL AND "due_paid_at" IS NULL AND "status" = 'CONFIRMED';
