-- Wrapped in one transaction: if any statement fails, none of them apply
-- and the live site keeps its old schema (docs/agent/database.md).
-- Slot foundation (docs/CALENDLY-PARITY-DESIGN.md §3, step 1.1). Why: a booking had no host, so the
-- slot read and the booking check scanned every booking on the site in the window. `booking_hosts`
-- keeps the interval each host has booked (buffers included). Its GiST exclusion constraint refuses an
-- overlap for the same host whatever the code does (docs/agent/orders-and-stock.md), and the same
-- index answers "what has this host booked between X and Y" for that host only. Meeting limits
-- (per appointment and per host: a day, a week, a month) are counted from the same rows.
BEGIN;

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Meeting limits of one appointment, in its own time zone (weeks start on Monday); NULL = no limit.
ALTER TABLE "appointments"
  ADD COLUMN "max_per_day" SMALLINT,
  ADD COLUMN "max_per_week" SMALLINT,
  ADD COLUMN "max_per_month" SMALLINT;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_limits_check" CHECK (
  ("max_per_day" IS NULL OR "max_per_day" BETWEEN 1 AND 9999)
  AND ("max_per_week" IS NULL OR "max_per_week" BETWEEN 1 AND 9999)
  AND ("max_per_month" IS NULL OR "max_per_month" BETWEEN 1 AND 9999)
);

-- A host's own settings: for now their meeting limits across every appointment they host.
-- `user_id` = `users.id` without a foreign key, as `appointments.host_id`.
CREATE TABLE "host_profiles" (
    "user_id" INTEGER NOT NULL,
    "max_per_day" SMALLINT,
    "max_per_week" SMALLINT,
    "max_per_month" SMALLINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "host_profiles_pkey" PRIMARY KEY ("user_id")
);
ALTER TABLE "host_profiles" ADD CONSTRAINT "host_profiles_limits_check" CHECK (
  ("max_per_day" IS NULL OR "max_per_day" BETWEEN 1 AND 9999)
  AND ("max_per_week" IS NULL OR "max_per_week" BETWEEN 1 AND 9999)
  AND ("max_per_month" IS NULL OR "max_per_month" BETWEEN 1 AND 9999)
);

-- The host a booking was made with (NULL: an appointment with no host), and a counter raised on
-- every reschedule and cancel.
ALTER TABLE "bookings"
  ADD COLUMN "host_id" INTEGER,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- One row per host of a booking. `host_id` is the host's `users.id`, or minus the appointment's id for
-- an appointment with no host (it is its own calendar). `seat_key` = appointment id << 32 | the start in
-- minutes since 1970: the seats of one group slot share it, so they may share the interval.
-- `active` = the booking holds the time (confirmed, or an unpaid hold until `hold_until`).
CREATE TABLE "booking_hosts" (
    "booking_id" INTEGER NOT NULL,
    "host_id" INTEGER NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "blocked_from" TIMESTAMPTZ(3) NOT NULL,
    "blocked_to" TIMESTAMPTZ(3) NOT NULL,
    "seat_key" BIGINT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "hold_until" TIMESTAMPTZ(3),

    CONSTRAINT "booking_hosts_pkey" PRIMARY KEY ("booking_id", "host_id")
);
ALTER TABLE "booking_hosts" ADD CONSTRAINT "booking_hosts_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "booking_hosts" ADD CONSTRAINT "booking_hosts_range_check" CHECK ("blocked_to" > "blocked_from");
-- The backstop: two active intervals of one host never overlap, unless they are seats of the same slot.
-- A clash fails with 23P01 (the routes answer 409). Its index is also the slot read's index.
-- Exclusion constraint: Prisma's schema can't hold it; never let a later migration drop it.
ALTER TABLE "booking_hosts" ADD CONSTRAINT "booking_hosts_no_overlap"
  EXCLUDE USING gist ("host_id" WITH =, tstzrange("blocked_from", "blocked_to") WITH &&, "seat_key" WITH <>)
  WHERE ("active");

-- Backfill: the host of every booking, then one interval per booking that holds its time.
UPDATE "bookings" b SET "host_id" = a."host_id"
FROM "appointments" a
WHERE a."id" = b."appointment_id" AND a."host_id" IS NOT NULL AND b."host_id" IS NULL;

-- Oldest first; one that overlaps an older one (made before this rule existed, after a change of host)
-- is skipped here and kept as an inactive row below, so this migration never fails on old data.
INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active", "hold_until")
SELECT b."id", COALESCE(a."host_id", -a."id"), a."id",
  b."starts_at" - make_interval(mins => a."buffer_before_min"),
  b."ends_at" + make_interval(mins => a."buffer_after_min"),
  (a."id"::bigint << 32) | floor(extract(epoch FROM b."starts_at") / 60)::bigint,
  true,
  CASE WHEN b."status" = 'PENDING_PAYMENT' THEN b."hold_expires_at" END
FROM "bookings" b
JOIN "appointments" a ON a."id" = b."appointment_id"
WHERE b."status" = 'CONFIRMED'
   OR (b."status" = 'PENDING_PAYMENT' AND b."hold_expires_at" > CURRENT_TIMESTAMP)
ORDER BY b."id"
ON CONFLICT DO NOTHING;

INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active", "hold_until")
SELECT b."id", COALESCE(a."host_id", -a."id"), a."id",
  b."starts_at" - make_interval(mins => a."buffer_before_min"),
  b."ends_at" + make_interval(mins => a."buffer_after_min"),
  (a."id"::bigint << 32) | floor(extract(epoch FROM b."starts_at") / 60)::bigint,
  false,
  b."hold_expires_at"
FROM "bookings" b
JOIN "appointments" a ON a."id" = b."appointment_id"
WHERE b."status" IN ('CONFIRMED', 'PENDING_PAYMENT')
  AND NOT EXISTS (SELECT 1 FROM "booking_hosts" h WHERE h."booking_id" = b."id");

COMMIT;
