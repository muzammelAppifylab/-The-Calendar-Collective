# Feature list: Calendly + Cal.com, and what EzyStudio supports

This is the one list we follow. Checked on 23 December 2026 by reading code and official pages. **Nothing was run live.**

- Template: `main` at `c793c2a` (PR 2 is merged).
- EzyStudio: `main` at `79adab47`.

## The count

| | Features | What we do |
|---|---|---|
| Already in the template | 23 | Nothing |
| **EzyStudio supports it** | 86 | Build in the template now (Part 2) |
| **Needs the owner's own outside account** | 16 | EzyStudio allows the call. Build when we want it (Part 3) |
| **EzyStudio doesn't fully support it** | 18 | Bring to EzyStudio first, then update the template (Part 4) |
| Leave out | 4 | Not a fit (Part 5) |
| **All** | **147** | |

"Supports" means EzyStudio already gives what the feature needs (database, email, jobs, payments, rooms, files, live updates). We still have to build the feature.

**How to follow it:** put `x` in the box only when the feature is merged, tested and tried on a real site.
**IDs:** `C12` is row 12 in [CALENDLY-FULL-PARITY.md](CALENDLY-FULL-PARITY.md). `K12` is row 12 in [CALCOM-EXTRA-FEATURES.md](CALCOM-EXTRA-FEATURES.md). Those files have the source links.
**Size:** S = part of a PR, M = one PR, L = several PRs.

## Part 1. Already in the template (23)

| ID | Feature |
|---|---|
| C1 | One-to-one |
| C2 | Group (many clients, one time) |
| C3 | Collective (all hosts together) |
| C4 | Round robin, by free time or equal share |
| C6 | Single-use links |
| C9 | Several lengths, own link name, secret events |
| C10 | Questions on the booking form |
| C20 | Hours, schedules, gaps, notice, special days |
| C21 | Limits per day, week, month |
| C31 | Emails: booked, moved, cancelled |
| C32 | Reminders and follow-ups with own text |
| C42 | Contact profiles with history |
| C53 | Users and roles |
| C54 | Audit log |
| C56 | CSV download |
| C60 | Own logo and colours, no Calendly name |
| C62 | Webhooks |
| C74 | Delete a client's data |
| K30 | Move a booking to another host; pick the host when staff book |
| K59 | 12 or 24 hour switch for clients |
| K60 | Show seats left |
| K66 | Two-step sign-in |
| K67 | Sign out of every device |

These are in the code. Before we sell them as working, try one real paid booking, email, online meeting and Google calendar.

## Part 2. EzyStudio supports it: build now (86)

49 small, 27 medium, 10 large. The groups are our suggested order. Only "After ..." is a real dependency.

### B1. Links and booking page (11)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C19 | Links with the client's name filled in | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | C58 | Campaign (UTM) tags saved on the booking | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | C61 | Own thank-you page with booking details passed on | Partly | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | C18 | Fixed date range, and a locked time zone | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | C16 | Own cancellation policy text | Partly | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | K8 | Questions that show only after a certain answer | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | K9 | Allow or refuse email domains per service | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | K12 | Hide the address until the client has booked | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | K43 | Own title and text in calendar entries | Partly | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | K58 | Dark booking page, and a banner per service | Partly | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |
| [ ] | K61 | Own words for "Organizer", "Guest", "Event" | Missing | S | Built on `feat/links-and-booking-page`, not merged or tried on a real site yet |

### B2. Safer and easier booking (9)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C13 | Client proves their email with a code | Missing | S | Built on `feat/safer-booking`, not merged or tried on a real site yet. As "Clients sign in to book" (an account's email is checked by a code); a code to an unknown address: Open questions, 1 |
| [ ] | C14 | Block a person from booking | Missing | S | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | C33 | "Yes, I'm coming" button | Missing | S | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | C37 | Pay without making an account | Partly | S | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | C59 | Finish the booking inside the embed | Partly | M | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | K2 | Host must approve a booking | Missing | M | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | K3 | Host approves each seat in a group | Missing | S | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | K4 | Client offers several times, host picks one | Missing | M | Built on `feat/safer-booking`, not merged or tried on a real site yet |
| [ ] | K14 | Hold a time while the client fills in the form | Partly | S | Built on `feat/safer-booking`, not merged or tried on a real site yet |

