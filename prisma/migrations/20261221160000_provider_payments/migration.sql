-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- The owner picks how paid bookings are paid (docs/agent/payments-providers.md): the built-in payments
-- (`platform`, the default and what a site without a row does), or their own Ezypay, Stripe or PayPal.
-- New tables only: nothing existing changes.
-- `provider_settings`: one row (id 1), the owner's pick.
-- `provider_prices`: one-time prices made at the picked provider from the Payments screen; an appointment
-- charges one by its KEY. One live row per (provider, mode, key) (`provider_prices_live_key`, partial: an
-- archived price frees its key for the new amount). `provider_price_id` is null only for PayPal (its Orders
-- API takes the stored amount).
-- `provider_checkouts`: one per payment attempt for a booking (its id is the `ref` and the idempotency key).
-- `provider_events`: each webhook event once.
BEGIN;

CREATE TABLE "provider_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "provider" VARCHAR(10) NOT NULL DEFAULT 'platform',
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_settings_one_row_check" CHECK ("id" = 1),
    CONSTRAINT "provider_settings_provider_check" CHECK ("provider" IN ('platform', 'ezypay', 'stripe', 'paypal'))
);

CREATE TABLE "provider_prices" (
    "id" SERIAL NOT NULL,
    "key" VARCHAR(63) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "provider" VARCHAR(10) NOT NULL,
    "mode" VARCHAR(4) NOT NULL,
    "provider_price_id" VARCHAR(120),
    "provider_product_id" VARCHAR(120),
    "amount_minor" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "interval" VARCHAR(8) NOT NULL DEFAULT 'one_time',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "provider_prices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_prices_provider_check" CHECK ("provider" IN ('ezypay', 'stripe', 'paypal')),
    CONSTRAINT "provider_prices_mode_check" CHECK ("mode" IN ('test', 'live')),
    CONSTRAINT "provider_prices_interval_check" CHECK ("interval" = 'one_time'),
    CONSTRAINT "provider_prices_amount_check" CHECK ("amount_minor" > 0),
    CONSTRAINT "provider_prices_key_check" CHECK ("key" ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
    CONSTRAINT "provider_prices_provider_price_id_check" CHECK ("provider" = 'paypal' OR "provider_price_id" IS NOT NULL)
);

CREATE TABLE "provider_checkouts" (
    "id" SERIAL NOT NULL,
    "booking_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "price_id" INTEGER NOT NULL,
    "provider" VARCHAR(10) NOT NULL,
    "mode" VARCHAR(4) NOT NULL,
    "provider_ref" VARCHAR(120),
    "provider_payment_id" VARCHAR(120),
    "status" VARCHAR(8) NOT NULL DEFAULT 'open',
    "paid_at" TIMESTAMPTZ(3),
    "refunded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "provider_checkouts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_checkouts_provider_check" CHECK ("provider" IN ('ezypay', 'stripe', 'paypal')),
    CONSTRAINT "provider_checkouts_mode_check" CHECK ("mode" IN ('test', 'live')),
    CONSTRAINT "provider_checkouts_status_check" CHECK ("status" IN ('open', 'paid', 'failed', 'refunded'))
);

CREATE TABLE "provider_events" (
    "provider" VARCHAR(10) NOT NULL,
    "event_id" VARCHAR(120) NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_events_pkey" PRIMARY KEY ("provider","event_id")
);

CREATE INDEX "provider_prices_provider_mode_id_idx" ON "provider_prices"("provider", "mode", "id");
CREATE UNIQUE INDEX "provider_prices_live_key" ON "provider_prices"("provider", "mode", "key") WHERE "archived_at" IS NULL;

CREATE INDEX "provider_checkouts_booking_id_idx" ON "provider_checkouts"("booking_id");
CREATE INDEX "provider_checkouts_price_id_idx" ON "provider_checkouts"("price_id");
CREATE INDEX "provider_checkouts_provider_provider_payment_id_idx" ON "provider_checkouts"("provider", "provider_payment_id");
CREATE UNIQUE INDEX "provider_checkouts_provider_provider_ref_key" ON "provider_checkouts"("provider", "provider_ref");

ALTER TABLE "provider_checkouts" ADD CONSTRAINT "provider_checkouts_price_id_fkey" FOREIGN KEY ("price_id") REFERENCES "provider_prices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "provider_checkouts" ADD CONSTRAINT "provider_checkouts_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
