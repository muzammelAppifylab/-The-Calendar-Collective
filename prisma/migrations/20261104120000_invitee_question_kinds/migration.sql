-- More kinds of invitee question: email, number, date, url, radio (one choice shown as buttons)
-- and checkboxes (several choices). Widening the allowed list is safe for the running version.
BEGIN;

ALTER TABLE "invitee_questions" DROP CONSTRAINT IF EXISTS "invitee_questions_kind_check";
ALTER TABLE "invitee_questions" ADD CONSTRAINT "invitee_questions_kind_check"
  CHECK ("kind" IN ('text', 'long_text', 'email', 'phone', 'number', 'date', 'url', 'select', 'radio', 'checkboxes', 'checkbox'));

COMMIT;
