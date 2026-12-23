-- One unreleased active booking per account per appointment (replaces "bookings_appointment_user_active_key",
-- dropped two migrations on). ALONE and CONCURRENTLY, no BEGIN: "bookings" is a big live table
-- (docs/agent/database.md "Big live tables"). Prisma's schema can't hold a partial index: it lives here only.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "bookings_appointment_user_upcoming_key" ON "bookings" ("appointment_id", "user_id")
  WHERE "user_id" IS NOT NULL AND "status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND "released_at" IS NULL;
