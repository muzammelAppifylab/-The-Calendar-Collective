-- One UPCOMING booking per person per appointment, not one for ever: a booking whose meeting has ended is
-- released (`released_at`) when the same person books that appointment again, so a weekly client books next
-- week's session. The one-per-person unique indexes are rebuilt with `released_at IS NULL` in the next
-- migrations. A nullable column with no default: catalogue only, no rewrite of the live table.
BEGIN;
ALTER TABLE "bookings" ADD COLUMN "released_at" TIMESTAMPTZ(3);
COMMIT;
