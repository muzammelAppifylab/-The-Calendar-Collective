# What is left before we match all of Calendly

> **Follow [FEATURE-LIST.md](FEATURE-LIST.md), not this file.** This is the research behind it. Corrected after a second check on 23 December 2026:
> - PR 2 is merged: `main` is `c793c2a`.
> - Phone app builder (row 72): it is on in production, as a paid add-on.
> - Coupons and invoices (rows 40, 41): possible today with the owner's own Stripe. Only the built-in payments need EzyStudio.
> - Outlook, Teams (rows 24, 29): one company on Microsoft 365 could use its own key.

Date: 23 December 2026. Our code: `feat/staff-booking`, commit `c05cde7` (not in `origin/main` yet).
EzyStudio code read: `AppifyLab/ezystudio`, commit `79adab47`. EzyCourse code read: `ezycourse-v2`, commit `469a4dcb0f`.
Nothing was run. This was done by reading code and official web pages.

## The answer in five lines

1. **We have the booking core, but not all of Calendly.** Of 78 features we have 18, partly have 14, and miss 46.
2. **"EzyStudio already has all integrations" is only partly true.** It gives payments, email, live updates, files, video, meeting rooms and background jobs. It gives no calendar sync, no Zoom, Meet or Teams, no SMS, and no CRM.
3. **The Google connection in EzyCourse can't be used by our site.** It is a different product with a different door. See "Can we use EzyCourse's Google?"
4. **Most small and medium gaps can be built in this app alone.** The hard ones are calendars, video links, SMS, CRMs, the AI notetaker and phone apps. They need platform work or outside approval.
5. **A 100% clone is not a sensible goal.** We can copy how features work. We can't copy the brand, the texts, the look, or 150+ partner integrations.

## How to read the table

- **Us:** Have, Partly or Missing, checked in the code at `c05cde7`.
- **Who:** `App` = this app can build it alone. `Platform` = EzyStudio already gives the main part. `Platform first` = EzyStudio must build something first. `Outside` = needs an outside account or approval.
- **Size:** S = part of a PR. M = one PR. L = several PRs.
- **Plan:** the lowest Calendly plan that has it. "?" = the page we opened doesn't say.
- **Src:** the Calendly page, listed under "Sources".

