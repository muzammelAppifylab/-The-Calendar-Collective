-- The emails sent to the people of an event. ALONE, without BEGIN: payments and emails go on while it is built.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "campaigns_event_id_id_idx" ON "campaigns" ("event_id", "id");
