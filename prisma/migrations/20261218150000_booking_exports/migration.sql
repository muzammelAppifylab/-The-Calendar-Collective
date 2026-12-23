-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- CSV exports of bookings and contacts (docs/CALENDLY-PARITY-DESIGN.md step 2.9). One row per export a person
-- asks for: what it holds (`kind`, the list's `filter` as it was, the `scope` and email permission it was made
-- with), where it is (`status`, the platform file's id once stored), how many rows. The `booking-exports` job
-- builds the file; the row is what the requester's status, download and the cleanup read. The filter may hold
-- the search typed in the list (a name or an address prefix), which is why it lives here and never in a job's
-- data or the audit log.
-- `booking_exports_one_running_key`: at most ONE running export per person, decided by the database (a second
-- request in the same instant is a conflict, never a second job). Partial: Prisma's schema can't hold it.
BEGIN;

CREATE TABLE "booking_exports" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "filter" JSONB NOT NULL DEFAULT '{}',
    "scope" VARCHAR(4) NOT NULL,
    "full_emails" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(8) NOT NULL DEFAULT 'running',
    "rows" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "file_name" VARCHAR(120) NOT NULL,
    "file_id" VARCHAR(32),
    "bytes" INTEGER,
    "error" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "booking_exports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "booking_exports_kind_check" CHECK ("kind" IN ('bookings', 'contacts')),
    CONSTRAINT "booking_exports_scope_check" CHECK ("scope" IN ('all', 'own')),
    CONSTRAINT "booking_exports_status_check" CHECK ("status" IN ('running', 'ready', 'failed', 'expired')),
    CONSTRAINT "booking_exports_rows_check" CHECK ("rows" >= 0)
);

CREATE INDEX "booking_exports_user_id_id_idx" ON "booking_exports"("user_id", "id");
CREATE INDEX "booking_exports_finished_at_idx" ON "booking_exports"("finished_at");
CREATE UNIQUE INDEX "booking_exports_one_running_key" ON "booking_exports"("user_id") WHERE "status" = 'running';

COMMIT;
