-- Safer and easier booking: a host approves a booking first, a client offers several times, a time is held while the
-- form is filled in, people who may not book, "Yes, I'm coming", and paying without an account.
--
-- `appointments`: every new column is off by default, so a service books exactly as before.
--   `require_account`: clients sign in first (their email was checked with the platform's own code).
--   `approval`: OFF, ALWAYS, SHORT_NOTICE (it starts in less than `approval_notice_min`) or FREE_EMAIL (a free mail address).
--   `offer_times`: how many times a client may offer for the host to pick from (0 = off, 2 to 10).
--   `hold_min`: minutes a time is kept for a client who is filling in the form (0 = off).
-- `bookings.status` gets PENDING_APPROVAL: it keeps its time until `hold_expires_at` (its start), like an unpaid hold.
-- `bookings.approved_at`: when its host said yes, the day analytics counts it on.
-- `booking_offers`: the times a client offered; the booking itself is at the first, and none of them is kept.
-- `slot_holds`: a time somebody is filling the form in for. `token_hash`: their browser's own secret.
-- `blocked_clients`: addresses (or whole domains) that may not book online.
--
-- Locks: columns with a constant default (no rewrite). The status CHECK is added NOT VALID (every row already meets the
-- narrower one), so `bookings` is not scanned under the lock.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "require_account" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "approval" VARCHAR(12) NOT NULL DEFAULT 'OFF',
  ADD COLUMN "approval_notice_min" INTEGER NOT NULL DEFAULT 1440,
  ADD COLUMN "offer_times" SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN "hold_min" SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_approval_check" CHECK ("approval" IN ('OFF', 'ALWAYS', 'SHORT_NOTICE', 'FREE_EMAIL') AND "approval_notice_min" BETWEEN 60 AND 43200),
  ADD CONSTRAINT "appointments_offer_times_check" CHECK ("offer_times" = 0 OR "offer_times" BETWEEN 2 AND 10),
  ADD CONSTRAINT "appointments_hold_min_check" CHECK ("hold_min" BETWEEN 0 AND 15);

ALTER TABLE "bookings" ADD COLUMN "attending_at" TIMESTAMPTZ(3), ADD COLUMN "approved_at" TIMESTAMPTZ(3);
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_status_check";
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_status_check"
  CHECK ("status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL', 'CANCELLED', 'NO_SHOW')) NOT VALID;

CREATE TABLE "booking_offers" (
  "booking_id" INTEGER NOT NULL,
  "position" SMALLINT NOT NULL,
  "starts_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "booking_offers_pkey" PRIMARY KEY ("booking_id", "position"),
  CONSTRAINT "booking_offers_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "slot_holds" (
  "token_hash" CHAR(64) NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "host_id" INTEGER NOT NULL,
  "blocked_from" TIMESTAMPTZ(3) NOT NULL,
  "blocked_to" TIMESTAMPTZ(3) NOT NULL,
  "seat_key" BIGINT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "slot_holds_pkey" PRIMARY KEY ("token_hash", "host_id"),
  CONSTRAINT "slot_holds_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "slot_holds_host_id_expires_at_idx" ON "slot_holds" ("host_id", "expires_at");
CREATE INDEX "slot_holds_expires_at_idx" ON "slot_holds" ("expires_at");
CREATE INDEX "slot_holds_appointment_id_idx" ON "slot_holds" ("appointment_id");

CREATE TABLE "blocked_clients" (
  "id" SERIAL NOT NULL,
  "value" VARCHAR(254) NOT NULL,
  "note" VARCHAR(200) NOT NULL DEFAULT '',
  "created_by" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "blocked_clients_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "blocked_clients_value_key" ON "blocked_clients" ("value");

-- Holding a time is limited like booking one.
ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar', 'message', 'hold')) NOT VALID;

ALTER TABLE "notification_rules" ADD COLUMN "ask_attending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "platform_settings" ADD COLUMN "guest_pay_enabled" BOOLEAN NOT NULL DEFAULT false;

-- The owner's own payment provider: a guest pays too (their booking is how the payment finds them).
ALTER TABLE "provider_checkouts" ALTER COLUMN "user_id" DROP NOT NULL;

COMMIT;
