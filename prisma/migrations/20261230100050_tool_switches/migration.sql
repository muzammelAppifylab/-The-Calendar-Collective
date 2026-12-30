-- Every tool is always shown now: no screen reads `platform_settings.extras` any more. The names that
-- `20261228100000_more_extras` added go, so that the narrower CHECK of the next migration fits the row.
--
-- Locks: one row updated.
UPDATE "platform_settings" SET "extras" = ARRAY(SELECT x FROM unnest("extras") AS x WHERE x IN ('events', 'polls', 'templates', 'teams', 'routing'))
WHERE NOT "extras" <@ ARRAY['events', 'polls', 'templates', 'teams', 'routing'];
