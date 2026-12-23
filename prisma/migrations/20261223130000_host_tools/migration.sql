-- Tools for hosts: a one-off meeting, a limit on upcoming bookings per client, what clients may change by themselves,
-- asking a client to choose a new time, who didn't come, and a word when visitors find no free time.
--
-- `appointments`: every new column keeps what a service does today.
--   `one_off`: made for one meeting with its single-use link. It is always UNLISTED, and books only through that link.
--   `max_upcoming`: with `allow_repeat`, how many upcoming bookings one client may have (2 to 50); null = no limit.
--   `allow_cancel`, `allow_move`: whether clients may cancel or move their booking themselves.
--   `move_past_days`: for how many days after it ended a client may still move a visit (0 = not at all).
-- `bookings.move_asked_at`: the host asked the client to choose a new time, and they haven't yet.
-- `bookings.host_no_show_at`, `booking_guests.no_show_at`: the host, or one guest, didn't come.
-- `platform_settings.tell_no_times`: email the site when visitors find no free time (off).
-- `empty_searches`: how often that happened, per service and day (UTC). Nothing about the visitor is kept.
--
-- Locks: columns with a constant default (no rewrite). `appointments` and `platform_settings` are small tables.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "one_off" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "max_upcoming" SMALLINT,
  ADD COLUMN "allow_cancel" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "allow_move" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "move_past_days" SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_one_off_check" CHECK (NOT "one_off" OR "visibility" = 'UNLISTED'),
  ADD CONSTRAINT "appointments_max_upcoming_check" CHECK ("max_upcoming" IS NULL OR ("allow_repeat" AND "max_upcoming" BETWEEN 2 AND 50)),
  ADD CONSTRAINT "appointments_move_past_days_check" CHECK ("move_past_days" IN (0, 1, 3, 7, 14, 30));

ALTER TABLE "bookings" ADD COLUMN "move_asked_at" TIMESTAMPTZ(3), ADD COLUMN "host_no_show_at" TIMESTAMPTZ(3);
ALTER TABLE "booking_guests" ADD COLUMN "no_show_at" TIMESTAMPTZ(3);
ALTER TABLE "platform_settings" ADD COLUMN "tell_no_times" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "empty_searches" (
  "appointment_id" INTEGER NOT NULL,
  "day" DATE NOT NULL,
  "hits" INTEGER NOT NULL DEFAULT 1,
  "emailed_at" TIMESTAMPTZ(3),
  CONSTRAINT "empty_searches_pkey" PRIMARY KEY ("appointment_id", "day"),
  CONSTRAINT "empty_searches_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "empty_searches_day_idx" ON "empty_searches" ("day");

COMMIT;
