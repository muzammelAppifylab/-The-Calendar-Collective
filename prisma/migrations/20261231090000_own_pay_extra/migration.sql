-- The owner's own payment account shows in Settings only once they turn it on (Settings › Extra tools).
--
-- `platform_settings.extras`   also takes: ownpay (src/lib/extras.ts).
--
-- A site already paid through its own Ezypay, Stripe or PayPal account keeps it on: nothing disappears.
--
-- Locks: the CHECK is read again over one row, which is then updated.
BEGIN;

ALTER TABLE "platform_settings" DROP CONSTRAINT "platform_settings_extras_check";
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_extras_check"
  CHECK ("extras" <@ ARRAY['events', 'polls', 'templates', 'teams', 'routing', 'packages', 'coupons', 'paylinks', 'news', 'webhooks', 'api', 'ownpay']);

INSERT INTO "platform_settings" ("id", "updated_at") VALUES (1, now()) ON CONFLICT DO NOTHING;
UPDATE "platform_settings" SET "extras" = "extras" || ARRAY['ownpay']
WHERE "id" = 1 AND EXISTS (SELECT 1 FROM "provider_settings" WHERE "provider" IS NOT NULL AND "provider" <> 'platform');

COMMIT;
