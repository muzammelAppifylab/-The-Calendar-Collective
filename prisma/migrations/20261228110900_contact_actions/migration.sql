-- An automation that changes the client's contact instead of sending a message: puts them on a list, takes them off one, adds
-- a reminder for the host, or moves their deal (src/lib/contact-actions.ts). `action` NULL = a message, as every rule until now.
-- `booking_notices.acted_at`: the change was made. Set in the same transaction as the change and never cleared, so a booking
-- that moves, or a run that is tried again, never makes it twice.
--
-- Locks: both tables gain a nullable column without a default (no rewrite). The new CHECKs read `notification_rules` once; it
-- holds a handful of rows per service.
BEGIN;

ALTER TABLE "notification_rules"
  ADD COLUMN "action" JSONB,
  DROP CONSTRAINT "notification_rules_text_check",
  ADD CONSTRAINT "notification_rules_text_check" CHECK ("action" IS NOT NULL OR (length(btrim("subject")) > 0 AND length(btrim("body")) > 0)),
  -- Nothing is sent, so nothing about sending may be set.
  ADD CONSTRAINT "notification_rules_action_check" CHECK ("action" IS NULL
    OR (jsonb_typeof("action") = 'object' AND "action" ? 'kind' AND "recipient" = 'host' AND NOT "ask_attending" AND NOT "ask_rating"));

ALTER TABLE "booking_notices" ADD COLUMN "acted_at" TIMESTAMPTZ(3);

COMMIT;
