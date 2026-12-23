-- The trigram extension for the bookings and contacts search (a name or a guest address, matched with
-- ILIKE/LIKE '<typed>%'). Its three GIN indexes on "bookings" are built in the next three migrations, each
-- ALONE and CONCURRENTLY: "bookings" is a big live table, and a plain CREATE INDEX would block every booking
-- write while it builds (docs/agent/database.md "Big live tables").
CREATE EXTENSION IF NOT EXISTS pg_trgm;
