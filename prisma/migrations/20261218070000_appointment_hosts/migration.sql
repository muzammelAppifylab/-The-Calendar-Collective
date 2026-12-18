-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Round robin + collective (docs/CALENDLY-PARITY-DESIGN.md §3.2, step 2.1).
-- `appointments.assignment`: SINGLE (its host, as before), ROUND_ROBIN (one host of its pool per booking)
-- or COLLECTIVE (every active host of its pool at once). `appointments.rr_mode`: round robin's
-- distribution, AVAILABILITY (priority, then least recently booked) or EQUAL (also hides hosts 3 or more
-- meetings ahead). A pooled appointment is one-to-one (capacity 1).
-- `appointment_hosts`: the pool. `rr_count` / `last_assigned_at`: round robin's standing since
-- `counts_since` (the counts start over when the pool or the mode changes).
-- `booking_hosts.counted_at`: when a round-robin booking was counted for that host; a cancellation
-- takes the count back only when it was counted since `counts_since`.
BEGIN;

ALTER TABLE "appointments"
  ADD COLUMN "assignment" VARCHAR(12) NOT NULL DEFAULT 'SINGLE',
  ADD COLUMN "rr_mode" VARCHAR(12) NOT NULL DEFAULT 'AVAILABILITY';
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_assignment_check"
  CHECK ("assignment" IN ('SINGLE', 'ROUND_ROBIN', 'COLLECTIVE'));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_rr_mode_check"
  CHECK ("rr_mode" IN ('AVAILABILITY', 'EQUAL'));
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_pool_capacity_check"
  CHECK ("assignment" = 'SINGLE' OR "capacity" = 1);

CREATE TABLE "appointment_hosts" (
    "appointment_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "priority" SMALLINT NOT NULL DEFAULT 3,
    "rr_count" INTEGER NOT NULL DEFAULT 0,
    "last_assigned_at" TIMESTAMPTZ(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "counts_since" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_hosts_pkey" PRIMARY KEY ("appointment_id", "user_id"),
    CONSTRAINT "appointment_hosts_priority_check" CHECK ("priority" BETWEEN 1 AND 5),
    CONSTRAINT "appointment_hosts_rr_count_check" CHECK ("rr_count" >= 0)
);

-- A host's pooled appointments (host page, cache clears when their limits change).
CREATE INDEX "appointment_hosts_user_id_idx" ON "appointment_hosts"("user_id");

ALTER TABLE "appointment_hosts" ADD CONSTRAINT "appointment_hosts_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "booking_hosts" ADD COLUMN "counted_at" TIMESTAMPTZ(3);

COMMIT;
