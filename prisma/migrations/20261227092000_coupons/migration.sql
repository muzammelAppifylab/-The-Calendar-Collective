-- Coupons: a code opens a cheaper ready price of one service, at one length ("Code SUMMER uses the price: Haircut, summer").
-- The price is a key of the owner's catalogue, like the service's own prices; nothing shows it without the code.
--
-- `uses` is only ever counted up in the statement that writes the booking (`src/server/coupons.ts`), and the CHECK keeps it
-- under `max_uses`: two people never take the last use. `closed_at`: stopped by staff; the row stays for its bookings.
-- `bookings.coupon_id` has no foreign key, like `one_off_link_id`: a booking keeps saying which code it used.
-- `booking_attempts.kind` gains `code` (codes tried from one IP).
--
-- Locks: `bookings` gains a column that may be null (no rewrite); the CHECK is read again over `booking_attempts`, which
-- holds one day of rows.
BEGIN;

CREATE TABLE "coupons" (
  "id" SERIAL PRIMARY KEY,
  "code" VARCHAR(32) NOT NULL,
  "appointment_id" INTEGER NOT NULL REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "duration_min" INTEGER NOT NULL,
  "price_key" VARCHAR(63) NOT NULL,
  "max_uses" INTEGER,
  "uses" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(3),
  "closed_at" TIMESTAMPTZ(3),
  "created_by" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "coupons_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
  CONSTRAINT "coupons_uses_check" CHECK ("uses" >= 0 AND ("max_uses" IS NULL OR ("max_uses" BETWEEN 1 AND 10000 AND "uses" <= "max_uses")))
);
-- One working coupon per code, service and length; the same code may open a price of another service too.
CREATE UNIQUE INDEX "coupons_open_key" ON "coupons" ("appointment_id", "code", "duration_min") WHERE "closed_at" IS NULL;
CREATE INDEX "coupons_appointment_id_idx" ON "coupons" ("appointment_id");

ALTER TABLE "bookings" ADD COLUMN "coupon_id" INTEGER;

ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar', 'message', 'hold', 'unfinished', 'start', 'export', 'code'));

COMMIT;