### B3. Host and staff tools (13)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C7 | One-off meeting with its own length and place | Partly | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | C11 | Staff book outside working hours | Partly | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | C15 | Offer times inside an email | Missing | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | C44 | Book straight from a contact | Missing | S | Built on `feat/contacts-crm`, not merged or tried on a real site yet |
| [ ] | K10 | Limit how many upcoming bookings one client has | Partly | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K24 | Tell the owner when visitors find no free time | Missing | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K31 | Ask the client to choose a new time | Missing | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K32 | Turn off cancelling or moving, each by itself | Partly | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K33 | Let a client move a visit that has passed | Missing | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K34 | Add or remove guests after booking | Missing | S | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K35 | Act on many bookings at once | Partly | M | Built on `feat/host-tools`, not merged or tried on a real site yet |
| [ ] | K36 | Drag a booking to a new time in the calendar | Partly | S | Built on `feat/calendar-views`, not merged or tried on a real site yet |
| [ ] | K37 | No-show mark for each guest and for the host | Partly | S | Built on `feat/host-tools`, not merged or tried on a real site yet |

### B4. Time, limits and calendars (12)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C22 | Holiday list per country | Partly | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | C25 | Several calendars per host | Missing | M | Built on `feat/time-and-calendars`, not merged or tried on a real site yet; not tried on a real Google calendar |
| [ ] | C26 | Deleting the calendar entry cancels the booking | Missing | M | Built on `feat/time-and-calendars`, not merged or tried on a real site yet; not tried on a real Google calendar |
| [ ] | K17 | Time off sends clients to a colleague | Partly | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K18 | Travel schedule: another time zone for a trip | Missing | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K19 | Extra time window for a team service | Missing | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K20 | Start times that fit around busy gaps | Missing | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K21 | Limit total minutes, and limits per year | Partly | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K22 | Limit per host for a chosen set of services | Partly | M | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K23 | "Why can't people book this time?" tool | Missing | M | Built on `feat/time-and-calendars`, not merged or tried on a real site yet |
| [ ] | K25 | Read busy times from a calendar link (ICS) | Missing | M | Built on `feat/time-and-calendars`, not merged or tried on a real site yet; tested with files in each company's format, not with a real link |
| [ ] | K27 | Choose which calendars block which service | Missing | S | Built on `feat/time-and-calendars`, not merged or tried on a real site yet; not tried on a real Google calendar |

### B5. New ways to book (11)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C5 | One fixed host plus one rotating host | Missing | M | Built on `feat/recurring-and-teams`, not merged or tried on a real site yet |
| [ ] | C8 | Meeting polls | Missing | M | Built on `feat/polls-waitlist-events`, not merged or tried on a real site yet |
| [ ] | K1 | Recurring bookings (weekly, monthly) | Missing | L | Built on `feat/recurring-and-teams`, not merged or tried on a real site yet |
| [ ] | K5 | Instant meeting: "Connect now" | Missing | M | Built on `feat/polls-waitlist-events`, not merged or tried on a real site yet; the pages ask every few seconds, they don't use live updates |
| [ ] | K6 | Several services back to back in one booking | Missing | M | Built on `feat/recurring-and-teams`, not merged or tried on a real site yet |
| [ ] | K7 | Client chooses several hosts in one link | Missing | M | Built on `feat/recurring-and-teams`, not merged or tried on a real site yet |
| [ ] | K13 | Each rotating host has their own place or link | Missing | S | Built on `feat/recurring-and-teams`, not merged or tried on a real site yet |
| [ ] | K15 | Waiting list | Missing | M | Built on `feat/polls-waitlist-events`, not merged or tried on a real site yet |
| [ ] | K16 | Events with a sign-up page, agenda and tickets | Missing | L | Built on `feat/events`, not merged or tried on a real site yet |
| [ ] | K29 | Give one host more bookings than another, by percent | Partly | S | Built on `feat/recurring-and-teams`, not merged or tried on a real site yet |
| [ ] | K63 | A room without a booking | Missing | S | Built on `feat/polls-waitlist-events`, not merged or tried on a real site yet; a real room needs the owner's meetings package |

