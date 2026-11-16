-- Invitations to a role: a hashed one-time token bound to an (hashed) email, expiring, single use.
BEGIN;

CREATE TABLE "role_invites" (
  "id" SERIAL NOT NULL,
  "role_id" INTEGER NOT NULL,
  "email_hash" CHAR(64) NOT NULL,
  "email_mask" VARCHAR(80) NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "invited_by" INTEGER,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "accepted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "role_invites_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "role_invites_token_hash_key" ON "role_invites"("token_hash");
CREATE INDEX "role_invites_role_id_id_idx" ON "role_invites"("role_id", "id");
CREATE INDEX "role_invites_expires_at_idx" ON "role_invites"("expires_at");
ALTER TABLE "role_invites" ADD CONSTRAINT "role_invites_role_id_fkey"
  FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
