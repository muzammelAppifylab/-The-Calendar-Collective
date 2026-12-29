-- A pin on the map for a service's address: where exactly an in-person place is, for the map a client may open. No pin (the
-- default) = the address only, as before. Bookings keep only their address: their pin is the service's place with the same one.
--
-- Locks: `appointment_locations` gains two nullable columns (no rewrite); it is a small table (at most 5 rows per service), so
-- the CHECKs are made at once.
BEGIN;

ALTER TABLE "appointment_locations"
  ADD COLUMN "pin_lat" DECIMAL(8,6),
  ADD COLUMN "pin_lng" DECIMAL(9,6),
  ADD CONSTRAINT "appointment_locations_pin_both_check" CHECK (("pin_lat" IS NULL) = ("pin_lng" IS NULL)),
  ADD CONSTRAINT "appointment_locations_pin_lat_check" CHECK ("pin_lat" BETWEEN -90 AND 90),
  ADD CONSTRAINT "appointment_locations_pin_lng_check" CHECK ("pin_lng" BETWEEN -180 AND 180),
  ADD CONSTRAINT "appointment_locations_pin_kind_check" CHECK ("pin_lat" IS NULL OR "kind" = 'IN_PERSON');

COMMIT;