| # | Feature | Plan | Us | What we have, or what is missing | Who | Size | Src |
|---|---|---|---|---|---|---|---|
| | **Event types** | | | | | | |
| 1 | One-to-one | Free | Have | `prisma/schema.prisma:481` | - | - | C1 |
| 2 | Group (many clients, one time) | Standard | Have | `capacity`, same line | - | - | C2 |
| 3 | Collective (all hosts together) | Standard | Have | `schema.prisma:513` | - | - | C2 |
| 4 | Round robin, by free time or equal share | Teams | Have | `schema.prisma:515` | - | - | C2 |
| 5 | Mixed host groups (one fixed host + one rotating) | Teams | Missing | One pool per service | App | M | C2 |
| 6 | Single-use links | Free | Have | `src/server/routes/one-off-links.ts` | - | - | C1 |
| 7 | One-off meeting with its own length and place | Free | Partly | A link can only use an existing service | App | S | C1 |
| 8 | Meeting polls | Free | Missing | No code | App | M | C3 |
| 9 | Several lengths, own link name, secret events | ? | Have | `schema.prisma:470`, `:505` | - | - | D1 |
| 10 | Questions on the booking form | ? | Have | 11 kinds | - | - | C4 |
| | **Booking** | | | | | | |
| 11 | Host books for a client | Free | Partly | Works, but not outside working hours (`src/server/routes/bookings.ts:2110`) | App | S | C5 |
| 12 | Client and guests get a calendar invite | ? | Partly | A link to the file, not an invite. Guests are never emailed (`src/server/booking-notices.ts:48`) | Platform first | M | C3 |
| 13 | Client proves their email with a code | Free | Missing | No code | App | S | C6 |
| 14 | Block a person | Free | Missing | Only speed limits | App | S | C7 |
| 15 | Offer times inside an email | ? | Missing | No code | App | S | C4 |
| 16 | Cancellation policy | Standard | Partly | A cut-off time, but no own policy text | App | S | C1 |
| 17 | Booking page in other languages | ? | Missing | English only (`src/content/site.ts:17`) | App | L | C8 |
| 18 | Fixed dates, locked time zone | ? | Missing | Only "days ahead" | App | S | D1 |
| 19 | Links with name filled in | ? | Missing | The page doesn't read them | App | S | C4 |
| | **Availability and calendars** | | | | | | |
| 20 | Hours, schedules, gaps, notice, special days | Free | Have | `src/server/slots.ts`, `routes/schedules.ts` | - | - | C1 |
| 21 | Limits per day, week, month | ? | Have | `schema.prisma:491`, `:878` | - | - | C10 |
| 22 | Holiday list per country | ? | Partly | Host adds days off by hand | App | S | C10 |
| 23 | Google Calendar | Free | Partly | One calendar per host, shared by hand. Never tried for real (`src/server/google-calendar.ts`) | Platform first + Outside | L | C1 |
| 24 | Outlook, Microsoft 365, Exchange | Free | Missing | No code | Platform first + Outside | L | C1 |
| 25 | Up to 6 calendars per person | Standard | Missing | `host_id` is the key, so one only (`schema.prisma:910`) | App, after 23 | M | C1 |
| 26 | Deleting the event in the calendar cancels the booking | ? | Missing | We only read busy times | App, after 23 | M | C4 |
| | **Video calls** | | | | | | |
| 27 | Zoom links made automatically | Free | Missing | Host can paste one link | Outside | M | C1 |
| 28 | Google Meet links | Free | Missing | Same | Platform first + Outside | M | C1 |
| 29 | Microsoft Teams links | Free | Missing | Same | Platform first + Outside | M | C1 |
| 30 | Webex, GoTo Meeting | ? | Missing | Same | Outside | M | C11 |
| | **Messages** | | | | | | |
| 31 | Emails: booked, moved, cancelled | Free | Have | `src/server/booking-notices.ts` | - | - | D1 |
| 32 | Reminders and follow-ups with own text | Standard | Have | 7 triggers (`src/lib/automations.ts:12`) | - | - | C12 |
| 33 | "Yes, I'm coming" button | Standard | Missing | No code | App | S | C13 |
| 34 | SMS | Standard | Missing | No code. The platform has no SMS | Outside | M | C14 |
| 35 | Send from own Gmail or Outlook | Standard | Missing | No code | Platform first + Outside | L | C1 |
| 36 | Prompt people who haven't booked yet | Standard | Missing | No code | App | M | C1 |
| | **Payments** | | | | | | |
| 37 | Pay while booking | Standard | Partly | Works by code, but the payer must make an account (`bookings.ts:1479`) | App | S | C1 |
| 38 | Payment links for other work | Standard | Missing | No screen. The checkout exists | Platform | S | C1 |
| 39 | Packages of prepaid sessions | Standard | Missing | No code | App | M | C1 |
| 40 | Coupons and own payment terms | Standard | Missing | The built-in checkout takes a price made earlier, not a new amount (`src/platform/payments.ts:342`) | Platform first | M | C1 |
| 41 | Invoices | Standard | Missing | No code | Platform first | L | C1 |
| | **Contacts and CRM** | | | | | | |
| 42 | Contact profiles with history | Free | Have | `src/server/routes/contacts.ts` | - | - | C1 |
| 43 | Notes, own fields, lists, reminders | Free | Partly | Notes on a booking only | App | M | C1 |
| 44 | Book from a contact | Free | Missing | No button there | App | S | C1 |
| 45 | Email contacts, one or many | Standard | Partly | One client, from one booking | Platform | M | C1 |
| 46 | Opportunities pipeline (beta) | ? | Missing | No code | App | L | C15 |
| 47 | Contact automations (limited release) | ? | Missing | No code | App | M | C16 |
| | **Teams and routing** | | | | | | |
| 48 | Routing forms | Teams | Missing | No code | App | L | C17 |
| 49 | Route by HubSpot or Salesforce owner | Teams / Enterprise | Missing | No code | Outside | L | C1 |
| 50 | Managed events (admin template, locked parts) | Teams | Missing | No code | App | L | C18 |
| 51 | Groups with their own admins | Teams | Missing | Roles exist, groups don't | App | M | C1 |
| 52 | Team page | ? | Partly | A page for all services and one per host | App | S | C19 |
| 53 | Users and roles | ? | Have | Also a ready "Host" role | - | - | C19 |
| 54 | Audit log | Enterprise | Have | `src/server/routes/activity.ts` | - | - | C1 |
| | **Reports** | | | | | | |
| 55 | Analytics | Standard | Partly | By day, service and host. No popular times | App | S | C20 |
| 56 | CSV download | ? | Have | `src/server/exports.ts` | - | - | C20 |
| 57 | Google Analytics and Meta Pixel | Standard | Missing | Our safety rules block outside scripts | Platform first | M | C1 |
| 58 | Campaign (UTM) tags | ? | Missing | No code | App | S | C4, C9 |
| | **Website and brand** | | | | | | |
| 59 | Embed: in page, button, pop-up | Free | Partly | Booking finishes in a new tab (`src/pages/embed/[slug].astro:186`). No pop-up text link | App | M | C21 |
| 60 | Own logo and colours, no Calendly name | Free / Standard | Have | It is the owner's own site | - | - | C1 |
| 61 | Own confirmation page, links, redirect | Standard | Partly | Redirect only. No booking details are passed on | App | S | C1 |
| | **For developers** | | | | | | |
| 62 | Webhooks | Free | Have | 4 events (`src/lib/webhooks.ts:8`) | - | - | D2 |
| 63 | Public API with keys | Free | Missing | Our API serves only our own pages | App | L | D3 |
| 64 | AI assistants book by chat (MCP) | ? | Missing | Needs 63 first | App | M | D4 |
| | **Partner tools** | | | | | | |
| 65 | Zapier | Standard | Partly | Webhooks can feed it. No Zapier app | Outside | M | C1 |
| 66 | HubSpot, Mailchimp | Standard | Missing | Webhooks only | Outside | L | C1 |
| 67 | Salesforce, Marketo, Pardot | Teams | Missing | Webhooks only | Outside | L | C1 |
| 68 | Microsoft Dynamics, Power Automate | Enterprise | Missing | Webhooks only | Outside | L | C1 |
| 69 | Notices in Slack and Teams chat | ? | Missing | No code | Outside | S | C22 |
| | **AI** | | | | | | |
| 70 | Notetaker: recording, transcript, recap | Paid add-on | Missing | The platform can record our own rooms. It makes no transcript | Platform first | L | C1 |
| 71 | Callie, the AI helper (limited release) | ? | Missing | No code | App + Outside | L | C23 |
| | **Apps** | | | | | | |
| 72 | iPhone and Android app | Free | Missing | EzyStudio's app builder is on in production (paid add-on). We have no app yet | Platform first + Outside | L | C1 |
| 73 | Browser extensions, Outlook add-in | Free | Missing | No code | Outside | L | C24 |
| | **Company security** | | | | | | |
| 74 | Delete a client's data | Free | Have | `src/server/erase.ts` | - | - | C1 |
| 75 | Delete data by API | Enterprise | Missing | Needs 63 first | App | S | C1 |
| 76 | Company sign-in (SAML) | Teams add-on | Missing | Sign-in code belongs to the platform | Platform first | L | C1 |
| 77 | SCIM and automatic groups | Enterprise | Missing | Same | Platform first | L | C1 |
| 78 | Domain control | Enterprise | Missing | Fits one big shared service, not one site per business | - | - | C1 |

