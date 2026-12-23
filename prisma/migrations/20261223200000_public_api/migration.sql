-- Keys for the public API and for AI assistants (`/site-api/v1`, `/site-api/mcp`; docs/PUBLIC-API.md).
--
-- `api_keys`: at most 20 per site (the route's cap). A key acts as the person who made it (`user_id`, no foreign key:
--   every use joins an ACTIVE `users` row, so a suspended or deleted person's keys stop at once; the cleanup removes
--   the rows of people who are gone). Only the SHA-256 of a key is kept; `hint` is its last 4 characters.
--   `reach`: read, book (and read), all (contacts and erasing too). `window_start` + `window_count`: calls in the
--   current minute, counted by the same statement that checks the key.
--
-- Locks: a new table only.
BEGIN;

CREATE TABLE "api_keys" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "name" VARCHAR(60) NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "hint" VARCHAR(4) NOT NULL,
  "reach" VARCHAR(8) NOT NULL,
  "expires_at" TIMESTAMPTZ(3),
  "last_used_at" TIMESTAMPTZ(3),
  "window_start" TIMESTAMPTZ(3),
  "window_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "api_keys_reach_check" CHECK ("reach" IN ('read', 'book', 'all')),
  CONSTRAINT "api_keys_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "api_keys_window_count_check" CHECK ("window_count" >= 0)
);
CREATE UNIQUE INDEX "api_keys_token_hash_key" ON "api_keys" ("token_hash");

COMMIT;