### B6. Messages (9)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C36 | Remind people who didn't finish booking | Missing | M | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | C45 | Email many contacts | Partly | M | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | C47 | Automatic messages for contacts | Missing | M | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | K38 | Message flows with "only if" steps | Missing | L | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | K39 | More triggers, and a fixed address | Partly | S | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | K40 | Put booking answers in a message | Missing | S | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | K44 | Reply address per service | Partly | S | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | K45 | Each host picks which notices they get | Missing | M | Built on `feat/messages`, not merged or tried on a real site yet |
| [ ] | K46 | Monthly summary email | Missing | S | Built on `feat/messages`, not merged or tried on a real site yet |

### B7. Money that works today (4)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C38 | Payment links for other work | Missing | S | Built on `feat/money-and-ratings`, not merged or tried on a real site yet |
| [ ] | C39 | Packages of prepaid sessions | Missing | M | Built on `feat/money-and-ratings`, not merged or tried on a real site yet |
| [ ] | K49 | A price for each length | Partly | S | Built on `feat/money-and-ratings`, not merged or tried on a real site yet |
| [ ] | K51 | "Pay at the location" | Missing | S | Built on `feat/money-and-ratings`, not merged or tried on a real site yet |

### B8. Teams and routing (6)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C48 | Routing forms | Missing | L | Built on `feat/teams-and-routing`, not merged or tried on a real site yet |
| [ ] | C50 | Managed events: an admin template with locked parts | Missing | L | Built on `feat/teams-and-routing`, not merged or tried on a real site yet |
| [ ] | C51 | Groups with their own admins | Missing | M | Built on `feat/teams-and-routing`, not merged or tried on a real site yet |
| [ ] | C52 | Team page | Partly | S | Built on `feat/teams-and-routing`, not merged or tried on a real site yet |
| [ ] | K55 | Match a client to staff by skill or language | Missing | L | Built on `feat/teams-and-routing`, not merged or tried on a real site yet |
| [ ] | K56 | Routing checks and history | Missing | M | Built on `feat/teams-and-routing`, not merged or tried on a real site yet |

### B9. Contacts and reports (5)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C43 | Own fields, lists and reminders on a contact | Partly | M | Built on `feat/contacts-crm`, not merged or tried on a real site yet |
| [ ] | C46 | Opportunities pipeline | Missing | L | Built on `feat/contacts-crm`, not merged or tried on a real site yet |
| [ ] | C55 | Popular times in the reports | Partly | S | Built on `feat/calendar-views`, not merged or tried on a real site yet |
| [ ] | K52 | Client rates the visit | Missing | M | Built on `feat/money-and-ratings`, not merged or tried on a real site yet |
| [ ] | K53 | Import contacts, group them by company | Missing | M | Built on `feat/contacts-crm`, not merged or tried on a real site yet |

### B10. API and AI assistants (3)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C63 | Public API with keys | Missing | L | Built on `feat/public-api`, not merged or tried on a real site yet |
| [ ] | C64 | AI assistants can book (MCP) | Missing | M | Built on `feat/public-api`, not merged or tried on a real site yet |
| [ ] | C75 | Delete a client's data by API | Missing | S | Built on `feat/public-api`, not merged or tried on a real site yet |

### B11. Languages and views (2)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C17 | Booking page and emails in other languages | Missing | L | Built on `feat/languages`, not merged or tried on a real site yet. English, Spanish, Arabic, French, German, Brazilian Portuguese, Italian, Dutch and Bangla, machine-made: a speaker should read them. Every page and email for clients but "My bookings" and the account. The owner writes their own texts in each language and can correct a translation (`docs/LANGUAGES.md`) |
| [ ] | K57 | Week and column views, own first day of the week | Missing | M | Built on `feat/calendar-views`, not merged or tried on a real site yet |

### B12. Phone app (1)

| Done | ID | Feature | Today | Size | Note |
|---|---|---|---|---|---|
| [ ] | C72 | iPhone and Android app | Missing | L | Studio's app builder, a paid add-on. See Open questions, 2 |

## Part 3. Needs the owner's own outside account (16)

