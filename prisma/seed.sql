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
    WHERE "slug" NOT IN ('sample-intro-call', 'sample-strategy-session', 'sample-office-visit', 'sample-poll-kick-off')
  ) OR EXISTS (SELECT 1 FROM "events" WHERE "slug" <> 'sample-open-evening') OR EXISTS (
    SELECT 1 FROM "contacts" WHERE "email" IS NULL OR "email" NOT LIKE '%@example.com'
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
   E'A focused hour to plan your next steps together.\n\n**What we cover**\n- Where you are now\n- What to do *first*\n- A short plan you take with you', 5, 10, 'Europe/London', 90, 720,
   1, 1440, 3, 'LIVE', 1, 0, now(), '[60, 90]'),
  ('STANDARD', 'Office visit (sample)', 5, 'sample-office-visit', 45, 45, 'IN_PERSON', '1 Example Street, London',
   'Come and meet the team in person.', 0, 15, 'Europe/London', 30, 1440,
   3, NULL, NULL, 'LIVE', 2, 0, now(), '[]')
ON CONFLICT ("slug") DO NOTHING;

-- Where each sample meets (step 2.4), in order: the intro call online here or by phone (the guest gives a
-- number), the strategy session online, the office visit in person. Primary key (appointment, position):
-- safe to run twice.
INSERT INTO "appointment_locations" ("appointment_id", "position", "kind", "value", "pin_lat", "pin_lng")
SELECT a."id", l.position, l.kind, l.value, l.lat, l.lng
FROM "appointments" a
JOIN (VALUES
  ('sample-intro-call', 0, 'PLATFORM_MEETING', NULL, NULL::numeric, NULL::numeric),
  ('sample-intro-call', 1, 'PHONE_INVITEE', NULL, NULL, NULL),
  ('sample-strategy-session', 0, 'PLATFORM_MEETING', NULL, NULL, NULL),
  ('sample-office-visit', 0, 'IN_PERSON', '1 Example Street, London', 51.507400, -0.127800)
) AS l(slug, position, kind, value, lat, lng) ON l.slug = a."slug"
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

-- The bigger tools, each with something in it, so none of them opens empty. Switched on (Booking settings › More tools)
-- together with ratings, unless somebody chose already.
INSERT INTO "platform_settings" ("id", "updated_at") VALUES (1, now()) ON CONFLICT DO NOTHING;
UPDATE "platform_settings" SET "extras" = ARRAY['events', 'polls', 'templates', 'teams', 'routing'], "ratings_enabled" = true, "ratings_public" = true
WHERE "id" = 1 AND "extras" = '{}';

-- Five visits that are over, each with a rating (a page shows its average from five different clients on).
INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "email", "first_name", "last_name", "status", "timezone",
  "answers", "confirmation_sent_at", "effects_version", "location_kind", "created_at", "updated_at")
SELECT a."id", v.starts_at, v.starts_at + make_interval(mins => a."duration_min"), v.email, v.first_name, 'Sample', 'CONFIRMED', 'Europe/London',
  '[]'::jsonb, v.starts_at - interval '5 days', 1, 'PLATFORM_MEETING', v.starts_at - interval '5 days', v.starts_at
FROM (VALUES
  (date_trunc('day', now()) - interval '20 days' + interval '9 hours', 'robin.sample@example.com', 'Robin'),
  (date_trunc('day', now()) - interval '17 days' + interval '10 hours', 'kim.sample@example.com', 'Kim'),
  (date_trunc('day', now()) - interval '13 days' + interval '14 hours', 'chris.sample@example.com', 'Chris'),
  (date_trunc('day', now()) - interval '9 days' + interval '11 hours', 'taylor.sample@example.com', 'Taylor'),
  (date_trunc('day', now()) - interval '6 days' + interval '15 hours', 'morgan.sample@example.com', 'Morgan')
) AS v(starts_at, email, first_name)
JOIN "appointments" a ON a."slug" = 'sample-intro-call'
WHERE NOT EXISTS (SELECT 1 FROM "bookings" x WHERE x."appointment_id" = a."id" AND x."email" = v.email);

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

INSERT INTO "booking_ratings" ("booking_id", "appointment_id", "stars", "comment", "told_at", "created_at", "updated_at")
SELECT b."id", b."appointment_id", r.stars, r.comment, now(), b."ends_at" + interval '1 day', b."ends_at" + interval '1 day'
FROM (VALUES
  ('robin.sample@example.com', 5, 'Friendly and to the point.'),
  ('kim.sample@example.com', 5, ''),
  ('chris.sample@example.com', 4, 'Good call. A little more time would help.'),
  ('taylor.sample@example.com', 5, 'I knew what to do next.'),
  ('morgan.sample@example.com', 4, '')
) AS r(email, stars, comment)
JOIN "appointments" a ON a."slug" = 'sample-intro-call'
JOIN "bookings" b ON b."email" = r.email AND b."appointment_id" = a."id"
ON CONFLICT DO NOTHING;

