-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Several locations + several durations (docs/CALENDLY-PARITY-DESIGN.md §3.2, step 2.4).
-- `appointment_locations`: the places or ways an appointment can meet, in the host's order (position
-- 0..4, at most 5), the invitee picks one. Kinds: IN_PERSON (value = the address; empty = "the host
-- tells you where", as before), PHONE_INVITEE (the invitee gives a number when booking; no value),
-- PHONE_HOST (value = the host's number), LINK (value = the host's own https link, as `meeting_url`)
-- and PLATFORM_MEETING (the platform's meeting, docs/agent/meetings.md; no value).
-- `bookings.location_kind` / `location_value`: the location the invitee chose, kept on the booking as
-- it was then (the invitee's number for PHONE_INVITEE). NULL = a booking made before this step: it
-- meets at its appointment's first location, as before.
-- `appointments.duration_options`: every duration offered, the default (`duration_min`) first, 2 to 4
-- whole minutes; `[]` = only `duration_min`. One-to-one appointments only (capacity 1).
-- Each appointment's location as it is now (`location_kind`, `location_text`, `meeting_url`) becomes its
-- one row here, so it books and meets as before. The old columns stay (read by nothing now, only for
-- an appointment saved by the code still running between Migrate and Deploy) until a later migration
-- drops them.
BEGIN;

CREATE TABLE "appointment_locations" (
    "appointment_id" INTEGER NOT NULL,
    "position" SMALLINT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "value" VARCHAR(500),

    CONSTRAINT "appointment_locations_pkey" PRIMARY KEY ("appointment_id", "position"),
    CONSTRAINT "appointment_locations_position_check" CHECK ("position" BETWEEN 0 AND 4),
    CONSTRAINT "appointment_locations_kind_check"
      CHECK ("kind" IN ('IN_PERSON', 'PHONE_INVITEE', 'PHONE_HOST', 'LINK', 'PLATFORM_MEETING')),
    -- The host's number and link need a value; the invitee's number and the platform's meeting have none.
    CONSTRAINT "appointment_locations_value_check" CHECK (
      ("kind" NOT IN ('PHONE_HOST', 'LINK') OR ("value" IS NOT NULL AND length(btrim("value")) > 0))
      AND ("kind" NOT IN ('PHONE_INVITEE', 'PLATFORM_MEETING') OR "value" IS NULL))
);

ALTER TABLE "appointment_locations" ADD CONSTRAINT "appointment_locations_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "bookings"
  ADD COLUMN "location_kind" VARCHAR(16),
  ADD COLUMN "location_value" VARCHAR(500);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_location_kind_check" CHECK (
  "location_kind" IS NULL
  OR ("location_kind" IN ('IN_PERSON', 'PHONE_INVITEE', 'PHONE_HOST', 'LINK', 'PLATFORM_MEETING')
      AND ("location_kind" <> 'PHONE_INVITEE' OR "location_value" IS NOT NULL)));

ALTER TABLE "appointments" ADD COLUMN "duration_options" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_duration_options_check" CHECK (
  jsonb_typeof("duration_options") = 'array'
  AND jsonb_array_length("duration_options") <= 4
  AND (jsonb_array_length("duration_options") <= 1 OR "capacity" = 1));

-- Today's location of every appointment, as its only location.
INSERT INTO "appointment_locations" ("appointment_id", "position", "kind", "value")
SELECT a."id", 0,
  CASE
    WHEN a."location_kind" = 'IN_PERSON' THEN 'IN_PERSON'
    WHEN NULLIF(btrim(a."meeting_url"), '') IS NOT NULL THEN 'LINK'
    ELSE 'PLATFORM_MEETING'
  END,
  CASE
    WHEN a."location_kind" = 'IN_PERSON' THEN NULLIF(btrim(a."location_text"), '')
    WHEN NULLIF(btrim(a."meeting_url"), '') IS NOT NULL THEN btrim(a."meeting_url")
    ELSE NULL
  END
FROM "appointments" a;

COMMIT;
