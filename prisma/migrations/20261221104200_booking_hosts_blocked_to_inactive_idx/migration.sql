-- The cleanup purges inactive "booking_hosts" rows (cancelled bookings, released holds) 13 months after they
-- ended (docs/CALENDLY-PARITY-DESIGN.md), 5,000 at a time, oldest first: this partial index finds them without
-- reading the active rows. ALONE and CONCURRENTLY, no BEGIN: "booking_hosts" is a big live table (one row per
-- host per booking) and this must not block booking writes (docs/agent/database.md "Big live tables").
-- Partial: Prisma's schema can't hold it, so it lives here only.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "booking_hosts_blocked_to_inactive_idx" ON "booking_hosts" ("blocked_to") WHERE NOT "active";