EzyStudio lets a site call other companies, with the owner's key on the Secrets page. The owner pays that company. EzyStudio doesn't support or watch these.
**"Checked"** means we read the company's own page. Anything "not checked" must be checked before we build it.

| Done | ID | Feature | Owner needs | Size | Did we check the company's page? |
|---|---|---|---|---|---|
| [ ] | C34 | SMS | A Twilio (or similar) account | M | Checked |
| [ ] | K11 | Book with a phone number, no email | Same as SMS | M | Checked |
| [ ] | C27 | Zoom links | A Zoom account. Works for one Zoom account per site | M | Partly: sign-in checked, the "make a meeting" call not |
| [ ] | C69 | Notices in Slack or Teams chat | A Slack webhook link | S | Slack checked, Teams chat not |
| [ ] | K41 | WhatsApp reminders | WhatsApp Business. Reminders need approved templates | M | Checked |
| [ ] | C65 | Zapier | A Zapier account. Our webhooks can feed other tools | M | Not checked |
| [ ] | C66 | HubSpot and Mailchimp | An account there | L | HubSpot: the old way closed on 26 Oct 2026. Mailchimp not checked |
| [ ] | C67 | Salesforce, Marketo, Pardot | An account there | L | Not checked |
| [ ] | C68 | Microsoft Dynamics, Power Automate | An account there | L | Not checked |
| [ ] | C49 | Route by HubSpot or Salesforce owner | An account there. After C48 | L | Not checked |
| [ ] | C30 | Webex and GoTo Meeting links | An account there | M | Not checked |
| [ ] | C71 | AI helper | An AI company's key | L | Studio allows the call. Not designed |
| [ ] | K54 | AI summary of a contact | An AI company's key | M | Studio allows the call. Not designed |
| [ ] | K42 | AI phone agent | A phone AI company | L | Not checked |
| [ ] | K28 | Connect the whole team's calendars at once | The company's Google or Microsoft admin | M | Google and Microsoft both offer it |
| [ ] | K68 | Import from Calendly | The owner's Calendly account | M | Not checked |

For Zoom, Meet, Teams, Webex and GoTo links, `docs/agent/meetings.md` says to build them only when the owner asks in clear words.

## Part 4. Bring to EzyStudio first (18)

Six jobs for the EzyStudio team. After each one, we update the template.

### S1. Calendar connection (6)

EzyStudio runs one Google app and one Microsoft app for all sites, and keeps the logins safe.

| Done in Studio | Done in template | ID | Feature | What is possible today without it |
|---|---|---|---|---|
| [ ] | [ ] | C23 | Google Calendar in one click | Yes, by hand: the host shares one calendar. Never tried on a real calendar |
| [ ] | [ ] | C24 | Outlook and Microsoft 365 | Only for one company on Microsoft 365, with its own key. Not built |
| [ ] | [ ] | C28 | Google Meet links | Host pastes a link |
| [ ] | [ ] | C29 | Microsoft Teams links | Host pastes a link. One company could use its own key. Not built |
| [ ] | [ ] | C35 | Send from the host's own Gmail or Outlook | No. Studio can send from the business's own domain |
| [ ] | [ ] | K26 | Apple and other calendars (CalDAV) | No |

### S2. Email with an invite (1)

Let a site attach a calendar invite, and decide if guests may be emailed.

| Done in Studio | Done in template | ID | Feature | What is possible today without it |
|---|---|---|---|---|
| [ ] | [ ] | C12 | Real calendar invites for clients and guests | A link to the calendar file. Guests are never emailed, by Studio's rule |

### S3. Built-in payments (5)

Let a site charge a changed amount, refund, save a card and make an invoice.

| Done in Studio | Done in template | ID | Feature | What is possible today without it |
|---|---|---|---|---|
| [ ] | [ ] | C40 | Coupons | Not built. We can build it for owners with their own Stripe, Ezypay or PayPal account |
| [ ] | [ ] | K50 | Paid extras on the booking form | Not built. Same as coupons |
| [ ] | [ ] | K48 | Refund by rule | Not built. We can build it for the owner's own Stripe or PayPal |
| [ ] | [ ] | K47 | No-show fee on a saved card | Not built. We can build it for the owner's own Stripe |
| [ ] | [ ] | C41 | Invoices | Not built. We can build it for the owner's own Stripe |

