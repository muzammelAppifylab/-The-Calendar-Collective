-- "Refund owed" (`GET /bookings/admin?needs=refund`, the overview's count): a handful of rows, whatever the table holds,
-- but building it reads the whole table. CONCURRENTLY: bookings go on meanwhile (a statement of its own, no transaction).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "bookings_needs_refund_idx" ON "bookings" ("starts_at", "id") WHERE "needs_refund";
