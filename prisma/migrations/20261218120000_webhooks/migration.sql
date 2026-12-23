-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Outgoing webhooks (docs/CALENDLY-PARITY-DESIGN.md "Outgoing webhooks", step 2.6).
-- `webhook_subscriptions`: at most 20 per site (the route's cap). `events` is a bitmask (1 booking.created,
-- 2 booking.cancelled, 4 booking.rescheduled, 8 booking.no_show). `secret` = `whsec_` + base64 of 32 random
-- bytes, server only, shown once. `status`: active, off (staff turned it off), gone (the receiver answered
-- 410), failing (every delivery failed for 24 hours). `(status, id)`: the drain's "which events does anyone
-- want" read and the list.
-- `webhook_deliveries`: one row per event per subscription, inserted by the outbox drain (each once: the
-- unique key on subscription, booking, booking version and event), posted by the minute drain, which
-- CLAIMS due rows on the partial index `(next_at) WHERE status = 'pending'` (`FOR UPDATE SKIP LOCKED`).
-- `event_id` (a ULID) is the `webhook-id` header and `body` the exact signed bytes, the same on every
-- retry. `(subscription_id, id)`: a subscription's recent deliveries, newest first. `(created_at)`: the
-- cleanup purges rows 30 days old, 5,000 at a time.
-- `booking_syncs` takes a `webhooks` target: per booking, what the webhooks last announced (event and
-- times), so a reschedule can say where it moved from and the drain never announces a change twice.
BEGIN;

CREATE TABLE "webhook_subscriptions" (
    "id" SERIAL NOT NULL,
    "url" VARCHAR(500) NOT NULL,
    "events" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'active',
    "failing_since" TIMESTAMPTZ(3),
    "secret" VARCHAR(60) NOT NULL,
    "notify_email" VARCHAR(254),
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "webhook_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_subscriptions_events_check" CHECK ("events" BETWEEN 1 AND 15),
    CONSTRAINT "webhook_subscriptions_status_check" CHECK ("status" IN ('active', 'off', 'gone', 'failing')),
    CONSTRAINT "webhook_subscriptions_url_check" CHECK ("url" ~ '^https://'),
    CONSTRAINT "webhook_subscriptions_secret_check" CHECK ("secret" ~ '^whsec_[A-Za-z0-9+/]{43}=$')
);

CREATE TABLE "webhook_deliveries" (
    "id" BIGSERIAL NOT NULL,
    "subscription_id" INTEGER NOT NULL,
    "event_id" CHAR(26) NOT NULL,
    "event" VARCHAR(24) NOT NULL,
    "booking_id" INTEGER,
    "booking_version" INTEGER,
    "body" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMPTZ(3),
    "response_code" SMALLINT,
    "last_error" VARCHAR(16),
    "delivered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "webhook_deliveries_status_check" CHECK ("status" IN ('pending', 'delivered', 'failed', 'cancelled')),
    CONSTRAINT "webhook_deliveries_event_check"
      CHECK ("event" IN ('booking.created', 'booking.cancelled', 'booking.rescheduled', 'booking.no_show', 'webhook.test')),
    CONSTRAINT "webhook_deliveries_event_id_check" CHECK ("event_id" ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
    CONSTRAINT "webhook_deliveries_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "webhook_deliveries_body_check" CHECK (length("body") <= 16384),
    CONSTRAINT "webhook_deliveries_booking_check" CHECK (("booking_id" IS NULL) = ("booking_version" IS NULL))
);

CREATE INDEX "webhook_subscriptions_status_id_idx" ON "webhook_subscriptions"("status", "id");

CREATE UNIQUE INDEX "webhook_deliveries_subscription_id_booking_id_booking_versi_key"
  ON "webhook_deliveries"("subscription_id", "booking_id", "booking_version", "event");

CREATE INDEX "webhook_deliveries_subscription_id_id_idx" ON "webhook_deliveries"("subscription_id", "id");

CREATE INDEX "webhook_deliveries_created_at_idx" ON "webhook_deliveries"("created_at");

-- The drain's claim: only the rows still to post, soonest first.
CREATE INDEX "webhook_deliveries_next_at_pending_idx" ON "webhook_deliveries"("next_at") WHERE "status" = 'pending';

ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "webhook_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "booking_syncs" DROP CONSTRAINT "booking_syncs_target_check";
ALTER TABLE "booking_syncs" ADD CONSTRAINT "booking_syncs_target_check"
  CHECK ("target" IN ('platform_meeting', 'google_event', 'ms_event', 'webhooks'));

COMMIT;
