-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Guests, cancel reason, cutoff per appointment (docs/CALENDLY-PARITY-DESIGN.md §3.2, step 2.5).
-- `booking_guests`: up to 10 people the invitee adds to their booking (position 0..9), each address
-- lower-cased and once per booking. They get the booking's emails and calendar file (never its manage
-- link): `token_hash` is the SHA-256 of the guest's own link token (calendar file and join page only),
-- set by the outbox drain when it sends the guest's confirmation; the token itself is only emailed.
-- `appointments.allow_guests`: the invitee may add guests (on by default, as Calendly; one-to-one
-- appointments only, checked in code). `appointments.cancel_cutoff_min`: how many minutes before the start
-- the invitee's own cancel and reschedule close (0 to 30 days); NULL = 240, as before.
-- `bookings.cancel_note`: the reason typed when cancelling (500 characters). `cancel_reason` keeps saying
-- who cancelled (`invitee`, `host`, `payment_failed`, `payment_timeout`).
-- `booking_attempts.weight`: how many sends one attempt stands for (the guests of one booking count
-- toward the IP's guest budget as one row); kinds `guestInvite` (a guest's address, hashed) and `guests`.
BEGIN;

CREATE TABLE "booking_guests" (
    "booking_id" INTEGER NOT NULL,
    "position" SMALLINT NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "token_hash" CHAR(64),

    CONSTRAINT "booking_guests_pkey" PRIMARY KEY ("booking_id", "position"),
    CONSTRAINT "booking_guests_position_check" CHECK ("position" BETWEEN 0 AND 9),
    CONSTRAINT "booking_guests_email_check" CHECK ("email" = lower("email") AND length("email") BETWEEN 3 AND 254)
);

CREATE UNIQUE INDEX "booking_guests_booking_id_email_key" ON "booking_guests"("booking_id", "email");
CREATE UNIQUE INDEX "booking_guests_token_hash_key" ON "booking_guests"("token_hash");

ALTER TABLE "booking_guests" ADD CONSTRAINT "booking_guests_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "appointments"
  ADD COLUMN "allow_guests" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "cancel_cutoff_min" INTEGER;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_cancel_cutoff_min_check"
  CHECK ("cancel_cutoff_min" IS NULL OR "cancel_cutoff_min" BETWEEN 0 AND 43200);

ALTER TABLE "bookings" ADD COLUMN "cancel_note" VARCHAR(500);

ALTER TABLE "booking_attempts" ADD COLUMN "weight" SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_weight_check" CHECK ("weight" BETWEEN 1 AND 100);
ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests'));

COMMIT;