**Count: 78 rows. Have 18, Partly 14, Missing 46.** One row can hold several small features, so use this as a guide, not a score.

**Who can close the 60 gaps:** this app alone 33 (two of them only after calendars work) · EzyStudio already gives the main part 2 · EzyStudio must build first 13 (six of these also need outside approval) · outside account or approval 10 · app plus an outside AI service 1 · doesn't fit us 1.

**Not a gap:** automatic refunds. Calendly also sends refunds by hand at Stripe or PayPal ([C25]).

**Better than Calendly:** our own meeting rooms are built in, and the site, database and brand belong to the owner.

## What EzyStudio really gives a site today

A site talks to EzyStudio with its Site Key. The routes below are the whole list we found.

| It gives | Proof (`ezystudio/apps/api/app/modules/…`) | We use it |
|---|---|---|
| Payments: prices, checkout, memberships | `site_payments/site_payments.route.ts:116-123` | Yes |
| Email: one, many, preview | `plugins/plugins.route.ts:109-112` | Yes |
| Meeting rooms and recordings | `meetings/meetings.route.ts:49-58` | Rooms yes, recordings no |
| Live updates | `realtime/realtime.route.ts:61-83` | No screen depends on it |
| Files | `site_files/site_files.route.ts:64-71` | Yes, for CSV |
| Video | `video/video.route.ts:74-80` | No need |
| Background jobs | `site_jobs/site_jobs.route.ts:55-56` | Yes |
| Account emails, email check, owner sign-in | `site_api/site_api.route.ts:47-55` | Yes |

