-- prisma/seed.sql: made-up sample data for the booking app. Never for a live database.
-- Where it is loaded: a review copy and a public preview of this site, the staging database
-- when the owner presses "Load sample data" (never their live one), and your own machine with
-- `npx prisma db seed`. No users, no admin: people sign up. Safe to run twice, all or nothing.
BEGIN;

-- Stop when real data is there: this booking app is already in use.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "appointments"
    WHERE "slug" NOT IN ('sample-intro-call', 'sample-strategy-session', 'sample-office-visit')
  ) OR EXISTS (
    SELECT 1 FROM "bookings"
    WHERE "email" IS NULL OR "email" NOT LIKE '%@example.com'
  ) THEN
    RAISE EXCEPTION 'prisma/seed.sql is sample data and this booking app is already in use. Nothing was changed.';
  END IF;
END $$;

-- Appointment types. Unique slugs and ON CONFLICT DO NOTHING: safe to run twice. All PUBLIC (the
-- default), in this order on a host page (`position`).
INSERT INTO "appointments" ("type", "title", "tag", "slug", "duration_min", "slot_step_min", "location_kind", "location_text",
  "description", "buffer_before_min", "buffer_after_min", "timezone", "booking_window_days", "min_notice_min", "capacity",
  "reminder_min", "max_per_day", "status", "position", "created_by", "updated_at", "duration_options") VALUES
  ('STANDARD', 'Intro call (sample)', 1, 'sample-intro-call', 30, 30, 'ONLINE', NULL,
   'A relaxed 30-minute call to say hello and see how we can help.', 0, 5, 'Europe/London', 60, 240,
   1, 60, NULL, 'LIVE', 0, 0, now(), '[]'),
  ('STANDARD', 'Strategy session (sample)', 3, 'sample-strategy-session', 60, 30, 'ONLINE', NULL,
   'A focused hour to plan your next steps together.', 5, 10, 'Europe/London', 90, 720,
   1, 1440, 3, 'LIVE', 1, 0, now(), '[60, 90]'),
  ('STANDARD', 'Office visit (sample)', 5, 'sample-office-visit', 45, 45, 'IN_PERSON', '1 Example Street, London',
   'Come and meet the team in person.', 0, 15, 'Europe/London', 30, 1440,
   3, NULL, NULL, 'DRAFT', 2, 0, now(), '[]')
ON CONFLICT ("slug") DO NOTHING;

-- Where each sample meets (step 2.4), in order: the intro call online here or by phone (the guest gives a
-- number), the strategy session online, the office visit in person. Primary key (appointment, position):
-- safe to run twice.
INSERT INTO "appointment_locations" ("appointment_id", "position", "kind", "value")
SELECT a."id", l.position, l.kind, l.value
FROM "appointments" a
JOIN (VALUES
  ('sample-intro-call', 0, 'PLATFORM_MEETING', NULL),
  ('sample-intro-call', 1, 'PHONE_INVITEE', NULL),
  ('sample-strategy-session', 0, 'PLATFORM_MEETING', NULL),
  ('sample-office-visit', 0, 'IN_PERSON', '1 Example Street, London')
) AS l(slug, position, kind, value) ON l.slug = a."slug"
ON CONFLICT DO NOTHING;

-- Weekly hours: Monday to Friday (1-5), written in each appointment's own time zone.
INSERT INTO "weekly_hours" ("appointment_id", "weekday", "start_min", "end_min", "updated_at")
SELECT a."id", d.weekday, h.start_min, h.end_min, now()
FROM "appointments" a
CROSS JOIN (VALUES (1), (2), (3), (4), (5)) AS d(weekday)
CROSS JOIN (VALUES (540, 720), (780, 1020)) AS h(start_min, end_min)
WHERE a."slug" IN ('sample-intro-call', 'sample-strategy-session', 'sample-office-visit')
  AND NOT EXISTS (SELECT 1 FROM "weekly_hours" w WHERE w."appointment_id" = a."id");

-- One closed day as a date override example (three weeks from today).
INSERT INTO "date_overrides" ("appointment_id", "date", "start_min", "end_min", "updated_at")
SELECT a."id", (CURRENT_DATE + 21), NULL, NULL, now()
FROM "appointments" a
WHERE a."slug" = 'sample-intro-call'
  AND NOT EXISTS (SELECT 1 FROM "date_overrides" o WHERE o."appointment_id" = a."id");

-- Questions on the booking form.
INSERT INTO "invitee_questions" ("appointment_id", "label", "kind", "required", "choices", "position", "updated_at")
SELECT a."id", q.label, q.kind, q.required, q.choices::jsonb, q.position, now()
FROM "appointments" a
CROSS JOIN (VALUES
  ('What would you like to talk about?', 'long_text', true, '[]', 0),
  ('How did you hear about us?', 'select', false, '["A friend","Search","Social media","Other"]', 1)
) AS q(label, kind, required, choices, position)
WHERE a."slug" IN ('sample-intro-call', 'sample-strategy-session')
  AND NOT EXISTS (SELECT 1 FROM "invitee_questions" iq WHERE iq."appointment_id" = a."id");

