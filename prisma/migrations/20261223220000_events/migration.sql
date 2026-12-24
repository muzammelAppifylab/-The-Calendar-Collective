-- Events: something with a date that people sign up for, with a page, an agenda and tickets (FEATURE-LIST K16).
--
-- `events`: what it is, when, where, and how many can come (`seats` NULL = no total limit). `version`: +1 when its time or
--   place changes or it is cancelled, so calendar apps replace their entry. `created_by_id`: `users.id`, no foreign key.
-- `event_agenda`: its programme, up to 30 rows. `event_ticket_kinds`: up to 10; `price_key` NULL = free, `seats` NULL = as many
--   as the event has, 0 = not sold any more.
-- `event_signups`: one per person and kind, for `quantity` seats. HELD: kept while they pay, until `hold_expires_at`. Seats are
--   counted from these rows with the event's row locked (src/server/events.ts). `code`: what is read at the door. `tell`: the email that is
--   due, sent by who claims it (`tell_at`). `erased_at`: the person asked to be forgotten.
-- `sales`: a payment may be for a sign-up. `campaigns`: an email to everybody with a ticket. `booking_exports`: an event's list.
--
-- Locks: new tables, and nullable columns without a default. The two widened checks are added NOT VALID (no scan under the lock)
--   and validated by the next migration; every row passes them, as they only allow more. The new foreign keys on `sales` and `campaigns` the same way.
BEGIN;

