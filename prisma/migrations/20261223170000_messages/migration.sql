-- Messages (docs/FEATURE-LIST.md group B6): more moments, "only if" and answers in automations, fixed addresses, a reply
-- address per service, each host's own choice of notices, saved yeses for marketing email, unfinished bookings, emails to
-- many contacts and automatic ones, the monthly summary. Additive: every new thing is off until somebody turns it on.

BEGIN;

-- An address that is nobody's account (the front desk). Nothing is sent to it before it confirmed by the link it was sent.
CREATE TABLE "notice_addresses" (
  "id" SERIAL NOT NULL,
  "label" VARCHAR(60) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "asked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmed_at" TIMESTAMPTZ(3),
  "created_by_id" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notice_addresses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notice_addresses_email_check" CHECK ("email" = lower("email"))
);
CREATE UNIQUE INDEX "notice_addresses_email_key" ON "notice_addresses" ("email");

ALTER TABLE "notification_rules"
  ADD COLUMN "address_id" INTEGER,
  ADD COLUMN "conditions" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "answer_fallback" VARCHAR(80) NOT NULL DEFAULT '',
  ADD COLUMN "shows_contact" BOOLEAN NOT NULL DEFAULT false,
  DROP CONSTRAINT "notification_rules_trigger_check",
  DROP CONSTRAINT "notification_rules_recipient_check",
  DROP CONSTRAINT "notification_rules_offset_check",
  ADD CONSTRAINT "notification_rules_trigger_check" CHECK ("trigger" IN ('booked', 'before_start', 'at_start', 'rescheduled', 'ended', 'cancelled', 'no_show',
    'requested', 'approved', 'declined', 'paid', 'refund_owed', 'guests_changed')),
  ADD CONSTRAINT "notification_rules_recipient_check" CHECK ("recipient" IN ('guest', 'host', 'address') AND ("recipient" = 'address') = ("address_id" IS NOT NULL)),
  ADD CONSTRAINT "notification_rules_offset_check" CHECK (
    "offset_min" BETWEEN 0 AND 43200
    AND ("trigger" <> 'at_start' OR "offset_min" = 0)
    AND ("trigger" <> 'before_start' OR "offset_min" >= 5)),
  ADD CONSTRAINT "notification_rules_conditions_check" CHECK (jsonb_typeof("conditions") = 'array'),
  ADD CONSTRAINT "notification_rules_address_id_fkey" FOREIGN KEY ("address_id") REFERENCES "notice_addresses" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "notification_rules_address_id_idx" ON "notification_rules" ("address_id") WHERE "address_id" IS NOT NULL;

-- The guest list changed and the automations about it are not set up yet (cleared by the outbox).
ALTER TABLE "bookings" ADD COLUMN "guests_changed" BOOLEAN NOT NULL DEFAULT false;

-- Where a client's reply to this service's emails goes; null: the site's contact address.
ALTER TABLE "appointments" ADD COLUMN "reply_to" VARCHAR(254);

-- What one person wants to hear of. No row: everything, and no monthly summary (as before).
CREATE TABLE "notice_choices" (
  "user_id" INTEGER NOT NULL,
  "booked" BOOLEAN NOT NULL DEFAULT true,
  "moved" BOOLEAN NOT NULL DEFAULT true,
  "cancelled" BOOLEAN NOT NULL DEFAULT true,
  "request" BOOLEAN NOT NULL DEFAULT true,
  "reminder" BOOLEAN NOT NULL DEFAULT true,
  "monthly" BOOLEAN NOT NULL DEFAULT false,
  "monthly_sent" DATE,
  CONSTRAINT "notice_choices_pkey" PRIMARY KEY ("user_id")
);
CREATE INDEX "notice_choices_monthly_idx" ON "notice_choices" ("user_id") WHERE "monthly";

ALTER TABLE "platform_settings"
  ADD COLUMN "news_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "news_text" VARCHAR(200) NOT NULL DEFAULT '',
  ADD COLUMN "unfinished_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "unfinished_hours" SMALLINT NOT NULL DEFAULT 24,
  ADD CONSTRAINT "platform_settings_unfinished_hours_check" CHECK ("unfinished_hours" BETWEEN 1 AND 48);

