-- Whoever made a meeting poll that doesn't book itself is told once that voting ended, or that it is full: a time is theirs to
-- choose. Polls that ended before this are marked as told, so nobody hears of old ones.
--
-- Locks: `meeting_polls` gains a nullable column without a default (no rewrite); it is a small table (one row per poll), so
-- the update and the index are made at once.
BEGIN;

ALTER TABLE "meeting_polls" ADD COLUMN "ended_told_at" TIMESTAMPTZ(3);

UPDATE "meeting_polls" SET "ended_told_at" = now() WHERE NOT "auto_book" AND "closes_at" <= now();

-- The polls somebody may still have to be told about, asked for every 15 minutes.
CREATE INDEX "meeting_polls_untold_idx" ON "meeting_polls" ("id") WHERE NOT "auto_book" AND "booking_id" IS NULL AND "closed_at" IS NULL AND "ended_told_at" IS NULL;

COMMIT;
