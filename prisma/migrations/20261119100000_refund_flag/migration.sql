-- A paid booking that was cancelled: the owner refunds it in the payment provider; the flag shows it in the admin.
-- Also drops the old String[] column that nothing reads or writes any more.
BEGIN;

ALTER TABLE "bookings" ADD COLUMN "needs_refund" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "invitee_questions" DROP COLUMN IF EXISTS "options";

COMMIT;