-- Automations (step 2.2): each sample appointment's reminder as its own rule (the guest's, at its
-- `reminder_min`, in the default words), and one follow-up for every appointment, switched off.
-- Only when there are none yet: safe to run twice.
INSERT INTO "notification_rules" ("appointment_id", "trigger", "offset_min", "recipient", "subject", "body", "position", "updated_at")
SELECT a."id", 'before_start', a."reminder_min", 'guest', 'Reminder: {{event}}',
  E'Hi {{invitee_name}},\n\nA reminder of your booking: {{event}}.\nWhen: {{when}}\n{{location}}', 0, now()
FROM "appointments" a
WHERE a."slug" IN ('sample-intro-call', 'sample-strategy-session', 'sample-office-visit')
  AND a."reminder_min" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "notification_rules" r WHERE r."appointment_id" = a."id");

INSERT INTO "notification_rules" ("appointment_id", "trigger", "offset_min", "recipient", "subject", "body", "active", "position", "updated_at")
SELECT NULL, 'ended', 60, 'guest', 'Thanks for your time, {{invitee_first_name}}',
  E'Hi {{invitee_first_name}},\n\nThank you for your time at {{event}}.\nBook another time whenever you like: {{booking_url}}', false, 0, now()
WHERE NOT EXISTS (SELECT 1 FROM "notification_rules" r WHERE r."appointment_id" IS NULL);

-- Sample bookings: guests with @example.com addresses, in the coming days. Their effects count as done
-- (confirmation sent, effects_version = version): sample data never emails anyone or makes a meeting.
INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "email", "first_name", "last_name", "status", "timezone",
  "answers", "confirmation_sent_at", "effects_version", "location_kind", "created_at", "updated_at")
SELECT a."id", b.starts_at, b.starts_at + make_interval(mins => a."duration_min"), b.email, b.first_name, b.last_name,
  b.status, 'Europe/London', b.answers::jsonb, now(), 1, 'PLATFORM_MEETING', now(), now()
FROM (VALUES
  ('sample-intro-call', date_trunc('day', now()) + interval '3 days 10 hours', 'alex.sample@example.com', 'Alex', 'Sample', 'CONFIRMED',
   '[{"label":"What would you like to talk about?","kind":"long_text","value":"A quick hello and a few questions."}]'),
  ('sample-intro-call', date_trunc('day', now()) + interval '4 days 14 hours', 'sam.demo@example.com', 'Sam', 'Demo', 'CONFIRMED', '[]'),
  ('sample-strategy-session', date_trunc('day', now()) + interval '6 days 11 hours', 'jo.example@example.com', 'Jo', 'Example', 'CONFIRMED', '[]'),
  ('sample-strategy-session', date_trunc('day', now()) - interval '2 days' + interval '15 hours', 'pat.test@example.com', 'Pat', 'Test', 'CANCELLED', '[]')
) AS b(slug, starts_at, email, first_name, last_name, status, answers)
JOIN "appointments" a ON a."slug" = b.slug
WHERE NOT EXISTS (
  SELECT 1 FROM "bookings" x WHERE x."appointment_id" = a."id" AND x."email" = b.email
);

-- The time each confirmed sample booking takes on its host's calendar (buffers included). The
-- sample appointments have no host, so each is its own calendar: host -appointment id.
INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key")
SELECT b."id", COALESCE(a."host_id", -a."id"), a."id",
  b."starts_at" - make_interval(mins => a."buffer_before_min"),
  b."ends_at" + make_interval(mins => a."buffer_after_min"),
  (a."id"::bigint << 32) | floor(extract(epoch FROM b."starts_at") / 60)::bigint
FROM "bookings" b
JOIN "appointments" a ON a."id" = b."appointment_id"
WHERE a."slug" IN ('sample-intro-call', 'sample-strategy-session', 'sample-office-visit')
  AND b."status" = 'CONFIRMED'
ON CONFLICT DO NOTHING;

-- Guests, cancel reason, cutoff (step 2.5): Alex's intro call has a guest (an @example.com address that
-- is never emailed: the sample booking's effects count as done); the strategy session's changes close a
-- day before; Pat's cancelled session says why. Primary key / IS NULL guards: safe to run twice.
INSERT INTO "booking_guests" ("booking_id", "position", "email")
SELECT b."id", 0, 'casey.guest@example.com'
FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
WHERE a."slug" = 'sample-intro-call' AND b."email" = 'alex.sample@example.com'
ON CONFLICT DO NOTHING;

UPDATE "appointments" SET "cancel_cutoff_min" = 1440
WHERE "slug" = 'sample-strategy-session' AND "cancel_cutoff_min" IS NULL;

UPDATE "bookings" b SET "cancel_reason" = 'invitee', "cancel_note" = 'Something came up at work, sorry.', "cancelled_at" = b."starts_at" - interval '1 day'
FROM "appointments" a
WHERE a."id" = b."appointment_id" AND a."slug" = 'sample-strategy-session' AND b."email" = 'pat.test@example.com' AND b."cancel_note" IS NULL;

-- One single-use link on the strategy session (step 2.3), so its list isn't empty. Only a hash is ever
-- stored, and this one is the hash of a made-up word, not of a real token: nobody can book through it.
-- Unique `token_hash`: safe to run twice.
INSERT INTO "one_off_links" ("appointment_id", "token_hash", "max_uses", "expires_at", "created_by")
SELECT a."id", encode(sha256(convert_to('sample-one-off-link', 'UTF8')), 'hex'), 1, now() + interval '30 days', 0
FROM "appointments" a
WHERE a."slug" = 'sample-strategy-session'
ON CONFLICT ("token_hash") DO NOTHING;

COMMIT;
