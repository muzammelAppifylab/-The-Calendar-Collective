-- Teams and routing (docs/FEATURE-LIST.md: C48, C50, C51, C52, K55, K56). Everything is off until somebody sets it: new
-- tables without rows, and columns whose default is what happened before.
--
-- `host_groups`, `host_group_members`   C51: a team, who is in it, and which of them look after it. C52: its public page.
-- `appointments`             C51 `group_id` (the team a service belongs to); C50 `is_template`, `template_id` (its copies);
--                            K55 `match_*` (a question whose answer picks among the hosts by their tags).
-- `managed_templates`        C50: what the hosts of a template can't change, and who gets a copy.
-- `invitee_questions.source_id`   C50: which of the template's questions a copy's question is.
-- `host_tags`, `host_tag_people`, `booking_match_tags`   K55: what hosts speak or know, and what a booking asked for.
-- `routing_forms`, `routing_questions`, `routing_rules`, `routing_rule_tags`   C48: a few questions, then where to go.
-- `routing_entries`          K56: who answered, which rule won, booked or not. Personal data: kept 90 days, erased on request.
-- `booking_exports.reach_key`   C51: the team an export was made for; the download is refused once that changed.
--
-- Locks: columns that are nullable or have a constant default (no rewrite); the CHECKs, keys and indexes on `appointments`
-- scan a small table.
BEGIN;

CREATE TABLE "host_groups" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "slug" VARCHAR(60) NOT NULL,
    "text" VARCHAR(500) NOT NULL DEFAULT '',
    "page_on" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "host_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "host_groups_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("slug") >= 3)
);
CREATE UNIQUE INDEX "host_groups_slug_key" ON "host_groups" ("slug");