A site also gets its own database, sign-in, a cache and a place for the owner's secret keys.

| It does not give | How we checked |
|---|---|
| Google, Outlook or any calendar | No file name in the repo has "calendar" or "outlook". Code search for Google Calendar and Microsoft Graph addresses: 0 results |
| Zoom, Google Meet, Teams | No Zoom file. `docs/agent/meetings.md:11-12` says to use the platform's own rooms |
| SMS or WhatsApp | No Twilio file. A site may call an SMS company itself with the owner's key (`docs/agent/security.md:297`) |
| CRM links, a safe place for people's Google logins, AI transcripts | Not in the module list, the plugins list or the routes |

The dashboard's plugin list is Storage, Meetings, Email, Realtime, Quiz and Promote (`apps/web/src/views/app/plugins/registry.jsx:137-243`).

**So the belief is half right.** Payments, email, rooms and jobs saved us a lot of work. But a site may *call* any public service. That is not the same as having the integration built.

## Can we use EzyCourse's Google?

**No.** Four facts from `ezycourse-v2/apps/api/internal/modules/`:

1. It is another product. Our site runs on EzyStudio and its key opens `/api/site/v1/…` there.
2. Even EzyCourse's own site key opens only file uploads (`website/sitekey/http.go:59`, `:67`). Its README says the key is "for storing files only" and "reads nobody's data" (`website/README.md:21`).
3. The school's Google routes need a signed-in staff member with settings rights (`integration/google/http.go:32-56`). The learner routes need a signed-in learner (`:113-157`), and only write to one new calendar.
4. It doesn't do the main job anyway. Its README says busy times from the calendar "are not built" (`integration/README.md:48`).

What we *can* reuse is knowledge. EzyCourse has a Google app that Google already verified for `calendar.events` (`docs/adr/0046`). The team has done this review once.

## Outside approvals

| Service | What the official page says | Time they publish |
|---|---|---|
| Google Calendar, one shared app | Needs a public home page, a privacy policy on the same domain, a proven domain and a demo video ([G1]). Until then people may see a warning, and there is a cap of 100 new users ([G2]). In "Testing", logins stop after 7 days ([G3]). | "up to 10 days" ([G1]) |
| Google, web address rule | The return address must match one on the app's list exactly ([G4]). Every customer site has its own address, so one shared app needs one central address at EzyStudio. | - |
| Microsoft calendars | A person can agree without an admin, and personal accounts work ([M1]). The publisher should be verified: some companies block unverified apps ([M2]). Calendly's own help says a Microsoft admin may need to approve ([C26]). | "in minutes" once the partner account is ready ([M2]) |
| Microsoft, for one company | The app can use its own secret, with no login stored per host. An admin must agree ([M3]). | - |
| Zoom, for all customers | Public and unlisted apps are reviewed for function, rules and security ([Z1]). | First answer within 5 working days ([Z2], an old post). Full time: not confirmed |
| Zoom, owner's own app | A private app needs no review, but only for people in the same Zoom account ([Z1], [Z3]). | - |
| SMS in the USA (Twilio) | The brand and each use must be registered and checked ([T1]). | Up to 5 working days for a normal case. A manual brand check takes 7 working days or more ([T1]) |

Each business that sends SMS probably needs its own registration. Not confirmed for our setup.

### Three ways to do calendars

| Way | Good | Bad |
|---|---|---|
| A. EzyStudio runs one Google app and one Microsoft app for all sites | One click for hosts, like Calendly. One review. | EzyStudio must build it, keep the logins safe and own the reviews |
| B. Each owner adds their own keys | This app can build it. No waiting for EzyStudio | Hard set-up for a small business. Host logins must be stored, which our rules don't allow today. (A company on Microsoft 365 can avoid that: see the approvals table) |
| C. Today's way: hosts share their Google calendar | Built. No logins stored | Google only, one calendar, manual steps, not tried for real |

**Recommendation: A**, with C until then. Calendly's one-click connect can't be matched by a template alone.

## Do not clone these

