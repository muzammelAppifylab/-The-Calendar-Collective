# Calendar Collective

**An online booking site that any business can use as its own.** Clients choose a service and a time. The
business runs everything from one dashboard: bookings, staff, payments, reminders and contacts.

It is a template for EzyStudio, built to match Calendly and Cal.com.

![Booking page: the client picks a day and a time](docs/images/booking-page.png)

## Where we are

*30 December 2026*

**108 of the 147 features we found in Calendly and Cal.com are built.** 23 were here before, and 85 are new.
Two more work in part: Zapier and the Calendly import. On top of those come [17 more options](#new-17-more-options), added
after comparing with EzyCourse.

| | Features |
| --- | --- |
| 🟩 Built | **108** |
| 🟪 Phone app: a paid EzyStudio add-on, made separately | 1 |
| 🟨 Needs the owner's account at another company (Zoom, WhatsApp and more) | 14 |
| 🟥 Needs work in EzyStudio first (one-click Google and Outlook calendars, refunds and more) | 17 |
| ⬜ Left out: not a fit | 7 |

The automatic tests pass. **It has not run on a real site yet:** a real payment, email, online meeting and
Google calendar still need a try.

**Jump to:** [the big chart](#the-big-chart) · [17 more options](#new-17-more-options) · [all 147 features](#all-147-features)

## The big chart

One square is one feature.

🟩 built · 🟪 phone app, a paid add-on · 🟨 needs the owner's account at another company · 🟥 needs EzyStudio first · ⬜ left out

| Topic | Built | Every feature |
| --- | --- | --- |
| [Ways to book](#ways-to-book) | 20 of 20 | 🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 |
| [Booking page and form](#booking-page-and-form) | 18 of 19 | 🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟨 |
| [Changes, limits and no-shows](#changes-limits-and-no-shows) | 12 of 12 | 🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 |
| [Time and calendars](#time-and-calendars) | 17 of 22 | 🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟨🟥🟥🟥🟥 |
| [Online meetings](#online-meetings) | 2 of 8 | 🟩🟩🟨🟨🟥🟥🟥🟥 |
| [Emails and messages](#emails-and-messages) | 13 of 15 | 🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟨🟥 |
| [Payments](#payments) | 5 of 10 | 🟩🟩🟩🟩🟩🟥🟥🟥🟥⬜ |
| [Teams and routing](#teams-and-routing) | 5 of 8 | 🟩🟩🟩🟩🟩🟨⬜⬜ |
| [Contacts and reports](#contacts-and-reports) | 7 of 10 | 🟩🟩🟩🟩🟩🟩🟩🟨🟨🟥 |
| [Connections and AI](#connections-and-ai) | 3 of 9 | 🟩🟩🟩🟨🟨🟨🟨🟨🟨 |
| [Staff, sign-in and privacy](#staff-sign-in-and-privacy) | 6 of 10 | 🟩🟩🟩🟩🟩🟩🟥🟥🟥⬜ |
| [Apps](#apps) | 0 of 4 | 🟪⬜⬜⬜ |
| **All** | **108 of 147** | |

## What a business can do

| | |
| --- | --- |
| **Take bookings** | One-to-one, group, team and repeating bookings, events with tickets, polls and waiting lists |
| **Give each host a page** | One link with their photo, words and services, in their own colours and borders |
| **Get paid** | Paid bookings, coupons, packages of slots (once, or new ones every month), or pay at the location |
| **Run a team** | Team pages, group admins, shared bookings, and hosts matched to each client by skill or language |
| **Control time** | Holidays, time off, travel, booking limits, and several calendars per host |
| **Keep clients** | Contacts, companies, deals, reminders by email and text, automatic messages and ratings |
| **Work worldwide** | Booking pages and client emails in nine languages, in each client's time zone |
| **Connect tools** | A public API, webhooks, notices in Slack, and booking by AI assistants |

![Dashboard: contacts and their bookings](docs/images/dashboard-contacts.png)

*The screenshots use made-up people and bookings.*

## New: a page for each host

Each host can have one public page, at `/u/<name>/`, with every service they offer. They set it up under **Your page**, and
see a preview while they change it. A host can:

- **Turn it on or off.** Off, the page can't be opened, and its settings are kept.
- **Hide it from search engines.** Only people with the link find it.
- **Say who they are:** photo, headline, bio and website.
- **Choose which services it lists,** and hide descriptions or “Free” and “Paid”.
- **Choose the look:** main colour, list or cards, border (coloured edge, thin, bold or none), and corners (square, soft or round).

A photo needs the site's file storage turned on.

## New: 17 more options

Each one is off, or changes nothing, until somebody uses it.

| # | Option | What it does |
| --- | --- | --- |
| 1 | Duplicate a service | Makes a draft copy with its hours, questions, prices and emails |
| 2 | Pause bookings | Stops new bookings on a service for a while, with your own message and a day to start again by itself. Bookings already made stay |
| 3 | More bulk actions | Approve, decline or cancel many bookings at once. Pause, publish or delete many services at once |
| 4 | Count weekdays only | "5 days ahead" can mean 5 weekdays, Monday to Friday |
| 5 | More poll choices | One time each, a limit on answers, "None of these", and booking the best time when voting ends |
| 6 | Give a time from the waiting list | Staff book a waiting client in one step |
| 7 | Send a test email | An automation's email, a booking email or news goes to you first, as clients will see it |
| 8 | Cancel without an email | Staff choose if the client is told |
| 9 | Filters for services | In the dashboard: find services by host, length, place, or paused |
| 10 | Bold, lists and links in descriptions | With a small toolbar, for services, events and packages |
| 11 | Services for members only | Only people with a membership you choose can book. Others see how to join, at `/memberships/` |
| 12 | Slots included in a membership | Every booking free, or a number of slots each month |
| 13 | Approve first, then pay | The client pays only after the host says yes |
| 14 | Record online meetings | Staff are told when a recording is ready to save. The client can watch it if you allow that |
| 15 | Map for an address | The map loads only when the client presses "Show map" |
| 16 | Automations that change contacts | Add to a list, take off a list, move a deal, or set a reminder |
| 17 | Calendar for clients | "Your bookings" as a month |

Good to know:

- A recording must be saved by staff within 30 days, and uses the EzyStudio plan's video hours.
- Members-only services, included slots and packages with a monthly or yearly price work with subscriptions sold through EzyStudio's own payments.
- "Approve first, then pay" was tested with test payments only, not yet with PayPal or Ezypay.

## Where things are in the dashboard

| Screen | What you do there |
| --- | --- |
| **Overview** | See what needs an answer, what is next, and a set-up list you can hide |
| **Bookings** | A list by tab (upcoming, requests, unpaid, past, cancelled) or a calendar. Click a booking to see it, move it or cancel it |
| **Contacts** | Clients and companies |
| **Payments** | Who takes the payment, packages and coupons |
| **Analytics** | Bookings, cancellations, no-shows, busy times and ratings |
| **Appointments** | Services, events, templates and meeting polls |
| **Availability** | Working hours, time off and connected calendars |
| **Emails** | Every email a booking sends, in the order it happens. Turn some off, or add your own |
| **Your page** | One public page for each host |
| **Booking settings** | General, Look, Words and languages, and More tools |
| **Users, Roles, Activity** | Who can sign in, what they may do, and who did what |

A tool you turn off under More tools disappears from the menus; nothing is deleted. The website's menu shows Events,
Packages and Memberships only when there is something on them.

## All 147 features

**EzyStudio** says if the platform gives what the feature needs. **To do** is what must happen before we have it.
Everything marked ✅ is built, and still needs a try on a real site. 🟡 Partly means some of it works today.

### Ways to book

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 1 | One-to-one | ✅ Yes | ✅ Yes | – |
| 2 | Group (many clients, one time) | ✅ Yes | ✅ Yes | – |
| 3 | Collective (all hosts together) | ✅ Yes | ✅ Yes | – |
| 4 | Round robin, by free time or equal share | ✅ Yes | ✅ Yes | – |
| 5 | One fixed host plus one rotating host | ✅ Yes | ✅ Yes | – |
| 6 | Single-use links | ✅ Yes | ✅ Yes | – |
| 7 | One-off meeting with its own length and place | ✅ Yes | ✅ Yes | – |
| 8 | Meeting polls | ✅ Yes | ✅ Yes | – |
| 9 | Staff book outside working hours | ✅ Yes | ✅ Yes | – |
| 10 | Offer times inside an email | ✅ Yes | ✅ Yes | – |
| 11 | Book straight from a contact | ✅ Yes | ✅ Yes | – |
| 12 | Recurring bookings (weekly, monthly) | ✅ Yes | ✅ Yes | – |
| 13 | Host must approve a booking | ✅ Yes | ✅ Yes | – |
| 14 | Host approves each seat in a group | ✅ Yes | ✅ Yes | – |
| 15 | Client offers several times, host picks one | ✅ Yes | ✅ Yes | – |
| 16 | Instant meeting: "Connect now" | ✅ Yes | ✅ Yes | – |
| 17 | Several services back to back in one booking | ✅ Yes | ✅ Yes | – |
| 18 | Client chooses several hosts in one link | ✅ Yes | ✅ Yes | – |
| 19 | Waiting list | ✅ Yes | ✅ Yes | – |
| 20 | Events with a sign-up page, agenda and tickets | ✅ Yes | ✅ Yes | – |

### Booking page and form

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 21 | Several lengths, own link name, secret events | ✅ Yes | ✅ Yes | – |
| 22 | Questions on the booking form | ✅ Yes | ✅ Yes | – |
| 23 | Client proves their email with a code | ✅ Yes | ✅ Yes | – |
| 24 | Booking page and emails in other languages | ✅ Yes | ✅ Yes | – |
| 25 | Links with the client's name filled in | ✅ Yes | ✅ Yes | – |
| 26 | Campaign (UTM) tags saved on the booking | ✅ Yes | ✅ Yes | – |
| 27 | Finish the booking inside the embed | ✅ Yes | ✅ Yes | – |
| 28 | Own logo and colours, no Calendly name | ✅ Yes | ✅ Yes | – |
| 29 | Own thank-you page with booking details passed on | ✅ Yes | ✅ Yes | – |
| 30 | Questions that show only after a certain answer | ✅ Yes | ✅ Yes | – |
| 31 | Allow or refuse email domains per service | ✅ Yes | ✅ Yes | – |
| 32 | Hide the address until the client has booked | ✅ Yes | ✅ Yes | – |
| 33 | Hold a time while the client fills in the form | ✅ Yes | ✅ Yes | – |
| 34 | Week and column views, own first day of the week | ✅ Yes | ✅ Yes | – |
| 35 | Dark booking page, and a banner per service | ✅ Yes | ✅ Yes | – |
| 36 | 12 or 24 hour switch for clients | ✅ Yes | ✅ Yes | – |
| 37 | Show seats left | ✅ Yes | ✅ Yes | – |
| 38 | Own words for "Organizer", "Guest", "Event" | ✅ Yes | ✅ Yes | – |
| 39 | Book with a phone number, no email | ❌ No | 🔑 Allowed, with the owner's account | Build SMS first, then this |

### Changes, limits and no-shows

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 40 | Block a person from booking | ✅ Yes | ✅ Yes | – |
| 41 | Own cancellation policy text | ✅ Yes | ✅ Yes | – |
| 42 | "Yes, I'm coming" button | ✅ Yes | ✅ Yes | – |
| 43 | Limit how many upcoming bookings one client has | ✅ Yes | ✅ Yes | – |
| 44 | Move a booking to another host; pick the host when staff book | ✅ Yes | ✅ Yes | – |
| 45 | Ask the client to choose a new time | ✅ Yes | ✅ Yes | – |
| 46 | Turn off cancelling or moving, each by itself | ✅ Yes | ✅ Yes | – |
| 47 | Let a client move a visit that has passed | ✅ Yes | ✅ Yes | – |
| 48 | Add or remove guests after booking | ✅ Yes | ✅ Yes | – |
| 49 | Act on many bookings at once | ✅ Yes | ✅ Yes | – |
| 50 | Drag a booking to a new time in the calendar | ✅ Yes | ✅ Yes | – |
| 51 | No-show mark for each guest and for the host | ✅ Yes | ✅ Yes | – |

### Time and calendars

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 52 | Fixed date range, and a locked time zone | ✅ Yes | ✅ Yes | – |
| 53 | Hours, schedules, gaps, notice, special days | ✅ Yes | ✅ Yes | – |
| 54 | Limits per day, week, month | ✅ Yes | ✅ Yes | – |
| 55 | Holiday list per country | ✅ Yes | ✅ Yes | – |
| 56 | Several calendars per host | ✅ Yes | ✅ Yes | – |
| 57 | Deleting the calendar entry cancels the booking | ✅ Yes | ✅ Yes | – |
| 58 | Time off sends clients to a colleague | ✅ Yes | ✅ Yes | – |
| 59 | Travel schedule: another time zone for a trip | ✅ Yes | ✅ Yes | – |
| 60 | Extra time window for a team service | ✅ Yes | ✅ Yes | – |
| 61 | Start times that fit around busy gaps | ✅ Yes | ✅ Yes | – |
| 62 | Limit total minutes, and limits per year | ✅ Yes | ✅ Yes | – |
| 63 | Limit per host for a chosen set of services | ✅ Yes | ✅ Yes | – |
| 64 | "Why can't people book this time?" tool | ✅ Yes | ✅ Yes | – |
| 65 | Tell the owner when visitors find no free time | ✅ Yes | ✅ Yes | – |
| 66 | Read busy times from a calendar link (ICS) | ✅ Yes | ✅ Yes | – |
| 67 | Choose which calendars block which service | ✅ Yes | ✅ Yes | – |
| 68 | Own title and text in calendar entries | ✅ Yes | ✅ Yes | – |
| 69 | Connect the whole team's calendars at once | ❌ No | 🔑 Allowed, with the owner's account | Connect through the company's Google or Microsoft admin |
| 70 | Real calendar invites for clients and guests | ❌ No | 🟡 Only a link to the calendar file | EzyStudio: email attachments, and a rule for emailing guests |
| 71 | Google Calendar in one click | ❌ No | 🟡 By hand only: the host shares the calendar | EzyStudio: a Google connection |
| 72 | Outlook and Microsoft 365 | ❌ No | 🟡 One company only, with its own key | EzyStudio: a Microsoft connection |
| 73 | Apple and other calendars (CalDAV) | ❌ No | ❌ No | EzyStudio: a calendar connection |

### Online meetings

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 74 | Each rotating host has their own place or link | ✅ Yes | ✅ Yes | – |
| 75 | A room without a booking | ✅ Yes | ✅ Yes | – |
| 76 | Zoom links | ❌ No | 🔑 Allowed, with the owner's account | Connect Zoom |
| 77 | Webex and GoTo Meeting links | ❌ No | 🔑 Allowed, with the owner's account | Check their rules, then connect |
| 78 | Google Meet links | ❌ No | 🟡 By hand only: the host pastes a link | EzyStudio: a Google connection |
| 79 | Microsoft Teams links | ❌ No | 🟡 By hand only: the host pastes a link | EzyStudio: a Microsoft connection |
| 80 | Notetaker: recording, transcript, recap | ❌ No | ❌ No. It can record, but makes no transcript | EzyStudio: transcripts |
| 81 | Send people to a page after the call | ❌ No | ❌ No | EzyStudio: a setting on the meeting room |

### Emails and messages

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 82 | Emails: booked, moved, cancelled | ✅ Yes | ✅ Yes | – |
| 83 | Reminders and follow-ups with own text | ✅ Yes | ✅ Yes | – |
| 84 | Remind people who didn't finish booking | ✅ Yes | ✅ Yes | – |
| 85 | Email many contacts | ✅ Yes | ✅ Yes | – |
| 86 | Automatic messages for contacts | ✅ Yes | ✅ Yes | – |
| 87 | Message flows with "only if" steps | ✅ Yes | ✅ Yes | – |
| 88 | More triggers, and a fixed address | ✅ Yes | ✅ Yes | – |
| 89 | Put booking answers in a message | ✅ Yes | ✅ Yes | – |
| 90 | Reply address per service | ✅ Yes | ✅ Yes | – |
| 91 | Each host picks which notices they get | ✅ Yes | ✅ Yes | – |
| 92 | Monthly summary email | ✅ Yes | ✅ Yes | – |
| 93 | SMS reminders | ✅ Yes | 🔑 Allowed, with the owner's account | – (the owner adds their Twilio keys) |
| 94 | Notices in Slack | ✅ Yes | 🔑 Allowed, with the owner's account | – (the owner adds their Slack link). Teams chat isn't built |
| 95 | WhatsApp reminders | ❌ No | 🔑 Allowed, with the owner's account | Connect WhatsApp Business. Reminder texts need approval |
| 96 | Send from the host's own Gmail or Outlook | ❌ No | ❌ No | EzyStudio: Google and Microsoft connections |

### Payments

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 97 | Pay without making an account | ✅ Yes | ✅ Yes | – |
| 98 | Payment links for other work | ➖ Left out | – | Nothing. This is for appointments, not other sales |
| 99 | Packages of prepaid sessions | ✅ Yes | ✅ Yes | – |
| 100 | A price for each length | ✅ Yes | ✅ Yes | – |
| 101 | "Pay at the location" | ✅ Yes | ✅ Yes | – |
| 102 | Coupons | ✅ Yes | ✅ Yes | – (a code opens a lower price the owner set) |
| 103 | Invoices | ❌ No | 🟡 Some owners only: own Stripe | EzyStudio: invoices for a site's customers |
| 104 | No-show fee on a saved card | ❌ No | 🟡 Some owners only: own Stripe | EzyStudio: saved cards |
| 105 | Refund by rule | ❌ No | 🟡 Some owners only: own Stripe or PayPal | EzyStudio: let a site refund |
| 106 | Paid extras on the booking form | ❌ No | 🟡 Some owners only: own Stripe, Ezypay or PayPal | EzyStudio: a changed amount at checkout |

### Teams and routing

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 107 | Routing forms | ➖ Left out | – | Nothing. A service can match clients to hosts itself (112) |
| 108 | Managed events: an admin template with locked parts | ✅ Yes | ✅ Yes | – |
| 109 | Groups with their own admins | ✅ Yes | ✅ Yes | – |
| 110 | Team page | ✅ Yes | ✅ Yes | – |
| 111 | Give one host more bookings than another, by percent | ✅ Yes | ✅ Yes | – |
| 112 | Match a client to staff by skill or language | ✅ Yes | ✅ Yes | – |
| 113 | Routing checks and history | ➖ Left out | – | Nothing. Part of routing forms (107) |
| 114 | Route by HubSpot or Salesforce owner | ❌ No | 🔑 Allowed, with the owner's account | Connect HubSpot or Salesforce first, then this |

### Contacts and reports

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 115 | Contact profiles with history | ✅ Yes | ✅ Yes | – |
| 116 | Own fields, lists and reminders on a contact | ✅ Yes | ✅ Yes | – |
| 117 | Opportunities pipeline | ✅ Yes | ✅ Yes | – |
| 118 | Popular times in the reports | ✅ Yes | ✅ Yes | – |
| 119 | CSV download | ✅ Yes | ✅ Yes | – |
| 120 | Client rates the visit | ✅ Yes | ✅ Yes | – |
| 121 | Import contacts, group them by company | ✅ Yes | ✅ Yes | – |
| 122 | AI summary of a contact | ❌ No | 🔑 Allowed, with the owner's account | Design it, choose an AI company |
| 123 | Import from Calendly | 🟡 Partly: contacts, from a file | 🔑 Allowed, with the owner's account | Import services and bookings too |
| 124 | Google Analytics and Meta Pixel | ❌ No | 🟡 Partial numbers only | EzyStudio: allow these scripts |

### Connections and AI

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 125 | Webhooks | ✅ Yes | ✅ Yes | – |
| 126 | Public API with keys | ✅ Yes | ✅ Yes | – |
| 127 | AI assistants can book (MCP) | ✅ Yes | ✅ Yes | – |
| 128 | Zapier | 🟡 Partly: through webhooks | 🔑 Allowed, with the owner's account | A ready-made Zapier app |
| 129 | HubSpot and Mailchimp | ❌ No | 🔑 Allowed, with the owner's account | Check their rules, then connect |
| 130 | Salesforce, Marketo, Pardot | ❌ No | 🔑 Allowed, with the owner's account | Check their rules, then connect |
| 131 | Microsoft Dynamics, Power Automate | ❌ No | 🔑 Allowed, with the owner's account | Check their rules, then connect |
| 132 | AI helper | ❌ No | 🔑 Allowed, with the owner's account | Design it, choose an AI company |
| 133 | AI phone agent | ❌ No | 🔑 Allowed, with the owner's account | Choose a phone AI company and check its rules |

### Staff, sign-in and privacy

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 134 | Users and roles | ✅ Yes | ✅ Yes | – |
| 135 | Audit log | ✅ Yes | ✅ Yes | – |
| 136 | Delete a client's data | ✅ Yes | ✅ Yes | – |
| 137 | Delete a client's data by API | ✅ Yes | ✅ Yes | – |
| 138 | Two-step sign-in | ✅ Yes | ✅ Yes | – |
| 139 | Sign out of every device | ✅ Yes | ✅ Yes | – |
| 140 | Company sign-in (SAML) | ❌ No | ❌ No | EzyStudio: add it to sign-in |
| 141 | Automatic staff accounts (SCIM) | ❌ No | ❌ No | EzyStudio: add it to sign-in |
| 142 | Admin signs in as a staff member to help | ❌ No | ❌ No | EzyStudio: add it to sign-in |
| 143 | Domain control | ➖ Left out | – | Nothing. Made for one shared service, not one site per business |

### Apps

| # | Feature | In our template | EzyStudio supports it | To do |
| --- | --- | --- | --- | --- |
| 144 | iPhone and Android app | ❌ No | ✅ Yes, a paid add-on | Decide if we offer it, then make the app |
| 145 | Public marketplace of hosts | ➖ Left out | – | Nothing. Made for one shared service, not one site per business |
| 146 | Mac app | ➖ Left out | – | Nothing. A separate product |
| 147 | Browser extensions and Outlook add-in | ➖ Left out | – | Nothing. A separate product for each browser |

## Read more

| Page | What it tells you |
| --- | --- |
| [What is new](docs/WHAT-IS-NEW.md) | What each new part does for a business, and the decisions we need |
| [Status](docs/STATUS.md) | What is done, what is left, and what EzyStudio doesn't have yet (24 December) |
| [Feature list for the team](docs/FEATURE-LIST.md) | The same 147, with sizes, notes and sources (24 December) |

---

# For developers

Built on the EzyStudio web-app template (Astro on one Cloudflare Worker, Hono backend, Postgres through
Prisma 7). To run it, go to [Quick start](#quick-start). More detail: [`docs/API.md`](docs/API.md) and
[`docs/PLAN.md`](docs/PLAN.md).

## Where things live

| Area | Code |
| --- | --- |
| Public pages | `src/pages/`: `index`, `book/[slug]`, `book/manage/[token]`, `embed/[slug]`, `checkout`, `thanks`, `thanks-provider`, `blog/`, `account/*` |
| Booking logic | `src/lib/booking.ts`, `src/server/slots.ts`, `src/server/booking-notices.ts` |
| Site API | `src/server/routes/`: `appointments`, `bookings`, `booking-settings`, `checkout`, `activity`, `role-access` |
| Payments | `src/server/payments-hooks.ts` (records what was bought; a paid booking is confirmed there); the owner's own provider: `src/server/payments/`, routes `provider-admin`, `provider-checkout`, `provider-webhooks` |
| Background jobs | `src/server/background.ts`, schedules in `background.json` (confirmation, reminders, cleanup) |
| Dashboard screens | `src/portal/screens/` (appointments, bookings, calendar, settings, payments, users, roles, activity) |
| Words and navigation | `src/content/site.ts` |

**Tables of this app:** `appointments`, `weekly_hours`, `date_overrides`, `invitee_questions`,
`appointment_prices`, `bookings`, `booking_attempts`, `platform_settings`, `role_invites`, `provider_settings`,
`provider_prices`, `provider_checkouts`, `provider_events`, on top of the
template's own (users, roles, permissions, sessions, audit events, orders, idempotency keys, jobs).
Settings the owner edits live in `platform_settings` (the booking settings screen), not in files.

**Keep when updating the template:** everything in `src/server/`, `src/portal/screens/`, `src/pages/book/`,
`src/pages/embed/`, `src/pages/checkout`, `src/pages/thanks`, `src/pages/thanks-provider`, `src/lib/booking.ts`, `src/content/site.ts`,
the brand styles (`src/styles/`, `src/components/home/`, `src/components/ui/`), `prisma/migrations/` and
`prisma/seed.sql`. Never edit the template's managed files (`src/platform/`, `docs/agent/`, `AGENTS.md`…).

A paid booking that is cancelled is flagged "Refund owed" in the dashboard; the owner refunds it in the payment provider.

**Payments: the owner picks the provider.** Dashboard → **Payments** (`site:payments:manage`; the read-only demo
role can open it): the site's built-in payments (the default, nothing to set up), or the owner's own **Ezypay**,
**Stripe** or **PayPal** account. A provider can be picked once all its keys are on the app's Secrets page (sandbox
values under Staging, live ones under Production); the screen says which names are missing and the webhook address
to paste at the provider (`<site>/site-api/payment-webhooks/<provider>`). Then add one-time prices there (a key, a
name, an amount); an appointment's payment plans charge them by key, so the same key at another provider keeps an
appointment selling after a switch. The amount always comes from the stored price, and every payment is re-read
from the provider before a booking is confirmed. Details: `docs/API.md` ("Owner: payments").

## Contents

- [Quick start](#quick-start)
- [Requirements](#requirements)
- [Setting up, step by step](#setting-up-step-by-step)
  - [Get the code](#get-the-code) · [Install](#install) · [Settings (.env)](#settings-env) ·
    [The database](#the-database) · [Run it](#run-it)
- [Local development mode](#local-development-mode)
- [Create your admin account](#create-your-admin-account)
- [Scripts](#scripts)
- [Project structure](#project-structure)
- [Building on it](#building-on-it) (what not to edit, the database, sample data)
- [Tests](#tests)
- [Staying up to date](#staying-up-to-date)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [On the platform](#on-the-platform) (publishing, accounts, addresses)

## Quick start

With [Node.js 22.12+](#requirements) and Docker running:

```bash
git clone <the template repository's address> my-site
cd my-site
npm install
docker compose up -d --wait db      # a local Postgres (docker-compose.yml)
npm run setup                       # .env with a new JWT_SECRET, database check, tables
npm run dev                         # http://localhost:4321
```

Then [create your admin account](#create-your-admin-account): sign up at
http://localhost:4321/account/register/, type the code printed by `npm run dev`, and run
`npm run dev-admin -- you@example.com`.

## Requirements

| Tool | Version | Check |
| --- | --- | --- |
| Node.js | 22.12 or later (`.nvmrc` says 22: `nvm use`) | `node -v` |
| npm | the one that comes with Node.js | `npm -v` |
| Docker | any recent Docker Desktop or Engine with `docker compose` | `docker compose version` |
| git | any | `git --version` |

No Docker? Any Postgres 15 or later on your computer works: put its address in `DATABASE_URL`
([Settings](#settings-env)).

## Setting up, step by step

`npm run setup` does [Settings](#settings-env) and [The database](#the-database) for you (not the sample data); this is what it does, and how to do it by hand.

### Get the code

Clone the template repository, so later releases can be merged into your work
([Staying up to date](#staying-up-to-date)):

```bash
git clone <the template repository's address> my-site
cd my-site
git remote rename origin upstream             # the template: releases come from here
git remote add origin <your own repository's address>
git push -u origin main
```

Don't use a "Use this template" button or copy the files: that makes a copy with no shared
history, and `git merge` can no longer tell your changes from the template's. Already did? See
[Started from a copy](#started-from-a-copy).

### Install

```bash
npm install
```

### Settings (.env)

`npm run setup` makes `.env` from `.env.example`, generates a `JWT_SECRET` and points
`DATABASE_URL` at the local database. It never overwrites a value you set. By hand:
`cp .env.example .env` and fill in the two required values. `.env` stays on your computer (git
ignores it): never commit it. Restart `npm run dev` after changing it.

| Variable | On your computer | What it is |
| --- | --- | --- |
| `DATABASE_URL` | **required** | the Postgres connection string. Local: `postgresql://postgres:dev@localhost:5432/site`. |
| `JWT_SECRET` | **required**, 32+ random characters | signs sign-in tokens and keys the rate limits. Make one: `openssl rand -base64 48`. |
| `SITE_KEY` | **leave empty** | the secret the platform gives hosted sites to send account emails. Empty turns on [local development mode](#local-development-mode). |
| `SITE_URL` | leave empty | the site's address on the platform, where it answers `/api/*`. |
| `SITE_PREVIEW` | leave empty | `1` only in the platform editor's Preview. |
| `SITE_OWNER_ID` | leave empty | the platform's opaque id for the account's owner. |
| `DB_PORT` | optional | the port `docker-compose.yml` publishes when 5432 is taken ([Troubleshooting](#troubleshooting)). The site never reads it. |

### The database

`docker-compose.yml` runs Postgres 16 with a database named `site` (user `postgres`, password `dev`),
kept in a Docker volume between restarts:

```bash
docker compose up -d --wait db    # start (and wait until it is ready)
docker compose stop db            # stop, keeping the data
docker compose down -v            # delete it, data included: start from empty
```

Create the tables, and run it again after every new migration (yours or a template release's):

```bash
npm run db:migrate                # prisma migrate deploy
npm run db:seed                   # optional: the sample data in prisma/seed.sql
```

### Run it

```bash
npm run dev                       # http://localhost:4321
```

If `npm run dev` returns to the prompt with "Dev server running at…", it runs in the background:
`npx astro dev logs` shows its output, `npx astro dev stop` stops it.

## Local development mode

There is no `SITE_KEY` on your computer, so nothing can be emailed. While `npm run dev` runs with
an empty `SITE_KEY`, the site is in **local development mode**: every account email (sign-up and
sign-in codes, reset and confirmation links) is printed where `npm run dev` runs (or in
`npx astro dev logs`), under "LOCAL DEVELOPMENT ONLY", instead of being sent:

```
────────── LOCAL DEVELOPMENT ONLY: this email was not sent ──────────
  sign_up_code → you@example.com
  code: 123456
  link: http://localhost:4321/account/verify/?signup=…
```

It is off as soon as `SITE_KEY` or `SITE_PREVIEW` is set, with `NODE_ENV=production`, and in every
`npm run build` (the check is compiled out), so it is never on a hosted site.

## Create your admin account

On a hosted site the admin is the account's owner, who opens it with "View as admin" in the
dashboard. On your computer nobody can press that, so you make a local admin:

1. Open http://localhost:4321/account/register/ and sign up with any address (`you@example.com`)
   and a password of 10 or more characters.
2. Type the 6-digit code printed by `npm run dev` ([Local development mode](#local-development-mode)).
3. In another terminal, in the project folder:
   ```bash
   npm run dev-admin -- you@example.com
   ```
4. Open (or reload) http://localhost:4321/dashboard/: Users, Roles and Activity are there.

`dev-admin` changes your LOCAL database only. It refuses when `SITE_KEY` or `SITE_PREVIEW` is set or
`NODE_ENV=production`, and when `DATABASE_URL` isn't on this computer: its host must be
`localhost`, `*.localhost`, `127.x.x.x`, `::1` or a docker compose service name (one word, no dots).
It never makes an owner, so the few things only the owner can do (editing roles) can't be tried
locally.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run setup` | checks Node.js and packages, makes `.env` (new `JWT_SECRET`), checks the database, creates the tables |
| `npm run dev` | the dev server, http://localhost:4321 |
| `npm run build` | the production build into `dist/` (what the platform builds) |
| `npm test` | unit tests; integration tests too with `TEST_DATABASE_URL` ([Tests](#tests)) |
| `npm run check` | `npm test`, then `npm run build`: run it before you push |
| `npm run db:migrate` | applies new migrations (`prisma migrate deploy`) |
| `npm run db:seed` | loads `prisma/seed.sql` |
| `npm run dev-admin -- <email>` | a local admin ([Create your admin account](#create-your-admin-account)) |
| `npm run studio` | Prisma Studio on http://localhost:5555, to browse the database |
| `npm run preview` | serves the last `npm run build` |
| `npm run platform -- jobs` | checks `background.json` and its handlers |
| `npm run platform -- check` | the template's own files untouched, and is a newer release out ([Staying up to date](#staying-up-to-date)) |
| `npm run platform -- docs --site <a hosted site's address>` | the platform's latest rules for AI agents, into `.platform/docs/` |

## Project structure

```
AGENTS.md                rules for AI agents (CLAUDE.md, GEMINI.md import it)
docs/agent/              the rules by topic: auth, roles, security, performance, database, UI, SEO…
template.json            which template version this is
docker-compose.yml       the local Postgres
scripts/platform.mjs     setup, dev-admin, template updates, checks
prisma/                  schema.prisma, migrations/, seed.sql
tests/                   unit tests; tests/integration/ = the Site API on a real Postgres
public/                  files served as they are (_headers: security headers)
src/
  content/site.ts        navigation, home sections, about copy, the site's name and address
  content/blog/          blog posts (Markdown)
  assets/                images optimised at build
  pages/                 pages: index, book/, embed/, checkout, thanks, blog/, account/, dashboard/, site-api/, sitemap, RSS
  portal/                the dashboard (React): routes.tsx, screens/, ui/ (the UI kit)
  server/                YOUR backend: app.ts, routes/, auth-settings.ts, permissions.ts
  platform/              the template's managed core (auth, guards, platform calls): never edit
  lib/                   shared types, form rules, browser helpers, seo.ts
```

## Building on it

- **Your code**: `src/server/` (routes), `src/pages/` (pages), `src/portal/` (dashboard screens),
  `src/content/` (words), `src/lib/`, `src/styles/`, `prisma/`. `AGENTS.md` and `docs/agent/` have
  the rules for each: read them, or have your AI read them, before every change.
- **Never edit the template's own files**: `src/platform/`, `docs/agent/`, `AGENTS.md`, `CLAUDE.md`,
  `GEMINI.md`, `template.json`, `CHANGELOG.md`, `scripts/platform.mjs` and `scripts/managed-files.json`.
  Releases replace them (that is how security fixes arrive). Each is compared byte for byte with the
  release `template.json` names: `npm run platform -- check` lists any that changed, and a store
  listing that changed or deleted one is refused. Put one back with
  `git checkout v<your version> -- <file>`. Extend them from your own code. `.gitattributes` keeps
  every text file LF, so a Windows checkout doesn't change them.
- **Changing the database**: a new migration for every change, never an edit to an applied one.
  ```bash
  npx prisma migrate dev --create-only --name add_bookings   # 1. write it
  # 2. wrap prisma/migrations/<…>/migration.sql in BEGIN; … COMMIT;
  npx prisma migrate dev                                      # 3. apply it
  npx prisma generate                                         # 4. the client gets the new model
  ```
  Change tables in steps (add, fill, switch, drop later): `docs/agent/database.md`.
- **Sample data, `prisma/seed.sql`**: made-up rows, never for a live database. Wrap it in
  `BEGIN;` … `COMMIT;`; start with a block that stops with `RAISE EXCEPTION` when real data is
  there; make it safe to run twice (`ON CONFLICT DO NOTHING` or `WHERE NOT EXISTS`); `@example.com`
  addresses, no users or passwords. The shipped one is the example to copy. A web app listed in a
  store must have one with sample data for ITS tables (at least one `INSERT`): the store loads it
  into its review copy and its preview, and into a customer's staging database only when they ask.
- **Before you push**: `npm run check` and `npm run platform -- check`. If this project has a
  `DEVELOPERS.md`, follow its "For your AI" steps (and its ready-to-submit checklist) too.

## Tests

```bash
npm test                          # unit tests
```

Integration tests run the real Site API on a real Postgres and **empty that database first**: give
them a database of their own, never the one you work in.

```bash
docker compose exec db createdb -U postgres site_test
DATABASE_URL=postgresql://postgres:dev@localhost:5432/site_test npx prisma migrate deploy
TEST_DATABASE_URL=postgresql://postgres:dev@localhost:5432/site_test npm test
```

## Staying up to date

Template releases are tagged `vX.Y.Z` in the template repository you cloned from (`upstream`).
`CHANGELOG.md` says what each changed and whether it is required. With your work committed:

```bash
git fetch upstream --tags
git describe --tags --abbrev=0 upstream/main   # the newest release
git merge "$(git describe --tags --abbrev=0 upstream/main)"
npm install
npm run db:migrate
npm run check
```

Then follow the new `docs/agent/upgrade.md` for anything that release asks of files you changed.

**Conflicts** (git lists them; search for `<<<<<<<`):
- `package-lock.json`: `git checkout --theirs package-lock.json`, then `npm install` (it rebuilds the
  lock for the merged `package.json`), then commit.
- The template's own files (`src/platform/`, `docs/agent/`, `scripts/`, `template.json`,
  `CHANGELOG.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`): take the template's
  (`git checkout --theirs <file>`). Never keep changes of your own in them: describe your project in `README.md` instead.
- Your files (pages, `src/content/site.ts`, styles): keep your words and look, and bring over what
  the template changed.
- `git merge --abort` puts everything back as it was.

### Started from a copy

No shared history with the template: connect it once, then merge releases as above.

```bash
git remote add upstream <the template repository's address>
git fetch upstream --tags
git merge v<the version in your template.json> --allow-unrelated-histories   # once
git merge "$(git describe --tags --abbrev=0 upstream/main)"                # then the newest release
```

The first merge lists every file that differs from that release (usually only the ones you
changed): keep your side of your own files (`git checkout --ours <file>`) and the template's side
of its own files (`git checkout --theirs <file>`), then commit.

## Troubleshooting

| What you see | Why | Fix |
| --- | --- | --- |
| `npm install` warns `EBADENGINE`, or `npm run setup` says Node.js is too old | Node.js below 22.12 | `nvm install 22`, then `nvm use 22` (or install 22.12+), then `npm install` again |
| `docker compose up` says `Bind for 0.0.0.0:5432 failed: port is already allocated` | another Postgres already uses port 5432 | put `DB_PORT=5433` in `.env` (and `:5433` in `DATABASE_URL` if it is already set), then `docker compose up -d --wait db` and `npm run setup` |
| `npm run setup` says `no database answers at localhost:5432` (or `ECONNREFUSED`) | the database isn't running, or Docker isn't | start Docker, then `docker compose up -d --wait db`, then `npm run setup` |
| sign-up answers 503 `auth_not_configured`: "Sign-in is not set up on this site yet" | `JWT_SECRET` is missing or shorter than 32 characters | `npm run setup` (or `openssl rand -base64 48` into `.env`), then restart `npm run dev` |
| pages or sign-in answer 503 `site_database_disabled` | `DATABASE_URL` is empty | `npm run setup`, then restart `npm run dev` |
| sign-up answers 500, and the dev server shows `relation "login_attempts" does not exist` or `The table public.permissions does not exist` | the tables aren't created (migrations pending) | `npm run db:migrate` |
| no code appears after signing up | `SITE_KEY` is set (codes are then emailed by the platform), or the dev server runs in the background | empty `SITE_KEY` in `.env` and restart; or read `npx astro dev logs` |
| no new code when you sign up again with the same address | account emails to one address are limited, so a repeat within a few minutes sends none | use the code printed the first time (it stays valid for a while), wait a few minutes, or sign up with another address |
| `dev-admin` says `no account for …` | that address hasn't finished signing up in this database | sign up and type the code first |
| `dev-admin` says `refused (local development only)` | `SITE_KEY`, `SITE_PREVIEW` or `NODE_ENV=production` is set, or `DATABASE_URL` isn't on this computer | empty them in `.env` (it only ever changes a local database) |
| `npm run dev` says port 4321 is in use, or opens another port | another dev server is running | use the address it prints, or stop the other one (`npx astro dev stop`) |
| http://localhost:4321 shows a different project, or sign-up says "This form has expired" | another app already listens on 127.0.0.1:4321, so this one only got the IPv6 address (`[::1]:4321`) and your browser reaches the other app | stop the other app, or run this one on a free port: `npx astro dev stop && npx astro dev --port 4322` |
| the dashboard shows nothing for admins after `dev-admin` | the page was open before | reload `/dashboard/` |

## FAQ

**Can I be the owner on my computer?** No. The owner is only ever the account's owner on the
platform, through "View as admin". Locally you are an admin, which covers everything but editing
roles.

**Do I need a Site Key?** No. Without one the site runs in local development mode. Never copy a
hosted site's Site Key to your computer.

**Can I use another database?** Postgres only (any Postgres 15+). `DATABASE_URL` takes any
Postgres connection string.

**Where do emails go on my computer?** Nowhere: they are printed where `npm run dev` runs.

**How do I start over?** `docker compose down -v`, `docker compose up -d --wait db`,
`npm run setup`.

**Can I deploy it somewhere else?** It is built to run on the platform it came from (one Worker,
its database, its emails); there is no other deploy config.

---

## On the platform

### Put it live

Pick **Astro app** when you create a site in the dashboard (or turn on "make it an app"), change what
you like in the editor (or ask your AI agent), then **Publish**.

**Enable the Site Database first.** This project ships migrations; a version with migrations is
refused until the site has a database. Only your account's owner can open the admin, with **View as
admin** in the dashboard. Anyone who signs up is a normal user, whatever email they use.

The platform sees `astro` and `@astrojs/cloudflare`, installs with `npm ci`, runs
`npm run build` (`prisma generate && astro build`), applies new migrations to your live database,
then deploys. If a migration fails, the previous version keeps serving.

### Accounts

- The **owner** is your account's owner, who opens the admin with **View as admin** in the dashboard or the
  editor. There's no owner sign-up, password or owner list. Owners and admins manage users at `/dashboard/users` and roles at `/dashboard/roles`.
- Confirmation and password-reset emails are sent by the platform on your site's behalf.
- Change how sign-up works in `src/server/auth-settings.ts`.

### Write a post

Add a Markdown file to `src/content/blog/` (`my-post.md` → `/blog/my-post/`) with a `title`,
`description` and `publishedAt` at the top (see `how-to-add-a-post.md` there), then Publish.

### What this site controls

| Address | Served by |
| --- | --- |
| `/`, `/book/<slug>/`, `/embed/<slug>/`, `/blog/` | this site |
| `/sitemap.xml`, `/robots.txt`, `/rss.xml` | this site (search engines, feed readers) |
| `/account/login`, `/account/register`, `/account/forgot`, … | this site (sign-in) |
| `/dashboard/…` | this site (the dashboard) |
| `/site-api/…` | this site (your API) |
| `/api/…` | the platform |
