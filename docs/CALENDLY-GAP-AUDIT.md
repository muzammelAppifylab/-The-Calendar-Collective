# Calendar Collective vs Calendly: feature gap audit

Date: 2026-12-17 · Branch audited: `upgrade-0.10.24` (template 0.10.24)
Method: read the schema (`prisma/schema.prisma`), every Site API route (`src/server/routes/`),
slot engine (`src/server/slots.ts`), emails (`src/server/booking-notices.ts`), public pages
(`src/pages/book/`, `src/pages/embed/`) and dashboard screens (`src/portal/screens/`), then
compared with Calendly's published feature set (Free → Enterprise).

Legend: ✅ have it · 🟡 partial · ❌ missing

**Update 2026-12-21.** The tables below are the 2026-12-17 snapshot. Built since (docs/CALENDLY-PARITY-DESIGN.md
phase 2, docs/API.md has each): collective and round-robin appointments, single-use links, reusable availability
schedules, max bookings per day / week / month, host time off, several locations the invitee picks from, host
pages, invitee guests, a typed cancellation reason, the cancel/reschedule cutoff per appointment
(`cancelCutoffMin`, default 4 h), contacts with host notes, CSV export of bookings and contacts, outgoing
webhooks. Read those rows as ✅. The "one booking per email" rule (§ last) exists: partial unique indexes
`bookings_appointment_user_active_key` / `bookings_appointment_email_active_key` on live bookings (migration
`20261102103802`, raw SQL only, so not in `schema.prisma`'s attributes).

---

## 1. What the app already does well

| Area | What exists |
| --- | --- |
| Event types | One-to-one (`capacity = 1`), group slots (`capacity > 1`), Magic Slot (embed-only type), Draft / Live status, colour tag |
| Availability | Weekly hours + date overrides per appointment, own time zone, buffers before/after, minimum notice, booking window (days), start-time increment (`slotStepMin`) |
| Conflicts | A host's bookings across ALL their appointments block each other (buffers included), with a lock so two people can't take the same slot |
| Booking page | `/book/<slug>/`: month calendar, live slots, visitor time zone detection, guest or signed-in booking, custom redirect after booking |
| Invitee form | 11 question kinds (text, long text, email, phone, number, date, URL, select, radio, checkboxes, checkbox), required flag, ordering |
| Payments | Paid appointments (one or more prices), checkout, unpaid holds released after timeout, "Refund owed" flag on cancelled paid bookings, idempotent booking |
| Invitee self-service | Manage link (`/book/manage/<token>/`): cancel and reschedule, 4-hour cutoff |
| Notifications | Confirmation, cancelled, rescheduled, no-show and one reminder (optional copy to host), sent by background jobs with retries |
| Add to calendar | Google, Outlook and `.ics` buttons on the confirmation screen |
| Embeds | Inline iframe and floating "Book a time" pill (`/embed.js`), accent + theme options |
| Admin | Bookings list (Upcoming / Today / Week / Month / range, search, type/status filters), calendar view, mark no-show, host cancel, overview tiles, users, roles & permissions, invites, activity log, 2-step sign-in |

That covers roughly Calendly's **Free + part of Standard** tier.

---

## 2. Feature-by-feature comparison

### Scheduling & event types
| Calendly feature | Us | Notes |
| --- | --- | --- |
| One-on-one events | ✅ | |
| Group events (many invitees, one slot) | ✅ | `capacity` |
| **Collective events** (needs ALL chosen hosts free) | ❌ | One `hostId` per appointment |
| **Round robin** (rotate between hosts, by availability or equal distribution) | ❌ | Biggest team gap |
| **One-off meetings / single-use links** | ❌ | Every link is permanent and public once Live |
| **Meeting polls** (invitees vote on times) | ❌ | |
| **Secret / unlisted event types** | 🟡 | No public listing page exists, so effectively all are "secret"; no explicit toggle |
| Duplicate an event type | ❌ | Not found in the appointments screen |
| Managed events / admin templates (locked fields pushed to team) | ❌ | |

### Availability
| Calendly feature | Us | Notes |
| --- | --- | --- |
| Weekly hours, date-specific hours, buffers, min notice, date range, increments | ✅ | |
| **Reusable availability schedules** ("Working hours", "Summer hours") shared across event types | ❌ | Hours are stored per appointment; changing your hours = edit every appointment |
| **Max bookings per day / per week** | ❌ | No daily limit field |
| Host-level time off / holidays across all events | ❌ | Overrides are per appointment only |
| Time zone lock (show in-person events in venue's zone) | 🟡 | Visitor zone is auto-detected; no "lock" option |

### Calendar & conferencing integrations (the most important gap)
| Calendly feature | Us | Notes |
| --- | --- | --- |
| **Connect Google / Outlook / iCloud / Exchange calendars and check them for conflicts** | ❌ | Only bookings made in this app block time. A host's real meetings elsewhere are invisible → double bookings |
| **Write the booking into the host's calendar automatically** | ❌ | Host gets an email only |
| **Auto-generated Zoom / Google Meet / Teams / Webex links** | ❌ | Host pastes one fixed `meetingUrl`; every invitee gets the same link |
| Multiple location options, invitee picks (Zoom OR phone OR in person) | ❌ | One location kind per appointment |
| Phone call location (host calls / invitee calls), invitee phone number | 🟡 | Possible only as a custom phone question |
| `.ics` attached to confirmation emails | ❌ | Add-to-calendar only on the confirmation page; email has no invite, so the event never lands in the invitee's calendar automatically |

### Booking page & invitee experience
| Calendly feature | Us | Notes |
| --- | --- | --- |
| **Personal landing page listing all of a host's event types** (`calendly.com/<name>`) | ❌ | Only one page per appointment; no host profile/team page |
| Branding: logo, colours, remove "Powered by" | 🟡 | Site theme + embed accent; no per-host logo/avatar upload, embed shows "Booked with The Calendar Collective" |
| Invitee adds guests (extra emails) | ❌ | |
| Pre-fill form from URL (`?name=&email=`), UTM tracking | ❌ | |
| Pass invitee data to redirect URL | ❌ | Redirect exists, without parameters |
| Cancellation reason from invitee | ❌ | `cancelReason` is only `invitee`/`host`/payment |
| Configurable cancel/reschedule cutoff and policy text | 🟡 | Fixed 4 h, site-wide constant |
| Booking page in other languages | ❌ | English only |
| Reconfirmation emails | ❌ | |

### Notifications & workflows
| Calendly feature | Us | Notes |
| --- | --- | --- |
| Confirmation / cancel / reschedule emails | ✅ | |
| Reminder emails | 🟡 | ONE reminder per appointment; Calendly allows several (e.g. 24 h + 1 h) |
| **Workflows**: custom email templates, follow-up / thank-you after the meeting, triggers before/after | ❌ | Email text is fixed in code |
| **SMS reminders** (invitee and host) | ❌ | |
| Host notification preferences | 🟡 | Per-appointment switches only |

### Payments
| Calendly feature | Us | Notes |
| --- | --- | --- |
| Collect payment at booking (Stripe, PayPal) | ✅ | Built-in checkout |
| Owner picks their own Stripe / PayPal / Ezypay | ✅ | Dashboard **Payments** (`site:payments:manage`): the built-in payments, or the owner's own Ezypay, Stripe or PayPal (only one whose keys are set), its prices, and the webhook address; the booking page pays at the picked provider (`docs/API.md`, Owner: payments) |
| Automatic refunds on cancel | ❌ | Manual: "Refund owed" flag only |
| Coupons / discounts | ❌ | |

### Team & admin
| Calendly feature | Us | Notes |
| --- | --- | --- |
| Users, roles, permissions, invites | ✅ | Stronger than Calendly's fixed roles |
| Teams / departments with their own pages | ❌ | |
| SSO (SAML), SCIM, domain control | ❌ | Enterprise-only in Calendly; low priority |
| Audit log | ✅ | Activity screen |

### Insights, CRM & developer
| Calendly feature | Us | Notes |
| --- | --- | --- |
| **Analytics**: booked vs cancelled, popular event types, busiest days/hours, per-host | 🟡 | Overview has a few tiles only |
| **Contacts / invitee history** (all meetings with one person, notes) | ❌ | Bookings are not grouped per person; no meeting notes field |
| Export bookings (CSV) | ❌ | |
| **Webhooks** (invitee.created / canceled) | ❌ | |
| Public REST API | ❌ | Site API is internal only |
| Zapier / HubSpot / Salesforce / Mailchimp integrations | ❌ | Need webhooks first |
| Routing forms (qualify, then send to the right event/host) | ❌ | |
| Google Analytics / Meta Pixel events on booking | ❌ | |
| Mobile app, browser extension, Outlook add-in | ❌ | Out of scope for a web app; the dashboard should at least work well on mobile |

---

## 2b. Integrations: the full list

Today the app has **no outside integrations** except the built-in checkout and the add-to-calendar
buttons (Google / Outlook / `.ics` links, which are not a sync). Everything below is missing.

| Group | Calendly integrates with | Us | Priority |
| --- | --- | --- | --- |
| Calendars (conflict check + write events) | Google Calendar, Outlook / Microsoft 365, Exchange, iCloud | ❌ | **P0** (Google, Outlook) · P1 (iCloud, Exchange) |
| Video conferencing (unique link per booking) | Google Meet, Zoom, Microsoft Teams, Webex, GoTo Meeting | ❌ (one fixed link pasted by the host) | **P0** (Meet, Zoom) · P1 (Teams) · P2 (Webex, GoTo) |
| Payments | Stripe, PayPal | 🟡 built-in checkout; owner can't connect their own account | **P0** for the store listing (owner's Stripe / PayPal / Ezypay) |
| Automation | Zapier, Make, Power Automate, webhooks | ❌ | **P1** (webhooks first; Zapier app on top) |
| CRM | Salesforce, HubSpot, Pipedrive, Dynamics 365 | ❌ | P1 (HubSpot), P2 (others); webhooks cover the rest |
| Email marketing | Mailchimp, ActiveCampaign, Marketo, Pardot | ❌ | P2 (EzyCourse email marketing is the natural first one) |
| Messaging / team | Slack, Microsoft Teams chat notifications | ❌ | P2 |
| Analytics & ads | Google Analytics 4, Google Tag Manager, Meta Pixel, LinkedIn Insight | ❌ | P1 (GA4 + Meta Pixel events on booking) |
| Embed on websites | WordPress, Wix, Squarespace, Webflow plugins | 🟡 inline + pill embed code works on any site; no plugins | P2 |
| Productivity add-ons | Chrome extension, Gmail add-on, Outlook add-in, LinkedIn messaging | ❌ | P2 |
| Sales calls | Gong, Intercom, Drift, Typeform, Qualified | ❌ | P2 (routing forms first) |
| Identity | SAML SSO (Okta, Azure AD), SCIM | ❌ | P2 |
| SMS | Built-in SMS reminders (Twilio-like) | ❌ | P2 |
| Own ecosystem | — | ❌ No link to EzyCourse (sell a course + booking, students book coaching) or EzyStage (webinars) | **P1**: this is our advantage over Calendly |

**Build order:** Google Calendar + Meet (one OAuth covers both) → Outlook + Teams (one Microsoft OAuth) →
Zoom → owner's own payment accounts → webhooks → GA4 / Pixel → Zapier → HubSpot → the rest.
All of these call public APIs with keys from `config.ownerSecret`; per-host OAuth tokens are stored
encrypted in our own table and refreshed by background jobs.

---

## 3. What to build, in priority order

### P0 — without these, hosts will double-book or churn
1. **Calendar sync (Google first, then Outlook)**: read busy times for conflicts + write each booking into the host's calendar. This is the #1 reason people use Calendly. Needs OAuth per host and tokens stored per user (owner-added client secrets via `config.ownerSecret`), a busy-time fetch with a short cache, and a background job to create/update/delete events.
2. **`.ics` calendar invite in every confirmation / reschedule / cancel email** (and to the host). Cheap, and the booking finally appears in people's calendars without a click.
3. **Auto video links (Google Meet / Zoom)**: a unique link per booking, created by a job after booking. Comes almost free with Google Calendar sync (Meet).
4. **Reusable availability schedules + host time off**: one "My hours" schedule many appointments point at; holidays block all of a host's appointments.
5. **Host profile page** (`/u/<host>/` or `/book/` index) listing that host's Live appointments, plus a "secret" toggle to keep some off it.

### P1 — expected by paying customers
6. **Round robin and collective** appointment types (multiple hosts per appointment; round robin by "most available" and "equal distribution").
7. **Max bookings per day/week** per appointment.
8. **Multiple reminders + custom email text** (a simple "Workflows" screen: before/after triggers, editable subject/body with variables). After-meeting follow-up email.
9. **Single-use / one-off links**.
10. **Multiple location options** chosen by the invitee (video, phone, in person).
11. **Invitee guests**, cancellation reason, configurable cancel/reschedule cutoff per appointment.
12. **Analytics screen**: created / cancelled / no-show over time, top appointments, busiest hours, per host.
13. **Contacts**: a per-person view of all their bookings, with host notes on a booking.
14. **CSV export** of bookings.
15. **Webhooks** (booking created / cancelled / rescheduled / no-show) — unlocks Zapier and CRMs without building each one.

### P2 — differentiators and enterprise
16. Meeting polls. 17. Routing forms. 18. SMS reminders. 19. Coupons and automatic refunds on cancel. 20. Pre-fill + UTM + pass data to redirect; GA/Pixel events. 21. Booking page languages. 22. Managed (template) event types for teams. 23. Public API with API keys. 24. SSO.

---

## 4. Small issues noticed during the audit (not features)
- The original plan (`docs/PLAN.md`) asked for "one booking per email": it is there as one UPCOMING booking per person, partial unique indexes on live (CONFIRMED, PENDING_PAYMENT), unreleased bookings per appointment and account or address (migrations `20261221140001`/`…02`; raw SQL, Prisma's schema can't hold a partial index). A booking whose meeting has ended is released when the same person books again, so repeat clients can book.
- The cancel/reschedule cutoff is a fixed constant (`L.changeCutoffMin`), while minimum notice is per appointment — owners will expect to set both per appointment.
- Every invitee of an appointment receives the same `meetingUrl`; for one-to-one sessions that is a privacy risk (anyone who booked once can join later sessions). Auto-generated links (P0 #3) fix this.
- Uncommitted work on this branch (`invite-user.tsx`, `users.tsx`, `role-access.ts`, `role-queries.ts`) was not reviewed here.