- **Name, logo, texts and look.** Calendly's terms give no right to its marks, and forbid copying its website ([C27]). Copying how a feature works, in our own words and design, is a different thing. Ask a lawyer before using "Calendly" in a listing.
- **150+ integrations.** That is the number Calendly gives ([C22]). Each one is its own project. Webhooks, an API and a Zapier app cover much of the need.
- **SAML, SCIM, domain control.** They serve companies with many seats. Our template is one site for one business.
- **Phone apps and extensions,** until EzyStudio's app builder is open to customers.
- **Callie and the pipeline.** Calendly marks CRM "Beta", and Callie is a limited release.

## Where "full clone" breaks rules we already wrote

| Rule | What it stops |
|---|---|
| `docs/EVERYDAY-BOOKING-CASES.md:5`: "Not a copy of Calendly" | The whole goal |
| Same file, `:133-141`, "Leave out": SMS, Zoom, Teams, CRMs, routing, polls, coupons, AI phone agent, phone apps, company sign-in | Rows 8, 27, 29, 34, 40, 48, 49, 66, 67, 72, 76 |
| `docs/agent/meetings.md:11-12`: no Zoom, Meet or Teams unless the owner clearly asks | Rows 27 to 30 |
| `docs/agent/security.md:105-107`: the app can't hold its own encryption keys | Storing host logins (rows 23, 24, 28, 35) |
| `docs/agent/security.md:64-66`: no outside scripts, no outside browser calls | Row 57 |
| `docs/agent/email.md:28-30`: an open form must not email an address nobody confirmed | Emailing guests (row 12). It also touches our own first email to a guest booker. Row 13 fixes that part |
| `AGENTS.md:221-222`: never write login code | Rows 76, 77 |

We may not edit `docs/agent/**` or `AGENTS.md`. If the platform team won't change a rule, that row stays out.

## Build order

Each phase can ship by itself. Start the approvals for phase 6 early, because we don't control how long they take.

| Phase | What | Rows | Size | Needs first |
|---|---|---|---|---|
| **0. Prove what we have** | Merge PR 2. Try one real paid booking, email, online meeting, phone and Google calendar | 23, 37 | S | A hosted site, a Google key |
| **1. Small booking gaps** | PR a: filled-in links, UTM tags, redirect details, policy text, fixed dates, locked time zone. PR b: email code, block a person, "I'm coming" button. PR c: holidays, popular times, book outside hours, book from a contact, times in an email | 11, 13-16, 18, 19, 22, 33, 44, 55, 58, 61 | 3 PRs | Nothing |
| **2. Embed and payment ease** | Finish booking inside the frame. Pay without an account | 37, 59 | M | Phase 1 (email code) |
| **3. More ways to meet** | Polls. One-off meetings. Mixed host groups | 5, 7, 8 | 3 PRs | Nothing |
| **4. Teams** | Groups and team page, then managed events, then routing forms | 48, 50-52 | L | Nothing |
| **5. Open doors** | API with keys, then Zapier, chat notices, AI assistants (MCP), delete by API | 63-65, 69, 75 | L | Nothing |
| **6. Calendars and video** | EzyStudio's connect service. Then Google one-click, Outlook, 6 calendars, Meet and Teams links. Zoom by its own path | 12, 23-29 | L | Decisions 2 and 3, and approvals |
| **7. Money** | Payment links, then packages, then coupons and invoices | 38-41 | L | Coupons and invoices need a platform change |
| **8. SMS** | Reminders by SMS, with the owner's own account | 34 | M | Decision 4 |
| **9. Contacts** | Own fields, lists, email to many, prompts | 36, 43, 45, 47 | L | Phase 1 |
| **10. Languages** | Booking page and emails | 17 | L | Decision 5. Do it earlier if early customers need it |

**Not in any phase:** rows 30, 35, 46, 49, 57, 66-68, 70-73 and 76-78. Add one when several owners ask, or when the platform gives the missing part.

**Best value first:** phases 0, 1 and 2, with phase 6 started beside them. Calendar connect is the biggest difference a host will feel.

## Decisions only the owner can make

1. **Full clone, or "everything a small business needs"?** The repo says the second. A yes to the first means changing the "Leave out" list. We suggest the second, plus calendars.
2. **Will EzyStudio build a shared calendar connection?** Without it, one-click Google and Outlook won't happen.
3. **Do you ask, in clear words, for Zoom, Meet and Teams?** The rules need that. The built-in rooms already cover video.
4. **SMS: yes or no?** Who pays, and does each owner register their own sender?
5. **Which languages, and when?**
6. **Notetaker and phone app:** wait for the platform, or drop them?
7. **Who owns the Google and Microsoft reviews** (company account, privacy page, demo video)?

