-- Packages give slots: once (a one-time price; they don't end), or new ones each month (a monthly or yearly price).
--   A subscriber has one `client_packages` row per month: its slots end when the next ones come, so nothing carries over.
BEGIN;

-- Nothing reads "good for" any more; the columns go in a later release, so the version still serving keeps working.
ALTER TABLE "packages" ALTER COLUMN "valid_for" SET DEFAULT 6, ALTER COLUMN "valid_unit" SET DEFAULT 'MONTHS';

ALTER TABLE "client_packages" ALTER COLUMN "sale_id" DROP NOT NULL, ALTER COLUMN "expires_at" DROP NOT NULL, ADD COLUMN "membership_id" INTEGER;
-- Slots bought once don't end any more; those sold with a last day before this keep it.
ALTER TABLE "client_packages" ADD CONSTRAINT "client_packages_from_check"
  CHECK (("sale_id" IS NOT NULL AND "membership_id" IS NULL) OR ("sale_id" IS NULL AND "membership_id" IS NOT NULL AND "expires_at" IS NOT NULL));
-- The same month is never given twice, however many ask for it at once.
CREATE UNIQUE INDEX "client_packages_membership_id_package_id_expires_at_key" ON "client_packages" ("membership_id", "package_id", "expires_at");
CREATE INDEX "packages_price_key_idx" ON "packages" ("price_key");
CREATE INDEX "memberships_price_key_idx" ON "memberships" ("price_key");

ALTER TABLE "package_entries" DROP CONSTRAINT "package_entries_kind_check";
ALTER TABLE "package_entries" ADD CONSTRAINT "package_entries_kind_check" CHECK ("kind" IN ('BOUGHT', 'MONTHLY', 'VISIT', 'BACK', 'STAFF', 'REFUNDED'));

-- The end of the slot month `at` is in, for a subscription paid until `paid_until` (both UTC): the same day each month, the last
-- day of a shorter one. NULL once the paid time is over: new slots wait for the payment.
CREATE FUNCTION "slot_month_end"("paid_until" timestamp, "at" timestamp) RETURNS timestamp LANGUAGE sql IMMUTABLE AS $$
  SELECT min("paid_until" - make_interval(months => k)) FROM generate_series(0, 60) k WHERE "paid_until" - make_interval(months => k) > "at"
$$;

COMMIT;
