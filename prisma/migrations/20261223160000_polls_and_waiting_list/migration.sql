-- More ways to book: meeting polls, a waiting list, "Connect now", and a room without a booking.
--
-- `meeting_polls`: people tick the times that suit them, staff choose one. Each poll has its own one-off service
--   (`appointments.one_off`), so the chosen time is booked like any other. Its page's address is signed from the id.
-- `poll_times`: what is proposed. `poll_votes`: who answered, once per address; `told`: which booking and time they were last
--   emailed about; `extra`: they come, but the booking has no place left for one more guest.
-- `quick_rooms`: a meeting somebody starts now, without a booking; people come in with a link signed from its id.
-- `appointments.connect_now`: clients may ask to talk to whoever is free right now. `host_presence`: who said "I'm available"
--   (`seen_at`: their dashboard is open). `connect_requests`: who is waiting for an answer; one at a time per address.
-- `appointments.wait_min`: minutes a time that opens is kept for the first person on the waiting list (0 = no list).
--   `waitlist_entries`: who waits for which days, and the time offered to them now.
--
-- Locks: new tables, and two columns with a constant default (no rewrite).
BEGIN;

CREATE TABLE "meeting_polls" (
  "id" SERIAL NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "duration_min" INTEGER NOT NULL,
  "closes_at" TIMESTAMPTZ(3),
  "show_names" BOOLEAN NOT NULL DEFAULT false,
  "keep_free" BOOLEAN NOT NULL DEFAULT false,
  "closed_at" TIMESTAMPTZ(3),
  "booking_id" INTEGER,
  "created_by_id" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "meeting_polls_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "meeting_polls_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "meeting_polls_appointment_id_key" ON "meeting_polls" ("appointment_id");

CREATE TABLE "poll_times" (
  "id" SERIAL NOT NULL,
  "poll_id" INTEGER NOT NULL,
  "starts_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "poll_times_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "poll_times_poll_id_fkey" FOREIGN KEY ("poll_id") REFERENCES "meeting_polls" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "poll_times_poll_id_starts_at_key" ON "poll_times" ("poll_id", "starts_at");

CREATE TABLE "poll_votes" (
  "id" SERIAL NOT NULL,
  "poll_id" INTEGER NOT NULL,
  "name" VARCHAR(160) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "timezone" VARCHAR(64) NOT NULL,
  "told" VARCHAR(40),
  "extra" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "poll_votes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "poll_votes_email_check" CHECK ("email" = lower("email")),
  CONSTRAINT "poll_votes_poll_id_fkey" FOREIGN KEY ("poll_id") REFERENCES "meeting_polls" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "poll_votes_poll_id_email_key" ON "poll_votes" ("poll_id", "email");
CREATE INDEX "poll_votes_email_idx" ON "poll_votes" ("email");

CREATE TABLE "poll_vote_times" (
  "vote_id" INTEGER NOT NULL,
  "time_id" INTEGER NOT NULL,
  CONSTRAINT "poll_vote_times_pkey" PRIMARY KEY ("vote_id", "time_id"),
  CONSTRAINT "poll_vote_times_vote_id_fkey" FOREIGN KEY ("vote_id") REFERENCES "poll_votes" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "poll_vote_times_time_id_fkey" FOREIGN KEY ("time_id") REFERENCES "poll_times" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "poll_vote_times_time_id_idx" ON "poll_vote_times" ("time_id");

CREATE TABLE "quick_rooms" (
  "id" SERIAL NOT NULL,
  "title" VARCHAR(120) NOT NULL,
  "host_id" INTEGER NOT NULL,
  "duration_min" INTEGER NOT NULL,
  "meeting_id" VARCHAR(40),
  "ends_at" TIMESTAMPTZ(3) NOT NULL,
  "ended_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "quick_rooms_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "quick_rooms_host_id_ends_at_idx" ON "quick_rooms" ("host_id", "ends_at");

ALTER TABLE "appointments"
  ADD COLUMN "connect_now" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "wait_min" SMALLINT NOT NULL DEFAULT 0;

CREATE TABLE "host_presence" (
  "host_id" INTEGER NOT NULL,
  "until" TIMESTAMPTZ(3) NOT NULL,
  "seen_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "host_presence_pkey" PRIMARY KEY ("host_id")
);

CREATE TABLE "connect_requests" (
  "id" SERIAL NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "timezone" VARCHAR(64) NOT NULL,
  "status" VARCHAR(10) NOT NULL DEFAULT 'waiting',
  "booking_id" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "connect_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "connect_requests_status_check" CHECK ("status" IN ('waiting', 'taken', 'left')),
  CONSTRAINT "connect_requests_email_check" CHECK ("email" = lower("email")),
  CONSTRAINT "connect_requests_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "connect_requests_waiting_key" ON "connect_requests" ("email") WHERE "status" = 'waiting';
CREATE INDEX "connect_requests_appointment_id_created_at_idx" ON "connect_requests" ("appointment_id", "created_at");

CREATE TABLE "waitlist_entries" (
  "id" SERIAL NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "timezone" VARCHAR(64) NOT NULL,
  "from_date" DATE NOT NULL,
  "until_date" DATE NOT NULL,
  "offers" SMALLINT NOT NULL DEFAULT 0,
  "offer_start" TIMESTAMPTZ(3),
  "offer_until" TIMESTAMPTZ(3),
  "told" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "waitlist_entries_dates_check" CHECK ("until_date" >= "from_date"),
  CONSTRAINT "waitlist_entries_email_check" CHECK ("email" = lower("email")),
  CONSTRAINT "waitlist_entries_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "waitlist_entries_appointment_id_email_key" ON "waitlist_entries" ("appointment_id", "email");
CREATE INDEX "waitlist_entries_email_idx" ON "waitlist_entries" ("email");
CREATE INDEX "waitlist_entries_until_date_idx" ON "waitlist_entries" ("until_date");

COMMIT;
