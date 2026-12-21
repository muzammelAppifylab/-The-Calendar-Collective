-- One unreleased active booking per email per appointment (replaces "bookings_appointment_email_active_key").
-- ALONE and CONCURRENTLY, no BEGIN (docs/agent/database.md "Big live tables"); lives here only (partial).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "bookings_appointment_email_upcoming_key" ON "bookings" ("appointment_id", "email")
  WHERE "email" IS NOT NULL AND "status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND "released_at" IS NULL;
