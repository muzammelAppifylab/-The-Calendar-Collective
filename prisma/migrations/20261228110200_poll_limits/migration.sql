-- Three choices for a meeting poll: one time per person, at most so many people, and booking the best time by itself after the
-- last day to answer. All off, so every poll there is stays as it was.
--
-- Locks: `meeting_polls` gains columns that are null or have a constant default (no rewrite); it is a small table (one row per
-- poll), so the CHECKs and the index are made at once.
BEGIN;

ALTER TABLE "meeting_polls"
  ADD COLUMN "one_each" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "max_answers" SMALLINT,
  ADD COLUMN "auto_book" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "auto_told_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "meeting_polls_max_answers_check" CHECK ("max_answers" BETWEEN 2 AND 30),
  ADD CONSTRAINT "meeting_polls_auto_book_check" CHECK (NOT "auto_book" OR "closes_at" IS NOT NULL);

-- The few polls still to be booked by themselves, asked for every 15 minutes.
CREATE INDEX "meeting_polls_auto_book_idx" ON "meeting_polls" ("closes_at") WHERE "auto_book" AND "booking_id" IS NULL AND "auto_told_at" IS NULL;

COMMIT;
