-- Expand: the question choices move from a Postgres array ("options", which the Prisma Postgres
-- driver mishandles) to a JSON array ("choices"). "options" stays until a later release drops it.
BEGIN;

ALTER TABLE "invitee_questions" ADD COLUMN "choices" JSONB NOT NULL DEFAULT '[]';

UPDATE "invitee_questions"
SET "choices" = to_jsonb("options")
WHERE "options" IS NOT NULL AND cardinality("options") > 0;

COMMIT;
