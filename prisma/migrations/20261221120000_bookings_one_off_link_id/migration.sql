-- The single-use link a booking was made through (`one_off_links.id`; no foreign key: links are purged, a booking
-- outlives its link). A paid hold made through one that runs out, or that its booker walks away from, gives the
-- link's use back; a late payment that revives it takes the use again. A nullable column with no default: adding
-- it only changes the catalogue (no table rewrite, no long lock on `bookings`).
ALTER TABLE "bookings" ADD COLUMN "one_off_link_id" INTEGER;
