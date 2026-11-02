-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- The booking platform: appointments (+ hours, overrides, questions, prices), bookings,
-- the public-write rate-limit ledger and the site-wide booking settings (docs/API.md).
BEGIN;

-- CreateTable
CREATE TABLE "appointments" (
    "id" SERIAL NOT NULL,
    "type" VARCHAR(12) NOT NULL DEFAULT 'STANDARD',
    "title" VARCHAR(120) NOT NULL,
    "tag" SMALLINT,
    "slug" VARCHAR(100) NOT NULL,
    "duration_min" INTEGER NOT NULL,
    "slot_step_min" INTEGER,
    "location_kind" VARCHAR(10) NOT NULL DEFAULT 'ONLINE',
    "location_text" VARCHAR(300),
    "meeting_url" VARCHAR(500),
    "host_id" INTEGER,
    "description" VARCHAR(5000) NOT NULL DEFAULT '',
    "buffer_before_min" INTEGER NOT NULL DEFAULT 0,
    "buffer_after_min" INTEGER NOT NULL DEFAULT 0,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "booking_window_days" INTEGER NOT NULL DEFAULT 60,
    "min_notice_min" INTEGER NOT NULL DEFAULT 240,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "confirmation_redirect_url" VARCHAR(500),
    "notify_cancelled" BOOLEAN NOT NULL DEFAULT true,
    "notify_no_show" BOOLEAN NOT NULL DEFAULT true,
    "reminder_min" INTEGER,
    "host_reminders" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(8) NOT NULL DEFAULT 'DRAFT',
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "weekly_hours" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "start_min" INTEGER NOT NULL,
    "end_min" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "weekly_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "date_overrides" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "start_min" INTEGER,
    "end_min" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "date_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invitee_questions" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "label" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(12) NOT NULL DEFAULT 'text',
    "required" BOOLEAN NOT NULL DEFAULT false,
    "options" VARCHAR(100)[] DEFAULT ARRAY[]::VARCHAR(100)[],
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invitee_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_prices" (
    "appointment_id" INTEGER NOT NULL,
    "price_key" VARCHAR(63) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_prices_pkey" PRIMARY KEY ("appointment_id","price_key")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "user_id" INTEGER,
    "email" VARCHAR(254),
    "first_name" VARCHAR(80) NOT NULL DEFAULT '',
    "last_name" VARCHAR(80) NOT NULL DEFAULT '',
    "status" VARCHAR(16) NOT NULL,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'UTC',
    "manage_token_hash" CHAR(64),
    "answers" JSONB NOT NULL DEFAULT '[]',
    "price_key" VARCHAR(63),
    "checkout_id" VARCHAR(80),
    "hold_expires_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" VARCHAR(20),
    "no_show_at" TIMESTAMPTZ(3),
    "confirmation_sent_at" TIMESTAMPTZ(3),
    "reminder_sent_at" TIMESTAMPTZ(3),
    "last_notice" VARCHAR(40),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_attempts" (
    "id" BIGSERIAL NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "ip_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "guest_booking_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "appointments_slug_key" ON "appointments"("slug");

-- CreateIndex
CREATE INDEX "appointments_status_id_idx" ON "appointments"("status", "id");

-- CreateIndex
CREATE INDEX "appointments_type_id_idx" ON "appointments"("type", "id");

-- CreateIndex
CREATE INDEX "appointments_host_id_id_idx" ON "appointments"("host_id", "id");

-- CreateIndex
CREATE INDEX "weekly_hours_appointment_id_weekday_idx" ON "weekly_hours"("appointment_id", "weekday");

-- CreateIndex
CREATE INDEX "date_overrides_appointment_id_date_idx" ON "date_overrides"("appointment_id", "date");

-- CreateIndex
CREATE INDEX "invitee_questions_appointment_id_position_idx" ON "invitee_questions"("appointment_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_manage_token_hash_key" ON "bookings"("manage_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_checkout_id_key" ON "bookings"("checkout_id");

-- CreateIndex
CREATE INDEX "bookings_appointment_id_starts_at_idx" ON "bookings"("appointment_id", "starts_at");

-- CreateIndex
CREATE INDEX "bookings_starts_at_id_idx" ON "bookings"("starts_at", "id");

-- CreateIndex
CREATE INDEX "bookings_user_id_id_idx" ON "bookings"("user_id", "id");

-- CreateIndex
CREATE INDEX "bookings_status_hold_expires_at_idx" ON "bookings"("status", "hold_expires_at");

-- CreateIndex
CREATE INDEX "booking_attempts_kind_ip_hash_created_at_idx" ON "booking_attempts"("kind", "ip_hash", "created_at");

-- CreateIndex
CREATE INDEX "booking_attempts_created_at_idx" ON "booking_attempts"("created_at");

-- AddForeignKey
ALTER TABLE "weekly_hours" ADD CONSTRAINT "weekly_hours_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "date_overrides" ADD CONSTRAINT "date_overrides_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitee_questions" ADD CONSTRAINT "invitee_questions_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_prices" ADD CONSTRAINT "appointment_prices_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Small fixed sets and sane numbers (the validators check first; these refuse what they missed).
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_type_check" CHECK ("type" IN ('STANDARD', 'MAGIC_SLOT'));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_location_kind_check" CHECK ("location_kind" IN ('IN_PERSON', 'ONLINE'));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_status_check" CHECK ("status" IN ('DRAFT', 'LIVE'));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_numbers_check" CHECK (
  "duration_min" BETWEEN 5 AND 720
  AND ("slot_step_min" IS NULL OR "slot_step_min" BETWEEN 5 AND 720)
  AND "buffer_before_min" BETWEEN 0 AND 240
  AND "buffer_after_min" BETWEEN 0 AND 240
  AND "booking_window_days" BETWEEN 1 AND 365
  AND "min_notice_min" BETWEEN 0 AND 43200
  AND "capacity" BETWEEN 1 AND 1000
  AND ("reminder_min" IS NULL OR "reminder_min" BETWEEN 5 AND 10080)
  AND ("tag" IS NULL OR "tag" BETWEEN 1 AND 6)
);
ALTER TABLE "weekly_hours" ADD CONSTRAINT "weekly_hours_range_check" CHECK (
  "weekday" BETWEEN 0 AND 6 AND "start_min" >= 0 AND "end_min" <= 1440 AND "start_min" < "end_min"
);
ALTER TABLE "date_overrides" ADD CONSTRAINT "date_overrides_range_check" CHECK (
  ("start_min" IS NULL AND "end_min" IS NULL)
  OR ("start_min" >= 0 AND "end_min" <= 1440 AND "start_min" < "end_min")
);
ALTER TABLE "invitee_questions" ADD CONSTRAINT "invitee_questions_kind_check" CHECK ("kind" IN ('text', 'long_text', 'phone', 'select', 'checkbox'));
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_status_check" CHECK ("status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'CANCELLED', 'NO_SHOW'));
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_times_check" CHECK ("ends_at" > "starts_at");
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_who_check" CHECK ("user_id" IS NOT NULL OR "email" IS NOT NULL);
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check" CHECK ("kind" IN ('book', 'manage'));
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_one_row_check" CHECK ("id" = 1);

-- One ACTIVE booking per person per appointment (a cancelled one can be booked again).
-- Partial unique indexes: Prisma's schema can't hold them; never let a later migration drop them.
CREATE UNIQUE INDEX "bookings_appointment_user_active_key" ON "bookings" ("appointment_id", "user_id")
  WHERE "user_id" IS NOT NULL AND "status" IN ('CONFIRMED', 'PENDING_PAYMENT');
CREATE UNIQUE INDEX "bookings_appointment_email_active_key" ON "bookings" ("appointment_id", "email")
  WHERE "email" IS NOT NULL AND "status" IN ('CONFIRMED', 'PENDING_PAYMENT');

-- The one settings row (guest booking on by default).
INSERT INTO "platform_settings" ("id", "guest_booking_enabled", "updated_at")
VALUES (1, true, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

COMMIT;