CREATE TABLE "events" (
  "id" SERIAL NOT NULL,
  "slug" VARCHAR(100) NOT NULL,
  "title" VARCHAR(120) NOT NULL,
  "description" VARCHAR(5000) NOT NULL DEFAULT '',
  "banner_file_id" VARCHAR(64),
  "banner_url" VARCHAR(1000),
  "starts_at" TIMESTAMPTZ(3) NOT NULL,
  "ends_at" TIMESTAMPTZ(3) NOT NULL,
  "timezone" VARCHAR(64) NOT NULL,
  "place_kind" VARCHAR(7) NOT NULL,
  "place_value" VARCHAR(500) NOT NULL DEFAULT '',
  "opens_at" TIMESTAMPTZ(3),
  "closes_at" TIMESTAMPTZ(3),
  "seats" INTEGER,
  "status" VARCHAR(9) NOT NULL DEFAULT 'DRAFT',
  "cancelled_at" TIMESTAMPTZ(3),
  "meeting_id" VARCHAR(64),
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_by_id" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "events_time_check" CHECK ("ends_at" > "starts_at"),
  CONSTRAINT "events_place_kind_check" CHECK ("place_kind" IN ('ADDRESS', 'LINK', 'ROOM')),
  CONSTRAINT "events_status_check" CHECK ("status" IN ('DRAFT', 'LIVE', 'CANCELLED')),
  CONSTRAINT "events_seats_check" CHECK ("seats" IS NULL OR "seats" > 0),
  CONSTRAINT "events_banner_file_id_fkey" FOREIGN KEY ("banner_file_id") REFERENCES "banner_files" ("file_id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "events_slug_key" ON "events" ("slug");
CREATE UNIQUE INDEX "events_banner_file_id_key" ON "events" ("banner_file_id");
CREATE INDEX "events_status_ends_at_idx" ON "events" ("status", "ends_at");
CREATE INDEX "events_created_by_id_idx" ON "events" ("created_by_id");

CREATE TABLE "event_agenda" (
  "event_id" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "starts_at" TIMESTAMPTZ(3) NOT NULL,
  "title" VARCHAR(160) NOT NULL,
  "speaker" VARCHAR(120) NOT NULL DEFAULT '',
  CONSTRAINT "event_agenda_pkey" PRIMARY KEY ("event_id", "position"),
  CONSTRAINT "event_agenda_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "event_ticket_kinds" (
  "id" SERIAL NOT NULL,
  "event_id" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "name" VARCHAR(60) NOT NULL,
  "price_key" VARCHAR(63),
  "seats" INTEGER,
  "max_per_person" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "event_ticket_kinds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_ticket_kinds_seats_check" CHECK ("seats" IS NULL OR "seats" >= 0),
  CONSTRAINT "event_ticket_kinds_max_check" CHECK ("max_per_person" BETWEEN 1 AND 20),
  CONSTRAINT "event_ticket_kinds_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "event_ticket_kinds_event_id_idx" ON "event_ticket_kinds" ("event_id", "position");

CREATE TABLE "event_signups" (
  "id" SERIAL NOT NULL,
  "event_id" INTEGER NOT NULL,
  "kind_id" INTEGER NOT NULL,
  "user_id" INTEGER,
  "name" VARCHAR(80) NOT NULL,
  "email" VARCHAR(254),
  "quantity" INTEGER NOT NULL,
  "status" VARCHAR(9) NOT NULL,
  "hold_expires_at" TIMESTAMPTZ(3),
  "cancel_reason" VARCHAR(8),
  "cancelled_at" TIMESTAMPTZ(3),
  "code" VARCHAR(12) NOT NULL,
  "arrived" INTEGER NOT NULL DEFAULT 0,
  "arrived_at" TIMESTAMPTZ(3),
  "tell" VARCHAR(9),
  "tell_at" TIMESTAMPTZ(3),
  "erased_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_signups_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_signups_email_check" CHECK ("email" = lower("email")),
  CONSTRAINT "event_signups_quantity_check" CHECK ("quantity" BETWEEN 1 AND 20),
  CONSTRAINT "event_signups_arrived_check" CHECK ("arrived" BETWEEN 0 AND "quantity"),
  CONSTRAINT "event_signups_status_check" CHECK ("status" IN ('HELD', 'CONFIRMED', 'CANCELLED')),
  CONSTRAINT "event_signups_hold_check" CHECK (("status" = 'HELD') = ("hold_expires_at" IS NOT NULL)),
  CONSTRAINT "event_signups_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_signups_kind_id_fkey" FOREIGN KEY ("kind_id") REFERENCES "event_ticket_kinds" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "event_signups_code_key" ON "event_signups" ("code");
CREATE INDEX "event_signups_event_id_status_idx" ON "event_signups" ("event_id", "status");
CREATE INDEX "event_signups_event_id_id_idx" ON "event_signups" ("event_id", "id");
CREATE INDEX "event_signups_kind_id_idx" ON "event_signups" ("kind_id");
CREATE INDEX "event_signups_email_idx" ON "event_signups" ("email");
CREATE INDEX "event_signups_user_id_idx" ON "event_signups" ("user_id");
-- The emails that are due, and the holds that ran out: a handful of rows at any time.
CREATE INDEX "event_signups_tell_at_idx" ON "event_signups" ("tell_at") WHERE "tell" IS NOT NULL;
CREATE INDEX "event_signups_hold_expires_at_idx" ON "event_signups" ("hold_expires_at") WHERE "status" = 'HELD';

ALTER TABLE "sales" ADD COLUMN "event_signup_id" INTEGER;
ALTER TABLE "sales" DROP CONSTRAINT "sales_what_check";
ALTER TABLE "sales" ADD CONSTRAINT "sales_what_check" CHECK (
  ("kind" = 'LINK' AND "pay_link_id" IS NOT NULL AND "package_id" IS NULL AND "event_signup_id" IS NULL)
  OR ("kind" = 'PACKAGE' AND "package_id" IS NOT NULL AND "pay_link_id" IS NULL AND "event_signup_id" IS NULL)
  OR ("kind" = 'EVENT' AND "event_signup_id" IS NOT NULL AND "pay_link_id" IS NULL AND "package_id" IS NULL)
) NOT VALID;
ALTER TABLE "sales" ADD CONSTRAINT "sales_event_signup_id_fkey" FOREIGN KEY ("event_signup_id") REFERENCES "event_signups" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "campaigns" ADD COLUMN "event_id" INTEGER, ADD COLUMN "event_notice" VARCHAR(9);
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_event_check" CHECK (("event_id" IS NULL) = ("event_notice" IS NULL) AND ("event_id" IS NULL OR "message_id" IS NULL)) NOT VALID;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
-- Which sign-up a recipient's own link is for (no foreign key: the row is gone before the sign-up is).
ALTER TABLE "campaign_recipients" ADD COLUMN "signup_id" INTEGER;

ALTER TABLE "booking_exports" DROP CONSTRAINT "booking_exports_kind_check";
ALTER TABLE "booking_exports" ADD CONSTRAINT "booking_exports_kind_check" CHECK ("kind" IN ('bookings', 'contacts', 'event')) NOT VALID;

COMMIT;
