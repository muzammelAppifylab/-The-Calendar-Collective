-- Six more tools show in the dashboard only once the owner turns them on (Settings › More tools).
--
-- `platform_settings.extras`   also takes: packages, coupons, paylinks, news, webhooks, api (src/lib/extras.ts).
--
-- A site that uses one already keeps it on: nothing disappears. Nothing public depends on this list.
--
-- Locks: the CHECK is read again over one row, which is then updated.
BEGIN;

ALTER TABLE "platform_settings" DROP CONSTRAINT "platform_settings_extras_check";
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_extras_check"
  CHECK ("extras" <@ ARRAY['events', 'polls', 'templates', 'teams', 'routing', 'packages', 'coupons', 'paylinks', 'news', 'webhooks', 'api']);

INSERT INTO "platform_settings" ("id", "updated_at") VALUES (1, now()) ON CONFLICT DO NOTHING;
UPDATE "platform_settings" SET "extras" = "extras" || array_remove(ARRAY[
  CASE WHEN EXISTS (SELECT 1 FROM "packages") THEN 'packages' END,
  CASE WHEN EXISTS (SELECT 1 FROM "coupons") THEN 'coupons' END,
  CASE WHEN EXISTS (SELECT 1 FROM "pay_links") THEN 'paylinks' END,
  CASE WHEN "news_enabled" OR EXISTS (SELECT 1 FROM "contact_messages") OR EXISTS (SELECT 1 FROM "campaigns") THEN 'news' END,
  CASE WHEN EXISTS (SELECT 1 FROM "webhook_subscriptions") THEN 'webhooks' END,
  CASE WHEN EXISTS (SELECT 1 FROM "api_keys") THEN 'api' END
], NULL) WHERE "id" = 1;

COMMIT;
