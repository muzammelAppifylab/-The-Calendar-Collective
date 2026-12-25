-- "Magic Slot" is no longer a kind of service: every live service has embed code. The ones there are become normal services
-- that only people with the link can see, which is how they behaved (never on the services page, a host's page or in search).
-- Its own permission goes with it: whoever may edit a service may embed it.
--
-- Locks: the rows changed (a site has a handful); `role_permissions` rows go with the permission.
BEGIN;

UPDATE "appointments" SET "type" = 'STANDARD', "visibility" = 'UNLISTED' WHERE "type" = 'MAGIC_SLOT';
DELETE FROM "permissions" WHERE "codename" = 'site:appointment:magic_slot';

COMMIT;
