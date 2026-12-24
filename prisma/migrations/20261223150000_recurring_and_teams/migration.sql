-- Bookings that repeat or follow each other, and more ways to share a service between hosts. Everything new is off until
-- the owner turns it on, and every service and booking there is now stays as it is.
--
-- `appointments`
--   `assignment`: also FIXED_ROTATING, the hosts marked `appointment_hosts.fixed` plus one of the others, taken in turn.
--   `rr_mode`: also SHARE, by `appointment_hosts.share`.
--   `series_max`: clients may repeat a booking, at most this many visits (2 to 24); 0 = no.
--   `choose_min`, `choose_max`: COLLECTIVE only, clients choose who joins, so many people; null = every host joins.
-- `appointment_hosts`
--   `share`: SHARE only, this host's part of the bookings, compared with the others' (1 to 100).
--   `place_link`, `place_phone`, `place_address`: used instead of the service's own when this host gets the booking.
-- `appointment_combos`: other services a client may book right after this one (at most 5).
-- `booking_series`: bookings made together, `SERIES` (one service repeated) or `CHAIN` (several services back to back).
--   `bookings.series_id` has no foreign key (as `host_id`): bookings are never held up by it.
-- `bookings.hosts_chosen`: the client chose exactly these hosts, so a move keeps them.
--
-- Locks: a wider VARCHAR and columns with constant defaults, so no table is rewritten. The two changed CHECKs are on
-- `appointments`, a small table.
BEGIN;

ALTER TABLE "appointments" ALTER COLUMN "assignment" TYPE VARCHAR(16);
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_assignment_check";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_rr_mode_check";
ALTER TABLE "appointments"
  ADD COLUMN "series_max" SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN "choose_min" SMALLINT,
  ADD COLUMN "choose_max" SMALLINT;
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_assignment_check" CHECK ("assignment" IN ('SINGLE', 'ROUND_ROBIN', 'COLLECTIVE', 'FIXED_ROTATING')),
  ADD CONSTRAINT "appointments_rr_mode_check" CHECK ("rr_mode" IN ('AVAILABILITY', 'EQUAL', 'SHARE')),
  ADD CONSTRAINT "appointments_series_max_check" CHECK ("series_max" = 0 OR "series_max" BETWEEN 2 AND 24),
  ADD CONSTRAINT "appointments_choose_check" CHECK (
    ("choose_min" IS NULL AND "choose_max" IS NULL) OR ("choose_min" IS NOT NULL AND "choose_max" IS NOT NULL AND "choose_min" >= 1 AND "choose_max" BETWEEN "choose_min" AND 20)
  );

ALTER TABLE "appointment_hosts"
  ADD COLUMN "fixed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "share" SMALLINT NOT NULL DEFAULT 50,
  ADD COLUMN "place_link" VARCHAR(500),
  ADD COLUMN "place_phone" VARCHAR(16),
  ADD COLUMN "place_address" VARCHAR(300);
ALTER TABLE "appointment_hosts" ADD CONSTRAINT "appointment_hosts_share_check" CHECK ("share" BETWEEN 1 AND 100);

CREATE TABLE "appointment_combos" (
  "appointment_id" INTEGER NOT NULL,
  "other_id" INTEGER NOT NULL,
  "position" SMALLINT NOT NULL,
  CONSTRAINT "appointment_combos_pkey" PRIMARY KEY ("appointment_id", "other_id"),
  CONSTRAINT "appointment_combos_other_check" CHECK ("other_id" <> "appointment_id"),
  CONSTRAINT "appointment_combos_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "appointment_combos_other_id_fkey" FOREIGN KEY ("other_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "appointment_combos_other_id_idx" ON "appointment_combos" ("other_id");

CREATE TABLE "booking_series" (
  "id" SERIAL NOT NULL,
  "kind" VARCHAR(8) NOT NULL,
  "every" VARCHAR(8),
  "size" SMALLINT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "booking_series_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "booking_series_kind_check" CHECK (("kind" = 'SERIES' AND "every" IN ('WEEK', 'TWO_WEEKS', 'MONTH')) OR ("kind" = 'CHAIN' AND "every" IS NULL)),
  CONSTRAINT "booking_series_size_check" CHECK ("size" BETWEEN 2 AND 24)
);

ALTER TABLE "bookings"
  ADD COLUMN "series_id" INTEGER,
  ADD COLUMN "series_position" SMALLINT,
  ADD COLUMN "hosts_chosen" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
