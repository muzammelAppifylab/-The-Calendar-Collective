-- A webhook may hold who booked (their name, email and phone), when its owner ticks it. Until now no webhook did.
--
-- `webhook_subscriptions.include_client`   false for every webhook that is there: nothing more is sent than before.
--
-- Locks: a column with a constant default (no rewrite).
BEGIN;

ALTER TABLE "webhook_subscriptions" ADD COLUMN "include_client" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
