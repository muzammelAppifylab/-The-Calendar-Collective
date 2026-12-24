# What Cal.com has that Calendly's list did not cover

Date: 23 December 2026. Our code: `feat/staff-booking`, commit `c05cde7`. Nothing was run; this is from reading code and Cal.com's own pages.
Read `CALENDLY-FULL-PARITY.md` first. Its 78 rows are not repeated here.

## The answer

We found **69** features that Calendly's 78 rows don't cover. We **have 5**, **partly have 16**, and **miss 48**.

Who can close the 64 gaps: this app alone **48** (three of them, 27, 55 and 56, wait for another row) · EzyStudio already gives the main part **2** · EzyStudio must build first **6** · outside account or approval **7** · does not fit us **1**. Of the 48, 30 are small, 14 medium and 4 large.

- **Most useful first:** approval before a booking is final (2), recurring bookings (1), waiting list (15), time off that sends clients to a colleague (17), ratings after a visit (52), questions that depend on an answer (8).
- **Watch out:** `EVERYDAY-BOOKING-CASES.md:138-139` says to leave out recurring bookings, waiting lists, routing forms and the AI phone agent. Rows 1, 15, 42, 55 and 56 need the owner to change that first.

## How to read the table

- **Us, Who, Size** mean the same as in the Calendly report. `App` = this app alone. `Platform` = EzyStudio already gives the main part. `Platform first` = EzyStudio must build something. `Outside` = needs an outside account or approval. S = part of a PR, M = one PR, L = several PRs.
- **Adds to:** the row in the Calendly report that it makes bigger. "-" = a new idea. "Row 34 there" also means that report.
- Short paths: `schema` = `prisma/schema.prisma`, `routes/` = `src/server/routes/`.

