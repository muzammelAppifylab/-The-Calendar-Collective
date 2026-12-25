-- An event has a host, whose time it takes: clients can't book them meanwhile. And one reminder, a day before it starts.
--
-- `events.host_id`          who hosts it (`users.id`, no foreign key, as everywhere); null = nobody's calendar.
-- `events.remind`, `reminded_at`   the reminder is wanted; when it was started (once; an event that moves gets it again).
-- `busy_blocks.event_id`    kind 3 (kept free for this since that table was made): the time of a public event. One a event,
--                           written with it, gone with it.
--
-- The public events still to come get the person who made them as host, so a client can't book over one any more.
--
-- Locks: columns with a constant default (no rewrite); an index on the time off and calendar times of one site.
BEGIN;

ALTER TABLE "events"
    ADD COLUMN "host_id" INTEGER,
    ADD COLUMN "remind" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "reminded_at" TIMESTAMPTZ(3);

ALTER TABLE "busy_blocks" ADD COLUMN "event_id" INTEGER;
CREATE UNIQUE INDEX "busy_blocks_event_id_key" ON "busy_blocks" ("event_id");
ALTER TABLE "busy_blocks" ADD CONSTRAINT "busy_blocks_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

UPDATE "events" SET "host_id" = "created_by_id" WHERE "ends_at" > now() AND "status" <> 'CANCELLED';
INSERT INTO "busy_blocks" ("host_id", "kind", "starts_at", "ends_at", "event_id", "updated_at")
SELECT "host_id", 3, "starts_at", "ends_at", "id", now() FROM "events" WHERE "status" = 'LIVE' AND "ends_at" > now() AND "host_id" IS NOT NULL;

COMMIT;
