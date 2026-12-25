-- Slack notices go through the webhooks' queue, with its retries: one row of `webhook_subscriptions` of its own kind.
--
-- `webhook_subscriptions.kind`   `webhook` (every row that is there) or `slack` (at most one). A Slack row's `url` and `secret`
--                                are empty: the link is itself a secret and stays on the app's Secrets page (SLACK_WEBHOOK_URL).
--
-- Locks: a column with a constant default (no rewrite), CHECKs and an index on a table of at most 20 rows.
BEGIN;

ALTER TABLE "webhook_subscriptions"
    ADD COLUMN "kind" VARCHAR(8) NOT NULL DEFAULT 'webhook',
    ADD CONSTRAINT "webhook_subscriptions_kind_check" CHECK ("kind" IN ('webhook', 'slack'));
ALTER TABLE "webhook_subscriptions"
    DROP CONSTRAINT "webhook_subscriptions_url_check",
    DROP CONSTRAINT "webhook_subscriptions_secret_check";
ALTER TABLE "webhook_subscriptions"
    ADD CONSTRAINT "webhook_subscriptions_url_check" CHECK (CASE WHEN "kind" = 'slack' THEN "url" = '' ELSE "url" ~ '^https://' END),
    ADD CONSTRAINT "webhook_subscriptions_secret_check" CHECK (CASE WHEN "kind" = 'slack' THEN "secret" = '' ELSE "secret" ~ '^whsec_[A-Za-z0-9+/]{43}=$' END);
CREATE UNIQUE INDEX "webhook_subscriptions_slack_key" ON "webhook_subscriptions" ("kind") WHERE "kind" = 'slack';

COMMIT;
