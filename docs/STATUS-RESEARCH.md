# Calendar Collective: how to run it and what remains

Researched 2026-12-17 on `main` at `9cb99bb` ("Users screen: invite a user, open invitations tab; Calendly gap audit").
Stack: Astro 7 + React 19 + Hono on one Cloudflare Worker, Postgres via Prisma 7.10.1, EzyStudio `astro-app` template 0.10.24 (`template.json`).
The brief is `docs/PLAN.md` (built from "Appointment Platform: Scope at a Glance", Nov 2 2026).

Skreno recording (https://www.skreno.ai/r/98a7b379-9fa6-41ee-a616-9b89fb10b1d8): the page is readable. It is titled "The Calendar Collective", unlisted, about 2:17 long, posted by "ESEzy Support" roughly 3 hours before this check. It has no description, transcript, chapters or comments, so you have to watch the video yourself to get its requirements. **Open question 1.**

---

## 1. How to run locally

### Prerequisites
- Node 22.12+ (`package.json` `engines`, `.nvmrc` = 22). This machine has Node v25.8.0, and it worked.
- Docker with Compose (`docker-compose.yml`: Postgres 16, db `site`, user `postgres`, password `dev`).
- No external accounts are needed locally. With `SITE_KEY` empty the app runs in "local development mode", where emails are printed to the dev log (`README.md` "Local development mode").

### Env keys (`.env` vs `.env.example`)
| Key | State in `.env` | Needed |
| --- | --- | --- |
| `DATABASE_URL` | set (`localhost:5432/site`) | required |
| `JWT_SECRET` | set (64 chars) | required (32+) |
| `SITE_KEY`, `SITE_URL`, `SITE_PREVIEW`, `SITE_OWNER_ID` | empty | leave empty locally |
| `DB_PORT` | not set (commented) | **needed on this laptop**, see below |

### Port clash on this laptop (the main thing to fix first)
`ezycourse-v2-postgres-1` already listens on **5432**. Two things follow from that:
- `docker compose up` for this project fails to bind 5432.
- The `.env` `DATABASE_URL` reaches the *EzyCourse* Postgres instead. The dev server then logs `Authentication failed against the database server … credentials for postgres are not valid`, and every DB page answers **503 "Not available right now"** (`/book/<slug>/`, `/embed/<slug>/`) or 500 (`/site-api/...`).

The fix is in `README.md` › Troubleshooting. Edit `.env` yourself (this research did not touch it):
```
DB_PORT=5433
DATABASE_URL=postgresql://postgres:dev@localhost:5433/site
```

### Commands, in order
```bash
cd /Users/sajid/Documents/EZY/calendar-collective
npm install                         # already done (node_modules present)
docker compose up -d --wait db      # with DB_PORT=5433 in .env
npm run db:migrate                  # 18 migrations
npm run db:seed                     # sample appointments (safe to run twice)
npm run dev                         # http://localhost:4321 ; Astro 7 detaches it to the background
#   logs: npx astro dev logs   stop: npx astro dev stop
# admin: sign up at /account/register/, read the 6-digit code in `npx astro dev logs`, then
npm run dev-admin -- you@example.com   # then open /dashboard/
```
`npm run setup` (`scripts/platform.mjs setup`) does the `.env` + migrate steps in one go.

### What happened when I ran them (DB on 5433 through env overrides, `.env` untouched)
| Step | Result |
| --- | --- |
| `npm test -- --maxWorkers=2` (unit only) | **PASS**: 35 files / 322 tests, 14 integration files skipped |
| `docker compose up -d --wait db` with `DB_PORT=5433` | PASS |
| `npm run db:migrate` | PASS, all 18 migrations applied |
| `npm run db:seed` twice | PASS both times |
| Integration tests (`TEST_DATABASE_URL=…/site_test`) | **FAIL: 11 of 147** in 3 files (details in §3) |
| `npm run build` | **PASS** (one harmless vite warning: `node:crypto` externalized in `src/platform/auth/password.ts`) |
| `npm run platform -- check` | PASS (template files untouched); could not check for newer releases (no `upstream` remote) |
| `npm run platform -- jobs` | PASS (`background.json` ok) |
| `node store-check.mjs` | **3 FAIL** (§3) |
| `npx astro dev --port 4322` with `.env` DB (5432) | home 200, dashboard 200, `/book/sample-intro-call/` **503** (DB auth failure) |
| Same with `CLOUDFLARE_INCLUDE_PROCESS_ENV=true DATABASE_URL=…5433` | home, `/book/sample-intro-call/`, `/embed/sample-intro-call/`, `/site-api/appointments/sample-intro-call` and `/slots` all **200** |

Note: the dev server reads `DATABASE_URL` from `.env`, not from the shell. A shell override only works with `CLOUDFLARE_INCLUDE_PROCESS_ENV=true`, so editing `.env` is the simple fix.

Side note: during this session something else created a **nested copy at `calendar-collective/calendar-collective/`** (untracked, created 15:38) and started `astro dev` from it on `[::1]:4321`. Its compose project has the same name, so it recreated this repo's DB container on 5432, which failed. It also makes `store-check` FAIL on "Paths". I did not stop or delete it. Delete it once it is no longer needed.

I stopped the dev server and DB container I started (the container is stopped, its volume is kept). `dist/` and `.wrangler/` are build output and are gitignored.

---

## 2. What's done

From `README.md`, `docs/API.md`, `docs/CALENDLY-GAP-AUDIT.md` §1 and `git log`:
- **Data model** (`prisma/schema.prisma`, migration `20261102103802_appointments_bookings` and later ones): `Appointment` (STANDARD / MAGIC_SLOT, DRAFT / LIVE, capacity for group slots, buffers, notice, window, slot step, reminder), `WeeklyHours`, `DateOverride`, `InviteeQuestion` (11 kinds, JSON `choices`), `AppointmentPrice`, `Booking` (+ `needsRefund`, migration `20261119100000_refund_flag`), `BookingAttempt`, `PlatformSetting`, `RoleInvite`.
- **Site API** (`src/server/routes/`): public appointment + slots, guest/signed-in booking, manage link cancel/reschedule (4 h cutoff), my bookings, staff CRUD with permissions (Magic Slot is owner/admin), bookings admin list/calendar/no-show/cancel, booking settings, activity, role invites (`docs/API.md`).
- **Slot engine with conflict locking** across a host's appointments (`src/server/slots.ts`, `src/server/routes/bookings.ts`).
- **Payments**: paid appointments via the template's built-in checkout, unpaid holds released, idempotent booking, "Refund owed" flag (`src/server/payments-hooks.ts`, `src/server/routes/checkout.ts`).
- **Emails/jobs**: confirmation, cancel, reschedule, no-show, one reminder, cleanup (`src/server/booking-notices.ts`, `src/server/background.ts`, `background.json`).
- **Public pages**: home, `/book/[slug]`, `/book/manage/[token]`, `/embed/[slug]` + `/embed.js`, checkout, thanks, add-to-calendar (`src/pages/`).
- **Dashboard** (`src/portal/screens/`): overview, appointments + form, bookings list + calendar, booking settings, embeds, users (+ invite drawer, invitations tab; latest commit), roles, activity, account (2-step sign-in).
- **Design system**: `docs/design/DESIGN-SYSTEM.md` (merged from proposals A/B/C), `src/styles/`.
- **Store prep**: `prisma/seed.sql` sample data, `prisma/demo-login.sql` read-only demo admin, demo role refused on public writes (`src/server/demo-guard.ts`).

PLAN.md phases 0–3 are built. Phase 4 ("Verify": browser check, `review.md`) has no `review.md` in the repo.

---

## 3. What remains (blockers first)

### P0: blockers
1. **Every guest booking returns 500.** Commit `f7f4150` added a per-email rate limit, `overLimit(c, db, 'guestEmail', …)` (`src/server/routes/bookings.ts:87,581`). It inserts `kind = 'guestEmail'` into `booking_attempts`, but the DB check only allows `('book','manage')` (`prisma/migrations/20261102103802_appointments_bookings/migration.sql:226`). The error is `23514 booking_attempts_kind_check`. Fix: a **new** migration that drops the constraint and re-adds it with `'guestEmail'` (the kind column is VARCHAR(16), so it fits). Never edit the applied migration. This causes 9 of the 11 failures in `tests/integration/bookings.test.ts`.
2. **Template out of date**: store-check says 0.10.24 vs current **0.10.36**. Add remote `upstream` = `https://github.com/EzyStudio/web-app-template.git`, then `git fetch upstream --tags && git merge v0.10.36`, `npm install`, `npm run db:migrate`, `npm run check` (`DEVELOPERS.md` §11). The store refuses submissions that aren't on the current release.
3. **npm audit: 8 high/critical** (cross-spawn, ws, wrangler/miniflare, effect via prisma). Store-check FAIL. Try the template merge first (it may bump them), then `npm audit fix`.
4. **Owner-chosen payment provider screen is missing.** STORE-LISTING.md §6 "Payments: the owner picks the provider" requires it for any app that sells: Ezypay / own Stripe / PayPal, picked in the admin. `docs/CALENDLY-GAP-AUDIT.md` (Payments) confirms nothing outside `src/platform/` uses `payment-providers`. Without it the store review refuses the app. Guide: `docs/agent/payments-providers.md`.
5. **Store-check "Paths" FAIL** comes only from the stray nested `calendar-collective/` folder (see §1). Remove it.

### Failing tests to fix or update
- `tests/integration/bookings.test.ts:148`: selects `options`, a column dropped by `20261119100000_refund_flag`. Remove that assertion.
- `tests/integration/admin.test.ts:110`: calls `/site-api/jobs/manage` (the template's job board, which the app removed), so it gets 404 instead of 403. Point it at an app route.
- `tests/integration/activity.test.ts:38`: expects 2 role events and gets 3. This probably comes from the role-invite work. Check it and update.

### P1: product gaps (`docs/CALENDLY-GAP-AUDIT.md` §3)
Ordered as in the audit:
- Calendar sync with Google and Outlook (busy times plus write-back).
- A `.ics` file attached to emails.
- Auto Meet/Zoom links (each booking currently shares one fixed `meetingUrl`, which is a privacy risk).
- Reusable availability schedules and host time off.
- A host profile page.
- Round robin and collective events.
- Max bookings per day/week.
- Multiple reminders and editable email text.
- Single-use links.
- Multiple locations.
- Invitee guests and a cancel reason; the cancel cutoff set per appointment.
- Analytics, contacts, CSV export, webhooks.

P2 items are listed there too.

### Small issues (audit §4)
- PLAN wanted "one booking per email" (`unique(appointmentId,email)`), but the schema has no such index. Decide whether to add it.
- The 4 h cancel cutoff is a constant (`L.changeCutoffMin`), not a per-appointment setting.
- PLAN Phase 4 `review.md` was never written; no browser QA is recorded.

There are no `TODO`/`FIXME` markers in `src/`, `tests/` or `prisma/`.

---

## 4. What you must do manually
- Edit `.env`: `DB_PORT=5433` and `DATABASE_URL` on `:5433` (or stop the EzyCourse Postgres when working here).
- Delete the nested `calendar-collective/calendar-collective/` copy and stop its dev server if nobody needs it.
- Add the `upstream` template remote and merge v0.10.36. This needs read access to `github.com/EzyStudio/web-app-template`.
- Store submission:
  - Join the EzyStudio developer program (https://ezystudio.com/developers).
  - Submit in the developer portal: listing text, screenshots, icon, connect GitHub, pricing.
  - Put the same demo email/password as `prisma/demo-login.sql` on the form.
  - Accept the payments agreement.
- On a hosted site: enable the Site Database before the first publish. Each owner adds their own Ezypay/Stripe/PayPal keys as site secrets, never committed.
- Future calendar sync / Meet / Zoom will need OAuth client IDs and secrets from the owner (audit P0 #1, #3).

## 5. Open questions
1. What does the Skreno video ask for? It has no transcript; watch it and compare with §3.
2. Is the goal an EzyStudio App Store listing, or one customer's site? The store blockers (P0 2–4) matter only for the store.
3. Keep the "one booking per email" rule from PLAN.md?
4. Which Calendly gaps are in scope for the first release? Calendar sync and the payment-provider screen are the big ones.
5. Who owns this repo now (commits are by muzammel), and where should fixes go: a branch plus PR to `origin`?