-- Contacts, a list with two of them, and a field.
INSERT INTO "contacts" ("email", "first_name", "last_name", "company", "source", "updated_at") VALUES
  ('robin.sample@example.com', 'Robin', 'Sample', 'Example Bakery', 'booking', now()),
  ('kim.sample@example.com', 'Kim', 'Sample', 'Example Studio', 'booking', now()),
  ('lee.sample@example.com', 'Lee', 'Sample', NULL, 'manual', now())
ON CONFLICT DO NOTHING;
INSERT INTO "contact_lists" ("name", "position")
SELECT 'Regular clients (sample)', 0 WHERE NOT EXISTS (SELECT 1 FROM "contact_lists");
INSERT INTO "contact_list_members" ("contact_id", "list_id")
SELECT c."id", l."id" FROM "contacts" c JOIN "contact_lists" l ON l."name" = 'Regular clients (sample)'
WHERE c."email" IN ('robin.sample@example.com', 'kim.sample@example.com')
ON CONFLICT DO NOTHING;
INSERT INTO "contact_fields" ("name", "kind", "position")
SELECT 'Birthday', 'date', 0 WHERE NOT EXISTS (SELECT 1 FROM "contact_fields");

-- The strategy session has a waiting list, with one person on it: a time that opens would be kept 2 hours for them. A day far
-- ahead, and no offer yet: sample data never emails anyone (example.com takes no mail either).
UPDATE "appointments" SET "wait_min" = 120 WHERE "slug" = 'sample-strategy-session' AND "wait_min" = 0;
INSERT INTO "waitlist_entries" ("appointment_id", "name", "email", "timezone", "from_date", "until_date")
SELECT a."id", 'Lee Sample', 'lee.sample@example.com', 'Europe/London', current_date + 60, current_date + 74
FROM "appointments" a WHERE a."slug" = 'sample-strategy-session'
ON CONFLICT DO NOTHING;

-- An automation that changes the contact, switched off: after a visit, the client goes on the list of regular clients.
INSERT INTO "notification_rules" ("appointment_id", "trigger", "offset_min", "recipient", "subject", "body", "active", "position", "action", "updated_at")
SELECT NULL, 'ended', 0, 'host', '', '', false, 1, jsonb_build_object('kind', 'list_add', 'listId', l."id"), now()
FROM "contact_lists" l WHERE l."name" = 'Regular clients (sample)'
  AND NOT EXISTS (SELECT 1 FROM "notification_rules" r WHERE r."action" IS NOT NULL);

-- A free event next month, with a programme and two people coming.
INSERT INTO "events" ("slug", "title", "description", "starts_at", "ends_at", "timezone", "place_kind", "place_value", "seats", "status", "created_by_id", "updated_at")
VALUES ('sample-open-evening', 'Open evening (sample)', 'Meet the team, ask your questions and stay for a drink.',
  date_trunc('day', now()) + interval '30 days 18 hours', date_trunc('day', now()) + interval '30 days 20 hours', 'Europe/London', 'ADDRESS', '1 Example Street, London', 40, 'LIVE', 0, now())
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "event_agenda" ("event_id", "position", "starts_at", "title", "speaker")
SELECT e."id", p.position, e."starts_at" + p.later, p.title, p.speaker
FROM "events" e CROSS JOIN (VALUES (0, interval '0', 'Welcome', ''), (1, interval '30 minutes', 'How we work', 'Alex Sample'), (2, interval '75 minutes', 'Questions and drinks', '')) AS p(position, later, title, speaker)
WHERE e."slug" = 'sample-open-evening'
ON CONFLICT DO NOTHING;
INSERT INTO "event_ticket_kinds" ("event_id", "position", "name", "max_per_person")
SELECT e."id", 0, 'Free ticket', 2 FROM "events" e
WHERE e."slug" = 'sample-open-evening' AND NOT EXISTS (SELECT 1 FROM "event_ticket_kinds" k WHERE k."event_id" = e."id");
INSERT INTO "event_signups" ("event_id", "kind_id", "name", "email", "quantity", "status", "code", "updated_at")
SELECT e."id", k."id", s.name, s.email, s.quantity, 'CONFIRMED', s.code, now()
FROM "events" e JOIN "event_ticket_kinds" k ON k."event_id" = e."id"
CROSS JOIN (VALUES ('Robin Sample', 'robin.sample@example.com', 2, 'SAMPLE000001'), ('Lee Sample', 'lee.sample@example.com', 1, 'SAMPLE000002')) AS s(name, email, quantity, code)
WHERE e."slug" = 'sample-open-evening'
ON CONFLICT DO NOTHING;

-- A package. Not on sale: it needs a price of this site first.
INSERT INTO "packages" ("name", "description", "visits", "price_key", "valid_for", "valid_unit", "created_by_id", "updated_at")
SELECT 'Five sessions (sample)', 'Five strategy sessions, to use within six months.', 5, 'sample-five-sessions', 6, 'MONTHS', 0, now()
WHERE NOT EXISTS (SELECT 1 FROM "packages");
INSERT INTO "package_services" ("package_id", "appointment_id")
SELECT p."id", a."id" FROM "packages" p JOIN "appointments" a ON a."slug" = 'sample-strategy-session'
WHERE p."name" = 'Five sessions (sample)'
ON CONFLICT DO NOTHING;

