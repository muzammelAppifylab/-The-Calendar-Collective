# Calendar Collective: backend design for Calendly-level parity

Date: 2026-12-17 · Builds on `docs/CALENDLY-GAP-AUDIT.md` (what is missing) (the run-status note it also built on was dated and has been removed).
Scope: P0 and P1 backends only. The product is our own, under our own name and design. Calendly is the reference for
behaviour, never for copy or branding.
Rules applied: `AGENTS.md`, `docs/agent/database.md`, `performance.md`, `cache.md`, `background-jobs.md`, `security.md`,
`orders-and-stock.md`, `payments-providers.md`, and from template 0.10.36 `email.md` and `meetings.md`. Where generic
advice and these rules differ, the rules win. §9 lists where this design pushes against a rule. §11 checks every pattern
against the template (0.10.36) and the sibling apps on the same template (Event-CreatorCrowdHub, IntelForm); where they
had an established way, this doc now follows it.
Out of scope: the `booking_attempts.kind = 'guestEmail'` CHECK bug (`bookings.ts:87,581`), which the main session is fixing.

Legend: ✅ confirmed · ✏️ corrected · ➕ missing from the audit. Every external claim links to its source.

---

## 1. Gap audit checked against primary sources

| # | Audit claim | Verdict | Primary source |
| --- | --- | --- | --- |
| 1 | Max bookings per day/week is **P1** | ✏️ Calendly has limits **per event type and per host across all event types** (daily, weekly, monthly), on **all plans**. "Whichever limit is reached first" wins. Move it to P0 (it is cheap) and add monthly and host-level limits. | [help: meeting limits](https://calendly.com/help/how-to-set-meeting-limits), [API: user meeting limits](https://developer.calendly.com/api-docs/calendly-api/availability/list-user-meeting-limits.md) (`daily_limit`, `weekly_limit`, `monthly_limit`, 1–9999) |
| 2 | Connect "Google / Outlook / **iCloud** / Exchange" | ✏️ Calendly stopped accepting new iCloud connections on 2024-08-20 and tells users to connect iCloud through Google or Microsoft instead. Build Google and Microsoft only. | [help: iCloud overview](https://calendly.com/help/icloud-overview) |
| 3 | Calendar connections | ➕ Free allows 1 calendar connection and paid plans allow 6. Only **Busy** events block time. Calendly keeps blocking times for events it created itself, even when they are marked Free. | [pricing](https://calendly.com/pricing), [help: free/busy](https://calendly.com/help/how-to-manage-busy-vs-free-calendar-settings) |
| 4 | Secret event types 🟡 "effectively all are secret" | ✏️ **Wrong.** Every LIVE STANDARD appointment is listed in `/sitemap.xml` (`appointments.ts:887-898`, `sitemap.xml.ts:32-37`), so search engines crawl them. The toggle must also drop the appointment from the sitemap and add `noindex`. Calendly's model is `secret: boolean`, meaning "hidden on the owner's main scheduling page". | [API: event type](https://developer.calendly.com/api-docs/calendly-api/event-types/get-event-type.md) |
| 5 | §4 "no `unique(appointmentId, email)`" | ✏️ **Wrong.** The partial unique indexes `bookings_appointment_email_active_key` and `bookings_appointment_user_active_key` exist in `20261102103802_appointments_bookings/migration.sql:231-234`. Prisma's schema can't show them. | repo |
| 6 | Round robin "by availability or equal distribution" | ✅ The details: *maximize availability* picks by priority, then the host who had a meeting least recently, then at random. *Equal distribution* hides any host who is **3 or more meetings ahead**. Counts reset to zero when the host pool changes. Teams plan and above. | [help: round robin distribution](https://calendly.com/help/round-robin-distribution-overview) |
| 7 | Collective events | ✅ Standard and above (pricing page). The API models pooling as `pooling_type: round_robin \| collective \| multi_pool`. | [pricing](https://calendly.com/pricing), [API: event type](https://developer.calendly.com/api-docs/calendly-api/event-types/get-event-type.md) |
| 8 | "Workflows" | ✏️ Now called **Automations**: Standard and above. Triggers are booked, before start, at start, rescheduled, ended, cancelled and no-show. | [help: automations](https://calendly.com/help/workflows-overview) |
| 9 | Single-use links | ✅ In the API, `max_event_count` must be `1` and the owner is an event type. | [API: scheduling link](https://developer.calendly.com/api-docs/calendly-api/scheduling-links/create-scheduling-link.md) |
| 10 | Host time off | ✏️ Calendly has date overrides per schedule **and** country holiday lists per host (`enabled`, `next_date`). Build host time off now; importing holidays is P2. | [API: user holidays](https://developer.calendly.com/api-docs/calendly-api/availability/list-user-holidays.md) |
| 11 | Reusable schedules | ✅ An availability schedule has `name`, `default`, `timezone` and `rules[]`. A rule is either `wday` with `intervals[{from,to}]` (exactly one per weekday) or `date` (an override). This matches our `weekly_hours` / `date_overrides`. | [API: availability schedule](https://developer.calendly.com/api-docs/calendly-api/availability/get-user-availability-schedule.md) |
| 12 | Webhooks | ✅ Plus details. Events are `invitee.created`, `invitee.canceled`, no-show, `routing_form_submission.created`, `event_type.updated`. The signature header is `t=<unix>,v1=<hex HMAC-SHA256(t.body)>`. Failed deliveries are retried with backoff for up to 24 h, then the subscription is disabled. A `410` deletes it. A reschedule is sent as **cancelled + created**, linked by `old_invitee` / `new_invitee`. | [webhooks overview](https://developer.calendly.com/docs/webhooks/overview.md), [handling reschedules](https://developer.calendly.com/docs/webhooks/handling-reschedules.md) |
| 13 | — | ➕ **Several durations** per event type (`duration_options`), **locked time zone** (`locked_timezone`) and a **fixed date range** (`period_type: fixed`, `start_date`, `end_date`). Durations are P1; the other two are P2. | [API: event type](https://developer.calendly.com/api-docs/calendly-api/event-types/get-event-type.md) |
| 14 | — | ➕ **Scale bug today.** `loadBusy` (`appointments.ts:193`) filters by `appointmentId OR appointment.hostId` across a ±1-day window. With no `host_id` on `bookings`, Postgres most likely range-scans `bookings_starts_at_id_idx` over **every booking on the site** in that window (check with EXPLAIN). At 10k hosts that is about 900k index entries per slot request. §4 fixes it. | repo |
| 15 | — | ➕ **Round-trip budget broken today.** `POST /bookings` makes about **11 sequential DB round trips** against a budget of ≤5 (`performance.md`). See §5.2. | repo |

The audit's tier summary ("Free + part of Standard") holds.

---

## 2. Facts the design depends on (external limits)

| Service | Fact | Design consequence | Source |
| --- | --- | --- | --- |
| Google Calendar | Quota: 10,000 req/min per project, **600 req/min per user**. Over it you get `403/429 usageLimits`; use truncated exponential backoff. | Never call Google on a slot request. Read our local busy cache instead. | [quota](https://developers.google.com/workspace/calendar/api/guides/quota), [errors](https://developers.google.com/workspace/calendar/api/guides/errors) |
| Google | `events.watch`: HTTPS with a valid certificate. The notification **has no body**. Headers carry `X-Goog-Channel-ID`, `-Resource-State` (`sync` / `exists`) and `-Channel-Token`. Channels **never renew themselves**: make a new one before the old one expires. | The webhook only marks the calendar dirty. A schedule renews channels. | [push](https://developers.google.com/workspace/calendar/api/guides/push) |
| Google | `syncToken` **cannot** be combined with `timeMin` / `timeMax` / `q` / `orderBy` / `privateExtendedProperty`. A `410 fullSyncRequired` means wipe and re-sync. `maxResults` is 2500 at most. `singleEvents=true` expands recurring events. | With no time bounds, a sync-token feed can't expand recurrences, so it is used **only to detect change**. The busy blocks come from a bounded `events.list(singleEvents=true, timeMin, timeMax)`. | [events.list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list), [sync](https://developers.google.com/workspace/calendar/api/guides/sync) |
| Google | `freeBusy.query`: ≤50 calendars per call. It returns merged busy intervals **with no event ids**. | freeBusy can't leave out events we created ourselves, which would block a group slot after its first seat. We don't use it as the source of busy blocks. | [freeBusy](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query) |
| Google | `events.insert` accepts a client-chosen `id` (characters a–v and 0–9, length 5–1024, unique per calendar). A duplicate gets `409`. `sendUpdates` defaults to `externalOnly`. `transparency: opaque` means busy. | A deterministic event id makes the insert idempotent: on 409, PATCH instead. | [insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [errors](https://developers.google.com/workspace/calendar/api/guides/errors) |
| Google Meet | `conferenceDataVersion=1` + `conferenceData.createRequest{requestId}`. The status can be `pending` and becomes `success` later. The join details are in `entryPoints`. | Requested in the same insert. If the link is still pending, re-read once, then let the job retry. | [create events](https://developers.google.com/workspace/calendar/api/guides/create-events) |
| Google OAuth | Scopes: `calendar.events`, `calendar.calendarlist.readonly`, `calendar.freebusy` and others. A public app using user-data scopes must pass **verification**. | The owner's Google Cloud project needs a verified consent screen before going live. | [auth](https://developers.google.com/workspace/calendar/api/auth) |
| Microsoft Graph | `getSchedule` does **not** support personal accounts. `calendarView/delta` works for work and personal accounts, needs `startDateTime`/`endDateTime`, covers the **primary calendar**, and returns removed events as `@removed`. | Outlook uses `calendarView/delta`. The window is fixed per delta round, so restart the round each day. | [getSchedule](https://learn.microsoft.com/en-us/graph/api/calendar-getschedule), [event delta](https://learn.microsoft.com/en-us/graph/api/event-delta) |
| Graph | Subscriptions to Outlook events last at most **10,080 min (<7 days)**. Validation: echo `validationToken` as `text/plain` within **10 s**. Answer each notification with 2xx within **3 s**, otherwise it is retried for up to 4 h. An endpoint that stays slow gets throttled and **notifications are dropped**. `clientState` is required. | The webhook does one DB write and answers 202. A schedule renews subscriptions every 3 days. A periodic delta catches dropped notifications. | [overview](https://learn.microsoft.com/en-us/graph/change-notifications-overview), [webhooks](https://learn.microsoft.com/en-us/graph/change-notifications-delivery-webhooks) |
| Graph | Outlook limits: **10,000 requests per 10 min per app per mailbox, 4 concurrent**. `transactionId` makes a create idempotent. `id` changes when the event moves unless you send `Prefer: IdType="ImmutableId"`. Teams link: `isOnlineMeeting` + `onlineMeetingProvider: teamsForBusiness`. | At most 4 provider calls at once per mailbox. Send ImmutableId on every call. | [throttling limits](https://learn.microsoft.com/en-us/graph/throttling-limits), [event resource](https://learn.microsoft.com/en-us/graph/api/resources/event) |
| Zoom | `POST /users/{userId}/meetings` (`me` for user-level apps). **100 meeting create/update requests per day (UTC) per host user.** Account limits apply per second (Pro: 30/20/10 light/medium/heavy). Over a limit you get 429. Zoom offers no idempotency key. | Not built unless the owner asks in so many words (`meetings.md`): the platform's meetings are the default (§4). | [rate limits](https://developers.zoom.us/docs/api/rate-limits/), [meetings API](https://developers.zoom.us/docs/api/meetings/) |
| Cloudflare Workers | CPU: Free 10 ms; Paid default 30 s (5 min max). **Subrequests: Free 50, Paid 10,000.** **6 connections** waiting for headers at once. 128 MB per isolate. Cron Triggers are per account. | Each job does ≤ ~40 outside calls with a concurrency of 4. No cron of our own (AGENTS: "no cron"): use the platform's `background.json` schedules. | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Platform jobs | 60 s per run. **10 job adds per minute by default (the owner can raise it to 50, more on request).** Retries and schedules don't count toward that. Dedupe `key` holds while the job waits and for 24 h after. | No job per booking change: an outbox row plus a per-minute keyed kick and a minute schedule (§4, as both siblings). The ceiling is in §6.3. | `docs/agent/background-jobs.md` |
| Prisma Postgres | `btree_gist` is supported. | An exclusion constraint is possible (§6.1). | [extensions](https://www.prisma.io/docs/postgres/database/postgres-extensions) |

---

## 3. Data model (new and changed tables)

Conventions follow the repo, not EzyCourse: **plural** table names (`bookings`), `@map` snake_case, `Timestamptz(3)`,
`host_id` / `user_id` → `users.id` **without an FK** (as `appointments.host_id` already is), CHECKs and partial or
GiST indexes written in migration SQL.
**Row size** = column data + 24 B tuple header + 4 B line pointer + every index entry (about 8 B index tuple header plus
the aligned key). Sizes are estimates for typical values.
**Scale assumptions:** each host has about 60 bookings a month; a connected calendar has about 3 busy blocks a day over a
60-day sync horizon. 1 host = 720 bookings/yr. A 50-host team = 36k/yr. 10k hosts = 7.2M/yr (≈14 bookings/min on average,
about 70/min at peak).

### 3.1 P0 tables

| Table (model) | Key columns (type) | Indexes / constraints | ≈ bytes/row | Rows: 1 host / 50 hosts / 10k hosts | Rows added per booking |
| --- | --- | --- | --- | --- | --- |
| `availability_schedules` (AvailabilitySchedule) **new** | `id` int, `owner_id` int (users.id), `name` varchar(60), `timezone` varchar(64), `is_default` bool, times | PK; `(owner_id, id)`; partial unique `(owner_id) WHERE is_default` | 145 | 2 / 100 / 20k | 0 |
| `weekly_hours`, `date_overrides` **changed** | + `schedule_id` int NULL FK→schedules **Cascade**; `appointment_id` becomes NULL | `(schedule_id, weekday)` / `(schedule_id, date)`; `CHECK (num_nonnulls(appointment_id, schedule_id) = 1)` | +24 (now ~100) | 10 / 700 / 150k weekly; ~20 per schedule per year for overrides | 0 |
| `appointments` **changed** | + `schedule_id` int NULL FK **Restrict** (NULL = its own hours, as today), `visibility` varchar(8) `PUBLIC` / `UNLISTED` (Event's `visibility` model, §11 #7), `position` smallint, `max_per_day`/`max_per_week`/`max_per_month` smallint NULL, `cancel_cutoff_min` int NULL | `(schedule_id)` for the FK | +40 | — | 0 |
| `host_profiles` (HostProfile) **new** | `user_id` int PK, `slug` varchar(60), `bio` varchar(500), `avatar_file_id` varchar(64) NULL, `timezone` varchar(64), `default_schedule_id` int NULL FK, `max_per_day`/`week`/`month` smallint NULL | PK; unique `slug` | 310 | 1 / 50 / 10k | 0 |
| `bookings` **changed** | + `host_id` int NULL (the assigned or organizing host), `version` int DEFAULT 1 (+1 on every reschedule or cancel), `effects_version` int DEFAULT 0 | `(host_id, starts_at, id)` | +36 (row ≈ 700 with its 9 indexes) | 720 / 36k / 7.2M per yr | 1 |
| `booking_hosts` (BookingHost) **new**: the interval each host has booked | `booking_id` int FK **Cascade**, `host_id` int, `appointment_id` int, `blocked_from`/`blocked_to` timestamptz (buffers included), `seat_key` bigint (= appointment_id<<32 \| epoch-minute of start), `active` bool, `hold_until` timestamptz NULL | PK `(booking_id, host_id)`; **`EXCLUDE USING gist (host_id WITH =, tstzrange(blocked_from, blocked_to) WITH &&, seat_key WITH <>) WHERE (active)`**, which is also the read index for slots | 170 | 720 / 36k / 7.2M per yr (keep 13 months) | 1 per host (collective: N) |
| `busy_blocks` (BusyBlock) **new**: time the host can't be booked that comes from outside, or time off | `id` bigint, `host_id` int, `calendar_id` int NULL FK **Cascade** (NULL = time off), `kind` smallint (1 time off, 2 Google, 3 Microsoft), `ext_key` char(32) (hash of event id + instance start), `starts_at`/`ends_at` timestamptz, `note` varchar(80) NULL (time off only) | PK; unique `(calendar_id, ext_key)`; **GiST `(host_id, tstzrange(starts_at, ends_at))`** | 210 | 185 / 9k / 1.85M (≈390 MB) | 0 (our own events are filtered out) |
| `booking_fx_queue` (BookingFxQueue) **new**: the outbox (§4) | `booking_id` int PK FK **Cascade**, `version` int, `attempts` smallint, `next_at` timestamptz DEFAULT now(), `claimed_at` NULL | PK; `(next_at)` | 60 | ≤ a few hundred at any moment (deleted when done) | 1 upsert per change, in the booking's transaction |
| `calendar_connections` (CalendarConnection) **new, only if decision 1 allows** | `id`, `user_id`, `provider` varchar(10), `external_account_id` varchar(64) (Google `sub` / Microsoft `oid`; not an email), `label` varchar(80) (masked), `refresh_token_sealed` text, `access_token_sealed` text, `access_expires_at`, `status` varchar(8) (`active`, `reauth`, `revoked`), `last_error` varchar(200) | PK; unique `(user_id, provider, external_account_id)`; CHECKs on provider and status | Google ≈ 0.9 KB; Microsoft ≈ 6 KB (large tokens, TOASTed) | 1 / 60 / 12k | 0 |
| `calendars` (Calendar) **new** | `id`, `connection_id` FK **Cascade**, `host_id`, `provider_calendar_id` varchar(255), `name` varchar(120), `check_conflicts` bool, `write_target` bool, `sync_cursor` text (Google syncToken or Microsoft deltaLink), `channel_id` char(36), `channel_resource_id` varchar(255), `channel_token_hash` char(64), `channel_expires_at`, `dirty_at` NULL, `synced_at`, `horizon_end` | PK; `(connection_id)`; unique `channel_id`; partial `(dirty_at) WHERE dirty_at IS NOT NULL`; `(channel_expires_at)`; partial unique `(host_id) WHERE write_target` | Google ≈ 600; Microsoft ≈ 2.2 KB | 3 / 120 / 25k | 0 |
| `booking_syncs` (BookingSync) **new**: one row per external write | `id` bigint, `booking_id` FK **Cascade**, `host_id`, `target` varchar(16) (`google_event`, `ms_event`, `platform_meeting`), `calendar_id` NULL, `external_id` varchar(1024), `ext_key` char(32), `join_url` varchar(500), `conference_id` varchar(128), `applied_version` int, `status` varchar(10), `attempts` smallint, `last_error` varchar(200) | PK; unique `(booking_id, host_id, target)`; `(calendar_id, ext_key)` | 500 | 1.4k / 72k / 14M per yr (purge 90 days after the end) | 1 per host with a calendar, +1 for a platform meeting |
| `oauth_states` **new**, short-lived | `state_hash` char(64) PK, `user_id`, `provider`, `verifier_sealed` varchar(200), `created_at` | PK; `(created_at)` for the sweep | 300 | ≤10 at any moment | 0 |

### 3.2 P1 tables

| Table | Key columns | Indexes / constraints | ≈ bytes/row | Rows 1 / 50 / 10k | Per booking |
| --- | --- | --- | --- | --- | --- |
| `appointment_hosts` (pooled: round robin or collective) | `appointment_id` FK **Cascade**, `user_id`, `priority` smallint 1–5, `rr_count` int, `last_assigned_at`, `active` | PK `(appointment_id, user_id)`; `(user_id)` | 110 | 0 / 100 / 50k | 0 rows, 1 UPDATE (round robin) |
| `appointments` + `assignment` varchar(12) (`SINGLE`, `ROUND_ROBIN`, `COLLECTIVE`), `rr_mode` varchar(12) (`AVAILABILITY`, `EQUAL`), `duration_options` Json (an opaque list, ≤4 values) | | CHECKs | +30 | — | — |
| `one_off_links` | `id`, `appointment_id` FK **Cascade**, `token_hash` char(64), `max_uses` smallint DEFAULT 1, `uses` smallint, `expires_at`, `created_by` | unique `token_hash`; `(appointment_id, id)`; `CHECK (uses <= max_uses)` | 245 | 120 / 6k / 1.2M per yr (purge 30 days after expiry) | 1 UPDATE when booked through a link |
| `appointment_locations` | `appointment_id` FK, `position`, `kind` varchar(16) (`IN_PERSON`, `PHONE_INVITEE`, `PHONE_HOST`, `LINK` (the host's own fixed link, as `meeting_url` today and Event's `join_url`), `PLATFORM_MEETING` (`meetings.md`); `GOOGLE_MEET` / `ZOOM` / `TEAMS` only if the owner asks for them in so many words), `value` varchar(300) | PK `(appointment_id, position)` | 100 | 6 / 300 / 60k | 0; `bookings` + `location_kind`, `location_value` (+30 B) |
| `booking_guests` | `booking_id` FK **Cascade**, `position` smallint, `email` varchar(254) (lead data, like `bookings.email`) | PK `(booking_id, position)`; ≤10 per booking | 110 | ~0.3 per booking | 0–10 |
| `bookings` + `cancel_note` varchar(500), `host_note` varchar(2000) | | `(email, id)` for contacts | +~10 typical | — | — |
| `notification_rules` | `id`, `appointment_id` NULL (NULL = every appointment), `trigger` varchar(16), `offset_min` int, `recipient` varchar(8), `subject` varchar(150), `body` varchar(4000), `active`, `position` | `(appointment_id, position)`; CHECKs | ≈600 (4.3 KB at most) | 3 / 30 / 30k | 0 |
| `booking_notices` (one per booking per rule; the claim row, as Event's `message_deliveries`) | `id` bigint, `booking_id` FK **Cascade**, `rule_id` FK, `due_at`, `status` varchar(8), `sent_at`, `attempts`, `claimed_at` | unique `(booking_id, rule_id)`; partial `(due_at) WHERE status = 'pending'` | 130 | 2.2k / 110k / 22M per yr (purge 30 days after it is sent) | R (2–3) |
| `webhook_subscriptions` | `id`, `url` varchar(500), `events` int (bitmask), `status`, `failing_since` NULL, `created_by`, `secret` varchar(60) (`whsec_` + base64 of 32 random bytes; server-only, shown once, last 4 as a hint, as Event and IntelForm) | `(status, id)` | 700 | ≤20 per site | 0 |
| `webhook_deliveries` | `id` bigint, `subscription_id` FK **Cascade**, `event_id` char(26) (ULID; the `webhook-id`), `event` varchar(24), `booking_id`, `body` text (the exact signed bytes, ≈1 KB, as Event's `webhook_outbox.body`), `status`, `attempts`, `next_at`, `claimed_at`, `response_code` smallint, `delivered_at` | PK; `(subscription_id, id)`; partial `(next_at) WHERE status = 'pending'` | 1.3 KB | ~1.3 × S per booking (purge after 30 days) | 1.3 × S |
| `booking_daily_stats` (written by a nightly job) | `day` date, `appointment_id`, `host_id`, `created`, `cancelled`, `rescheduled`, `no_show` int | PK `(day, appointment_id, host_id)`; `(host_id, day)` | 90 | 300 / 15k / 5.5M per yr | 0 (a job builds it) |

**Steady-state storage per booking (P0 + P1):** about 1.6 KB (bookings 700 + booking_hosts 170 + booking_syncs 500 +
notices 260), plus short-lived rows that get purged (idempotency key ~250 B for 7 days; 2 rate-limit rows ~170 B each for
1 day; webhook deliveries). At 10k hosts that is ≈11.5 GB/yr before purges. Retention jobs (§7) keep the tables that
grow bounded.

### 3.3 Booking concurrency SQL (P0 migration excerpt)

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "booking_hosts" ADD CONSTRAINT "booking_hosts_no_overlap"
  EXCLUDE USING gist ("host_id" WITH =, tstzrange("blocked_from", "blocked_to") WITH &&, "seat_key" WITH <>)
  WHERE ("active");
CREATE INDEX "busy_blocks_host_range_idx" ON "busy_blocks" USING gist ("host_id", tstzrange("starts_at", "ends_at"));
-- Backfill: one row per active booking (bounded batches, one migration per 5,000 rows if the table is large).
```
`seat_key WITH <>` lets the seats of one group slot (same appointment, same start) share an interval. Anything else that
overlaps is refused with `23P01`, which the route maps to 409. This is the same rule as `seatFreeSql`
(`bookings.ts:141`), widened by buffers on both sides.

---

## 4. Patterns

| Concern | Decision | Why |
| --- | --- | --- |
| **Busy-time cache** | Keep the outside calendars' busy blocks in `busy_blocks`. On a Google push or Graph notification → one indexed `UPDATE calendars SET dirty_at = now()` → a job refreshes that calendar. The refresh is a bounded `events.list(timeMin=now-1d, timeMax=horizon, singleEvents=true, fields=items(id,start,end,transparency,status,attendees(self,responseStatus)))` for Google, or a `calendarView/delta` round for Microsoft. We **diff** against the stored rows (one read) and write only the changes, typically 1–3 rows instead of re-inserting ~180. We skip events we created ourselves (their `ext_key` is in `booking_syncs`), `transparent` / `free` events, cancelled events and events the host declined. A schedule every 15 min checks the Google `syncToken` (a tiny "changed?" call) on calendars not synced for 6 h, renews channels and subscriptions that expire within 24 h, and restarts the Microsoft delta window each day. | A slot request never calls Google or Microsoft (600 req/min/user; Microsoft drops notifications to slow endpoints). We store intervals only, never event titles. Recurring events are expanded by the provider, so we never parse an RRULE. |
| **Slot computation** | **One** tagged `$queryRaw` per slot request: `booking_hosts` ∪ `busy_blocks` for the host ids in `[from−1d, to+7d]` (the extra week covers weekly limits), plus the round-robin counts from `appointment_hosts`. Then a pure in-memory sweep: sort intervals, merge per host, walk the candidate starts in O(c + b). The current `computeSlots` loop is O(c × b). Rules (schedule, time off, limits) come from the cached appointment. | One round trip, reads independent of site size (GiST on host + range), no N+1. Option: `range_agg()` per host in SQL sends one multirange per host for large pools. |
| **Booking concurrency** | Keep the **advisory transaction lock per host** that is already there (`bookings.ts:179`) as the main guard. It covers capacity, outside busy blocks and day/week limits. Add the **exclusion constraint** as a backstop that no code path can get around. Free a host's expired holds inside the same transaction (the constraint can't use `now()`). | `orders-and-stock.md:113-134` gives exactly these two: `btree_gist` + `EXCLUDE USING gist` for "ranges that can't overlap" (fall back to the lock if the database refuses the extension), `pg_advisory_xact_lock(hashtextextended(…))` for "a limit across many rows". Event does capacity with a row lock (`rsvp.ts:63`) and limits with advisory locks (`admin-invites.ts:245`); neither sibling has time ranges, so neither has GiST. |
| **Round robin, race-safe** | In memory, rank the free hosts for the chosen slot: equal-distribution mode first drops hosts with `rr_count ≥ min + 3`, then sorts by priority, then by oldest `last_assigned_at`, then a random tiebreak. In the transaction, for each candidate (≤5): `pg_try_advisory_xact_lock(host)`; if it is taken, skip. Then `INSERT … WHERE free … RETURNING` and `UPDATE appointment_hosts SET rr_count = rr_count + 1` in the same CTE. All tried: 409 "just taken". **Collective:** take a blocking lock on **every** host in ascending id order, then one insert that checks every host. | Try-locks never wait, so round robin can't deadlock. Collective always locks in one order, and a single-host booking holds one lock, so no lock cycle can form. Calendly's 3-ahead rule and reset-on-pool-change are kept (§1 #6). A cancellation decrements the count. |
| **External writes (outbox)** | **Follows the siblings** (§11 #5): the booking's own transaction upserts `booking_fx_queue (booking_id, version)`. After commit, a **keyed kick** `sendJob('booking-effects', {}, {key: 'fx-<epochMinute>'})` (Event `jobs/outbox.ts:126`), so ≤1 job add per minute however many bookings arrive; a refused kick is harmless. No schedule polls the table (the template's `background-jobs.md` › Never): each run asks for one job at the minute the next row is due, keyed `fx-<minute>`, and the 15-minute cleanup asks again as the backstop. A run claims ≤25 due rows in one statement (`next_at <= now() … FOR UPDATE SKIP LOCKED`, pushing `next_at` out by the backoff 2/5/15/60 min; IntelForm `notify/queue.ts:16-25`), works 4–6 at once for ≤40 s, then re-kicks if more are due. Per row it runs each step idempotently against `booking_syncs.applied_version`: platform meeting, calendar event (if decision 1 allows), emails, webhook rows. A stale row (`version < bookings.version`) is upserted to the newer version, never lost. Dropped after 8 attempts (logged, owner told). | A job per booking change is what both siblings had first and dropped: IntelForm's audit (F-002) found the 10-adds-a-minute limit silently lost work. The row commits with the booking, so nothing is lost to the limit. |
| **Idempotency per provider** | Platform meeting: `createMeeting` with `externalRef = booking-<id>-v<version>` (a retried create answers the same meeting, `meetings.md`). Email: `idempotencyKey = booking-<id>-<what>-v<version>` (`email.md` §Sending one email, step 3). Google: a deterministic event `id` (base32hex of `bookingId` + `hostId`); on `409`, PATCH. Microsoft: `transactionId = bk<id>h<host>` plus `Prefer: IdType="ImmutableId"`. Webhooks: the `webhook-id` (ULID) stays the same on every retry. | A run may happen twice (at least once). |
| **OAuth token storage** (open, decision 1) | **Not done anywhere in the references**: the template has no OAuth to an outside account; keys come only from the owner's Secrets page (`config.ownerSecret`, "never in code, the database", `payments-providers.md:331`), and A04 says data that needs encryption at rest is not stored. If decision 1 allows it: AES-256-GCM, key HKDF-SHA256 from the owner secret `CALENDAR_ENCRYPTION_KEY`, AAD `conn:<id>:user:<userId>:<field>`, format `v1.<iv>.<ct>`; `invalid_grant` → `status = 'reauth'`, `DontRetry`, email the host. Tokens never in job data, logs, the cache or responses. | `security.md` A04 (`:105-107`). |
| **Rate limits and backoff** | Google 403/429 `rateLimitExceeded`, Microsoft 429 (`Retry-After`): leave the row for its next backoff. No sleeping inside a run. Concurrency inside a run is 4 (Microsoft allows 4 per mailbox; Workers allow 6 open connections, IntelForm `DRAIN_CONCURRENCY = 6`). 401: refresh once, inline, retry once. Google `410 fullSyncRequired`: clear the cursor and refresh the window. Platform meetings `E_MEETING_MINUTES_OUT` / `E_MEETING_NEEDS_PACKAGE`: `DontRetry`-equivalent (row done), fall back to the appointment's fixed link, tell the owner. | The run stays well inside 60 s and 50 subrequests. |
| **Emails and `.ics`** | Template ≥ 0.10.30: `sendEmail()` (`email.md`), never the removed `notification` kind (`booking-notices.ts:55` today) and never a mail service of our own. The invitee gets mail at the address they put on the booking; guests (typed by the invitee for someone else) are never emailed: the invitee forwards their links; owner notices go to an address saved in our settings. `sendEmail` has **no attachment field**, so the `.ics` is a **link** (`/site-api/bookings/by-token/:token/invite.ics`) plus an "Add to Google Calendar" URL, as Event's manage page does (`rsvp.ts:1226`, `ics.ts:142`). ICS as Event's `src/domain/ics.ts`: UTC times + `X-WR-TIMEZONE`, `METHOD:PUBLISH` / `CANCEL`, UID `booking-<id>@<site host>`, `SEQUENCE = version`. A failed send never fails the request; it stays in the outbox. | `email.md` "Always the platform's email"; Event attaches the file only because it sends through its own Resend key, which `email.md` now forbids unless the owner asks. |
| **Video meetings** | Template ≥ 0.10.29: the platform's own meetings (`meetings.md`). The effects run calls `createMeeting` (`externalRef` = booking) and keeps `meeting.id` in `booking_syncs`. Emails and the `.ics` link to **our** page `/b/<token>/join`, which checks the booking and asks `meetingLink()` per click (never a join link in an email, file, cache or table). The host starts it with `startMeeting` from the dashboard. A host's own fixed link (`LINK`) stays, as Event's `join_url`. Zoom / Meet / Teams only if the owner asks in so many words. | `meetings.md` "Always the platform's meetings" and "Never". |
| **Inbound calendar webhooks** (only if decision 1 allows) | `/site-api/calendar-hooks/{google,microsoft}`, mounted **before** `sameOrigin` / `csrf` (`app.ts:53`), as payment webhooks are (Event `app.ts:112`). A per-IP limit (`webhookIpAllowed`). Google: check `X-Goog-Channel-Token` against an HMAC derived from the channel id (constant-time). Microsoft: `validationToken` echo, and `clientState` checked the same way. Then **one** statement `UPDATE calendars SET dirty_at = now() WHERE channel_id = $1 AND channel_token_hash = $2 RETURNING id`, then `sendJob('calendar-sync', {}, {key: 'cal-tick-<epochMinute>'})`. Answer 202. | ≤1 job add per minute however many notifications arrive. Graph needs an answer within 3 s. |
| **Outgoing webhooks (P1)** | **Follows IntelForm** (`webhooks/sign.ts:3-11`): Standard Webhooks headers `webhook-id` (ULID, same on retries), `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256(key, id.timestamp.body)>`, so receivers verify with the `standardwebhooks` libraries. Per-subscription `whsec_` secret stored in the row, shown once, last 4 as a hint, rotate = new secret (Event `admin-webhooks.ts:35,91-101`; IntelForm `deliver.ts:58-71`). The effects run inserts `webhook_deliveries` rows (the exact body, as Event's `webhook_outbox`); the minute drain posts them (5 s timeout, no redirects), backoff 2/5/15/60 min, given up after 8 tries or 24 h; a subscription failing 24 h is disabled and the owner emailed; `410` disables at once. URL check as Event's `webhookUrlProblem` (`webhook-delivery.ts:111`): `https:`, no IPs, no private suffixes or IP-echo names. Managed by the owner only (Event's `site:event:integrations`, no default role). Events: `booking.created`, `booking.cancelled`, `booking.rescheduled` (old and new times), `booking.no_show`. Payload: ids and needed fields, never tokens. | The siblings' way, on an open standard. The earlier HKDF-from-an-owner-key idea needed a key nobody else uses. |
| **Unlisted appointments** | `visibility = 'UNLISTED'`: left out of the host page and `/sitemap.xml`, `X-Robots-Tag: noindex` on its API answer and `<Base noindex>` on `/book/<slug>/`, the page `private, no-store` (Event `events.ts:173-174`, `sitemap.xml.ts`; IntelForm's per-form `settings.noindex`, `public-site/shape.ts:50`). Its link still books. | Event's model; Calendly's "secret". |

---

## 5. Hot paths: today vs proposed

DB costs from `database.md`: a query is ~3 ms (~170 ms on the 1-in-15 slow instance), opening the socket ~20 ms, a
transaction opens its own socket (~20 ms). A cache read is ~15 ms.

### 5.1 GET slots for a month (`GET /appointments/:slug/slots`)

| | Today (`appointments.ts:906`, `loadBusy :193`, `slots.ts:197`) | Proposed |
| --- | --- | --- |
| Cache reads | 1 (`appointment:slug:<slug>`, 1 day) | 1 (the same key, now holding the resolved schedule, host pool and limits; cleared on appointment **and** schedule save) |
| DB queries | hit: 1; miss: 3 sequential (appointment with relations, host name, busy) | hit: **1** raw SQL; miss: +1 (host name joined in) |
| Rows read | Every booking **on the site** in [from−1d, to+1d] by `bookings_starts_at_id_idx`, filtered (likely plan; check with EXPLAIN). 1 host: ~70; 10k hosts: **~900k** | Only the host(s): ~70 bookings + ~90 busy blocks per host per month. Pool of 10: ~1.6k. Doesn't grow with site size |
| Rows written | 0 | 0 |
| Indexes | `bookings_starts_at_id_idx` (+ join on `appointments` PK) | `booking_hosts_no_overlap` (GiST), `busy_blocks_host_range_idx` (GiST), `appointment_hosts` PK |
| Locks / tx | none | none |
| External calls | 0 (nothing outside is known) | 0 (busy cache) |
| CPU | O(candidates × bookings) | O(candidates + intervals) after a sort |
| p95 target | — (seconds at 10k hosts) | **≤ 200 ms**; ≤ 1.2 s on a slow instance |

### 5.2 POST booking (free, guest, single host, with an idempotency key)

| Step | Today (`bookings.ts:551-729`) | Proposed |
| --- | --- | --- |
| Rate limit | 2 sequential write trips (`book`, `guestEmail`), +2 `booking_attempts` rows | **1** trip: both inserts in one CTE |
| Appointment + settings | 2 cache reads (parallel) | same |
| Replay check | 1 read of `idempotency_keys` | removed (`idempotent()` already returns the stored answer) |
| Pre-checks | `Promise.all`: free expired holds (write) + `isFreeSlot` (read) + guest duplicate (2 reads in a row) → ~3 trips | removed: the slot grid is checked in memory from cached rules; availability is checked in the transaction; duplicates by the existing partial unique index (`23505` → 409) |
| Transaction | BEGIN, INSERT key, advisory lock, `INSERT…SELECT WHERE seatFree`, UPDATE key response, COMMIT | BEGIN, INSERT key, **lock**, free the host's expired holds, **one CTE**: `INSERT bookings … WHERE capacity AND no overlap in booking_hosts AND no overlap in busy_blocks AND under limits RETURNING id` → `INSERT booking_hosts`, UPDATE key response, COMMIT |
| DB round trips in total | **~11** sequential | **~6** (1 + transaction of 5) |
| Rows written | attempts 2, idempotency 1 + 1 update, bookings 1 | attempts 2, idempotency 1 + 1 update, bookings 1, booking_hosts 1 (round robin: +1 `appointment_hosts` update) |
| Locks | `pg_advisory_xact_lock(host)` ≈ 10 ms; new row locks | the same, plus a GiST exclusion check |
| After commit | 2 platform calls (`booking-emails` and `booking-reminders` jobs) | **1** keyed kick (`fx-<minute>`; deduped, so ≤1 job add a minute); the outbox row is in the transaction (+1 upsert) |
| External calls in the request | 2 | 1 (meeting, calendar, email and webhooks run in the drain) |
| p95 target | — | **≤ 350 ms**; budget: tx ~40 ms + sendJob ~100 ms |

Effects work per new booking (in the drain): about 2 reads, a token refresh if needed (1 call + 1 UPDATE), 1 provider
insert, 1 `createMeeting` for a platform meeting, 2 `sendEmail`, S webhook rows (posted by the same drain). Writes: 1–2 `booking_syncs` and
1 UPDATE of `bookings.effects_version`. ≤ 10 subrequests.

### 5.3 Reschedule (`POST /bookings/by-token/:token/reschedule`)

| | Today | Proposed |
| --- | --- | --- |
| DB trips | rate limit 1, read by token 1, `isFreeSlot` 1, tx (lock + UPDATE) 2+, timezone UPDATE 1 → **~6** | rate limit 1, read by token 1, tx: lock + one CTE (`UPDATE bookings SET starts/ends/timezone/version+1 … WHERE token AND cutoff AND free` → `UPDATE booking_hosts` range) → **~4** |
| Rows written | attempts 1, bookings 1–2 updates | attempts 1, bookings 1, booking_hosts 1 (exclusion checked) |
| External in request | 3 (cancel reminder job, send reminder job, send notice job) | 1 kick (outbox v+1: PATCH the event, cancel + re-create the platform meeting, move `booking_notices.due_at`, email, `booking.rescheduled` webhook) |
| p95 target | — | ≤ 350 ms |

### 5.4 Cancel (`POST /bookings/by-token/:token/cancel`)

| | Today | Proposed |
| --- | --- | --- |
| DB trips | rate limit 1, `updateMany` 1, read view 1, `flagRefund` 1 → **4** | rate limit 1, **one** CTE: `UPDATE bookings SET status, cancelled_at, version+1, needs_refund = (checkout_id IS NOT NULL) … RETURNING <view>` + `UPDATE booking_hosts SET active = false` → **2** |
| Rows written | attempts 1, bookings 1–2 | attempts 1, bookings 1, booking_hosts 1 (+1 `appointment_hosts` decrement for round robin) |
| External in request | 2 (cancelJob + sendJob) | 1 kick (outbox: DELETE the event, `cancelMeeting`, emails, webhook; pending notices marked cancelled, no `cancelJob`) |
| p95 target | — | ≤ 300 ms |

### 5.5 Calendar sync webhook (new) and the sync job

| | Webhook request | `calendar-sync` job (one per minute at most, from the key) |
| --- | --- | --- |
| Reads | 0 (the UPDATE … RETURNING checks the channel) | 1: up to 20 dirty calendars + connections (partial index `dirty_at`) |
| Writes | 1 row (`calendars.dirty_at`) | per calendar: token UPDATE (only on refresh); busy_blocks diff, typically 1–3 rows inserted or deleted; `calendars` cursor / `synced_at` / clear `dirty_at` (conditional: `WHERE dirty_at <= picked_at`) |
| Rows read | 1 | per calendar: ~180 busy_blocks + ≤ ~200 own `ext_key`s |
| External | 1 (sendJob, deduped) | per calendar: 1–2 (`events.list` window, or a delta page) + an optional token refresh; concurrency 4; ≤ 40 subrequests per run; more than 20 dirty → handles 20, then `sendJob` the next tick |
| Locks | row lock on one `calendars` row | short transaction per calendar diff |
| p95 target | ≤ 300 ms (Graph needs < 3 s) | ≤ 20 s per run (60 s cap) |

### 5.6 Reminder sweep

| | Today (`booking-reminders`) | Proposed P0 (one reminder) | Proposed P1 (several rules) |
| --- | --- | --- | --- |
| Trigger | one delayed job per booking (`remind-<id>-<startMs>`) | unchanged (the template's own example, `background-jobs.md:31`) | one `booking_notices` row per rule, due rows swept by the minute drain, as Event's reminders (`jobs/reminders.ts`: claim a `(rsvp, rule)` row, send, mark); a reschedule moves `due_at`, a cancel marks them cancelled; the old delayed jobs drain out |
| Per run: reads | 2 (booking with appointment; users ≤2) | 2 | 1 batch (due notices + bookings, partial index on `due_at`) |
| Writes | 1 (`reminder_sent_at`) | 1 | 1 claim + 1 `sent_at` per notice |
| External | 1–2 email relays | 1–2 `sendEmail` | 1–2 `sendEmail` (key `booking-<id>-notice-<rule>-v<version>`) |
| Job adds per booking | 1 | 1 | 0 |

---

## 6. Scale notes

### 6.1 Why not freeBusy on each slot request
A month view for a 10-host pool would be 1 Google call per host per request, against 600 req/min/user and Microsoft's 4
concurrent requests per mailbox. Latency would be 200–800 ms per provider, with no way to leave out our own events.
The busy cache turns this into one GiST lookup.

### 6.2 Cache keys (`cache.md`)
| key | TTL | why | cleared by |
| --- | --- | --- | --- |
| `appointment:slug:<slug>` (exists; now embeds the schedule, pool and limits) | 1 day | read on every slot and booking request | appointment save, delete, status change; **schedule save** (del for each slug using the schedule, bounded); pool change |
| `host:<slug>` (host page: profile + public LIVE non-secret appointments) | 1 day | public page, read often | profile save, any appointment save or delete by that host |
| none for busy blocks, counts or round-robin state | — | money and "is it taken" never come from the cache (`orders-and-stock.md`) | — |
At 10k hosts the site cache's 10,000-key cap holds the busiest appointments. A miss costs one query.

### 6.3 Platform job-add ceiling
| Scale | Bookings per minute (peak) | Job adds per minute: P0 (effects kick ≤1 + reminder 1 per booking + calendar tick ≤1) | P1 (reminders in the sweep) | Fits 10/min? |
| --- | --- | --- | --- | --- |
| 1 host | ≪1 | ≪10 | ≤2 | yes |
| 50 hosts | ~0.5 | ~2.5 | ≤2 | yes |
| 10k hosts | ~70 | ~72 | ≤2 | P0 no, **P1 yes**: P1 is due before large teams onboard |
Schedules and retries don't count (`background-jobs.md:143`). The drain's own throughput is the limit at scale: ~25 rows
per claim, 4–6 at once, ≤40 s a run, plus keyed continuations (IntelForm works ~1,000 a minute this way, `notify/queue.ts:27-30`).

---

## 7. Background lists and schedules (`background.json`)

| List / schedule | Data | Retries, concurrency | Notes |
| --- | --- | --- | --- |
| `booking-effects` (list; a job at the next due minute, no schedule) | `{}` (reads `booking_fx_queue`, due `booking_notices` (P1), pending `webhook_deliveries`) | 0, 1 (as IntelForm's every-minute list: the row's backoff is the retry) | kick key `fx-<minute>`; replaces `booking-emails` (keep the old handler until its jobs drain) |
| `booking-reminders` (list, exists) | `{bookingId, startsAt}` | 4, 5 | P0 only; P1 moves reminders into the drain and retires it |
| `calendar-sync` (list; only if decision 1 allows) | `{}` (reads dirty rows) | 5, 1 | key `cal-tick-<minute>` |
| `calendar-maintenance` (schedule, every 15 min; only if decision 1 allows) | — | 1, 1 | renews Google channels and Graph subscriptions expiring within 24 h; `syncToken` check on calendars older than 6 h; Microsoft window roll each day; sweeps `oauth_states` |
| `booking-cleanup` (schedule, exists) | — | 1, 1 | + purges `booking_syncs` (90 d), `booking_notices` / `webhook_deliveries` (30 d), `one_off_links` (30 d after expiry), `booking_hosts` (13 mo); bounded batches of 5,000 |
| `stats-rollup` (schedule, daily 04:00 in the site's zone) | — | 3, 1 | builds `booking_daily_stats` for yesterday (P1 analytics) |

---

## 8. Build plan

Migration names are the `--name` passed to `npx prisma migrate dev --create-only`; Prisma adds the timestamp. One
migration at a time (`database.md`). Sizes: S ≤1 day, M 2–4 days, L 1–2 weeks. Every step ends with `review.md`, the
seed updated so it still loads twice, and a "who may / who may not" integration test.

### Phase 0: do first (not in this doc's scope)
The `guestEmail` CHECK fix (main session), the 3 failing integration files of that time, and the template
upgrade to **0.10.36** (required: ≥ 0.10.33). How, the template's developer way (`DEVELOPERS.md` §11, `upgrade.md:233-239`):
add `upstream` = `EzyStudio/web-app-template`, commit everything, `git merge v0.10.36` (first time
`--allow-unrelated-histories`: our history doesn't share the template's), `--theirs` for `package-lock.json` and the
managed files, then the "Coming from below 0.10.x" steps (0.10.26 `effect` override, 0.10.29 meetings, 0.10.30 email,
0.10.33 `ws`/`cross-spawn`, 0.10.34 `refresh_tokens.device_id_hash` migration). Commit it as Event did: "Snapshot app
work before template 0.10.36 upgrade" → "Merge template v0.10.36 history" → "Apply template 0.10.36: …". In the same
phase, move `booking-notices.ts` off the removed `notification` kind onto `sendEmail()` (`upgrade.md`, below 0.10.30).

### Phase 1: P0, in dependency order
| # | Step | Migration | Files | Tests | Size | Owner supplies |
| --- | --- | --- | --- | --- | --- | --- |
| 1.1 | **Done (8f6d525)**: `booking_hosts` row 64 bytes (+ ~24 header); round trips slots 1 (one indexed query, was a site-wide scan), book 11 → 4 (6 with an idempotency key), reschedule 6 → 5, cancel 4 → 2; 40 parallel → 1, capacity 5 → 5; 562 tests pass. **Slot foundation**: `booking_hosts` + exclusion, `bookings.host_id/version`, the one-query slot read, the sweep engine; rewrite insert/move/cancel as CTEs; **meeting limits** (per appointment + per host) | `booking_hosts_and_version` (+ `btree_gist`, backfill) | `src/server/slots.ts`, `routes/appointments.ts` (`loadBusy` → `loadIntervals`), `routes/bookings.ts`, `src/lib/booking.ts` | `tests/slots.test.ts`: limits, DST, buffers, group seats; integration: 40 parallel bookings for one slot → exactly 1 (capacity N → N); overlap refused with 23P01 → 409; EXPLAIN shows the GiST index | L | — |
| 1.2 | **Reusable schedules + host time off** | `availability_schedules` (+ `weekly_hours` / `date_overrides.schedule_id`), `busy_blocks` (kind = time off) | new `routes/schedules.ts`, `routes/time-off.ts`; `app.ts`; `permissions.ts` (`site:schedule:manage` / `_own`); `src/portal/screens/availability.tsx`; cache clears in `appointments.ts` | a schedule shared by 2 appointments → editing it changes both (cache cleared); time off blocks every appointment of that host; another host gets 404 | M | Done (293c7ad) |
| 1.3 | **Outbox + `.ics` link + platform meetings** | `booking_fx_queue` (+ `booking_syncs`) | `src/server/effects.ts` (claim/drain, as IntelForm `notify/queue.ts`), `background.ts`, `background.json`; `src/domain/ics.ts` (as Event's: UTC, `X-WR-TIMEZONE`, `METHOD:PUBLISH` / `CANCEL`, UID `booking-<id>@<site host>`, `SEQUENCE = version`); `GET /bookings/by-token/:token/invite.ics` + Google Calendar add URL; `createMeeting` / `cancelMeeting` step; `/b/[token]/join.astro` (checks the booking, then `meetingLink()`); `booking-notices.ts` → `sendEmail` | ICS golden files (time zones, cancel, reschedule SEQUENCE); a bad token gives 404; two drains at once never take the same row; a refused kick loses nothing; join refused for another booking's token | M | Done (1f42c9d) |
| 1.4 | **Host page + unlisted** | `host_profiles_and_visibility` (`host_profiles`, `appointments.visibility/position`) | `src/pages/u/[slug].astro` (SSR, as Event's `/host/`), `routes/hosts.ts`, `sitemap.xml.ts` + `appointments.ts` sitemap query (`visibility = 'PUBLIC'`), `X-Robots-Tag: noindex` + `<Base noindex>` on unlisted `/book/` pages, `screens/profile.tsx` | an unlisted appointment is missing from the host page and the sitemap but its link still books; a draft is never listed | M | Done (c2c76c5) |
| 1.5 | **Google Calendar sync** (blocked on decision 1) | `calendar_connections` (+ `calendars`, `oauth_states`) | new `src/server/calendar/{tokens.ts, google.ts, sync.ts}`, `routes/calendar-connections.ts` (OAuth with PKCE + state), `routes/calendar-hooks.ts` (before `sameOrigin`), `background.ts`, `background.json`, a calendar step in `effects.ts`, `screens/calendars.tsx` | seal/open round trip and AAD mismatch; OAuth state replay refused; webhook bad/stale/good token; sync diff from recorded fixtures (recurring, all-day, transparent, declined, own event skipped); 409 → PATCH idempotency; `invalid_grant` → `reauth` | L | Google Cloud OAuth web client: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; redirect URI `<site>/site-api/calendar/oauth/google/callback`; a verified consent screen; `CALENDAR_ENCRYPTION_KEY` (32 random bytes, base64) |
| 1.6 | **Outlook / Microsoft 365** (blocked on decision 1) | none (same tables) | `src/server/calendar/microsoft.ts`; the hooks route gets the `validationToken` echo; maintenance renews subscriptions | validation echo within 10 s; `clientState` mismatch refused; delta `@removed` deletes the block; ImmutableId on every call | M | Entra app registration (multi-tenant + personal accounts): `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (it expires: note the date); redirect URI; delegated `Calendars.ReadWrite`, `offline_access`, `User.Read` |
| 1.7 | ~~Zoom~~ **dropped**: platform meetings are in 1.3 (`meetings.md`). Zoom / Meet / Teams only if the owner asks in so many words; then the old plan (save `booking_syncs` as `creating`, match the agenda ref on retry, 100/day cap) applies and the owner is told the platform doesn't support it | — | — | — | — | — |

### Phase 2: P1
| # | Step | Migration | Main files | Key tests | Size |
| --- | --- | --- | --- | --- | --- |
| 2.1 | Round robin + collective | `appointment_hosts` (+ `appointments.assignment/rr_mode`) | `slots.ts` (pool union / intersection), `bookings.ts` (try-lock loop; collective ordered locks), `appointment-form.tsx` | 3-ahead rule; reset on pool change; 50 parallel bookings over 5 hosts → no double booking, no deadlock (`40P01` count 0) | Done (430c385) |
| 2.2 | Several reminders + editable email text (automations) | `notification_rules` (+ `booking_notices`) | `booking-notices.ts` (rules as Event's `reminder_rules`: kind, offset, subject, body, enabled), the drain sweeps due notices, `screens/automations.tsx`; text through `sendEmail` `template` variables (`email.md`), never html built per person | a reschedule moves notices, a cancel cancels them; variables escaped; at most one send per rule (claim row); `booking-reminders` retired | Done (0e66521) |
| 2.3 | Single-use links | `one_off_links` | `routes/one-off-links.ts`, booking CTE (`UPDATE … SET uses = uses + 1 WHERE uses < max_uses AND expires_at > now()`) | 20 parallel bookings on one link → 1 | Done (7097270) |
| 2.4 | Several locations + several durations | `appointment_locations` (+ `bookings.location_*`, `appointments.duration_options`) | form, booking body, effects (`PLATFORM_MEETING` → `createMeeting`) | invitee phone validated; the chosen kind drives the meeting step | Done (13182a9) |
| 2.5 | Guests, cancel reason, cutoff per appointment | `booking_guests_and_cutoff` | `bookings.ts` (replace `CUTOFF_MS` with `appointments.cancel_cutoff_min ?? 240`) | guests ≤ 10; the cutoff is honoured | Done (de41962) |
| 2.6 | Webhooks | `webhook_subscriptions` (+ `webhook_deliveries`) | `routes/webhooks.ts` (owner only; as Event `admin-webhooks.ts`: secret shown once, test send), `src/server/webhooks/{sign,deliver,url}.ts` (as IntelForm `webhooks/`), drain step | Standard Webhooks vectors; URL refusals (IPs, private suffixes, IP-echo names); 410 disables; failing for 24 h disables and emails the owner; a retry keeps `webhook-id` and body | Done (9cdeb06) |
| 2.7 | Analytics | `booking_daily_stats` | `stats-rollup` schedule, `routes/analytics.ts`, screen | today counted live (bounded), the past from the rollup | Done (cc194e7) |
| 2.8 | Contacts + host notes | `bookings_contacts` (`(email, id)` index, `host_note`) | `routes/contacts.ts` (keyset by `coalesce(user_id, email)`), screen | emails masked without `site:booking:emails` | Done (7407b0e) |
| 2.9 | CSV export | `booking_exports` (one row per export; one running per person, partial unique index) | ONE job per export reads 1,000-row keyset batches, builds the file in memory, one upload to a platform file (`files.md`: its size is needed up front); stops at 100,000 rows or 40 s of reading (`truncated`), audited | access checked again at download | S |

### Git and commits (as the siblings and this repo do)
| Item | Convention | Seen in |
| --- | --- | --- |
| Branches | `main` + one branch per change, merged with a merge commit (`fix/…`, a group id like `fix/g13`; ecommerce `wp/WP-NN` via PRs) | IntelForm "Merge fix/g13: F-021, …"; ecommerce PRs #1–#5; this repo `fix/booking-attempt-guest-email` |
| Messages | Plain English, sentence case, no type prefix; a scope with a colon, then what changed, `;` between parts ("Webhooks: never resend to a removed URL; one delivery stack; no stuck rows"). A `fix(scope):` prefix appears only rarely | all three siblings; this repo's log |
| Size | One commit per finished step (one §8 step = one or a few commits); a big feature lands as one commit with a full subject | Event "Catalogue ticket prices, checkout hardening, admin paging; …"; this repo "Booking platform Phase 1: …" |
| Template bump | Merge the release tag from `upstream`, never copy files; three commits: snapshot → "Merge template vX history" → "Apply template X: …" | Event `cbf18e3`, `9106605`, `f5f4037`; IntelForm `da348d0`; `DEVELOPERS.md` §11 |
| `CHANGELOG.md` | The template's file, replaced on upgrade; apps never write in it. Our changes go in the commit message and the README | every sibling's CHANGELOG is the template's verbatim |

---

## 9. Where this design presses on a template rule

| Rule | Tension | Handling |
| --- | --- | --- |
| `security.md` A04: "You cannot hold keys of your own … data that needs encryption at rest is not stored: tell the owner" | Calendar sync needs refresh tokens stored. No reference app stores an outside account's token. | **Decision 1** (blocked until settled). |
| `background-jobs.md:164`: never "a queue table you poll" | Followed: no schedule polls `booking_fx_queue`, `booking_notices` or `webhook_deliveries`. A keyed kick after each change, then each run asks for one keyed job at the minute the next row is due; the 15-minute cleanup asks again. | A job per event lost work at 10 adds a minute (IntelForm audit F-002), so the rows stay the source of truth and the jobs only wake the drain. |
| `meetings.md` / `email.md`: never a meeting or mail service of our own unless the owner asks | The audit's Zoom / Meet / Teams and `.ics` attachments. | Platform meetings and `sendEmail`; `.ics` as a link (§4). |

---

## 10. Open decisions (each with a recommendation)

1. **Calendar sync and its tokens (open).** No reference connects an outside account; A04 says such data is not stored. Options: (a) the owner secret `CALENDAR_ENCRYPTION_KEY` sealing tokens (§4); (b) derive from `JWT_SECRET` (rotating it disconnects every calendar); (c) ask the platform for a token vault or a calendar plugin, as it did for email, meetings and video. **Recommend: don't build 1.5/1.6 now. Ship the `.ics` link and Google Calendar add link (1.3), and raise (c) with the platform. Only if the owner asks in so many words, build (a) and tell them plainly the platform doesn't watch over it.**
2. ~~Job volume at scale~~ **Settled by the siblings:** outbox rows + a per-minute keyed kick + a minute schedule (§4, §6.3).
3. ~~`.ics` delivery~~ **Settled:** `sendEmail` has no attachments, and the `notification` kind is gone (0.10.30). A link + Google Calendar URL, as Event's manage page.
4. ~~Exclusion constraint~~ **Settled by the template:** `orders-and-stock.md:113-120` prescribes `btree_gist` + `EXCLUDE`, with the advisory lock as the fallback and for limits.
5. **Calendars per host and iCloud (open, depends on 1).** If 1 allows it: up to 6 per host, 1 write target, Google + Microsoft only.
6. **Round-robin counting (open; the references are silent).** **Recommend the reference behaviour:** 3-ahead rule, counts reset when the pool changes, a cancellation decrements, limits remove a host for that period.
7. ~~Webhook signature format~~ **Settled:** Standard Webhooks, as IntelForm; secret stored in the row, as both siblings.
8. **Reusable schedules: link or copy (open).** IntelForm's saved themes are copied into each form (`routes/themes.ts:18`); Event keeps site defaults in a singleton (`event_settings`, id 1). Calendly's schedules are shared. **Recommend link (`schedule_id`), as §3**, because editing one schedule must change every appointment that uses it; site-wide defaults stay in our settings singleton, as both siblings.

---

## 11. What the template and sibling apps do

Template = `EzyStudio/web-app-template` 0.10.36; Event = `muzammelAppifylab/Event-CreatorCrowdHub-astro` (0.10.24);
IntelForm = `muzammelAppifylab/IntelForm-EzyStudio-APP` (0.10.24). Also checked: `ecommerce-verel-astro` (0.10.6, nothing new
here) and `AppifyLab/ezy-template-community-astro-app` (the template's 0.4.5 ancestor). Paths are in each repo.

| # | Topic | Template | Event-CreatorCrowdHub | IntelForm | Our design follows |
| --- | --- | --- | --- | --- | --- |
| 1 | Outside account (OAuth), keys, encryption | No OAuth. Keys only `config.ownerSecret` (`security.md:299-304`, `payments-providers.md:331`: never the database). A04: no keys of your own; data needing encryption at rest not stored (`security.md:105-107`). Its own AES-GCM sealing is only for authenticator secrets | Not done. Owner secrets `RESEND_API_KEY`, `EVENT_EMAIL_FROM` (`docs/ARCHITECTURE.md:141-143`) | Not done. Owner secrets `RESEND_API_KEY` / `POSTMARK_SERVER_TOKEN` (`notify/mailer.ts:5-16`) | Calendar sync open (decision 1); no sealed tokens until settled |
| 2 | `.ics` and email | `sendEmail` / `sendEmailBatch` (0.10.30): html, text, `template`, `idempotencyKey`, `scheduledAt`; **no attachments** (`src/platform/email.ts:143-170`). `notification` kind removed (`upgrade.md:136`). Never an own mail service unless the owner asks (`email.md:12-16`) | `.ics` attached (`emails/transactional.ts:36,185`) via its own Resend key; also a link `GET /rsvp/manage/:token/calendar.ics` (`rsvp.ts:1226`) and a Google Calendar URL (`domain/ics.ts:142`); UTC + `X-WR-TIMEZONE`, `PUBLISH` / `CANCEL` (`ics.ts:1-15`) | No `.ics`; owner relay + own provider | `sendEmail`; `.ics` link + Google URL, Event's ICS format |
| 3 | Video links | Platform meetings (0.10.29, `meetings.md`): `createMeeting(externalRef)`, `meetingLink` per click after our check, never a join link in an email; Zoom / Meet / Teams only on the owner's explicit ask | A plain `join_url` typed by the host (`schema.prisma:425`); no video API | Not done | `PLATFORM_MEETING` + the host's own `LINK`; Zoom dropped |
| 4 | Outgoing / incoming webhooks | Incoming: own Hono app before `sameOrigin` / `csrf`, HMAC over the raw body, constant time, timestamp window, each event id once (`security.md:185-189`); outgoing: `fetch` with fixed checks (`security.md:296-309`) | Out: `X-Ezy-Signature` (`sha256=`) + `-V2` (`t.body`), `X-Ezy-Timestamp`, `-Event`, `-Delivery` (`webhook-delivery.ts:16-50`); `whsec_` secret in the row, shown once (`admin-webhooks.ts:91-101`); URL checks (`:111`); one job per emit, refused → `webhook_outbox`, drained by the 5-min tick (`webhooks.ts:30-39`). In: `/payment-webhooks` before `sameOrigin` (`app.ts:112`) | Out: Standard Webhooks (`webhooks/sign.ts:3-11`), `whsec_` per form in `forms.webhook_secret` (`deliver.ts:58-71`), SSRF check (`webhooks/ssrf.ts`), retries from the notify queue (2/5/15/60 min). In: none | IntelForm's signing, both siblings' secret storage, the drain for retries; incoming as Event |
| 5 | Background jobs | Job per real event, `key` dedupe, 10 adds/min, schedules in `background.json`, never a polled queue table (`background-jobs.md:143,164`) | Outbox tables drained by `event-scheduler` (`*/5`) + keyed kick `outbox-<minute>` (`jobs/outbox.ts:126`), `FOR UPDATE SKIP LOCKED` (`outbox-drain.ts:140`); reminders by sweep with a claim row (`jobs/reminders.ts`) | `intelform_notify_queue` drained by an `every: minute` schedule, claims with `SKIP LOCKED`, keyed continuations (`notify/queue.ts:7-30`, `background.ts:150`) | The siblings' outbox + kick + minute drain (§4, §7) |
| 6 | Double booking / stock | `btree_gist` + `EXCLUDE USING gist`, `23P01` → 409, else the lock; advisory xact lock for cross-row limits (`orders-and-stock.md:113-134`); seeds may not create extensions, migrations may (`database.md:309`) | Event-row `FOR UPDATE` (`rsvp.ts:63`); advisory locks for limits (`admin-invites.ts:245`); CHECK backstops (`20261113090000_capacity_backstops`); no GiST | Form-row `FOR UPDATE` (`forms/store.ts:417`); no GiST | Lock + exclusion constraint, as the template prescribes |
| 7 | Reusable settings, public profile, sitemap / noindex | `seo.md`; `<Base noindex>` | Singleton `event_settings` (id 1) with defaults (`schema.prisma:909`); one `/host/` page (SSR); `visibility` public / unlisted: unlisted out of the sitemap, `X-Robots-Tag: noindex`, not cached (`events.ts:85-95,173-174`) | Singleton `intelform_settings` + saved `themes` copied into forms (`routes/themes.ts:18`); per-form `settings.noindex`, sitemap of open, indexable forms (`public-site/shape.ts:50`) | `visibility` like Event; host page like Event's `/host/`; schedules linked (decision 8) |
| 8 | Git flow | Release tags `vX.Y.Z`; apps merge the tag from `upstream` (`DEVELOPERS.md` §11) | Direct to `main`; template bump in 3 commits; plain-English subjects | `fix/gNN` branches merged with "Merge fix/gNN: F-…"; one commit per finding; template bump as one merge commit | §8 "Git and commits" |
| 9 | Other | Required version 0.10.33 (`AGENTS.md:24`); `src/platform/**` and `docs/agent/**` managed, never edited | Rate limits stored in the DB (`rate-attempts.ts`); payloads are ids, never PII (`webhook-emit.ts:8`) | An `AUDIT-REPORT.md` that found job-per-event loss (F-002, F-012) | Payloads of ids; upgrade before any of this |
