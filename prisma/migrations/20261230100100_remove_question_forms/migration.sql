-- Question forms (`/start/<slug>/`) are gone from the app, and their tables with them. What people answered there is personal
-- data that nothing would clean up after 90 days any more, so it goes on every site. A booking made through a form keeps its
-- own copy of those answers (`bookings.answers`) and of the skills asked for (`booking_match_tags`).
--
-- `platform_settings.extras` loses `routing`, the switch that showed them.
--
-- Locks: `appointments`, `host_groups`, `host_tags` and `bookings` for the moment their foreign keys go; one row updated.
BEGIN;

DROP TABLE "routing_entries";
DROP TABLE "routing_rule_tags";
DROP TABLE "routing_rules";
DROP TABLE "routing_questions";
DROP TABLE "routing_forms";

UPDATE "platform_settings" SET "extras" = array_remove("extras", 'routing') WHERE 'routing' = ANY("extras");
ALTER TABLE "platform_settings" DROP CONSTRAINT "platform_settings_extras_check";
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_extras_check"
  CHECK ("extras" <@ ARRAY['events', 'polls', 'templates', 'teams']);

COMMIT;
