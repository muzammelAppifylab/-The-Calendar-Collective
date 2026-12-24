-- Contacts: what staff keep about a person, beside the bookings the Contacts list is made from.
--
-- `contacts`: one row per person staff saved something about, added by hand or imported. By account (`user_id`) or by
--   address (`email`, lower-cased), both unique: nobody is there twice. `users` ids have no foreign keys, as everywhere here.
-- `contact_fields` / `contact_values`: the owner's own fields and each person's answers.
-- `contact_lists` / `contact_list_members`: lists (tags). `contact_notes`: staff's notes.
-- `contact_reminders`, `contact_favourites`: each staff member's own.
-- `deal_stages` / `deals`: deals, behind `platform_settings.deals_enabled` (off).
-- Deleting a contact deletes everything about them (cascades): what erasing a client relies on.
-- No column says anything about marketing email: importing somebody is not their yes.
--
-- Locks: new tables only, and one column with a constant default on the one-row `platform_settings`. `bookings` is not touched.
BEGIN;

CREATE TABLE "contacts" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER,
  "email" VARCHAR(254),
  "first_name" VARCHAR(60),
  "last_name" VARCHAR(60),
  "phone" VARCHAR(16),
  "company" VARCHAR(120),
  "source" VARCHAR(8) NOT NULL,
  "created_by_id" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contacts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contacts_who_check" CHECK ("user_id" IS NOT NULL OR "email" IS NOT NULL),
  CONSTRAINT "contacts_email_check" CHECK ("email" = lower("email")),
  CONSTRAINT "contacts_source_check" CHECK ("source" IN ('booking', 'manual', 'import'))
);
CREATE UNIQUE INDEX "contacts_user_id_key" ON "contacts" ("user_id");
CREATE UNIQUE INDEX "contacts_email_key" ON "contacts" ("email");
-- The companies list and its filter. An expression index: Prisma's schema can't hold it, never let a later migration drop it.
CREATE INDEX "contacts_company_lower_idx" ON "contacts" (lower("company")) WHERE "company" IS NOT NULL;
-- The search, as on `bookings` (20261218160000 made the extension). Prisma's schema can't hold them, never let a later
-- migration drop them. The table is new, so no CONCURRENTLY.
CREATE INDEX "contacts_first_name_trgm_idx" ON "contacts" USING gin ("first_name" gin_trgm_ops);
CREATE INDEX "contacts_last_name_trgm_idx" ON "contacts" USING gin ("last_name" gin_trgm_ops);
CREATE INDEX "contacts_company_trgm_idx" ON "contacts" USING gin ("company" gin_trgm_ops);
CREATE INDEX "contacts_email_trgm_idx" ON "contacts" USING gin ("email" gin_trgm_ops);

CREATE TABLE "contact_fields" (
  "id" SERIAL NOT NULL,
  "name" VARCHAR(60) NOT NULL,
  "kind" VARCHAR(6) NOT NULL,
  "options" JSONB NOT NULL DEFAULT '[]',
  "position" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_fields_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "contact_fields_kind_check" CHECK ("kind" IN ('text', 'number', 'date', 'choice'))
);
CREATE UNIQUE INDEX "contact_fields_name_lower_key" ON "contact_fields" (lower("name"));

CREATE TABLE "contact_values" (
  "contact_id" INTEGER NOT NULL,
  "field_id" INTEGER NOT NULL,
  "value" VARCHAR(500) NOT NULL,
  CONSTRAINT "contact_values_pkey" PRIMARY KEY ("contact_id", "field_id")
);
CREATE INDEX "contact_values_field_id_idx" ON "contact_values" ("field_id");
ALTER TABLE "contact_values" ADD CONSTRAINT "contact_values_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contact_values" ADD CONSTRAINT "contact_values_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "contact_fields" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "contact_lists" (
  "id" SERIAL NOT NULL,
  "name" VARCHAR(60) NOT NULL,
  "position" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_lists_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "contact_lists_name_lower_key" ON "contact_lists" (lower("name"));

CREATE TABLE "contact_list_members" (
  "contact_id" INTEGER NOT NULL,
  "list_id" INTEGER NOT NULL,
  CONSTRAINT "contact_list_members_pkey" PRIMARY KEY ("contact_id", "list_id")
);
CREATE INDEX "contact_list_members_list_id_contact_id_idx" ON "contact_list_members" ("list_id", "contact_id");
ALTER TABLE "contact_list_members" ADD CONSTRAINT "contact_list_members_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contact_list_members" ADD CONSTRAINT "contact_list_members_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "contact_lists" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "contact_notes" (
  "id" SERIAL NOT NULL,
  "contact_id" INTEGER NOT NULL,
  "author_id" INTEGER NOT NULL,
  "body" VARCHAR(2000) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_notes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "contact_notes_contact_id_id_idx" ON "contact_notes" ("contact_id", "id");
ALTER TABLE "contact_notes" ADD CONSTRAINT "contact_notes_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "contact_reminders" (
  "id" SERIAL NOT NULL,
  "contact_id" INTEGER NOT NULL,
  "user_id" INTEGER NOT NULL,
  "body" VARCHAR(300) NOT NULL,
  "due_at" TIMESTAMPTZ(3) NOT NULL,
  "by_email" BOOLEAN NOT NULL DEFAULT false,
  "emailed_at" TIMESTAMPTZ(3),
  "done_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_reminders_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "contact_reminders_contact_id_user_id_idx" ON "contact_reminders" ("contact_id", "user_id");
CREATE INDEX "contact_reminders_user_id_due_at_id_idx" ON "contact_reminders" ("user_id", "due_at", "id");
-- The reminders still to email: a handful. Partial: Prisma's schema can't hold it, never let a later migration drop it.
CREATE INDEX "contact_reminders_to_email_idx" ON "contact_reminders" ("due_at") WHERE "by_email" AND "emailed_at" IS NULL AND "done_at" IS NULL;
ALTER TABLE "contact_reminders" ADD CONSTRAINT "contact_reminders_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "contact_favourites" (
  "user_id" INTEGER NOT NULL,
  "contact_id" INTEGER NOT NULL,
  CONSTRAINT "contact_favourites_pkey" PRIMARY KEY ("user_id", "contact_id")
);
CREATE INDEX "contact_favourites_contact_id_idx" ON "contact_favourites" ("contact_id");
ALTER TABLE "contact_favourites" ADD CONSTRAINT "contact_favourites_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "deal_stages" (
  "id" SERIAL NOT NULL,
  "name" VARCHAR(40) NOT NULL,
  "position" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "deal_stages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "deal_stages_name_lower_key" ON "deal_stages" (lower("name"));

CREATE TABLE "deals" (
  "id" SERIAL NOT NULL,
  "contact_id" INTEGER NOT NULL,
  "stage_id" INTEGER NOT NULL,
  "title" VARCHAR(120) NOT NULL,
  "amount_minor" INTEGER,
  "currency" CHAR(3),
  "expected_on" DATE,
  "owner_id" INTEGER,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by_id" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "deals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "deals_amount_check" CHECK (("amount_minor" IS NULL) = ("currency" IS NULL) AND ("amount_minor" IS NULL OR "amount_minor" >= 0))
);
CREATE INDEX "deals_stage_id_id_idx" ON "deals" ("stage_id", "id");
CREATE INDEX "deals_contact_id_id_idx" ON "deals" ("contact_id", "id");
ALTER TABLE "deals" ADD CONSTRAINT "deals_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "deals" ADD CONSTRAINT "deals_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "deal_stages" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "platform_settings" ADD COLUMN "deals_enabled" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
