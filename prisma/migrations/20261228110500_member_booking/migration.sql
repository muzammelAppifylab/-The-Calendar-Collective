-- Members: a service only holders of some memberships may book, and a paid service their membership includes.
--
-- `appointments.member_plans`: the memberships it is about, `[{"key", "name"}]` (a subscription price of the catalogue, and its
--   name when it was saved, so a page never waits for the catalogue).
-- `appointments.members_only`, `member_free`: off, as before. `member_visits`: included so many times a billing period; null = every time.
-- `membership_uses`: how many visits to one service a membership (`memberships.id`, no foreign key: that table is the platform's)
--   took in one billing period, told apart by the day it ends. `used` changes only in the statement that books or cancels.
-- `bookings.membership_use_id`: the line a visit was taken from (no foreign key, like `client_package_id`).
--
-- Locks: a new table; columns that are null or have a constant default (no rewrite). `appointments` is a small table (one row per
-- service), so its CHECK is made at once; `bookings` gets only a column.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "member_plans" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "members_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "member_free" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "member_visits" SMALLINT,
  ADD CONSTRAINT "appointments_members_check" CHECK (
    jsonb_typeof("member_plans") = 'array' AND jsonb_array_length("member_plans") <= 10
    AND (NOT ("members_only" OR "member_free") OR jsonb_array_length("member_plans") > 0)
    AND ("member_visits" IS NULL OR "member_visits" BETWEEN 1 AND 99)
  );

CREATE TABLE "membership_uses" (
  "id" SERIAL NOT NULL,
  "membership_id" INTEGER NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "period_end" DATE NOT NULL,
  "used" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "membership_uses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "membership_uses_used_check" CHECK ("used" >= 0),
  CONSTRAINT "membership_uses_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
-- One line a membership, service and period: two bookings at once queue on it.
CREATE UNIQUE INDEX "membership_uses_membership_id_appointment_id_period_end_key" ON "membership_uses" ("membership_id", "appointment_id", "period_end");
CREATE INDEX "membership_uses_appointment_id_idx" ON "membership_uses" ("appointment_id");

ALTER TABLE "bookings" ADD COLUMN "membership_use_id" INTEGER;

COMMIT;
