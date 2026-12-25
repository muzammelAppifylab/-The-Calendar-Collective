-- Each host can say whether they hear of a low rating (Your account › Emails). On for everybody, as it was: also for who
-- chose something there before.
--
-- Locks: a constant default, so no row is rewritten.
BEGIN;

ALTER TABLE "notice_choices" ADD COLUMN "low_rating" BOOLEAN NOT NULL DEFAULT true;

COMMIT;
