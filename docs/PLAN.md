# The Calendar Collective | EzyStudio Theme — Build Plan

Source: "Appointment Platform: Scope at a Glance" (Nov 2, 2026). Base: site-astro-app 0.10.10.
A Calendly-style booking platform: hosts publish availability, people book slots, free or paid.

## Phase 0 — Design system by mob (parallel, then converge)
Three design agents each propose a full direction for the EzyStudio theme (tokens light + dark,
type, shape, motion, key components: slot picker, calendar grid, booking card, status badges).
Each writes `docs/design/proposal-<name>.md`. The lead merges the best of each into ONE system:
`docs/design/DESIGN-SYSTEM.md` + tokens in `src/styles/global.css` (the only place colours live).

## Phase 1 — Data + Site API (parallel with Phase 0)
Prisma models (`prisma/schema.prisma`, one migration):
- `Appointment` (type STANDARD | MAGIC_SLOT, title, slug, durationMin, locationKind IN_PERSON | ONLINE,
  locationText/meetingUrl, hostId → users, description, bufferBefore/After, bookingWindowDays=60,
  minNoticeMin=240, capacity (group slots, 1 = 1:1), confirmationRedirectUrl, reminderMin,
  hostReminders, status DRAFT | LIVE)
- `WeeklyHours` (appointmentId, weekday, start, end), `DateOverride` (date, start/end or closed)
- `InviteeQuestion` (form builder: label, kind, required, order)
- `AppointmentPrice` (link to the payments price keys; none = free)
- `Booking` (appointmentId, startsAt, endsAt, userId? or guest lead fields, status CONFIRMED |
  PENDING_PAYMENT | CANCELLED | NO_SHOW, timezone, manageToken hash, answers JSON);
  one live booking per email (or account) per appointment: partial unique indexes in the migration
- `PlatformSetting` (guestBookingEnabled, global)
Routes in `src/server/routes/appointments.ts` and `bookings.ts`: public slots per date, book
(guest or signed-in; paid → account + checkout), cancel/reschedule via manage token,
admin CRUD gated by permissions (Magic Slot: owner/admin only), admin list with
Upcoming / Today / This Week / This Month / Date Range + search + type/status filter.
Background jobs: confirmation email, reminder before X min (invitee + host), cancelled, no-show.

## Phase 2 — Public booking experience (after Phase 0 tokens land)
- `/` marketing home for The Calendar Collective
- `/book/<slug>/` SSR booking page: month calendar, live slots, timezone auto-detect, guest form
  or sign-in, paid checkout, confirmation (or redirect URL)
- `/book/manage/<token>/` cancel / reschedule
- `/embed/<slug>/` Magic Slot embed + copy-paste snippet

## Phase 3 — Dashboard (`/dashboard`, UI kit only)
Appointments list + create wizard (Create → choose type → title, duration presets/custom,
location, availability, host → optional sections) in Drawers; Bookings list with filters;
Settings screen (global guest booking); Magic Slot embed code screen.

## Phase 4 — Verify
`npm run build`, `npm test`, browser check of booking flow + dashboard, `review.md` report.

## Open decisions (defaults chosen, change any time)
- Guest booking creates a lead record only (no stub account).
- Today / This Week / This Month filters use the admin's browser timezone.
- Cancel / reschedule cutoff: per appointment (`cancelCutoffMin`), 4 hours before start when unset.

## Agents
| Agent | Scope | Files |
| --- | --- | --- |
| design-A/B/C (mob) | competing design directions | `docs/design/proposal-*.md` only |
| backend | Phase 1 | `prisma/`, `src/server/`, `background.json`, `tests/` |
| public-ui | Phase 2 (after design) | `src/pages/`, `src/components/`, `src/styles/home.css`, `src/content/` |
| dashboard-ui | Phase 3 (after design) | `src/portal/` |
