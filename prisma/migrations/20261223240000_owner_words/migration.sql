-- The owner's own words in each language they offer (docs/LANGUAGES.md). Empty until they write one.
--
-- `texts` beside what they typed:   {field: {language: text}}, as {"title": {"es": "Consulta"}}. A choice of a question is the
--                                   field "=" and the choice as it is stored: {"=Red": {"es": "Rojo"}}. It is copied and
--                                   deleted with its row, and read with it. What is in it is checked in src/lib/own-texts.ts.
-- `platform_settings.corrections`   our translations, corrected: {language: {key: text}}.
--
-- A service may save 40,000 bytes; a template's copy holds the template's and its host's own together, so its limit is higher.
--
-- Locks: columns with a constant default (no rewrite). The CHECKs scan the services, their questions and the automations of
-- one site: a few hundred short rows.
BEGIN;

ALTER TABLE "platform_settings"
    ADD COLUMN "texts" JSONB NOT NULL DEFAULT '{}',
    ADD COLUMN "corrections" JSONB NOT NULL DEFAULT '{}',
    ADD CONSTRAINT "platform_settings_texts_check" CHECK (jsonb_typeof("texts") = 'object' AND octet_length("texts"::text) <= 65536),
    ADD CONSTRAINT "platform_settings_corrections_check" CHECK (jsonb_typeof("corrections") = 'object' AND octet_length("corrections"::text) <= 131072);

ALTER TABLE "appointments"
    ADD COLUMN "texts" JSONB NOT NULL DEFAULT '{}',
    ADD CONSTRAINT "appointments_texts_check" CHECK (jsonb_typeof("texts") = 'object' AND octet_length("texts"::text) <= 100000);

ALTER TABLE "invitee_questions"
    ADD COLUMN "texts" JSONB NOT NULL DEFAULT '{}',
    ADD CONSTRAINT "invitee_questions_texts_check" CHECK (jsonb_typeof("texts") = 'object' AND octet_length("texts"::text) <= 65536);

ALTER TABLE "notification_rules"
    ADD COLUMN "texts" JSONB NOT NULL DEFAULT '{}',
    ADD CONSTRAINT "notification_rules_texts_check" CHECK (jsonb_typeof("texts") = 'object' AND octet_length("texts"::text) <= 65536);

COMMIT;
