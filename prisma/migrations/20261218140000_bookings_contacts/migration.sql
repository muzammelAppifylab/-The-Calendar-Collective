-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Contacts and host notes (docs/CALENDLY-PARITY-DESIGN.md §3.2, step 2.8).
-- `bookings.host_note`: the hosts' and staff's own note on a booking (2,000 characters), never shown to the
-- invitee, their guests, an email or a webhook.
-- `bookings (email, id)`: the Contacts list walks the people who booked as guests by their address (one
-- group per address, in order, keyset) and reads each one's newest booking; people with an account walk
-- the existing `(user_id, id)` index the same way.
BEGIN;

ALTER TABLE "bookings" ADD COLUMN "host_note" VARCHAR(2000);

CREATE INDEX "bookings_email_id_idx" ON "bookings"("email", "id");

COMMIT;
