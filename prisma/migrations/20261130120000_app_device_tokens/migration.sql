-- Sign-in from a phone app (`POST /site-api/auth/token`): a refresh family can belong to ONE app
-- install. NULL is a browser's cookie sign-in, as before. Only the SHA-256 of the device id is kept.
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "device_id_hash" CHAR(64);
CREATE INDEX IF NOT EXISTS "refresh_tokens_device_id_hash_idx" ON "refresh_tokens"("device_id_hash");