| # | Feature | Us | What we have, or what is missing | Adds to | Who | Size | Source |
|---|---|---|---|---|---|---|---|
| | **Booking** | | | | | | |
| 1 | Recurring booking: one form books a weekly, monthly or yearly series | Missing | A client may book again, one visit at a time (`schema:497`) | - | App | L | [link](https://cal.com/help/event-types/create-recurring) |
| 2 | Host must approve: always, on short notice, or only for free email addresses | Missing | No "waiting for approval" status (`schema:692`) | - | App | M | [link](https://cal.com/help/event-types/how-to-requires) |
| 3 | Approve each seat of a group session | Missing | Needs approval (2, above) first | 2 | App | S | [link](https://cal.com/help/event-types/offer-seats) |
| 4 | Client offers up to 10 times, host picks one | Missing | The client picks one free time only (`routes/bookings.ts:94`) | - | App | M | [link](https://cal.com/help/event-types/propose-multiple-times) |
| 5 | Instant meeting: "Connect now", first free host joins | Missing | Rooms and live updates exist on the platform, the flow does not | - | Platform | M | [link](https://cal.com/help/enterprise/instant-meetings) |
| 6 | Several services back to back in one booking | Missing | One service per booking (`schema:677`) | - | App | M | [link](https://cal.com/help/event-types/event-type-sequences) |
| 7 | Client joins hosts in the web address (`anna+brian`), or a link names some hosts of a group service | Missing | The pool is fixed on the service (`schema:658`) | 3 | App | M | [link](https://cal.com/help/event-types/dynamic), [link](https://cal.com/docs/features/selective-collective-hosts) |
| 8 | Follow-up questions shown only for some answers | Missing | Questions have no conditions (`schema:603`) | 10 | App | S | [link](https://cal.com/docs/features/conditional-booking-questions) |
| 9 | Allow or refuse email domains per service | Missing | No code | 14 | App | S | [link](https://cal.com/help/event-types/email-bookingq) |
| 10 | Limit how many upcoming bookings one client has | Partly | One or no limit, never "3" (`schema:497`) | - | App | S | [link](https://cal.com/help/event-types/booker-active-booking-limit) |
| 11 | Book with a phone number, no email | Partly | Staff can (`src/portal/screens/staff-booking.tsx:213`), clients can't (`src/pages/book/[slug].astro:219`). Confirming needs SMS (row 34 there) | 34 | Outside | M | [link](https://cal.com/help/event-types/create-phone-only-event-type) |
| 12 | Places: hide the real address until booked | Missing | An address the host typed is always shown (`src/lib/booking.ts:75`) | - | App | S | [link](https://cal.com/docs/features/custom-host-location) |
| 13 | Each rotating host has their own place or link | Missing | Places belong to the service (`schema:640`) | 4 | App | S | [link](https://cal.com/help/event-types/setup-location) |
| 14 | Hold a time for some minutes before it is booked | Partly | Only while a payment is open (`schema:703`) | - | App | S | [link](https://cal.com/docs/api-reference/v2/slots/reserve-a-slot) |
| 15 | Waiting list; a freed seat is offered to the next person. On Cal.com only for Events (16), not for normal links | Missing | A full time is just hidden (`src/server/slots.ts:384`) | 2 | App | M | [link](https://cal.com/docs/features/cal-events-waitlist) |
| 16 | Events: fixed date, sign-up page, agenda, co-hosts, guest messages, ticket and check-in | Missing | Only repeating group times (`schema:481`) | 2 | App | L | [link](https://cal.com/help/events/what-is-a-cal-event), [link](https://cal.com/help/events/manage-guests) |
| | **Availability** | | | | | | |
| 17 | Time off sends clients to a colleague, and shows the reason | Partly | Time off blocks times (`schema:892`). No colleague, the note stays private | 20 | App | S | [link](https://cal.com/help/availabilities/out-of-office) |
| 18 | Travel schedule: change time zone for a trip, then back | Missing | One zone per schedule (`schema:548`) | 20 | App | S | [link](https://cal.com/features/travel-schedule) |
| 19 | Extra time window for a team service, also in the client's own time zone | Missing | Hours count in the host's zone only | 20 | App | S | [link](https://cal.com/help/event-types/restriction-schedule) |
| 20 | Smart start times that fit around busy gaps | Missing | Fixed steps (`src/server/slots.ts:329`) | 20 | App | S | [link](https://cal.com/help/event-types/optimized-slots) |
| 21 | Limit total booked minutes, and limits per year | Partly | Counts per day, week, month (`schema:491`) | 21 | App | S | [link](https://cal.com/help/availabilities/troubleshoot-your-availability) |
| 22 | Limit per rotating host, shared by a chosen set of services | Partly | One limit per host over all services (`schema:878`) | 21 | App | M | [link](https://cal.com/help/event-types/round-robin) |
| 23 | "Why can't people book this time?" tool | Missing | No code | - | App | M | [link](https://cal.com/help/availabilities/troubleshoot-your-availability) |
| 24 | Email the owner when visitors find no free time | Missing | No code | - | App | S | [link](https://cal.com/help/event-types/managed-events) |
| 25 | Busy times or company holidays from a calendar feed (ICS link) | Missing | We make such files, never read them (`src/domain/ics.ts`) | 22, 23 | App | M | [link](https://cal.com/help/my-account/calendars-and-conferencing), [link](https://cal.com/help/availabilities/holidays) |
| 26 | Apple Calendar and other CalDAV calendars | Missing | Needs a stored password. Our security rule forbids that | 24 | Platform first | L | [link](https://cal.com/help/quick-start/calendar) |
| 27 | Choose which calendars block which service | Missing | One calendar per host (`schema:909`). After row 25 there | 25 | App | S | [link](https://cal.com/help/event-types/eventtype-specific-checking-for-conflicts) |
| 28 | Admin connects the whole team's calendars at once | Missing | Each host shares by hand (`routes/calendars.ts:25`). The company's Google or Microsoft admin must agree | 23, 24 | Outside | M | [link](https://cal.com/help/enterprise/delegation-credential) |
| | **Round robin** | | | | | | |
| 29 | Weights: one host gets 200%, another 50% | Partly | Priority 1 to 5 (`schema:663`) and equal share. No percent | 4 | App | S | [link](https://cal.com/help/event-types/round-robin) |
| 30 | Move a booking to another host; pick the host when staff book | Have | `routes/bookings.ts:2198`, `:2034` | 11 | - | - | [link](https://cal.com/help/bookings/book-any-time) |
| | **Managing bookings** | | | | | | |
| 31 | Host asks the client to choose a new time | Missing | Host can move, cancel or write a message (`routes/bookings.ts:112`, `:121`) | - | App | S | [link](https://cal.com/help/bookings/manage-a-booking) |
| 32 | Turn off cancelling or moving, each by itself | Partly | One cut-off for both, up to 30 days (`schema:500`) | 16 | App | S | [link](https://cal.com/help/event-types/disable-canceling-rescheduling) |
| 33 | Client moves a visit that has passed | Missing | Closed after the cut-off (`routes/bookings.ts:97`) | - | App | S | [link](https://cal.com/help/event-types/allow-rescheduling) |
| 34 | Add or remove guests after booking | Missing | Guests are written once, at booking (`routes/bookings.ts:676`) | 12 | App | S | [link](https://cal.com/help/bookings/manage-a-booking) |
| 35 | Act on many bookings at once | Partly | Cancel a whole group session only (`routes/bookings.ts:2501`) | - | App | M | [link](https://cal.com/help/bookings/bulk-actions) |
| 36 | Calendar view of bookings, drag to move | Partly | Month, week and day view; no drag (`src/portal/screens/booking-calendar.tsx:52`) | - | App | S | [link](https://cal.com/help/bookings/manage-a-booking) |
| 37 | No-show mark for each guest and for the host, with undo | Partly | The client only, with undo (`routes/bookings.ts:2435`, `:2462`) | - | App | S | [link](https://cal.com/help/bookings/manage-a-booking) |
| | **Messages** | | | | | | |
| 38 | Message flows with "only if" and branches | Missing | A rule has a trigger, a delay and a text (`schema:993`) | 32 | App | L | [link](https://cal.com/help/workflows/workflowsoverview) |
| 39 | Message a fixed address; more triggers (paid, asked, refused) | Partly | Only client or host, 7 triggers (`src/lib/automations.ts:12`, `:15`) | 32 | App | S | [link](https://cal.com/help/workflows/workflowsoverview) |
| 40 | Include booking answers in a message | Missing | 8 fixed tags (`src/lib/automations.ts:56`) | 32 | App | S | [link](https://cal.com/help/workflows/workflowsoverview) |
| 41 | WhatsApp reminders | Missing | No code | 34 | Outside | M | [link](https://cal.com/help/workflows/workflowsoverview) |
| 42 | AI phone agent: calls clients, answers and books | Missing | No code | 71 | Outside | L | [link](https://cal.com/help/cal-ai/cal-ai-help) |
| 43 | Own title and text in calendar invites | Partly | Fixed text (`src/server/calendar-sync.ts:276`, `src/domain/ics.ts:172`) | 12 | App | S | [link](https://cal.com/help/event-types/calendar-invites) |
| 44 | Reply address per service | Partly | One for the whole site (`src/server/booking-notices.ts:173`) | 31 | App | S | [link](https://cal.com/help/event-types/custom-reply-to) |
| 45 | Each host picks which notices they get, also in the browser | Missing | Switches exist per service for clients only (`schema:483`) | 31 | App | M | [link](https://cal.com/help/bookings/notification-preferences) |
| 46 | Monthly summary email | Missing | No code | 55 | App | S | [link](https://cal.com/help/my-account/general-settings) |
| | **Payments** | | | | | | |
| 47 | Card kept at booking; fee charged for a no-show or late cancel | Missing | Checkout only takes payment now | - | Platform first | L | [link](https://cal.com/features/no-show-fees), [link](https://cal.com/help/bookings/paid-bookings) |
| 48 | Refund by rule (always, never, before a day) | Missing | Staff refund by hand, then mark it (`routes/bookings.ts:2348`). The platform helper has no refund call | - | Platform first | M | [link](https://cal.com/help/bookings/paid-bookings) |
| 49 | A price for each length | Partly | A service can have several prices, not tied to its lengths (`schema:623`) | 37 | App | S | [link](https://cal.com/docs/features/event-type-pricing-and-add-ons) |
| 50 | Paid extras on the booking form | Missing | A checkout takes one ready-made price (`src/platform/payments.ts:342`) | 40 | Platform first | M | [link](https://cal.com/docs/features/event-type-pricing-and-add-ons) |
| 51 | "Pay at the location", with the amount due | Missing | A client who books a priced service always goes to checkout | 37 | App | S | [link](https://cal.com/docs/features/event-type-pricing-and-add-ons) |
| | **Reports and contacts** | | | | | | |
| 52 | Client rates the visit; average score and comments | Missing | No code | 55 | App | M | [link](https://cal.com/help/bookings/insights) |
| 53 | Import contacts, group them by company, favourites | Missing | Contacts come only from bookings (`routes/contacts.ts:20`) | 43 | App | M | [link](https://cal.com/help/contacts) |
| 54 | AI summary of a contact before the meeting | Missing | Needs an AI service | 42, 70 | Outside | M | [link](https://cal.com/docs/features/contact-briefings) |
| | **Routing** (needs routing forms, row 48 there) | | | | | | |
| 55 | Match clients to staff by skill, language or area, with fallback staff | Missing | No staff attributes, no forms | 48 | App | L | [link](https://cal.com/help/routing/routing-overview) |
| 56 | Checks: test run, why this host, route again, report a wrong match, form history | Missing | Same | 48 | App | M | [link](https://cal.com/help/insights/routing-availability), [link](https://cal.com/help/insights/wrong-assignment-reports) |
| | **Booking page** | | | | | | |
| 57 | Week and column views, chosen by the client; own first day of the week | Missing | Month only, week starts Monday (`src/lib/booking-picker.ts:103`) | - | App | M | [link](https://cal.com/help/quick-start/customization) |
| 58 | Light or dark page, banner per service | Partly | Theme only in the embed (`src/pages/embed/[slug].astro:54`); the page is light (`src/layouts/Base.astro:123`) | 60 | App | S | [link](https://cal.com/help/quick-start/customization), [link](https://cal.com/help/event-types/booking-page-banner) |
| 59 | 12 or 24 hour switch for clients | Have | `src/lib/booking-picker.ts:149` | - | - | - | [link](https://cal.com/help/enterprise/organization-profile-and-general) |
| 60 | Show seats left | Have | `src/lib/booking-picker.ts:576` | 2 | - | - | [link](https://cal.com/features/seats) |
| 61 | Own words for "Organizer", "Guest", "Event" | Missing | Words are in the code | 17 | App | S | [link](https://cal.com/help/enterprise/organization-profile-and-general) |
| 62 | Listing in a public marketplace (Discover, 15% fee on a new client) | Missing | Fits one shared service, not one site per business | - | - | - | [link](https://cal.com/help/discover/discover-overview) |
| | **Video** | | | | | | |
| 63 | Start a room without a booking; a fixed room per person or team | Missing | We make rooms for bookings only. The platform can make others; a fixed address would be our own page | - | Platform | S | [link](https://cal.com/help/event-types/cal-video-rooms) |
| 64 | Send people to a page after the call | Missing | The room belongs to the platform | - | Platform first | S | [link](https://cal.com/help/event-types/calvideo-advanced-settings) |
| | **Team, safety, moving in** | | | | | | |
| 65 | Admin signs in as a staff member to help them | Missing | Sign-in code belongs to the platform | - | Platform first | M | [link](https://cal.com/help/teams/impersonate-members) |
| 66 | Two-step sign-in | Have | `src/platform/auth/two-factor.ts` | - | - | - | [link](https://cal.com/help/security/two-factor-authentication) |
| 67 | Sign out of every device | Have | `src/platform/auth/routes.ts:69` | - | - | - | [link](https://cal.com/docs/features/sign-out-everywhere) |
| 68 | Import from Calendly or SavvyCal | Missing | Needs the owner's old account to agree | - | Outside | M | [link](https://cal.com/help/importing/import-from-calendly-and-savvycal) |
| 69 | Mac app: next meeting, notes, dictation | Missing | No code | 70, 72 | Outside | L | [link](https://cal.com/help/quick-start/companion-apps) |

## Dropped: same as a Calendly row, or only a small extra

- **Same:** private links with a use limit or end date (6, we have it), managed templates (50), fixed hosts and host groups (5), embed (59), book any time (11), holidays per country (22), date range in a link and time zone lock (18), prefilled links (19), UTM (58), MCP (64), blocklist (14), SSO and SCIM (76, 77), roles (53), audit log (54).
- **Small extras:** AI translation of pages and messages (17), tables of cancel reasons (55), report a booking as spam (14), Cal.ai in Slack or Telegram (71), more CRMs such as Attio and Close (66), Make and n8n (65), other analytics tools (57), routing by API (48), ready-made parts for other apps (63), HitPay and Bitcoin payments (37).

## Not confirmed

- **Seen only as a setting name in the public code**, no help page found: show only the first free time each day, show the client's own calendar on the booking page, share guest names in a group, always need a cancel reason, book again from a cancelled booking ([code](https://github.com/calcom/cal.diy/blob/main/packages/i18n/locales/en/common.json)). They are not counted.
- **Custom SMTP:** Cal.com's page says it is [not available now](https://cal.com/help/enterprise/custom-smtp). Left out.
- **Waiting list on normal booking links:** we found it only for Events.
- **In-call tools** (captions, noise removal, blurred background): Cal Video has them. We did not check if EzyStudio's rooms do.
- **App store pages** for single apps (HitPay, WhatsApp, Alby, Apple Calendar, ICS) gave "not found" at the addresses we tried. We used help pages instead.
- **Plans:** some features need a paid plan, an organization or a request to support. We did not list the plan for each row.
- **The public repository** `calcom/cal.com` now opens as `calcom/cal.diy`. Its code may differ from the paid service.