-- `user_id`: `users.id`, no foreign key (as `appointments.host_id`).
CREATE TABLE "host_group_members" (
    "group_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "is_admin" BOOLEAN NOT NULL DEFAULT false,
    "position" SMALLINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "host_group_members_pkey" PRIMARY KEY ("group_id", "user_id"),
    CONSTRAINT "host_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "host_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "host_group_members_user_id_group_id_idx" ON "host_group_members" ("user_id", "group_id");

ALTER TABLE "appointments"
    ADD COLUMN "group_id" INTEGER,
    ADD COLUMN "is_template" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "template_id" INTEGER,
    ADD COLUMN "match_question_id" INTEGER,
    ADD COLUMN "match_kind" VARCHAR(40) NOT NULL DEFAULT '',
    ADD COLUMN "match_nobody" VARCHAR(8) NOT NULL DEFAULT 'ANYONE',
    ADD COLUMN "match_text" VARCHAR(300) NOT NULL DEFAULT '',
    ADD CONSTRAINT "appointments_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "host_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    -- The question is deleted: nothing is matched any more.
    ADD CONSTRAINT "appointments_match_question_id_fkey" FOREIGN KEY ("match_question_id") REFERENCES "invitee_questions"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "appointments_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    -- A template is never bookable, never a copy, and nobody's own service.
    ADD CONSTRAINT "appointments_template_check" CHECK (NOT "is_template" OR ("status" = 'DRAFT' AND "template_id" IS NULL AND "host_id" IS NULL)),
    ADD CONSTRAINT "appointments_match_check" CHECK (
        ("match_question_id" IS NULL OR ("match_kind" <> '' AND "assignment" IN ('ROUND_ROBIN', 'FIXED_ROTATING')))
        AND "match_nobody" IN ('ANYONE', 'MESSAGE') AND ("match_nobody" = 'ANYONE' OR "match_text" <> '')
    );
CREATE INDEX "appointments_group_id_id_idx" ON "appointments" ("group_id", "id");
CREATE UNIQUE INDEX "appointments_match_question_id_key" ON "appointments" ("match_question_id");
-- One copy a host.
CREATE UNIQUE INDEX "appointments_template_id_host_id_key" ON "appointments" ("template_id", "host_id");

-- C50: the template's question a copy's question is, so a change reaches it and it keeps its own id (answers refer to it).
ALTER TABLE "invitee_questions" ADD COLUMN "source_id" INTEGER;

-- `locks`: a JSON array of the parts (src/lib/managed.ts). `for_group`: everybody in the template's own group has a copy.
CREATE TABLE "managed_templates" (
    "appointment_id" INTEGER NOT NULL,
    "locks" JSONB NOT NULL DEFAULT '[]',
    "for_group" BOOLEAN NOT NULL DEFAULT false,
    "start_live" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "managed_templates_pkey" PRIMARY KEY ("appointment_id"),
    CONSTRAINT "managed_templates_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "host_tags" (
    "id" SERIAL NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "host_tags_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "host_tags_kind_name_key" ON "host_tags" (lower("kind"), lower("name"));

CREATE TABLE "host_tag_people" (
    "tag_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,

    CONSTRAINT "host_tag_people_pkey" PRIMARY KEY ("tag_id", "user_id"),
    CONSTRAINT "host_tag_people_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "host_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "host_tag_people_user_id_idx" ON "host_tag_people" ("user_id");

CREATE TABLE "booking_match_tags" (
    "booking_id" INTEGER NOT NULL,
    "tag_id" INTEGER NOT NULL,

    CONSTRAINT "booking_match_tags_pkey" PRIMARY KEY ("booking_id", "tag_id"),
    CONSTRAINT "booking_match_tags_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "booking_match_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "host_tags"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "booking_match_tags_tag_id_idx" ON "booking_match_tags" ("tag_id");

CREATE TABLE "routing_forms" (
    "id" SERIAL NOT NULL,
    "slug" VARCHAR(60) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "intro" VARCHAR(1000) NOT NULL DEFAULT '',
    "status" VARCHAR(8) NOT NULL DEFAULT 'DRAFT',
    -- Two people saving it at once: the second is told.
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routing_forms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "routing_forms_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length("slug") >= 3),
    CONSTRAINT "routing_forms_status_check" CHECK ("status" IN ('DRAFT', 'LIVE'))
);
CREATE UNIQUE INDEX "routing_forms_slug_key" ON "routing_forms" ("slug");

CREATE TABLE "routing_questions" (
    "id" SERIAL NOT NULL,
    "form_id" INTEGER NOT NULL,
    "label" VARCHAR(200) NOT NULL,
    "kind" VARCHAR(12) NOT NULL DEFAULT 'text',
    "required" BOOLEAN NOT NULL DEFAULT false,
    "choices" JSONB NOT NULL DEFAULT '[]',
    "position" SMALLINT NOT NULL,
    "show_if_position" SMALLINT,
    "show_if_answer" VARCHAR(100),

    CONSTRAINT "routing_questions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "routing_questions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "routing_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "routing_questions_form_id_position_key" ON "routing_questions" ("form_id", "position");

-- `conditions`: a JSON array of {question, op, values} (src/lib/routing.ts). `is_last`: "otherwise", one a form.
CREATE TABLE "routing_rules" (
    "id" SERIAL NOT NULL,
    "form_id" INTEGER NOT NULL,
    "position" SMALLINT NOT NULL,
    "name" VARCHAR(60) NOT NULL DEFAULT '',
    "is_last" BOOLEAN NOT NULL DEFAULT false,
    "match_all" BOOLEAN NOT NULL DEFAULT true,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "to_kind" VARCHAR(8) NOT NULL,
    "to_appointment_id" INTEGER,
    "to_host_id" INTEGER,
    "to_group_id" INTEGER,
    "to_url" VARCHAR(500),
    "to_text" VARCHAR(500),
    "nobody" VARCHAR(8) NOT NULL DEFAULT 'ANYONE',
    "nobody_text" VARCHAR(300) NOT NULL DEFAULT '',

    CONSTRAINT "routing_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "routing_rules_to_kind_check" CHECK ("to_kind" IN ('SERVICE', 'HOST', 'GROUP', 'LINK', 'MESSAGE')),
    CONSTRAINT "routing_rules_to_url_check" CHECK ("to_url" IS NULL OR "to_url" ~ '^https://'),
    CONSTRAINT "routing_rules_nobody_check" CHECK ("nobody" IN ('ANYONE', 'MESSAGE')),
    CONSTRAINT "routing_rules_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "routing_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "routing_rules_to_appointment_id_fkey" FOREIGN KEY ("to_appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "routing_rules_to_group_id_fkey" FOREIGN KEY ("to_group_id") REFERENCES "host_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "routing_rules_form_id_position_idx" ON "routing_rules" ("form_id", "position");
CREATE UNIQUE INDEX "routing_rules_form_id_last_key" ON "routing_rules" ("form_id") WHERE "is_last";
CREATE INDEX "routing_rules_to_appointment_id_idx" ON "routing_rules" ("to_appointment_id");
CREATE INDEX "routing_rules_to_group_id_idx" ON "routing_rules" ("to_group_id");

-- Restrict: a tag a rule needs can't be deleted (the rule would send everybody to anybody).
CREATE TABLE "routing_rule_tags" (
    "rule_id" INTEGER NOT NULL,
    "tag_id" INTEGER NOT NULL,

    CONSTRAINT "routing_rule_tags_pkey" PRIMARY KEY ("rule_id", "tag_id"),
    CONSTRAINT "routing_rule_tags_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "routing_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "routing_rule_tags_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "host_tags"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "routing_rule_tags_tag_id_idx" ON "routing_rule_tags" ("tag_id");

-- `rule_name`, `to_kind`, `to_label`: as they were then. `tag_ids`, `nobody`, `nobody_text`: what the rule asked of the hosts.
-- `token_hash`: SHA-256 of what the visitor's browser keeps to bring its answers to the booking form.
CREATE TABLE "routing_entries" (
    "id" BIGSERIAL NOT NULL,
    "form_id" INTEGER NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '[]',
    "email" VARCHAR(254),
    "rule_id" INTEGER,
    "rule_name" VARCHAR(60) NOT NULL DEFAULT '',
    "to_kind" VARCHAR(8) NOT NULL,
    "to_label" VARCHAR(200) NOT NULL DEFAULT '',
    "appointment_id" INTEGER,
    "tag_ids" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "nobody" VARCHAR(8) NOT NULL DEFAULT 'ANYONE',
    "nobody_text" VARCHAR(300) NOT NULL DEFAULT '',
    "booking_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routing_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "routing_entries_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "routing_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "routing_entries_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "routing_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "routing_entries_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "routing_entries_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "routing_entries_token_hash_key" ON "routing_entries" ("token_hash");
CREATE INDEX "routing_entries_form_id_id_idx" ON "routing_entries" ("form_id", "id");
CREATE INDEX "routing_entries_created_at_idx" ON "routing_entries" ("created_at");
CREATE INDEX "routing_entries_email_idx" ON "routing_entries" ("email") WHERE "email" IS NOT NULL;
CREATE INDEX "routing_entries_booking_id_idx" ON "routing_entries" ("booking_id") WHERE "booking_id" IS NOT NULL;
CREATE INDEX "routing_entries_rule_id_idx" ON "routing_entries" ("rule_id");
CREATE INDEX "routing_entries_appointment_id_idx" ON "routing_entries" ("appointment_id");

ALTER TABLE "booking_exports" ADD COLUMN "reach_key" VARCHAR(64) NOT NULL DEFAULT '';

-- Answering a form is limited like booking a time. (With what the branches beside this one count too, whichever comes first.)
ALTER TABLE "booking_attempts" DROP CONSTRAINT "booking_attempts_kind_check";
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_kind_check"
  CHECK ("kind" IN ('book', 'manage', 'guestEmail', 'guestInvite', 'guests', 'staffBook', 'findLink', 'findEmail', 'calendar', 'message', 'hold', 'unfinished', 'start')) NOT VALID;

COMMIT;
