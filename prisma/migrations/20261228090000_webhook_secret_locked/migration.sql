-- The signing secret of a webhook is kept locked from now on (src/server/webhooks/seal.ts), which is longer than the secret, and
-- its last 4 characters beside it, so the list needn't open it. The ones there are stay as they are until they are used next, so
-- the CHECK takes both. The Slack row has none, as before.
--
-- Locks: a longer VARCHAR and a nullable column (no rewrite); the CHECK is read again over `webhook_subscriptions`, which holds
-- at most 21 rows.
BEGIN;

ALTER TABLE "webhook_subscriptions"
    ALTER COLUMN "secret" TYPE VARCHAR(200),
    ADD COLUMN "secret_hint" VARCHAR(4),
    DROP CONSTRAINT "webhook_subscriptions_secret_check";
ALTER TABLE "webhook_subscriptions"
    ADD CONSTRAINT "webhook_subscriptions_secret_check" CHECK (
      CASE WHEN "kind" = 'slack' THEN "secret" = '' ELSE "secret" ~ '^(whsec_[A-Za-z0-9+/]{43}=|v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{20,180})$' END
    );

COMMIT;
