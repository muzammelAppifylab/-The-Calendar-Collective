-- The Admin role's description named "jobs", which this app has none of. Only where nobody wrote their own.
-- Data only. Undo: set the description back to the text in the WHERE below.
BEGIN;

UPDATE "roles"
SET "description" = 'Manages bookings, services and people, and reads the activity log.'
WHERE "slug" = 'admin' AND "description" = 'Manages users, jobs and reads the activity log.';

COMMIT;
