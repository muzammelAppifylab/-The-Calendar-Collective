-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Trigram indexes for the bookings and contacts search (a name or a guest address, matched with ILIKE/LIKE
-- '<typed>%'): without them each search reads every booking in scope. GIN on gin_trgm_ops serves LIKE and
-- ILIKE on any pattern of 3+ characters. Expression-free but GIN: Prisma's schema can't hold the opclass, so
-- they live here only; a later `--create-only` migration must not drop them.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "bookings_first_name_trgm_idx" ON "bookings" USING gin ("first_name" gin_trgm_ops);
CREATE INDEX "bookings_last_name_trgm_idx" ON "bookings" USING gin ("last_name" gin_trgm_ops);
CREATE INDEX "bookings_email_trgm_idx" ON "bookings" USING gin ("email" gin_trgm_ops);

COMMIT;
