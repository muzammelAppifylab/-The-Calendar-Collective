-- Why booking emails can't go out right now (`email.md` › Problems to handle: not_set_up, no_emails,
-- domain_not_verified, paused, trial_recipient) and since when, for the owner's dashboard notice. Cleared by
-- the next email that goes. Two nullable columns with no default on a one-row table: catalogue only.
BEGIN;
ALTER TABLE "platform_settings" ADD COLUMN "email_problem" VARCHAR(32), ADD COLUMN "email_problem_at" TIMESTAMPTZ(3);
COMMIT;
