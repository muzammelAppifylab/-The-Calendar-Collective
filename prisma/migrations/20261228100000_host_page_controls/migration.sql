-- What a host chooses about their public page (`/u/<slug>/`): whether it is up and in search, a headline, a website, a photo,
-- which services it lists, and how it looks. The defaults are the page as it was, so nobody's page changes.
--
-- Locks: `host_profiles` gains columns that are null or have a constant default (no rewrite); it is a small table (one row
-- per host), so the CHECKs and the unique index are made at once. Nothing ever wrote `avatar_file_id`: it is the photo now.
BEGIN;

ALTER TABLE "host_profiles"
  ADD COLUMN "page_on" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "in_search" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "headline" VARCHAR(80) NOT NULL DEFAULT '',
  ADD COLUMN "website" VARCHAR(500),
  ADD COLUMN "accent" SMALLINT,
  ADD COLUMN "layout" VARCHAR(4) NOT NULL DEFAULT 'LIST',
  ADD COLUMN "border" VARCHAR(4) NOT NULL DEFAULT 'EDGE',
  ADD COLUMN "corners" VARCHAR(6) NOT NULL DEFAULT 'SOFT',
  ADD COLUMN "show_details" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "show_price" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "hidden_services" JSONB NOT NULL DEFAULT '[]',
  ADD CONSTRAINT "host_profiles_accent_check" CHECK ("accent" BETWEEN 1 AND 6),
  ADD CONSTRAINT "host_profiles_layout_check" CHECK ("layout" IN ('LIST', 'GRID')),
  ADD CONSTRAINT "host_profiles_border_check" CHECK ("border" IN ('EDGE', 'THIN', 'BOLD', 'NONE')),
  ADD CONSTRAINT "host_profiles_corners_check" CHECK ("corners" IN ('SQUARE', 'SOFT', 'ROUND')),
  ADD CONSTRAINT "host_profiles_hidden_services_check" CHECK (jsonb_typeof("hidden_services") = 'array');

CREATE UNIQUE INDEX "host_profiles_avatar_file_id_key" ON "host_profiles" ("avatar_file_id");
ALTER TABLE "host_profiles" ADD CONSTRAINT "host_profiles_avatar_file_id_fkey"
  FOREIGN KEY ("avatar_file_id") REFERENCES "banner_files" ("file_id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
