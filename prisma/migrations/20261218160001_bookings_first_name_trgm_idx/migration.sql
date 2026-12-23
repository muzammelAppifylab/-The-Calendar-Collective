-- Trigram GIN index for the bookings and contacts search on "first_name" (GIN on gin_trgm_ops serves LIKE and ILIKE on
-- any pattern of 3+ characters). ALONE and CONCURRENTLY, no BEGIN: "bookings" is a big live table and this
-- must not block booking writes while it builds (docs/agent/database.md "Big live tables"). Prisma's schema
-- can't hold the opclass, so it lives here only; a later `--create-only` migration must not drop it. A failed
-- build leaves an INVALID index: drop it and build it again in a new migration.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "bookings_first_name_trgm_idx" ON "bookings" USING gin ("first_name" gin_trgm_ops);
