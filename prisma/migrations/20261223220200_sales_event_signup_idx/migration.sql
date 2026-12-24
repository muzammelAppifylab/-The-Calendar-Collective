-- The payments of a sign-up. ALONE, without BEGIN: payments and emails go on while it is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "sales_event_signup_id_id_idx" ON "sales" ("event_signup_id", "id");
