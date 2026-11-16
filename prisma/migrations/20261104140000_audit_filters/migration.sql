-- Activity screen filters: by kind of event (action), and by date window.
BEGIN;

CREATE INDEX "audit_events_action_id_idx" ON "audit_events"("action", "id");
CREATE INDEX "audit_events_created_at_idx" ON "audit_events"("created_at");

COMMIT;