### S4. Meeting rooms (2)

Transcripts, and a page to open after the call.

| Done in Studio | Done in template | ID | Feature | What is possible today without it |
|---|---|---|---|---|
| [ ] | [ ] | C70 | Notetaker: recording, transcript, recap | Studio records. No transcript |
| [ ] | [ ] | K64 | Send people to a page after the call | No |

### S5. Tracking scripts (1)

Today's rules block scripts from other companies.

| Done in Studio | Done in template | ID | Feature | What is possible today without it |
|---|---|---|---|---|
| [ ] | [ ] | C57 | Google Analytics and Meta Pixel | Only partly: Google says server-only gives "partial reporting" |

### S6. Sign-in (3)

Sign-in code belongs to Studio, so a site may not write it.

| Done in Studio | Done in template | ID | Feature | What is possible today without it |
|---|---|---|---|---|
| [ ] | [ ] | C76 | Company sign-in (SAML) | No |
| [ ] | [ ] | C77 | Automatic staff accounts (SCIM) | No |
| [ ] | [ ] | K65 | Admin signs in as a staff member to help | No |

**Suggested order:** S1 first. Google's review is published as "up to 10 days", and hosts will feel this one most. Then S3 and S2.

## Part 5. Leave out

| ID | Feature | Why |
|---|---|---|
| C73 | Browser extensions and Outlook add-in | A separate product for each browser store |
| C78 | Domain control | For one big shared service, not one site per business |
| K62 | Public marketplace of hosts | Same reason |
| K69 | Mac app | A separate desktop product |

## Proof: what EzyStudio gives a site

Paths are in the `AppifyLab/ezystudio` repo, under `apps/api/app/modules/` unless they start with another folder.

| Question | Answer | Where |
|---|---|---|
| Payments? | Yes: ready-made prices, checkout, memberships. A site can't refund, or make a price on the live site | `site_payments/site_payments.route.ts:127-139`, `docs/site-payments.md` |
| Email? | Yes: one, many, templates, reply address, send later. No attachments | `plugins/plugins.route.ts:189-192`, `plugins/email_relay.validator.ts` |
| Meeting rooms? | Yes, with recording. No transcript, and no setting for a page after the call | `meetings/meetings.route.ts:77-89`, `meetings/*.validator.ts` |
| Live updates? | Yes. Our template doesn't use them yet | `realtime/realtime.route.ts:73-81` |
| Files, video, background jobs? | Yes | `site_files`, `video`, `site_jobs` route files |
| Can a site call other companies? | Yes, any public address, with no permission per site | `apps/edge/README.md:153`, `apps/edge/src/egress.ts`, `apps/edge/test/outbound.test.ts:74-90` |
| Google, Outlook, Zoom, Meet, Teams, SMS or CRM connection? | None found. The matches are demo data, marketing and help text, tests and lists of blocked names | Word search over `apps`, `packages`, `templates`, `docs` |
| Phone app builder? | Yes, a paid add-on open to every plan. The production setting is `true` since 5 December 2026 | `mobile_apps/mobile_apps_flag.ts`, GitHub setting `PROD_MOBILE_APPS_ENABLED` |

**Old pages in EzyStudio's docs. Don't trust these:**

- `docs/background-jobs.md` says a site can't call an SMS or payment company. The code allows it.
- `docs/modules.md` and the runbook say phone apps are off in production. The setting is on.

## Open questions

1. **Email code (C13).** `docs/agent/email.md` says an open form must not email an address nobody confirmed. A code goes to exactly such an address. Our booking confirmation to guest bookers already does too. EzyStudio should say yes or no.
2. **Phone app (C72).** We didn't open the live dashboard. iPhone builds have a separate switch that we can't see from the code.
3. **Google Calendar.** Our sync was never tried on a real calendar. Do this before B4.
4. **Zoom.** Zoom's page for making a meeting didn't open, so that step isn't confirmed.
5. **Old rule in our docs.** `EVERYDAY-BOOKING-CASES.md` said "Not a copy of Calendly" and had a "Leave out" list. Changed with the first PR; this list is the one to follow.
6. **Five Cal.com settings** were seen only as names in its public code. They are not in the 147.