-- A poll with three times and two answers. Its meeting is a service of its own that no list shows (`one_off`).
INSERT INTO "appointments" ("type", "title", "slug", "duration_min", "slot_step_min", "location_kind", "timezone", "booking_window_days",
  "min_notice_min", "status", "position", "created_by", "one_off", "visibility", "updated_at", "duration_options")
VALUES ('STANDARD', 'Project kick-off (sample)', 'sample-poll-kick-off', 45, 15, 'ONLINE', 'Europe/London', 60, 60, 'LIVE', 0, 0, true, 'UNLISTED', now(), '[]')
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "appointment_locations" ("appointment_id", "position", "kind")
SELECT a."id", 0, 'PLATFORM_MEETING' FROM "appointments" a WHERE a."slug" = 'sample-poll-kick-off'
ON CONFLICT DO NOTHING;
INSERT INTO "meeting_polls" ("appointment_id", "duration_min", "created_by_id", "max_answers")
SELECT a."id", 45, 0, 10 FROM "appointments" a WHERE a."slug" = 'sample-poll-kick-off'
ON CONFLICT DO NOTHING;
INSERT INTO "poll_times" ("poll_id", "starts_at")
SELECT p."id", date_trunc('day', now()) + t.at
FROM "meeting_polls" p JOIN "appointments" a ON a."id" = p."appointment_id" AND a."slug" = 'sample-poll-kick-off'
CROSS JOIN (VALUES (interval '8 days 10 hours'), (interval '9 days 14 hours'), (interval '10 days 11 hours')) AS t(at)
WHERE NOT EXISTS (SELECT 1 FROM "poll_times" x WHERE x."poll_id" = p."id");
INSERT INTO "poll_votes" ("poll_id", "name", "email", "timezone", "updated_at")
SELECT p."id", v.name, v.email, 'Europe/London', now()
FROM "meeting_polls" p JOIN "appointments" a ON a."id" = p."appointment_id" AND a."slug" = 'sample-poll-kick-off'
CROSS JOIN (VALUES ('Alex Sample', 'alex.sample@example.com'), ('Jo Example', 'jo.example@example.com')) AS v(name, email)
ON CONFLICT DO NOTHING;
INSERT INTO "poll_vote_times" ("vote_id", "time_id")
SELECT v."id", t."id"
FROM "poll_votes" v JOIN "meeting_polls" p ON p."id" = v."poll_id" JOIN "appointments" a ON a."id" = p."appointment_id" AND a."slug" = 'sample-poll-kick-off'
JOIN (SELECT "id", "poll_id", row_number() OVER (PARTITION BY "poll_id" ORDER BY "starts_at") AS n FROM "poll_times") t ON t."poll_id" = p."id"
WHERE t.n = 2 OR (t.n = 1 AND v."email" = 'alex.sample@example.com')
ON CONFLICT DO NOTHING;

-- A team (its people are added in the dashboard: sample data has no users), and a skill to match hosts by.
INSERT INTO "host_groups" ("name", "slug", "text", "updated_at")
VALUES ('Advice team (sample)', 'sample-advice-team', 'The people who help you plan your next steps.', now())
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "host_tags" ("kind", "name")
SELECT 'Language', t.name FROM (VALUES ('English'), ('French')) AS t(name) WHERE NOT EXISTS (SELECT 1 FROM "host_tags");

-- A form: one question, and a service for each answer.
INSERT INTO "routing_forms" ("slug", "title", "status", "updated_at")
VALUES ('sample-where-to-start', 'Where should I start? (sample)', 'LIVE', now())
ON CONFLICT ("slug") DO NOTHING;
INSERT INTO "routing_questions" ("form_id", "label", "kind", "required", "choices", "position")
SELECT f."id", 'What do you need?', 'select', true, '["A quick chat", "A plan for my project", "Something else"]'::jsonb, 0
FROM "routing_forms" f WHERE f."slug" = 'sample-where-to-start'
ON CONFLICT DO NOTHING;
INSERT INTO "routing_rules" ("form_id", "position", "name", "is_last", "conditions", "to_kind", "to_appointment_id", "to_text")
SELECT f."id", r.position, r.name, r.last, r.conditions::jsonb, r.kind, a."id", r.text
FROM "routing_forms" f CROSS JOIN (VALUES
  (0, 'A quick chat', false, '[{"question":0,"op":"is","values":["A quick chat"]}]', 'SERVICE', 'sample-intro-call', NULL),
  (1, 'A plan for my project', false, '[{"question":0,"op":"is","values":["A plan for my project"]}]', 'SERVICE', 'sample-strategy-session', NULL),
  (2, '', true, '[]', 'MESSAGE', NULL, 'Please write to us, and we will help you choose.')
) AS r(position, name, last, conditions, kind, service, text)
LEFT JOIN "appointments" a ON a."slug" = r.service
WHERE f."slug" = 'sample-where-to-start' AND NOT EXISTS (SELECT 1 FROM "routing_rules" x WHERE x."form_id" = f."id");

COMMIT;
