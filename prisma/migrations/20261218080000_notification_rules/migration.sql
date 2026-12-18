-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Automations (docs/CALENDLY-PARITY-DESIGN.md §3, step 2.2): several reminders and editable email text.
-- `notification_rules`: when (trigger + offset), to whom (guest or host) and what (subject + body with
-- {{variable}} tags the platform fills in per recipient). `appointment_id` NULL = every appointment.
-- `booking_notices`: one row per booking per rule, the claim row the minute drain sends from
-- (src/server/automations.ts). `armed_for` = the start it was set for (a reschedule re-arms it);
-- `version` = the booking version (part of the email's key). Purged 30 days after it is done.
-- The appointment's old reminder (`reminder_min`, `host_reminders`) becomes its own rules here, with
-- the old words; the columns stay (read by nothing now) until a later migration drops them, so the
-- code still running between Migrate and Deploy keeps working.
BEGIN;

CREATE TABLE "notification_rules" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER,
    "trigger" VARCHAR(16) NOT NULL,
    "offset_min" INTEGER NOT NULL DEFAULT 0,
    "recipient" VARCHAR(8) NOT NULL DEFAULT 'guest',
    "subject" VARCHAR(150) NOT NULL,
    "body" VARCHAR(4000) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" SMALLINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notification_rules_trigger_check"
      CHECK ("trigger" IN ('booked', 'before_start', 'at_start', 'rescheduled', 'ended', 'cancelled', 'no_show')),
    CONSTRAINT "notification_rules_recipient_check" CHECK ("recipient" IN ('guest', 'host')),
    CONSTRAINT "notification_rules_offset_check" CHECK (
      "offset_min" BETWEEN 0 AND 10080
      AND ("trigger" <> 'at_start' OR "offset_min" = 0)
      AND ("trigger" <> 'before_start' OR "offset_min" >= 5)),
    CONSTRAINT "notification_rules_text_check" CHECK (length(btrim("subject")) > 0 AND length(btrim("body")) > 0),
    CONSTRAINT "notification_rules_position_check" CHECK ("position" BETWEEN 0 AND 9999)
);

-- An appointment's rules in order, and the global ones (appointment_id IS NULL) the same way.
CREATE INDEX "notification_rules_appointment_id_position_idx" ON "notification_rules"("appointment_id", "position");

ALTER TABLE "notification_rules" ADD CONSTRAINT "notification_rules_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "booking_notices" (
    "id" BIGSERIAL NOT NULL,
    "booking_id" INTEGER NOT NULL,
    "rule_id" INTEGER NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "armed_for" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "booking_notices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "booking_notices_status_check" CHECK ("status" IN ('pending', 'sent', 'cancelled', 'skipped', 'failed')),
    CONSTRAINT "booking_notices_sent_check" CHECK ("status" <> 'sent' OR "sent_at" IS NOT NULL),
    CONSTRAINT "booking_notices_attempts_check" CHECK ("attempts" >= 0)
);

-- At most one notice per rule per booking: the claim row (a second drain finds it taken).
CREATE UNIQUE INDEX "booking_notices_booking_id_rule_id_key" ON "booking_notices"("booking_id", "rule_id");
-- The drain's claim: only pending rows, soonest first.
CREATE INDEX "booking_notices_due_pending_idx" ON "booking_notices"("due_at") WHERE "status" = 'pending';
-- The cleanup's purge: done rows, oldest first (the two partial indexes never hold the same row).
CREATE INDEX "booking_notices_due_done_idx" ON "booking_notices"("due_at") WHERE "status" <> 'pending';
-- A rule's notices: its delete (cascade), a new offset, switching it off.
CREATE INDEX "booking_notices_rule_id_idx" ON "booking_notices"("rule_id");

ALTER TABLE "booking_notices" ADD CONSTRAINT "booking_notices_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "booking_notices" ADD CONSTRAINT "booking_notices_rule_id_fkey"
  FOREIGN KEY ("rule_id") REFERENCES "notification_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Today's behaviour as rules: each appointment's reminder (the guest's, and the host's when it had
-- "remind the host too"), at the same minutes before, with the old words (src/lib/automations.ts
-- DEFAULT_TEXTS). Upcoming bookings keep their waiting `booking-reminders` job: when it runs, it
-- creates that booking's notice and the drain sends it (the job drains out).
INSERT INTO "notification_rules" ("appointment_id", "trigger", "offset_min", "recipient", "subject", "body", "position", "updated_at")
SELECT a."id", 'before_start', a."reminder_min", 'guest', 'Reminder: {{event}}',
  E'Hi {{invitee_name}},\n\nA reminder of your booking: {{event}}.\nWhen: {{when}}\n{{location}}', 0, now()
FROM "appointments" a
WHERE a."reminder_min" IS NOT NULL;

INSERT INTO "notification_rules" ("appointment_id", "trigger", "offset_min", "recipient", "subject", "body", "position", "updated_at")
SELECT a."id", 'before_start', a."reminder_min", 'host', 'Reminder: {{event}} with {{invitee_name}}',
  E'{{event}} with {{invitee_name}}\nWhen: {{when}}\n{{location}}', 1, now()
FROM "appointments" a
WHERE a."reminder_min" IS NOT NULL AND a."host_reminders";

COMMIT;
