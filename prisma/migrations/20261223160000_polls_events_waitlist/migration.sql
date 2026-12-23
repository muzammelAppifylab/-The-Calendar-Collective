-- More ways to book: meeting polls, a waiting list, "Connect now", a room without a booking, and events.
--
-- `meeting_polls`: people tick the times that suit them, staff choose one. Each poll has its own one-off service
--   (`appointments.one_off`), so the chosen time is booked like any other. Its page's address is signed from the id.
-- `poll_times`: what is proposed. `poll_votes`: who answered, once per address; `told`: which booking and time they were last
--   emailed about.
-- `quick_rooms`: a meeting somebody starts now, without a booking; people come in with a link signed from its id.
--
-- Locks: new tables only.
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

COMMIT;