-- A yes to marketing email: who, to what, when, and the words they said yes to. No row, no email.
CREATE TABLE "email_consents" (
  "email" VARCHAR(254) NOT NULL,
  "kind" VARCHAR(10) NOT NULL,
  "wording" VARCHAR(300) NOT NULL,
  "source" VARCHAR(20) NOT NULL,
  "said_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stopped_at" TIMESTAMPTZ(3),
  CONSTRAINT "email_consents_pkey" PRIMARY KEY ("email", "kind"),
  CONSTRAINT "email_consents_email_check" CHECK ("email" = lower("email")),
  CONSTRAINT "email_consents_kind_check" CHECK ("kind" IN ('news', 'unfinished'))
);

-- Somebody who ticked "Email me if I don't finish" and hasn't booked yet.
CREATE TABLE "unfinished_bookings" (
  "id" SERIAL NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "first_name" VARCHAR(80) NOT NULL DEFAULT '',
  "last_name" VARCHAR(80) NOT NULL DEFAULT '',
  "due_at" TIMESTAMPTZ(3) NOT NULL,
  "sent_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "unfinished_bookings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "unfinished_bookings_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "unfinished_bookings_appointment_id_email_key" ON "unfinished_bookings" ("appointment_id", "email");
CREATE INDEX "unfinished_bookings_email_idx" ON "unfinished_bookings" ("email");
CREATE INDEX "unfinished_bookings_due_at_idx" ON "unfinished_bookings" ("due_at") WHERE "sent_at" IS NULL;

-- An automatic message to contacts: some days after their first or last visit, or on a date staff keep about them.
CREATE TABLE "contact_messages" (
  "id" SERIAL NOT NULL,
  "moment" VARCHAR(12) NOT NULL,
  "days" INTEGER NOT NULL DEFAULT 0,
  "field_id" INTEGER,
  "subject" VARCHAR(150) NOT NULL,
  "body" VARCHAR(8000) NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contact_messages_moment_check" CHECK ("moment" IN ('after_first', 'after_last', 'date_field') AND ("moment" = 'date_field') = ("field_id" IS NOT NULL)),
  CONSTRAINT "contact_messages_days_check" CHECK ("days" BETWEEN 0 AND 730),
  CONSTRAINT "contact_messages_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "contact_fields" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "contact_messages_field_id_idx" ON "contact_messages" ("field_id") WHERE "field_id" IS NOT NULL;

-- One email to many contacts; `message_id` and `on_day`: the automatic one it belongs to, at most one a day.
CREATE TABLE "campaigns" (
  "id" SERIAL NOT NULL,
  "message_id" INTEGER,
  "on_day" DATE,
  "subject" VARCHAR(150) NOT NULL,
  "body" VARCHAR(8000) NOT NULL,
  "status" VARCHAR(8) NOT NULL DEFAULT 'sending',
  "problem" VARCHAR(40),
  "total" INTEGER NOT NULL DEFAULT 0,
  "next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "tries" SMALLINT NOT NULL DEFAULT 0,
  "created_by_id" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ(3),
  CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaigns_status_check" CHECK ("status" IN ('sending', 'sent', 'stopped')),
  CONSTRAINT "campaigns_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "contact_messages" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "campaigns_message_id_on_day_key" ON "campaigns" ("message_id", "on_day");
CREATE INDEX "campaigns_next_at_idx" ON "campaigns" ("next_at") WHERE "status" = 'sending';

-- Who a campaign goes to, fixed when it is sent (the parts and their keys never change). Addresses go after 90 days.
CREATE TABLE "campaign_recipients" (
  "campaign_id" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "email" VARCHAR(254),
  "first_name" VARCHAR(80) NOT NULL DEFAULT '',
  "status" VARCHAR(8) NOT NULL DEFAULT 'waiting',
  CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY ("campaign_id", "position"),
  CONSTRAINT "campaign_recipients_status_check" CHECK ("status" IN ('waiting', 'sent', 'left_out')),
  CONSTRAINT "campaign_recipients_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "campaign_recipients_email_idx" ON "campaign_recipients" ("email") WHERE "email" IS NOT NULL;

-- One more kind in the rate-limit ledger: ticking "Email me if I don't finish".
ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar', 'message', 'hold', 'unfinished')) NOT VALID;

COMMIT;
