-- Checks the rows already there against the widened rules (every one passes: they only allow more, and the new columns are
-- empty). On its own: it only takes locks that let everybody go on reading and writing.
ALTER TABLE "sales" VALIDATE CONSTRAINT "sales_what_check";
ALTER TABLE "sales" VALIDATE CONSTRAINT "sales_event_signup_id_fkey";
ALTER TABLE "campaigns" VALIDATE CONSTRAINT "campaigns_event_check";
ALTER TABLE "campaigns" VALIDATE CONSTRAINT "campaigns_event_id_fkey";
ALTER TABLE "booking_exports" VALIDATE CONSTRAINT "booking_exports_kind_check";