## Old review: what still applies

From `ezycourse-v2/.claude/mama/calendar-collective-review/review.md`, checked by reading only:

- **Fixed in code:** old template version (B1), hidden folder (B2), refused emails (B3), owner's choice of payment provider (B4), no rebooking after a visit (H1), late payment without a seat check (H4).
- **Still open:** the first email goes to an address nobody confirmed (M3). No clean-up of the activity log was found (M6). Our brand name is still in calendar files (L2, `src/domain/ics.ts:20`, `src/lib/booking-calendar.ts:46`) and is the fallback name (`src/content/site.ts:12`).
- **Not checked:** the store's own check (`store-check.mjs`) was not run.

## Mistakes found in our other docs

- `CALENDLY-GAP-AUDIT.md:16-18` and `CALENDLY-PARITY-DESIGN.md:25` name the indexes `…_active_key`. They were dropped and replaced by `…_upcoming_key` (migrations `20261221140001` to `…04`). The comment at `prisma/schema.prisma:757` has the same mistake.
- `EVERYDAY-BOOKING-CASES.md:148` says no Calendly help page on booking for a client was found. There is one ([C5]).
- `CALENDLY-PARITY-DESIGN.md` says Google sync waits for decision 1. Sync was built another way, with a shared calendar and no stored logins.

## Not confirmed

- Whether sharing a Google calendar with a service account works for every host, and whether it can make Meet links.
- Google's official label for each calendar permission. The page we opened doesn't list it.
- Calendly's iCloud rule. The help page asked us to sign in.
- Plans marked "?" in the table.
- Coupons and invoices through the owner's own Stripe or PayPal. That may work without a platform change; we didn't study it.
- Zoom's full review time, Zapier's rules for publishing an app, and review rules at HubSpot, Salesforce and the browser stores. We didn't open those pages.
- Whether EzyStudio's app builder is on for live customers today. The code says "default off" (`docs/production-runbook.md:627`).
- Anything that needs a live test: payments, emails, meetings and calendar sync.

## Sources

All opened on 23 December 2026. Calendly help pages start with `https://calendly.com/help/`.

- C1 <https://calendly.com/pricing> · C2 `event-types-overview`, `teams-groups` · C3 `meeting-polls-overview` · C4 `sharing-booking`
- C5 `how-to-book-meetings-in-real-time` · C6 `how-to-require-email-verification-for-event-types` · C7 `how-to-block-someone-from-booking-with-you`
- C8 `event-type-editor-overview` · C9 `analytics-reporting`, `routing-forms` · C10 `availability`, <https://calendly.com/features> · C11 `video-conferencing`
- C12 `automations-overview` · C13 `how-to-reconfirm-meetings-with-automations` · C14 `sms-credit-limits` · C15 `opportunities-overview`
- C16 `contact-automations-overview` · C17 `routing-forms` · C18 `managed-events-overview` · C19 `teams-groups`, `tools-settings`
- C20 `calendly-analytics` · C21 `embed-options-overview` · C22 `other-integrations`, <https://calendly.com/integration> · C23 `callie`
- C24 `extensions` · C25 `payments-faq` · C26 `calendars` · C27 <https://calendly.com/legal/customer-terms-conditions>
- D1 <https://developer.calendly.com/api-docs/calendly-api/event-types/get-event-type.md> · D2 <https://developer.calendly.com/docs/webhooks/overview.md>
- D3 <https://developer.calendly.com/llms.txt>, <https://community.calendly.com/developer-faq-62/scheduling-api-post-invitees-and-webhooks-now-available-on-the-free-plan-6162> · D4 <https://developer.calendly.com/docs/mcp/supported-tools.md>
- G1 <https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification> · G2 <https://support.google.com/cloud/answer/7454865>
- G3 <https://developers.google.com/identity/protocols/oauth2> · G4 <https://developers.google.com/identity/protocols/oauth2/web-server>
- M1 <https://learn.microsoft.com/en-us/graph/permissions-reference> · M2 <https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview> · M3 <https://learn.microsoft.com/en-us/graph/auth-v2-service>
- Z1 <https://developers.zoom.us/docs/distribute/app-review-process/> · Z2 <https://developers.zoom.us/blog/how-long-does-app-review-take/> · Z3 <https://developers.zoom.us/docs/distribute/sharing-private-and-beta-apps/>
- T1 <https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/direct-standard-onboarding>
