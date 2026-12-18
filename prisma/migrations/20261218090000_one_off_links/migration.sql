-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Single-use links (docs/CALENDLY-PARITY-DESIGN.md §3.2, step 2.3): a link that books ONE appointment
-- (an UNLISTED one too) up to `max_uses` times (1 by default, at most 100) before `expires_at`.
-- `token_hash`: SHA-256 (hex) of the link's 32-byte token; the token itself is shown once and never
-- stored. A booking spends a use in its own statement (`uses < max_uses AND expires_at > now()`);
-- the CHECK is the backstop no code path gets around. A cancel never gives the use back.
-- `(appointment_id, id)`: an appointment's links, newest first. `(expires_at)`: the cleanup purges
-- links 30 days after they expire, 5,000 at a time. Revoking a link deletes its row.
BEGIN;

CREATE TABLE "one_off_links" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "max_uses" SMALLINT NOT NULL DEFAULT 1,
    "uses" SMALLINT NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "one_off_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "one_off_links_max_uses_check" CHECK ("max_uses" BETWEEN 1 AND 100),
    CONSTRAINT "one_off_links_uses_check" CHECK ("uses" >= 0 AND "uses" <= "max_uses"),
    CONSTRAINT "one_off_links_token_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "one_off_links_token_hash_key" ON "one_off_links"("token_hash");

CREATE INDEX "one_off_links_appointment_id_id_idx" ON "one_off_links"("appointment_id", "id");

CREATE INDEX "one_off_links_expires_at_idx" ON "one_off_links"("expires_at");

ALTER TABLE "one_off_links" ADD CONSTRAINT "one_off_links_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
