-- Pausing a service: it stays LIVE, but clients can't book it for now, and its page says so with the owner's own words. Off for
-- every service there is, so none of them changes.
--
-- Locks: `appointments` gains two columns with a constant default (no rewrite), a moment's ACCESS EXCLUSIVE lock. Nothing to check:
-- one is a boolean, the other has its length.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "paused" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "paused_text" VARCHAR(300) NOT NULL DEFAULT '';

COMMIT;
