-- The bigger tools show in the dashboard only once the owner turns them on (Booking settings › More tools).
--
-- `platform_settings.extras`   the ones that are on: events, polls, templates, teams, routing (src/lib/extras.ts).
--
-- A site that uses one already keeps it on: nothing disappears. Nothing public depends on this list.
--
-- Locks: a column with a constant default (no rewrite), one row updated.
BEGIN;

ALTER TABLE "platform_settings" ADD COLUMN "extras" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_extras_check"
  CHECK ("extras" <@ ARRAY['events', 'polls', 'templates', 'teams', 'routing']);

INSERT INTO "platform_settings" ("id", "updated_at") VALUES (1, now()) ON CONFLICT DO NOTHING;
UPDATE "platform_settings" SET "extras" = array_remove(ARRAY[
  CASE WHEN EXISTS (SELECT 1 FROM "events") THEN 'events' END,
  CASE WHEN EXISTS (SELECT 1 FROM "meeting_polls") THEN 'polls' END,
  CASE WHEN EXISTS (SELECT 1 FROM "managed_templates") THEN 'templates' END,
  CASE WHEN EXISTS (SELECT 1 FROM "host_groups") OR EXISTS (SELECT 1 FROM "host_tags") THEN 'teams' END,
  CASE WHEN EXISTS (SELECT 1 FROM "routing_forms") THEN 'routing' END
], NULL) WHERE "id" = 1;

COMMIT;
