# Booking platform: Site API reference

Every route the booking platform adds to the Site API (`/site-api/*`, Hono, `src/server/app.ts`).
Shapes are TypeScript types in `src/lib/booking.ts`, `src/lib/automations.ts` and `src/lib/contacts.ts` (browser-safe: import
them in pages and the portal). Server code: `src/server/routes/appointments.ts`, `bookings.ts`,
`booking-settings.ts`, `banners.ts`, `schedules.ts` (and `schedule-holidays.ts`), `time-off.ts`, `calendars.ts`, `limit-groups.ts`, `why-not.ts`, `hosts.ts`, `automations.ts`, `one-off-links.ts`, `one-off-meetings.ts`, `booking-tools.ts`, `contacts.ts` (and `contact-people.ts`, `contact-setup.ts`, `contact-import.ts`, `contact-deals.ts`),
slot maths in `src/server/slots.ts`, emails and jobs in `src/server/booking-notices.ts`, automations
in `src/server/automations.ts`.

## Conventions

- Call from the browser with `siteFetch` (website pages) or the portal's `api` / `siteFetch` (it
  adds the CSRF header on writes and refreshes an expired session once). Never a plain `fetch`.
- Errors: `{error: 'snake_code', message: 'Words for people.'}`. Field problems:
  `422 {error: 'invalid_input', message, fields: {fieldName: 'How to fix it.'}}`; put each
  message under its field. Answers to questions come back as `fields['answers.<questionId>']`.
- `401 token_expired` = refresh and retry (`siteFetch` does). `401 signed_out` /
  `401 sign_in_required` = send the visitor to `/account/login/?next=<this page>`.
- Times are ISO 8601 instants in UTC (`2026-11-04T10:00:00.000Z`). Dates are `YYYY-MM-DD`.
  Weekly hours and date overrides are `HH:MM` wall-clock times in the APPOINTMENT's `timezone`,
  or, for an appointment linked to a schedule, in the SCHEDULE's.
- Lists are keyset pages: pass the returned `nextBefore` / `nextCursor` back; `null` = last page.
  No totals.
- `tz` / `timezone` are IANA zones (`Europe/London`); in the browser:
  `Intl.DateTimeFormat().resolvedOptions().timeZone`.
- Languages (off until the owner offers more than English, `docs/LANGUAGES.md`): a page for clients sends its language as
  `x-client-language: es`; the `message` and `fields` of the routes for clients (booking, events, polls, ratings, payment
  links, packages, the waiting list, talk now, rooms, start forms) are then in it, `error` never changes. A booking, a ticket, a
  poll answer, a place on the waiting list and a request to talk now keep it, while the owner offers it: `BookingView`, a ticket
  (`/events/by-link/:ref`), a rating, a waiting place, a request and the joining answer have `language` only then. Shared
  answers never depend on it.
- The owner's texts in other languages are `texts`: `{field: {language: text}}` (`{"title": {"es": "Consulta"}}`; a choice of a
  question is the field `=<choice>`), beside the fields they belong to, in a service, a question, an automation and the settings.
  In an answer only where something is written; a client's page picks its language (`inLanguage`). Sent with the thing's own
  `POST`, `PATCH` or `PUT`: a field sent replaces that field in every language, `""` takes a text out, a field left out stays
  (a question's are sent whole; none sent = as they were).
  422 `fields['texts.<field>.<language>']` (a question's: `fields.questions`), or `fields.texts` over 40,000 bytes together. A choice is always booked as it was typed.

## Permissions (catalogue codenames, `src/server/permissions.ts`)

| Codename | `/me` ability | Default | Lets you |
| --- | --- | --- | --- |
| `site:appointment:manage` | `manageAppointments` | admin | create/edit/delete every appointment; every automation (the global ones too) |
| `site:appointment:manage_own` | `manageOwnAppointments` | admin, host | the same for appointments they host (and their automations) |
| `site:booking:read` | `seeBookings` | admin | see every booking, and analytics for all of them |
| `site:booking:read_own` | `seeOwnBookings` | admin, host | see bookings of appointments they host, and bookings they are a host of (round robin, collective); analytics for those |
| `site:booking:manage` | `manageBookings` | admin | book for a client, move, hand over and cancel bookings, mark no-shows and refunds, correct a client's email, send their link again, erase a client's details |
| `site:booking:manage_own` | `manageOwnBookings` | admin, host | the same for those bookings |
| `site:booking:emails` | `seeBookingEmails` | nobody (owners hold `*`) | see invitees' full email addresses (otherwise `m•••@example.com`) and, on Contacts, their phone numbers (otherwise `•••• 0000`); search contacts by address |
| `site:booking:export` | `exportBookings` | admin | export the Bookings and Contacts lists as CSV (every booking; needs `site:booking:read` too, else as `_own`) |
| `site:booking:export_own` | `exportOwnBookings` | nobody | the same for the bookings they may see with `_own` |
| `site:booking:settings` | `manageBookingSettings` | admin | turn guest booking on/off, set how clients reach the business |
| `site:schedule:manage` | `manageSchedules` | admin | every host's availability schedules and time off |
| `site:schedule:manage_own` | `manageOwnSchedules` | admin, host | their own schedules and time off |
| `site:host_profile:manage` | `manageHostProfiles` | admin | every host's public page (address, bio, time zone) |
| `site:host_profile:manage_own` | `manageOwnHostProfile` | admin, host | their own public page |
| `site:group:manage` | `manageGroups` | admin | make teams of hosts, choose each team's admins, turn on a team's page; the writes also need every permission below that a team's admin gets wider (services, bookings, hours), so nobody gives away more than they have |
| `site:webhook:manage` | `manageWebhooks` | nobody (owners hold `*`) | outgoing webhooks: add, change, test, rotate, delete, see deliveries |
| `site:setup:read` | `seeSetup` | admin | SEE the booking setup, never change it: every appointment, automation, single-use link, host's schedules, time off, page and meeting limits, and the booking settings' email problem. Every GET below marked **read** lets it in and shows every host's rows; no write does |
| `site:webhook:read` | `seeWebhooks` | nobody (owners hold `*`) | SEE the webhooks and their deliveries, never change, test or rotate them, never a secret (only `secretHint`) |
| `site:api_key:manage` | `manageApiKeys` | nobody (owners hold `*`) | make keys for the public API and AI assistants that act as them; see and remove every key (`docs/PUBLIC-API.md`) |
| `site:payments:manage` | `managePayments` | admin | pick how paid bookings are paid (the platform, or the owner's own Ezypay, Stripe or PayPal) and manage that provider's prices |
| `site:payments:view` | `seePayments` | admin (and the read-only demo role) | open the Payments screen without changing anything |

**Host** is a ready-made role: the five `_own` permissions above, for a staff member who runs their own services
(`20261222090000_everyday_booking_cases`). Admins hold the same five, so that they can give the role to somebody
(nobody gives a role that holds more than they do).

Owners hold everything. Hide UI with the abilities; every route checks again. A by-id route the
caller may not reach answers **404** (never 403), so ids are not confirmed. The two read codenames are
what the store preview's read-only demo admin holds (`prisma/demo-login.sql`, with every other `…:read`):
it opens every admin screen and every write refuses it (403), `tests/integration/demo-read-only.test.ts`.
A host with `_own` and a read codename SEES everyone's rows and still CHANGES only their own.

**An admin of a team** (`host_group_members.is_admin`; not a permission) has their `_own` permissions widened, never added to
(`src/server/reach.ts`): the team's services, the services of its people that belong to NO team, the bookings of both, the
people met there on Contacts, their waiting lists and polls, and its people's hours, time off, calendars and limits. What a member does for another team stays
404. Never widened: host pages, adding or erasing a contact, handing over a leaver's bookings, a host's no-show, settings, users,
roles, webhooks, keys, forms.

---

## Public: appointments

### `GET /site-api/appointments/:slug`
Auth: none. A LIVE appointment (DRAFT → 404). Never contains the meeting link, a hidden address, or which email
domains may book (a refusal says so). An `UNLISTED` one
answers too (its link is how people reach it, and it books), with `X-Robots-Tag: noindex` and
`Cache-Control: private, no-store`; `/book/<slug>/` then renders `<Base noindex>` with the same headers.
```jsonc
// 200
{"appointment": {
  "slug": "intro-call", "tag": 3, "title": "Intro call", "description": "…",
  "durationMin": 30,                             // the default duration
  "durationOptions": [30, 60],                   // the durations offered, default first (just [durationMin] when there is no choice)
  "locations": [                                 // the places offered, in order (1 to 5); `value` only for an address
    {"position": 0, "kind": "PLATFORM_MEETING", "value": null},
    {"position": 1, "kind": "PHONE_INVITEE", "value": null},
    {"position": 2, "kind": "IN_PERSON", "value": "12 High St, London"} // with `hideAddress`: value null and "later": true;
                                                 // "pin": {"lat", "lng"} when the address is given and has one
  ],
  "timezone": "Europe/London", "capacity": 1, "bookingWindowDays": 60, "minNoticeMin": 240,
  "windowWeekdays": false,                       // true: `bookingWindowDays` counts Mondays to Fridays in `timezone`; weekends in between are still bookable
  "host": {"name": "Ana"},                       // or null; round robin: null (not known until booked); collective: the organizer
  "assignment": "SINGLE",                        // or "ROUND_ROBIN" / "COLLECTIVE" / "FIXED_ROTATING"
  "hosts": [],                                   // collective: every host's {name}; otherwise []
  "choose": null,                                // or {"min": 1, "max": 2, "hosts": [{"key", "name"}]}: the client says who joins ("Choosing who joins")
  "repeatMax": 0,                                // the most visits a client may book at once ("Repeating it"); 0 = one at a time
  "combos": [],                                  // [{"slug", "title", "durationMin"}]: services the client may add ("Several services back to back")
  "visibility": "PUBLIC",                        // or "UNLISTED"
  "questions": [{"id": 7, "label": "Topic", "kind": "select", "required": true, "options": ["A", "B"],
                 "showIf": null}],               // or {"position": 0, "answer": "A"}: asked only when that earlier question has that answer
  "priceKeys": ["consult-50"],                   // [] = free, but for the lengths below
  "lengthPrices": [{"minutes": 60, "priceKey": "consult-80"}], // that length costs this instead of `priceKeys` (src/lib/prices.ts); [] = none
  "payWhere": "ONLINE",                          // or "LOCATION" (booked at once, paid at the visit) / "CHOICE" (the client says which: `payAt` when booking)
  "free": false,
  "guestBookingAllowed": false,                  // no account needed: guest booking on (paid: `guestPayEnabled`), and not a service that wants an account
  "allowGuests": true,                           // the invitee may add up to 10 guests (one-to-one appointments that allow it)
  "cancelCutoffMin": 240,                        // the invitee's own cancel / reschedule close this many minutes before the start
  "bookingFrom": null, "bookingUntil": null,     // the first and last day it can be booked, in `timezone`; null = `bookingWindowDays`
  "lockTimezone": false,                         // true: show its times in `timezone`, whatever the visitor's own zone
  "recorded": false,                             // its online meetings are recorded: say so before they book
  "policyText": "",                              // the owner's cancellation policy, plain text; "" = none
  "paused": false, "pausedText": "",             // true: not taking bookings for now (no times; everything that books answers 409 `paused`), and the owner's words about it
  "pausedUntil": null,                           // the day it takes bookings again ("YYYY-MM-DD", in `timezone`); null = not said
  "bannerUrl": null,                             // the picture above the page
  "approval": "OFF",                             // when a booking waits for its host ("Requests" below); OFF when it is paid, ALWAYS when it is approved first and paid then
  "approvalNoticeMin": 1440,                     // SHORT_NOTICE: when it starts in less than this many minutes
  "offerTimes": 0,                               // how many times a client may offer at once; 0 = one time only
  "allowCancel": true, "allowMove": true,        // what clients may do to their booking by themselves (`cancelCutoffMin` before the start)
  "holdMin": 0,                                  // minutes a chosen time is kept while the form is filled in; 0 = not kept
  "bookingLayout": "MONTH"                       // how its page shows the times: "MONTH", "WEEK" (days by hours) or "COLUMN" (a list per day)
}}
// 404 not_found
```
Show prices with the payments catalogue (`PriceList` / `listPrices()`, `docs/agent/payments.md`)
using `priceKeys` and `lengthPrices`; never type an amount.

### `GET /site-api/appointments/:slug/slots?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=<IANA>&duration=<minutes>`
Auth: none. Free slots between `from` and `to` (inclusive, the VISITOR's dates, at most 42 days),
each `duration` long (one of `durationOptions`; default `durationMin`; one not offered → 422
`fields.duration`). With no slot step set, slots start every `duration` minutes.
`match=<place>`: which answer was given to the question that picks the host (`appointment.match.questionId` on the page's answer, only for
a service that does): only those hosts' times. Nobody fits and the owner chose words: no days, and `nobody: "…"`.
Respects weekly hours and date overrides (its schedule's when it links one, else its own), the
booking window (or the service's own dates, at most a year from now), minimum notice, buffers, the host's other bookings, the host's time off, capacity
(group slots), unpaid holds and meeting limits (per appointment and per host, a day / week from
Monday / month in the appointment's zone; a seat in a group slot that already has a booking is not
a new meeting; time off is never a meeting; the limits may also be minutes, meetings a year, and one
limit over several services). Also a schedule's trips (its hours read in another zone), a team
service's extra hours, and `startTimes: "FIT"` (on a day something is booked, only starts next to it). One query: `booking_hosts` ∪ `busy_blocks`, each on
its GiST index (that host's rows only).
```jsonc
// 200
{"tag": 3, "timezone": "Asia/Tokyo", "from": "2026-11-02", "to": "2026-11-30",
 "days": [{"date": "2026-11-03", "slots": [
   {"start": "2026-11-02T23:00:00.000Z", "end": "2026-11-02T23:30:00.000Z", "time": "08:00", "remaining": 1}
 ]}]}
// "away": {"host": "Ana", "from": "2026-12-28", "until": "2027-01-05", "started": false, "colleague": "Ben",
//   ...}: only when the one host has time off with a colleague chosen, in the days asked for, and that
//   colleague has something people can book (`AwayNotice`: their service of the same name, or their page).
// Days without a slot are left out. 404 no such LIVE appointment. 422 fields.from / to / tz.
```
`remaining` = seats left (group slots); 1:1 slots show 1. Not cached: ask again after a 409.

`&first=1` says these are the times the booking page opens on. An empty answer to it is counted (per service and day,
nothing about the visitor) while the owner wants to hear of it (`tellNoTimes`); a page turned later never is.

A **one-off meeting** (`POST /site-api/one-off-meetings`) is a 404 on both routes above unless the request carries its
single-use link's token in the header `x-booking-link`, and stays one once the link is used or has run out.

`&hosts=<key>,<key>`: who joins, on a service with `choose` (none sent: the first `min` of them). `&with=<slug>,<slug>`: the
starts where this service and those from `combos` fit one after the other, each by its own hours, calendars, limits and notice;
a slot's `end` is the whole chain's (one read per service, side by side). 422 `fields.hosts` / `fields.extras`.

**Round robin / collective.** Each active pool host is swept on their own bookings, time off and
host limits, under the appointment's hours (its own or its linked schedule: the same hours for
every host) and its meeting limits (counted per host). Round robin offers a time when ANY counted
host is free (the union); collective only when EVERY active host is (the intersection); both show
`remaining: 1`. In `EQUAL` mode a host 3 or more meetings ahead of the active host with the fewest
is left out until the others catch up. `FIXED_ROTATING`: every fixed host AND at least one of the others is free. Still one query: each host's rows by a `LATERAL` read on
the GiST index, plus the pool's counts.

### `GET /site-api/site/menu`

Public, the same for everybody: `{events, packages, memberships}`, true while that page has something on it. The website's menu and the sitemap read it. Cached 5 minutes; saving an event or a package clears it.

### `GET /site-api/services`
Every service of the business, for `/services/`: `{services: [{slug, title, tag, description, durationOptions, locationKinds,
capacity, assignment, hosts, priceKeys, lengthPrices, free}]}`. LIVE, PUBLIC appointments whose host is an active user (pooled:
at least one active host) or that have no host, in `position` order, at most 200. `description`: its first 200 characters, without its formatting.
`hosts` is empty for round robin. One query, not cached.

### `GET /site-api/appointments/sitemap`
Auth: none. `{appointments: [{slug, updatedAt}], hosts: [{slug, updatedAt}]}`: LIVE, `PUBLIC`,
appointments (UNLISTED ones are reached by their link only),
newest first, at most 1000; and the host pages that list at least one of them (an active host with
an address), at most 1000. Both read together on a miss; cached and cleared on every appointment or
host page save. For `/sitemap.xml`: `/book/<slug>/` and `/u/<slug>/` with `lastmod` = `updatedAt`.

## Public: host pages

### `GET /site-api/hosts/:slug`
Auth: none. The page `/u/<slug>/` renders (SSR): an active host's profile, its look and the appointments they
list: LIVE and `PUBLIC` only (never a draft, an UNLISTED one or one they hid), by
`position` then oldest first, at most 100. ONE query. Never the meeting link or the host's id.
```jsonc
// 200
{"host": {"slug": "maria-lopez", "name": "Maria López", "bio": "…", "timezone": "Europe/London",
  "appointments": [{"slug": "intro-call", "title": "Intro call", "tag": 3, "description": "first 200 characters, without formatting",
    "durationMin": 30, "durationOptions": [30, 60], "locationKinds": ["PLATFORM_MEETING", "IN_PERSON"], "capacity": 1, "free": true, "paused": false, "membersOnly": false}]}}
// and headline, website, photoUrl, inSearch (false: `X-Robots-Tag: noindex`), accent, layout, border, corners, showDetails, showPrice
// 404 not_found: unknown or malformed address, no page yet, a page that is off, or a suspended host
```

### `GET /site-api/groups/page/:slug`
Auth: none. The page `/team/<slug>/` renders: a team whose page is on (else 404). `{team: {slug, name, text, members: [{name,
slug}], appointments}}`: active members in the owner's order (`slug`: their own page, null without one) and the team's listed
services, as a host page lists them. Never an id or an address.

## Public: forms that send people to the right place

`/start/<slug>/` (and `/embed/start/<slug>/` in another website's frame) asks a form's questions, then goes where the first rule
that fits says (`src/lib/routing.ts`, decided on the server).

| Method + path | Answer |
| --- | --- |
| `GET /site-api/start/:slug` | `{form: {slug, title, intro, questions}}`, a live form's only (else 404); never its rules |
| `POST /site-api/start` | `{form, answers: {questionId: …}}` → `{answer}`: `{to: "SERVICE", slug, token}`, `{to: "PAGE", path}`, `{to: "LINK", url}` or `{to: "MESSAGE", text}`; 422 `fields["answers.<id>"]`; 429 past 30 in 10 minutes from one address |
| `POST /site-api/start/carry` | `{token, appointment}` → `{values}`: what the answers fill in on that service's form (`name`, `email`, `phone`, `a1`…); `{}` when the token is wrong, old or another service's |

The answers never go into an address: the browser keeps the `token` (this tab's storage, or the fragment, which no server sees). It
opens that one entry, for the service it was sent to, for 4 hours. Sent along (`x-booking-start` with the times, `started` with a hold
and a booking), it narrows a round robin to the hosts the rule asks for, and the booking keeps the answers the service doesn't ask
itself. A place that is gone, a draft or off: "otherwise".

## Public: booking

### `POST /site-api/bookings`
Auth: none while guest booking is on (a paid one: while `guestPayEnabled` is on too), unless the service has
`requireAccount`; otherwise signed in. Rate limit:
10 per 10 minutes per IP for a guest, per account for a signed-in booker (an office behind one address isn't one budget) (`429 rate_limited`, `Retry-After`). Header **`Idempotency-Key`** (16 to 64 letters,
digits, `-`, `_`) is required: one per booking attempt, the SAME on a retry, a double click or a reload, which then
get the first answer back without booking twice. Missing or malformed: `400 idempotency_key_required`; the same key
with a different body: `409 idempotency_conflict`. A paid attempt whose checkout could not start (`502`/`503`,
booking `payment_failed`) frees its key: the same key again is a NEW attempt. Round robin: a host someone else is
booking right then is tried last, and waited for only when that can't deadlock (its lock key is above every lock
held). One below a lock already held is skipped, so under a burst `409 slot_unavailable` can mean "every host was
taken or being booked at that instant": reloading the slots shows what is really left. (Answering 503 there
instead sent every loser of a full slot back to retry: tested, and dropped.)
A host so busy that the wait for its lock passes 8 s: `503 booking_busy` (`Retry-After: 2`), nothing booked;
the same key again is a fresh try (the reschedule route answers the same).
```jsonc
{
  "appointment": "intro-call",               // slug
  "start": "2026-11-04T10:00:00.000Z",       // a slot's `start`
  "timezone": "Europe/London",               // the booker's zone (emails, manage page)
  "firstName": "Maria", "lastName": "Lopez", // required for guests (≤ 80); optional signed in (defaults to the account name)
  "email": "maria@example.com",              // guests only (ignored when signed in: the account's address is used)
  "answers": {"7": "B", "9": true, "11": ["Yoga", "Running"]}, // by question id; checkbox = true/false; checkboxes = the ticked options; date = YYYY-MM-DD
  "priceKey": "consult-50",                  // paid only, when the chosen length has several prices (checked against that length)
  "payAt": "LOCATION",                       // only when `payWhere` is CHOICE: "ONLINE" or "LOCATION" (422 fields.payAt without it); ignored otherwise
  "gateway": "stripe",                       // paid only, after a 409 choose_gateway
  "link": "<43 base64url characters>",       // optional: a single-use link's token (see "Single-use links")
  "location": 1,                             // where: a position in `locations`, or a kind ("PHONE_INVITEE"); required when several are offered
  "phone": "+44 20 7946 0000",               // the invitee's number, required for PHONE_INVITEE (E.164: + and 7–15 digits; spaces, ( ) - . and a leading 00 are fine)
  "duration": 60,                            // one of `durationOptions`; default `durationMin`
  "guests": ["ana@example.com"],             // optional, ≤ 10 addresses (11 → 422 fields.guests); lower-cased, a repeat dropped, blanks skipped; never the booker's own (422); only when `allowGuests` (422)
  "utm": {"source": "google", "campaign": "spring"}, // optional: the link's campaign tags (source, medium, campaign, term, content; ≤ 100 each). Cleaned, never refused
  "offers": ["2026-11-05T10:00:00.000Z"],    // optional: other times that suit too (`offerTimes` in all, `start` included)
  "news": true,                              // optional: they ticked the yes to news emails (never ticked beforehand); saved only while the site asks
  "hold": "<43 base64url characters>",       // optional: the time this browser keeps ("Keeping a time")
  "hosts": ["k3…"],                          // who joins, by `choose.hosts[].key`; only on a service with `choose`
  "repeat": {"every": "WEEK", "starts": ["…"]}, // several visits at once, `start` first ("Repeating it")
  "extras": ["wash"],                        // services from `combos`, right after this one, in the owner's order
  "successPath": "/thanks/",                 // paid only: where the payment returns (a site path); default /thanks/
  "cancelPath": "/book/intro-call/"          // paid only; default /book/<slug>/
}
```
Answers:
```jsonc
// 201 free → CONFIRMED (the confirmation email with the manage link is on its way)
{"booking": BookingView, "redirectUrl": "https://example.com/next" /* or null */, "checkout": null}
// 201 its host answers first → PENDING_APPROVAL (see "Requests"); redirectUrl is null: nothing is booked yet
{"booking": BookingView, "redirectUrl": null, "checkout": null}
// 201 paid at the location → CONFIRMED at once, with `booking.toPay` ("£45.00"): the amount as it is now, kept on the booking
{"booking": BookingView, "redirectUrl": null, "checkout": null}
// 201 paid → PENDING_PAYMENT, seat held 30 minutes; open the checkout like the Buy button does
{"booking": BookingView, "redirectUrl": null,
 "checkout": {"id": "pcs_…", "mode": "test", "embedded": {…}, "redirectUrl": "/checkout/?id=pcs_…"}}
// 201 paid at the owner's OWN provider (see "Owner: payments"): open `embedded` with openCheckout()
{"booking": BookingView, "redirectUrl": null,
 "checkout": {"id": "ppc_12", "ref": 12, "provider": "stripe", "mode": "test", "embedded": {"kind": "window", …}, "redirectUrl": null}}
```
`BookingView` = `{status, startsAt, endsAt, timezone, firstName, appointment: {slug, title,
durationMin /* this booking's own */}, location: {kind, value}, canChange, changesCloseAt, guests,
platformMeeting, host, toPay, policyText, calendar: {title, text}, offers?}` (`offers`: a request's times, when it offers several; read with its link only). `calendar`: its calendar entry's words. `changesCloseAt`: when the invitee's own cancel and reschedule close (the start minus
the appointment's `cancelCutoffMin`); `guests`: the addresses the invitee added, in order.

**Which addresses may book.** With an `emailRule`, an address it refuses answers 422 `fields.email` (signed in: the
account's own address counts). A listed domain covers its subdomains. Staff booking for a client are not bound by it.

**Follow-on questions.** A question whose `showIf` isn't met was not asked: an answer sent for it is dropped, and it is
never missed. One that follows a question that wasn't asked isn't asked either.

**Requests** (`src/lib/approval.ts` `needsApproval`). The booking waits for its host when `approval` is `ALWAYS`, `SHORT_NOTICE`
(it starts in less than `approvalNoticeMin`) or `FREE_EMAIL` (Gmail, Yahoo and the like, or no address), or when the client
offers several times. Never when it is paid: the payment books it (but see "Approve first, then pay"). It is `PENDING_APPROVAL` and keeps its time until then
(several times offered: none is kept, the host picks one and it is checked again). The client gets "Request sent" with a link
that takes it back at any time (`withdrawn`, no cutoff); the hosts get "New request". Approved, it is CONFIRMED and the usual
emails go, the link staying the same. Declined, taken back or not answered by its (last) start, it is CANCELLED with
`cancelReason` `declined`, `withdrawn` or `not_answered`: its time is free, a single-use link gets its use back, and it was
never a booking for automations, webhooks, calendars and analytics. Each seat of a group session is its own request.
Analytics counts it as booked on the day it was approved (`bookings.approved_at`). A new host of the service gets its waiting requests and is told.

**Approve first, then pay** (`approveThenPay`, `payWithinHours`; `src/server/approve-pay.ts`). Only for a service with a price paid
`ONLINE`; off, everything is as before. Every booking of it by a client is a request (201, `checkout: null`, nothing charged; its price, and
the one a coupon opened, are written on it). Approved, it is `PENDING_PAYMENT` with `bookings.pay_asked_at`: `BookingView.payUntil` (and
`payAmount`), the earlier of `payWithinHours` from then and its start. The client gets "Approved: pay to confirm" with their link; the hosts'
"New booking", reminders and automations wait for the payment. One paid with a package's visit, of a free length, or approved with
`{free: true}` is CONFIRMED at once. The payment confirms it as any paid booking's does. Not paid in time: CANCELLED (`payment_timeout`),
its time, link and coupon free again, the client and the hosts told; a payment that still arrives confirms it when its time is free, else
it is a refund owed. The client is reminded once, a day before the deadline or halfway when they have less than two days
(`bookings.pay_reminded_at`; asked again, by a new deadline or address, once more). While it waits staff may send the link again, correct
the address, give more time or book it without the payment (`src/server/unpaid.ts`). Leaving the checkout leads back to the request through
`GET /site-api/bookings/pay-back/:id`: a 303 to its page, by a link the browser that pressed Pay keeps in an http-only cookie, so the
provider never sees it; any other browser goes to `/book/manage/`. Taken back by the client, or cancelled by staff (`withdrawn`, `declined`): the same, and money that still arrives is owed back.

**Keeping a time** (`holdMin`). `POST /site-api/bookings/hold` `{appointment, start, duration?, hold?}` → `{hold, until}`: the
time is this browser's until `until`, and `hold` (send it back to move it, and with the booking) is the only proof of it. No
one is asked who they are. `409 slot_unavailable`: taken. `{hold: null, until: null}`: not kept, and still theirs to book (the
service doesn't, or over 30 in 10 minutes from one IP). `start: null` lets it go. Staff aren't bound by it.

**Choosing who joins** (`chooseMin` / `chooseMax`, collective only; `src/server/choose-hosts.ts`). The client ticks between `min` and
`max` of `choose.hosts`; from then on the service is a collective one with exactly those hosts: free times, locks and limits. The
booking keeps them when it moves. A `key` is a signed short code, never a user id. 422 `fields.hosts`.

**Booked in one go** (`src/server/booking-sets.ts`). A repeat or a chain is one transaction: the client's locks, then every host's lock
once, ascending, then each booking by the same statement as any other. All of them or none. `409 set_unavailable` `{at}` (the time
that was refused, or null) leaves nothing behind. The bookings share `bookings.series_id`; the first is what the 201 answers, with
`set: {kind: "SERIES" | "CHAIN", every, visits: [{title, start, end}]}`. One confirmation email lists them all; reminders go per visit.
Only for a free one-to-one service booked at once (no approval, no offering several times); no guests.

- **Repeating it** (`seriesMax`; one host or round robin). `every`: `WEEK`, `TWO_WEEKS` or `MONTH` (the same day number; a shorter month
  uses its last day), at the same clock time in the service's zone. 2 to `repeatMax` starts, any of which may have been changed or left
  out. Round robin: one host who is free every time, else 409. One upcoming booking per person is about the whole repeat;
  `maxUpcoming` counts each visit.
- **Several services back to back** (`combos`; one host). One booking per service, with no buffers between them. Only the first one's
  questions are asked and its place is used for all. Each service's own hours, notice, limits, email rule and upcoming limit hold.
  A new time for one (client or staff) moves all that are still to come, or none; cancelling one frees only its time; handing one to
  another host leaves the others.

| Method + path | Auth | 200 | Errors |
| --- | --- | --- | --- |
| `GET /site-api/repeat/:slug?start=&every=&count=&duration=` (or `?starts=<ISO>,<ISO>`; `match=` as for the times) | none | `{visits: [{start, end, state}], sameHost}`: `state` is `free`, `taken` or `closed` (not a time people can book); `sameHost: false`: nobody is free on every date | 404 (also when it can't be repeated), 409 `slot_unavailable`, 422 |
| `GET /site-api/visits/:token` | the manage link of any of them | `{kind, every, visits: [{title, startsAt, endsAt, timezone, status, current, path, canCancel, canMove}]}`, `path`: each one's own manage page | 404 |
| `POST /site-api/visits/:token/cancel` | the same | body `{reason?}` → `{ok, cancelled, left}`: all that may still be cancelled, with one email | 404, 409 `too_late`, 429 |
| `GET /site-api/visits/:token/invite.ics` | the same | one calendar file with all of them | 404 |
| `GET /site-api/visits/admin/:id`, `POST …/cancel` | `site:booking:read` / `site:booking:manage` (or `_own`) | the same for staff, from a booking they may read; `notifies`: cancelling those that are left emails the client by itself (one of their services with `notifyCancelled` is enough, for the client's one email is about them all); the cancel takes `{reason?, emailClient?}` (as a cancel of one) and is audited `booking_set_cancelled` | 404 |

**Blocked people** (below) get `403 not_allowed`, "You can’t book this online. Please contact us instead.", whatever is on the list.

**A guest who pays** (`guestPayEnabled`) has no account to find the booking by: the 201 sets `bk_claim`, an http-only cookie
(2 hours) with the booking's id and a signature. It lets that browser see the checkout, the thanks page and its status, and
leave the checkout and book again. It never opens the manage page: that is the emailed link's. Nobody else's typed address
lets a running hold go.

**`redirectUrl`** is the service's own thank-you page. With `redirectDetails`, its address also gets `service`, `start`,
`end`, `timezone`, `host`, `first_name`, `last_name`, `email` and the `utm_…` tags; what it already had stays.

**Links that fill the form in** (`src/lib/booking-prefill.ts`, in the browser): `/book/<slug>/?name=&first_name=&last_name=&email=&phone=&guests=&a1=…&a20=`
(`a1` = the first question; several ticks with commas) and `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`,
`utm_content`. Kept for the tab, and what is about the person leaves the address at once. `embed.js` passes the host page's `utm_…` on.

**Guests** (step 2.5) are inserted by the booking's own statement (`booking_guests`). They are
**never emailed**: their addresses were typed by the visitor for someone else, on a form anyone can
open (`docs/agent/email.md` › Who you may email). Each guest gets a token of their OWN (only its hash
kept, the same on every retry of the confirmation) that opens the calendar file (them as the only
`ATTENDEE`, no manage link) and `/b/<token>/join` (as `guest-<booking>-<n>`); every other `by-token`
route answers it 404. The invitee's confirmation lists each guest with those two links to forward, and
their rescheduled and cancelled emails ask them to tell their guests. Guests get no automation (a rule's
`guest` recipient is the invitee only). The platform meeting has room for them. Guests only where the
appointment allows them (one-to-one), 10 at most, each address at most 3 an hour (`guestInvite`,
whoever adds it) and 20 guests an hour per IP (`guests`), counted in the same rate-limit statement as
the booking (`429 rate_limited`).
`location` is the place chosen when booking (kept by the booking: a later edit of the appointment
does not move it): `IN_PERSON` the address, `PHONE_HOST` the host's number, `LINK` the host's link
(only when CONFIRMED, else `null`; an address with `hideAddress` too, `later: true`; an address given has its service's `pin` {lat, lng}, if any), `PHONE_INVITEE` the invitee's own number MASKED (`•••• 0000`;
whole only to hosts and staff), `PLATFORM_MEETING` `null`. `platformMeeting`: the booking has a
platform meeting (it chose `PLATFORM_MEETING`): join through `/b/<token>/join`, never a stored link.
422 `fields.location` (several offered and none chosen, or one not offered), `fields.phone` (missing
or not E.164 for `PHONE_INVITEE`), `fields.duration` (not offered). A reschedule keeps the booking's
duration and place (the new time is checked for that duration).
Right after booking it is `false`: the meeting is made by the outbox drain (see "Emails and
background jobs").

Paid flow: go to `checkout.redirectUrl` (or mount `EmbeddedCheckout` with `checkout.embedded`). At the owner's
own provider (`checkout.provider` set, `redirectUrl` null): `openCheckout({id, embedded})` (`src/lib/checkout-session.ts`)
with `getStatus` reading `GET /site-api/provider-checkout/<ref>/status`; paid → `/thanks-provider/?ref=<ref>`, which
confirms with the provider (below). The amount is always the stored price's: money fields in the body are ignored.
After paying, the thanks page (`/thanks/`, `GET /site-api/checkout/:id`) confirms the payment. It answers `{checkout, booking}`:
`booking` is `{status, cancelReason, needsRefund, startsAt, endsAt, timezone, appointment: {title, slug, tag}, location,
googleUrl}` for the signed-in buyer who owns it, and null for anyone else or a payment that was for no booking. The
host's link and `googleUrl` come only once it is CONFIRMED. With the payment confirmed,
the booking becomes CONFIRMED and the confirmation email goes out. A failed or abandoned payment
frees the seat (`payment_failed` / after 30 minutes `payment_timeout`). A payment that arrives after the hold
ran out takes the seat again when it is still free (CONFIRMED as usual); when the time was taken meanwhile, the
booking stays CANCELLED with `cancelReason: "paid_slot_taken"`, the checkout and the booking are marked `needs_refund`, the invitee
gets "Not booked" and every host "Refund owed" (refund it in the payments dashboard): money that arrived is never
ignored. A payment for a booking that was cancelled another way meanwhile (the host, the invitee) marks it
`needs_refund` too.

A service whose host's account is no longer active answers `404 not_found` everywhere (page, slots, booking); a round robin
goes on with the hosts still active. An address may book 3 times an hour (`guestEmail`), 10 on a service with `allowRepeat`.

Errors: `401 sign_in_required` (guest booking off, a service that wants an account, or paid without `guestPayEnabled`) · `403 not_allowed` (blocked) · `401 token_expired` · `404
not_found` (not LIVE) · `409 slot_unavailable` (taken / not a slot / a meeting limit is
reached / inside the host's time off; reload slots) · `409
already_booked` (one UPCOMING booking per email or account per appointment, unless it has `allowRepeat`: a booking whose meeting has ended is released (`released_at`) when the same person books again, so a repeat client books the next session) · `409 choose_gateway` with
`gateways: [{slug, name}]` (ask, then post again with `gateway`) · `422 invalid_input` ·
`429 rate_limited` · `400 idempotency_key_required` · `409 idempotency_conflict` · `502/503` payments
problem (message in words). At the owner's own provider: `409 price_unavailable` (the picked provider has no price
on sale with the appointment's key, in the mode its keys are in now; nothing held) · `409 choose_gateway` (Ezypay
with several gateways) · `422/502/503 checkout_failed` (the provider refused or did not answer: the hold is released
like `payment_failed`, a single-use link gets its use back, the key is freed). With `link`: `404
link_not_found` (unknown, revoked, malformed, or another appointment's link) · `410 link_used` (no
uses left, a race lost included) · `410 link_expired`; a link problem is answered before the time's.

After a 201: when `redirectUrl` is set, send the visitor there (it is an `https:` URL the admin
chose); otherwise show the confirmation in place.

### The manage link: `/book/manage/<token>/`
The confirmation email links to that page. `<token>` is 43 base64url characters; only its hash is
stored, and it only ever travels in emails to the booker. The page reads it from its own URL path and calls:

| Method + path | Auth | Body | 200 | Errors |
| --- | --- | --- | --- | --- |
| `GET /site-api/bookings/by-token/:token` | the token | — | `{booking: BookingView, service: PublicAppointment \| null}` (`service`: only while `canMove`) | 404 |
| `POST /site-api/bookings/by-token/:token/language` | the token | `{language}`: one the owner offers | `{ok: true}`: its pages and later emails are in it; the bookings made with it too | 404, 422 `fields.language` |
| `POST /site-api/bookings/by-token/:token/pay` | the token; one booked with an account: signed in to it | `{gateway?}` | 201 `{checkout}` as from `POST /bookings`; the open checkout again while there is one, so there is never a second to pay. 200 `{paid: true}`: nothing left to pay | 404, 401 `sign_in_required`, 409 `booking_not_pending` (not approved, taken back, too late) / `choose_gateway` / `price_unavailable`, 502 / 503 `checkout_failed` |
| `POST /site-api/bookings/by-token/:token/cancel` | the token | `{reason?}` (≤ 500, the host sees it) | `{booking}` (status CANCELLED; repeating it answers the same) | 404, 409 `too_late`, 422 `fields.reason` |
| `POST /site-api/bookings/by-token/:token/reschedule` | the token | `{start, timezone?}` | `{booking}` at the new time | 404, 409 `too_late` / `slot_unavailable` / `not_bookable`, 422 |
| `GET /site-api/bookings/by-token/:token/slots?from=&to=&tz=` | the token | — | the times it may move to, at its own length, shaped as the public slots route | 404, 409 `too_late` / `not_allowed` / `not_bookable`, 422 |
| `PUT /site-api/bookings/by-token/:token/guests` | the token | `{guests: string[]}`: the whole list as it should be, ≤ 10 | `{guests: GuestLink[]}`: each guest's own calendar and joining link, to forward (guests are never emailed; who stays keeps their link) | 404, 409 `not_allowed` / `booking_changed`, 422 `fields.guests`, 429 |
| `GET /site-api/bookings/by-token/:token/invite.ics` | the token, or a guest's | — | `text/calendar` (attachment `booking.ics`), see below | 404 (bad or unknown token, or still unpaid) |
| `GET /site-api/bookings/by-token/:token/join` | the token, or a guest's | — | `{url, expiresAt}`: a fresh link into THIS booking's meeting (or the host's own `LINK` the booking chose, `expiresAt: null`) | 404; 409 `not_active` (not CONFIRMED) / `no_meeting` / `not_live` (+ `startsAt`, `timezone`); 410 `meeting_over`; 429; 503 `meetings_unavailable` |
| `POST /site-api/recordings/by-token/:token` | the client's token (never a guest's) | — | `{state, link?}`: the recorded meeting of a CONFIRMED booking that is over, when its room was made with `recordingFor: "CLIENT"`. `state`: `play` (+ `link: {url, expiresAt, kind}`, short-lived, theirs: never keep it), `not_ready`, `gone` (deleted after 30 days) or `none` (`not_ready` too while the meeting runs over its time). `BookingView` and `MyBooking` say it first: `watch` = `later` (over, staff haven't saved it), `ready` (`canWatch` is true), `gone`, or null | 404 (also when they may not watch); 429; 503 `recording_unavailable` |

The calendar file is always the booking's newest version: times in UTC with the booker's zone in
`X-WR-TIMEZONE`, `METHOD:PUBLISH` (`CANCEL` once cancelled, `STATUS:CANCELLED`), UID
`booking-<id>@<site host>` (it never changes, so calendar apps replace their entry), `SEQUENCE` =
the booking's `version` (+1 on every reschedule and cancel). Its description holds the join page
and the manage link; each guest is an `ATTENDEE` (a guest's own file: only them, no manage link). The confirmation email links to it, and to Google Calendar's "add" link (which
carries no token); the manage page shows both.

`/b/<token>/join` (an SSR page, `noindex`, never cached) calls the `join` route and redirects to
the link it answers; otherwise it says why in words ("starts at …", "cancelled", "ended"). The
link is asked for per click and never stored, cached or emailed (`docs/agent/meetings.md`).

Cancel / reschedule close the appointment's `cancelCutoffMin` before the start (240 minutes when it
has none; `canChange` and `changesCloseAt` say so), read fresh in the statement that makes the change;
staff cancel at any time. A `too_late` message says how long before (`less than 1 day to go`). Pick the new time from
the booking's own slots route (above). POSTs and `join` share a limit of 20 per 10 minutes per IP. Keep the token out of
analytics and logs; don't put it in a query string.

`BookingView` says what they may do now: `canCancel`, `canMove`, `canEditGuests`; and why: `allowCancel` / `allowMove` (the
service's choice; 409 `not_allowed` when off), `moveAsked` (the host asked for a new time: they may move it whatever the
cutoff and the service say, until they do or it ends), and a visit that ended at most `movePastDays` days ago, unless it was
paid, marked a no-show, or the client has another upcoming booking since and the service allows one.

For a request, `cancel` takes it back (at any time) and `reschedule` and the calendar file aren't there yet (409, 404).

**"Yes, I'm coming".** An automation's reminder with `askAttending` links to `/book/coming/<id>.<token>/`. The token is made
from the booking and its start: it changes nothing but this, says nothing about the client, and stops working once the booking
moves (they are asked again). Opening the page changes nothing, since mail scanners open every link: the button does.

| Method + path | Auth | 200 | Errors |
| --- | --- | --- | --- |
| `GET /site-api/bookings/coming/:ref` | the link | `{booking: {status, startsAt, endsAt, timezone, title, tag, attending, allowCancel, allowMove}}` | 404 |
| `POST /site-api/bookings/coming/:ref` | the link | the same, `attending: true`; repeating it answers the same | 404, 409 `not_active`, 429 |

**The link is lost.** `/book/manage/` ("Find your booking") asks for the address and calls `POST /site-api/bookings/find-links`
`{email}`: always 202 `{ok, message}`, whether or not somebody booked with it (the lookup runs after the answer), 422 for no
address, 429 over 10 in 10 minutes per IP or 3 an hour per address. Guests' upcoming confirmed bookings go to that
address in one email, a link each. A link that can still be worked out from the booking is the same one; otherwise a new
one replaces it. Staff send it from the booking (`POST …/admin/:id/resend`).

### Single-use links: `/book/<slug>/?link#<token>`
A link the host makes in the dashboard (below) books ONE appointment, an UNLISTED one too (a DRAFT
never), up to `maxUses` times (1 by default, as Calendly) before it expires. Calendly's single-use link
is `max_event_count: 1`; ours allows 1–100. `<token>` is 32 random bytes in base64url (43 characters),
the manage link's kind: only its SHA-256 is stored, and it is shown once, when the link is made.

It sits in the address's **fragment**: browsers never send it to a server, so it reaches no request
log, analytics or `Referer`. `?link` tells the page it is a link: `X-Robots-Tag: noindex`,
`Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, no canonical. The page keeps the
token for its tab (`sessionStorage`, so a reload or a sign-in round trip keeps it), strips it from the
address, asks `POST /site-api/one-off-links/status`, then sends it as `link` in `POST /site-api/bookings`.

The booking spends a use in its own statement: `UPDATE one_off_links SET uses = uses + 1 WHERE
token_hash = … AND appointment_id = … AND uses < max_uses AND expires_at > now()`, run only when the
seat is free and required for the insert (a race on one link: one booking, the rest `410 link_used`;
the CHECK `uses <= max_uses` is the backstop). A taken time, a meeting limit or "already booked"
leaves the use untouched. **A cancel or a no-show never gives the use back** (as Calendly): the host
makes a new link. A reschedule doesn't spend one. A paid appointment spends it when the seat is held;
a checkout that fails to start gives it back, a payment that fails or runs out later doesn't.

| Method + path | Auth | Body | 200 | Errors |
| --- | --- | --- | --- | --- |
| `POST /site-api/one-off-links/status` | none | `{appointment: slug, token}` | `{link: {usesLeft, expiresAt}}` (`private, no-store`) | `404 link_not_found` (also a DRAFT appointment), `410 link_used` / `link_expired` |

## Signed in: my bookings

The dashboard's **Your bookings** screen (`/dashboard/my-bookings`, every signed-in person) lists these, moves one and cancels one; `?view=calendar` shows them on a month.

Mine = booked with my account, and, **only once my address is verified**, the ones made without an account (as a guest, or by staff) with that same address, unless erased. One rule for the list, the calendar and every `/mine/:id` route (`src/server/my-bookings.ts`); anybody else's is a 404.

| Method + path | Auth | Answer |
| --- | --- | --- |
| `GET /site-api/bookings/mine?when=&cursor=` | signed in | `{items: MyBooking[], nextCursor}`, 25 a page. `when=upcoming`: still to come, the next one first; `when=past`: over or cancelled, newest first; neither: all, newest first |
| `GET /site-api/bookings/mine?from=&to=&tz=` | signed in | the calendar's: `{items: MyBooking[], nextCursor: null, truncated}`, mine that start on those days (`from` and `to` like `2026-11-02`, both included, at most 42 days, in `tz`, UTC without one), the first one first, whatever their status; at most 200 (`truncated`: there were more). `when` and `cursor` do nothing here. 422 `fields.from`, `fields.to`, `fields.tz` |
| `GET /site-api/bookings/mine/:id/join` | signed in, own booking | `{url, expiresAt}`: a fresh link into its meeting; the same answers and errors as `by-token/:token/join`; 404 not mine |
| `POST /site-api/recordings/mine/:id` | signed in, own booking | as `recordings/by-token/:token` |
| `POST /site-api/bookings/mine/:id/cancel` | signed in, own booking | body `{reason?}` (≤ 500); `{booking: BookingView}`; 404 not mine, 409 `too_late` (the appointment's cutoff; an unpaid hold can be let go at any time), 422 |
| `GET /site-api/bookings/mine/:id/slots`, `PUT /site-api/bookings/mine/:id/guests` | signed in, own booking | as `by-token/:token/slots` and `by-token/:token/guests`; 404 not mine |
| `POST /site-api/bookings/mine/:id/reschedule` | signed in, own booking | body `{start, timezone?}`; the same rules, answers and errors as `by-token/:token/reschedule`; 404 not mine |

`MyBooking` = `{id, status, startsAt, endsAt, timezone, appointment: {slug, title, durationMin},
location: {kind, value, pin?}, canChange, platformMeeting, host, offers?, fromMembership, fromPackage, paid?, toPay?, calendar?, rate?: {path, stars}}` (as in `BookingView`; `paid`: cancelling owes the money back; `calendar`: while confirmed and not over; `rate`: over and still open for a rating, while ratings are on; `offers`: every time of a request that offers several; `host`: who it is with, null when nobody is named).

## Settings

| Method + path | Auth | Body | Answer |
| --- | --- | --- | --- |
| `GET /site-api/booking-settings` | none | — | `{settings: {guestBookingEnabled, guestPayEnabled, contactEmail, contactPhone, privacyUrl, bookingTheme, bookingAccent, wordHost, wordGuest, wordEvent, weekStartsOn, ratingsEnabled, ratingsPublic, newsEnabled, newsText, unfinishedEnabled, unfinishedHours}}` (`newsEnabled`, `unfinishedEnabled`: off until the owner turns them on, see "Emails that need a yes"; `ratingsEnabled`, `ratingsPublic`: off until the owner turns them on, see Ratings; `bookingTheme` LIGHT, DARK or AUTO; `bookingAccent` 1–6: one of the ready colours for every booking page and embed, null = the site's own; `weekStartsOn` 0 = Sunday … 6 = Saturday, 1 until set: the booking pages, the staff calendar and "This week", never the meeting limits; the rest null until set; public: the booking pages show them). Also `clientLanguage` (the default) and `clientLanguages` (the others offered), only once the owner offers more than English: see Languages |
| `GET /site-api/booking-settings/owner` | `site:booking:settings` | — | `{ownerEmail, tellNoTimes}`: where the site owner's own booking emails go (null: the contact email), and whether they are told when visitors find no free time (off). Never in the public answer |
| `PUT /site-api/booking-settings` | `site:booking:settings` | any of `{tellNoTimes: boolean, newsEnabled: boolean, newsText: string (≤ 200; empty = our words), unfinishedEnabled: boolean, unfinishedHours: 1–48, ratingsEnabled: boolean, ratingsPublic: boolean, guestBookingEnabled: boolean, guestPayEnabled: boolean (guests may pay without an account, where guest booking is on), contactEmail: string \| null, contactPhone: string \| null, privacyUrl: string \| null, bookingTheme: "LIGHT" \| "DARK" \| "AUTO", bookingAccent: 1–6 \| null, wordHost / wordGuest / wordEvent: string \| null (one of each, letters, ≤ 30: "Coach"), weekStartsOn: 0–6, clientLanguage: "en" \| "es" \| "ar" \| "fr" \| "de" \| "pt-BR" \| "it" \| "nl" \| "bn", clientLanguages: the same codes, each once (sent with `clientLanguage`), ownerEmail: string \| null}` (E.164; https only; null or empty clears it; `ownerEmail` is not in the answer) | `{settings}`; 422; audited (which ones changed, never the details) |
| `GET /site-api/booking-settings/translations/:language` | `site:booking:settings` or **read** | — | `{language, roles, items: [{key, english, ours, yours?}]}`: our texts for clients in a language, and the owner's corrections (a text, or one for each plural form). 404 for English and unknown languages |
| `PUT /site-api/booking-settings/translations` | `site:booking:settings` | `{language, key, text}` (the same variables, plain text, ≤ 1000; every plural form; `null` = ours back) | `{ok: true}`; read at once by pages and emails; the public settings have them as `corrections`, once languages are offered; 422 `fields.text` or `fields['text.<form>']`; 404; 409 `too_many_corrections`; audited `translation_changed` (which text, never its words) |
| `GET /site-api/own-texts/:language` | `site:appointment:manage` or **read** `site:setup:read` | — | `{language, items, more}`: what the owner wrote for clients (live services, their questions and choices, emails) and nobody wrote in this language yet, at most 100 at once. Our own ready texts are never in it. 404 for English and languages not offered |
| `PUT /site-api/own-texts/questions/:id` | `site:appointment:manage` | `{texts}`: a question's, each field in every language | `{ok: true}`; 404; 422. A service's and an email's texts are saved where they always were |
| `GET /site-api/booking-settings/email` | `site:booking:settings` or **read** `site:setup:read` | — | `{problem: {code, message, since} \| null}`: why booking emails can't go out (`not_set_up`, `no_emails`, `domain_not_verified`, `paused`, `trial_recipient`; `marketing_not_set_up`, `marketing_not_included`: only the ones that bring a client back, cleared by the next news that goes), in our own words, shown on the dashboard overview; recorded by a refused send (at most once an hour per problem), cleared by the next email that goes |
| `GET /site-api/booking-settings/extras` | signed in | — | `{on: ["events" \| "polls" \| "templates" \| "teams" \| "routing"]}`: the bigger tools the dashboard shows (`src/lib/extras.ts`), none to begin with. Only screens: a public page of one keeps working while it is off |
| `PUT /site-api/booking-settings/extras` | `site:booking:settings` | `{name, on: boolean}` | `{on}` after it; 422; audited |
| `GET /site-api/booking-settings/video` | `site:appointment:manage` / `_own` or **read** | — | `{room: "ok" \| "full" \| "off" \| null}`: whether a recording could be saved as a video now, cached 5 minutes; null when the platform doesn't say. Never the hours |
| `GET /site-api/booking-settings/meetings` | `site:booking:settings` or **read** | — | `{available: boolean \| null}`: whether online meetings are set up; null when the platform doesn't say. The overview warns when a live service needs them and they aren't |

---

## Staff: appointments (`site:appointment:manage`, or `_own` for appointments they host)

The four GETs (prices, list, one, host limits) are also **read** (`site:setup:read`: every host's, Magic
Slots included); POST, PATCH, DELETE and the PUT need `manage` / `_own` as before.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/appointments/prices` | `{prices: PriceOption[], ready, mode}`: the catalogue's ONE-TIME prices (`{key, name, amountCents, currency, interval}`); 503 when payments are unreachable |
| `GET /site-api/appointments/manage?before=&status=&type=&hostId=&length=&place=&search=` | `{items: AppointmentSummary[], nextBefore}` (each with `id, tag, slug, title, type, status, visibility, position, durationMin, durationOptions, locationKinds, capacity, host, updatedAt, priceKeys, paused, membersOnly, approval`) newest first, 20 a page; `status` DRAFT / LIVE (paused ones too) / PAUSED (live or draft), `hostId` the services that host owns or is one of the hosts of (404 for somebody the viewer doesn't look after), `length` SHORT (to 30 min) / MEDIUM (31 to 60) / LONG and `place` IN_PERSON / PHONE / ROOM / LINK (any length or place offered counts; another word is ignored), `search` in the title; all together; `_own` holders see only theirs |
| `GET /site-api/appointments/manage/hosts` | `{items: [{id, name, active}]}`, by name (≤ 500): who has a service in that list, for its Host filter, `active` false for a suspended account; same people as the list, `_own` holders get only themselves and their teams' people; names, never an address |
| `GET /site-api/appointments/manage/:id` | `{appointment: AppointmentAdmin}`; 404 |
| `POST /site-api/appointments/manage` | 201 `{appointment}`; 403 (another host without `manage`); 409 slug taken; 422; 503 payments |
| `POST /site-api/appointments/manage/:id/duplicate` | `Idempotency-Key` header required. 201 `{id, slug, title, emailsLeftOut, notCopied}`: a DRAFT copy titled “… (copy)” with its own free address and its settings, hours, questions, places, hosts, prices, texts and emails. Not copied: its title in other languages, a pause with its words and day, bookings, waiting list, links, coupons, packages it is in, site-wide automations for chosen services, the picture, round robin’s counts, shared meeting limits, calendar choices, the link to a template; its team, unless the viewer may put services in it; emails to a fixed address without `manage` (`emailsLeftOut` = how many). `notCopied` names what this original has and the copy lacks: `picture`, `coupons`, `packages`, `emails`, `calendars`, `limits`. 400 `idempotency_key_required`; 403 (a host the viewer can’t make services for); 404; 409 `not_allowed` (a template, a one-off meeting, a poll’s service), `host_inactive`, `too_long`, `idempotency_conflict`; audited `appointment_created` with `copyOf` |
| `PATCH /site-api/appointments/manage/:id` | `{appointment}`; send only what changes; a list you send REPLACES the whole list (`hosts` too), and only a list that differs from the stored one is written; edits of one appointment at once run one after the other (a row lock), each against what the last one saved. `questions` keep their ids: send each question's `id` (from `GET`) and it is matched by id (renamed, moved or changed, it keeps its id; an id the appointment doesn't have is a new question); without ids, a question is matched by its label, then by its place; a question left out is deleted. Answers, and a booking page already open, refer to questions by id. A new `hostId` moves upcoming bookings to that host when the appointment is and stays one-host, under both hosts' locks, each at a new `version` with its effects queued (its platform meeting is made again; the clients and both hosts are emailed, the time is the same); 409 `fields.hostId`, nothing changed, when any of them falls on that host's bookings, holds, time off or outside calendars (buffers included). A pool change never moves a booking. 409 `fields.slug` only when another appointment has the address; a linked schedule must be the (new) host's (422 `fields.scheduleId`); a pool change is audited (`appointment_pool_changed`) |
| `GET /site-api/appointments/manage/:id/upcoming` | `{bookings}`: how many are still to come with its host now (1,000 at most), before a new host takes them over; 404 |
| `POST /site-api/appointments/manage/:id/places` | body `{kind, from: string[]}` → `{changed}`: its upcoming bookings still at an old address, number or link (`IN_PERSON`, `PHONE_HOST`, `LINK`) get the one the service has now, and each client is emailed. 409 `not_allowed` when it has none or several of that kind; 404; audited `booking_places_changed`. A PATCH that changes the locations answers `places: [{kind, from, to, bookings}]`: what to offer |
| `DELETE /site-api/appointments/manage/:id` | `{ok: true}`; 409 `has_bookings` (set it to DRAFT instead); audited |
| `POST /site-api/appointments/manage/bulk` | body `{ids (1–50), action: "publish" \| "draft" \| "pause" \| "resume" \| "delete"}` → `{done: number[], skipped: [{id, reason}]}`: each by the rule of its own button; one that isn't mine is "No such appointment."; one audit row with the ids |
| `GET /site-api/appointments/host-limits?hostId=` | `{limits: {hostId, maxPerDay, maxPerWeek, maxPerMonth, maxPerYear, maxMinutesPerDay, maxMinutesPerWeek, maxMinutesPerMonth}}` (null = no limit); default me; another host needs `site:appointment:manage` or `site:setup:read` (else 404); 404 unknown host |
| `PUT /site-api/appointments/host-limits` | body `{hostId?}` and those limits (within the bounds of an appointment's, or null): the host's meetings across all their appointments; `{limits}`; another host needs `site:appointment:manage` (never `site:setup:read`), else 404; 422; audited |
| `GET /site-api/combos?hostId=` | `{services: [{id, title, durationMin, live, requireAccount, members}]}`: that host's services that may be combined with one another; same people as `host-limits` |
| `GET /site-api/limit-groups?hostId=` | `{hostId, items: LimitGroup[], services}`: one limit over several of a host's services together, and the services to choose from; same people as `host-limits` |
| `POST /site-api/limit-groups` | body `{hostId?, services: number[] (2–100, that host's), maxPerDay, maxPerWeek, maxPerMonth}` (one at least); 201 `{group}`; 409 `too_many_limits` (10 a host); 422; 404; audited |
| `PUT /site-api/limit-groups/:id`, `DELETE …/:id` | the same body, all of it; `{group}` / `{ok: true}`; 404 another host's without `manage`; audited |

Body (create; every field optional on PATCH):
```jsonc
{
  "title": "Intro call",              // 1–120, required on create
  "tag": 3,                           // colour tag 1–6 from the design system; null = default
  "slug": "intro-call",               // optional: made from the title; a-z 0-9 and dashes, ≤ 100
  "durationMin": 30,                  // required on create; presets 15/30/45/60 or any 5–720
  "slotStepMin": null,                // start every N minutes (5–720); null = the duration
  "durationOptions": [30, 60],        // the durations the invitee chooses from, default first (≤ 4, each 5–720); one-to-one only
                                      // (capacity 1, else 422 fields.durationOptions); [] or absent = durationMin only
  "locations": [                      // 1–5 places, in the order shown; the invitee chooses one; default [{"kind": "PLATFORM_MEETING"}]
    {"kind": "PLATFORM_MEETING"},     // a meeting on the platform, made per booking
    {"kind": "PHONE_INVITEE"},        // the host calls the invitee (who gives their number when booking)
    {"kind": "PHONE_HOST", "value": "+44 20 7946 0000"},   // the invitee calls the host (E.164, kept as +442079460000)
    {"kind": "LINK", "value": "https://meet.example.com/abc"}, // the host's own meeting link (https only, ≤ 500)
    {"kind": "IN_PERSON", "value": "12 High St, London",   // an address (≤ 300)
     "pin": {"lat": 51.50335, "lng": -0.12764}}   // optional, its map pin; also taken as text: "51.50335, -0.12764", 51°30'12.1"N 0°07'39.5"W, or a full Google Maps
                                      // or OpenStreetMap link (never opened; a short link is a 422). The list replaces the pins too:
                                      // send no pin with a new address unless it is still right. Client emails link to it under "Where:"
  ],                                  // each once (422 fields.locations)
  // Before step 2.4: "locationKind" ("ONLINE" / "IN_PERSON"), "locationText", "meetingUrl" are still
  // accepted when `locations` is not sent, and become one location (IN_PERSON → IN_PERSON; ONLINE with
  // a link → LINK; ONLINE → PLATFORM_MEETING). Answers carry `locations` only.
  "hostId": 12,                       // users.id; default: me. `_own` holders: only themselves. Pooled: the owner (manages it; meets guests only if in the pool)
  "assignment": "SINGLE",             // or "ROUND_ROBIN" (one free host gets each meeting) / "COLLECTIVE" (every host meets together) / "FIXED_ROTATING"
                                      // (the hosts marked `fixed`, and one of the others in turn); pooled ⇒ capacity 1 (422 fields.capacity)
  "rrMode": "AVAILABILITY",           // hosts who take turns: "AVAILABILITY" (any free host), "EQUAL" (3-ahead rule) or "SHARE" (the free host furthest below their `share`)
  "hosts": [{"userId": 12, "priority": 3, "active": true}], // the pool, ≤ 20, each person once; priority 1 (lowest)–5 (highest, default 3);
                                      // also "fixed" (FIXED_ROTATING: always there; at least one, and one who isn't), "share" (SHARE: 1–100, whole percents, any total),
                                      // "place": {"link", "phone", "address"} (null = none): used instead of the service's LINK / PHONE_HOST / IN_PERSON when they get the booking
                                      // (kept by the booking; a move to another host takes that host's). A row left out is removed, a field left out is its default
                                      // pooled needs one active host (422 fields.hosts); SINGLE takes none; anyone but me needs site:appointment:manage (403); active users only (422)
  "description": "",                  // ≤ 5000, plain text: **bold**, *italic*, lines starting "- " or "1. " (a pasted "• " or "* " too), [words](https:// or mailto: address); the rest stays as typed. All of it is shown, in the embed behind "More about this". An event's (≤ 5000) and a package's (≤ 500) have the same marks
  "bufferBeforeMin": 0, "bufferAfterMin": 0,     // 0–240
  "scheduleId": 4,                    // a schedule of the host (its hours and zone apply); null/absent = the hours below
  "timezone": "Europe/London",        // the zone of the hours below (default UTC)
  "bookingWindowDays": 60,            // 1–365, default 60
  "windowWeekdays": false,            // true: `bookingWindowDays` is that many weekdays (Monday to Friday, in the zone of the hours), then 1–260
  "minNoticeMin": 240,                // 0–43200, default 240
  "capacity": 1,                      // seats per slot, 1–1000 (1 = one-to-one)
  "maxPerDay": null, "maxPerWeek": null, "maxPerMonth": null, "maxPerYear": null, // meeting limits, 1–9999; null = none
  "maxMinutesPerDay": null, "maxMinutesPerWeek": null, "maxMinutesPerMonth": null, // minutes of meetings, without the buffers; 5 to a whole day / week / 31 days
  "startTimes": "STEP",               // or "FIT": on a day something is booked, only starts right next to it
  "extraHours": [{"date": "2027-01-09", "start": "10:00", "end": "14:00"}], // round robin and collective only: on top of the hours, for every host, ≤ 50
  "confirmationRedirectUrl": null,    // https only
  "redirectDetails": false,           // true: that page's address gets the booking's details
  "bookingFrom": null, "bookingUntil": null, // both dates (≤ a year apart) instead of `bookingWindowDays`, or both null
  "lockTimezone": false,              // its times are always shown in its own zone
  "policyText": "",                   // the cancellation policy clients read, ≤ 1000
  "paused": false, "pausedText": "",  // true: LIVE, but clients can't book it for now ("Pausing" below); what they read, ≤ 300
  "pausedUntil": null,                // with `paused`: the day clients can book again ("YYYY-MM-DD", from its start in the service's zone, after today, ≤ 2 years); null = until it is resumed
  "emailRule": "ANY",                 // or "ALLOW" (only these domains) / "BLOCK" (any but these); sent together with
  "emailDomains": [],                 // ≤ 50 domains ("example.com"); needed unless "ANY"
  "hideAddress": false,               // an IN_PERSON address is given only once the booking is confirmed
  "recordMeeting": false,             // rooms on this site (PLATFORM_MEETING) made from now on are recorded; clients are told
  "recordingFor": "STAFF",            // or "CLIENT": the client may watch it too, once staff saved it (rooms made from now on; one booking: /recordings/admin/:id/client)
  "roomPeople": null,                 // people in the room at once, 2–300 and at least the seats and hosts; null = worked out
  "calendarTitle": "", "calendarText": "", // the calendar entry, ≤ 120 / ≤ 1000; {service}, {client} (first name; empty in a group), {host}; "" = ours
  "bannerFileId": null,               // a picture from POST /site-api/banners that no other service has; answers carry `banner: {fileId, url}`
  "requireAccount": false,            // true: clients sign in to book it, whatever the site's guest booking says
  "members": null,                    // or {"plans": ["club-month"], "only": true, "free": false, "visits": null}: see "Members"
  "approval": "OFF",                  // or "ALWAYS" / "SHORT_NOTICE" / "FREE_EMAIL": its host answers first; kept but unused while it has a price
  "approvalNoticeMin": 1440,          // SHORT_NOTICE: 60–43200
  "approveThenPay": false,            // paid ONLINE: its host approves, then the client pays; unused without a price
  "payWithinHours": 24,               // 2, 12, 24, 48 or 72
  "offerTimes": 0,                    // 0, or 2–10 times a client may offer at once; unused with a price or capacity > 1
  "holdMin": 0,                       // 0–15 minutes a chosen time is kept while the form is filled in
  "bookingLayout": "MONTH",           // or "WEEK" / "COLUMN": the picker on /book, /embed and the reschedule page
  "replyTo": null,                    // where clients' replies to its emails go; null = the site's contact email
  "notifyCancelled": true, "notifyNoShow": true,
  "allowGuests": true,                // the invitee may add up to 10 guests; default true (as Calendly); never on a group appointment (capacity > 1)
  "allowRepeat": false,               // true: one person may hold several upcoming bookings of it (lessons, treatments)
  "maxUpcoming": null,                // with allowRepeat: 2–50 upcoming bookings per client; null = no limit
  "seriesMax": 0,                     // 0, or 2–24 visits a client may book at once; unused with a price, approval, offered times or capacity > 1
  "combos": [],                       // ≤ 5 ids of the host's other services clients may add (free, one-to-one; `GET /site-api/combos`); 422 fields.combos
  "chooseMin": null, "chooseMax": null, // collective: clients choose who joins, 1–20 people; both or neither
  "allowCancel": true, "allowMove": true, // false: clients can't do it by themselves, and no email or page says they can
  "movePastDays": 0,                  // 0, 1, 3, 7, 14 or 30: for how many days a client may still move a visit that has passed
  "cancelCutoffMin": null,            // the invitee's own cancel / reschedule close this many minutes before the start, 0–43200; null = 240
  "reminderMin": 60,                  // CREATE ONLY: its first automation, a reminder X minutes before (5–10080); null/absent = none
  "hostReminders": false,             // CREATE ONLY: and the same reminder to the host. PATCH with either: 422 (edit them in /automations)
  "status": "DRAFT",                  // or "LIVE"
  "visibility": "PUBLIC",             // or "UNLISTED": only people with its link (left out of the host page and the sitemap, noindex); default PUBLIC
  "position": 0,                      // its place on the host page, 0–9999, lower first (ties: oldest first); default 0
  "weeklyHours": [{"weekday": 1, "start": "09:00", "end": "17:00"}], // 0 = Sunday; ranges of a day must not overlap
  "dateOverrides": [{"date": "2026-12-24", "closed": true},
                    {"date": "2026-12-27", "closed": false, "start": "10:00", "end": "14:00"}],
  "questions": [{"label": "Topic", "kind": "select", "required": true, "options": ["A", "B"]},
                {"label": "Which one?", "kind": "text", "showIf": {"position": 0, "answer": "A"}}], // an EARLIER select, radio, checkboxes or checkbox ("Yes" / "No")
               // kind: text | long_text | email | phone | number | date | url | select, radio, checkboxes (2–20 different options) | checkbox; ≤ 20 questions
  "priceKeys": ["consult-50"],        // ≤ 5 one-time catalogue prices; [] = free
  "lengthPrices": [{"minutes": 60, "priceKey": "consult-80"}], // one price for a length, among several `durationOptions`; a length without one costs `priceKeys`. An edit that takes a length away takes its price along
  "payWhere": "ONLINE"                // or "LOCATION" / "CHOICE": where a priced service is paid; default ONLINE
}
```
`AppointmentAdmin` returns the same fields but `reminderMin` / `hostReminders` (automations now: `GET
/site-api/automations?appointmentId=`) (hours as `HH:MM`, overrides with `closed`, questions
with their new `id`s, `host: {id, name}`, `scheduleId`, `createdAt`, `updatedAt`, and `hosts:
[{userId, name, priority, share, fixed, place, active, rrCount, lastAssignedAt}]`, highest priority first). A linked
appointment keeps its own hours (unused until `scheduleId` is set back to null).
`AppointmentSummary` carries `assignment`. `AppointmentAdmin.locations` = `[{kind, value}]` with every
value (staff); `durationOptions` as stored (`[]` = no choice).

### A service's picture

| Method + path | Answer |
| --- | --- |
| `POST /site-api/banners` | body `{name, contentType, size}` (JPG, PNG or WebP, ≤ 5 MB) → 201 `{fileId, upload}`: `putFile(upload, file)` (`src/platform/files-browser.ts`). 422; 429 over 20 waiting; 402 / 503 storage |
| `POST /site-api/banners/:fileId/complete` | the uploader's own → `{banner: {fileId, url}}`; 404; 409 not uploaded yet; 422 not a picture |

A public file. It shows once a service is saved with its `bannerFileId`. Replaced, removed or its service deleted, the
file goes too; one never saved goes at that person's next upload, a day later.

**Who gets a round-robin meeting.** The free hosts (after the `EQUAL` rule) by priority, then the
one given a meeting least recently (never first), then at random. The booking tries them in that
order, each with `pg_try_advisory_xact_lock` on that host (up to 5; a host someone else is booking
right now is skipped, never waited on); the insert also adds 1 to `rr_count` and sets
`last_assigned_at`. All taken: 409 `slot_unavailable`. `bookings.host_id` = that host.
**Collective** takes every host's lock (ascending id, so two bookings never deadlock), checks every
host in one statement, and writes a `booking_hosts` row per host; `bookings.host_id` = the
organizer (the owner when in the pool, else the highest priority, then lowest id). Every host gets
the emails, sees the booking (`read_own`) and may start its meeting.
**Counts.** A cancel (or an expired hold) takes the meeting back from its host's `rr_count`. The
counts start over (0, never assigned) when a host joins, leaves or is switched on/off, or the mode
or assignment changes; a priority change keeps them. A meeting counted before the reset is never
taken off the new count (`booking_hosts.counted_at` vs `appointment_hosts.counts_since`).
**Reschedule.** Round robin keeps the same host when they are free at the new time (even if the
`EQUAL` rule would skip them), else it is re-assigned like a new booking and the count moves with
it. Collective needs every current pool host free; the booking's hosts follow the current pool.
**The rest per host:** meeting limits (the appointment's, counted per host, and each host's own),
time off, other bookings. The host page lists a pooled appointment on every active pool host's
page (and the sitemap with them).

### Templates: a service many hosts have a copy of

Made and edited like any service (`POST`/`PATCH /site-api/appointments/manage`, `isTemplate: true` when made); never booked itself. A
copy's locked parts are refused (`422`, "Your admin set this…") for everybody, the owner too: change the template, and every copy
follows in the same transaction.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/templates` | `{items}`: title, length, team, how many copies, locked parts |
| `GET /site-api/templates/:id` | `{template}` with its copies and the people who may have one |
| `PUT /site-api/templates/:id` | `{locks, groupId, forGroup, hostIds, startLive}`, whole: a host added gets a copy, one taken out keeps theirs as a draft of their own; bookings stay |
| `DELETE /site-api/templates/:id` | the copies become drafts of their hosts |

An admin of a team has their team's templates, for the team's people.
A price for each length and where it is paid go with the price; the waiting list, "talk now" and repeats with who can book; the reply
address with the texts. Services to add after it (`combos`) are each host's own.

### Forms that send people to the right place (`site:appointment:manage`; read `site:setup:read`)

| Method + path | Answer |
| --- | --- |
| `GET /site-api/routing` | `{items}`, each with `answered` and `booked` in the last 90 days |
| `GET /site-api/routing/choices` | what a rule can lead to: services, hosts, teams, tags |
| `GET /site-api/routing/:id`, `POST`, `PUT /:id`, `DELETE /:id` | a whole form: at most 10 questions, 20 rules of 1 to 5 conditions, and `last` ("otherwise"); at most 50 forms. `PUT` sends the `version` it read: `409 changed` when somebody saved since. A rule keeps its `id`, and so its numbers |
| `POST /site-api/routing/:id/try` | `{answers: {place: …}}` → `{result: {rule, name, to, label, gone, hosts, nobody}}`; nothing is kept |
| `GET /site-api/routing/:id/numbers` | per rule: answered, booked. Also needs `site:booking:read`, as the two below |
| `GET /site-api/routing/:id/history?rule=&booked=&before=` | 50 at a time, newest first; addresses and numbers masked without `site:booking:emails` |
| `GET /site-api/routing/:id/history.csv` | the same, at most 5,000 rows; needs `site:booking:export` |

What people answered is deleted after 90 days, with the form, and when the client is erased.

## Staff: automations (`site:appointment:manage`, or `_own` for appointments they host)

The dashboard's **Emails** screen (`/dashboard/emails`, before: `/dashboard/automations`, which still leads there): "Booking emails" (these rules
beside the built-in emails, by moment), "News" (Emails that need a yes, below) and "Team" (the fixed addresses, what hosts get).

`GET /site-api/automations` is also **read** (`site:setup:read`: every scope, the global list too); the
writes and `POST …/preview` are not.

Emails a booking sends by rule (step 2.2), as Calendly's automations: **when** (`trigger` + `offsetMin`),
**to whom** (`recipient`: `guest`, `host` = every host of the booking, or `address` = a fixed one, `addressId`), **only if**
(`conditions`) and **what** (`subject` ≤ 150,
`body` ≤ 4000, plain text: a blank line starts a paragraph). A rule belongs to one appointment
(`appointmentId`) or to every appointment (`null`, the global list: `manage` only). At most 10 per
appointment and 20 global. The built-in emails (`src/lib/built-in-emails.ts`: confirmation with the manage link, rescheduled,
cancelled, no-show, requests) stay as they are; automations are added to them. Two of them can be turned off for the client, per
service (`notifyCancelled`, `notifyNoShow`); the rest always go, or somebody would come at the wrong time.

A rule to the `host` follows each host's own choices (`/site-api/notice-choices`) where it is about the same thing: `booked`, `rescheduled`,
`cancelled` (not when a refund is owed: always sent), `requested`, and `before_start` / `at_start` (reminders). A rule whose words are still one of ours
(`READY_TEXTS`, one per trigger and reader) reaches each client in their own language.

| `trigger` | Sent | `offsetMin` (0–43200, 30 days) |
| --- | --- | --- |
| `booked` | when the booking is confirmed (once) | minutes after |
| `before_start` | before the start; moves with a reschedule (one email per start) | minutes before, 5 or more |
| `at_start` | at the start | always 0 |
| `rescheduled` | each time it moves | minutes after |
| `ended` | after the end; moves with a reschedule | minutes after |
| `cancelled` | when a confirmed booking is cancelled (once) | minutes after |
| `no_show` | when it is marked as a no-show (once) | minutes after |
| `requested`, `approved`, `declined` | when a request comes in, is approved, is declined (once each) | minutes after |
| `paid` | when it is paid online (never for a package visit or one paid at the location) | minutes after |
| `refund_owed` | when a paid booking was cancelled; not sent once the money went back | minutes after |
| `guests_changed` | each time its guest list changes | minutes after |

`conditions`: at most 3, all true **when the email is sent**: `{kind: "service", ids}` (global rules only), `{kind: "host", ids}`,
`{kind: "length", minutes}`, `{kind: "place", places}`, `{kind: "price", is: "paid" | "free"}` (it has a price, however it is paid),
`{kind: "visit", is: "first" | "again"}`, `{kind: "booked_by", is: "client" | "staff"}`, `{kind: "answer", questionId, is, value}`
(a rule of one service only), `{kind: "not_coming"}`, `{kind: "not_rebooked"}`. Not true: the email is `skipped`. An email to the client with `not_rebooked` brings them back, so it is marketing: only to who said yes to news, with an unsubscribe link; `skipped` for anybody else.

`askAttending` (only `before_start` to the `guest`, else 422): the email ends with a "Yes, I'm coming" button until they pressed it.
`askRating` (read only): the site's own rating email (Ratings, below): its words, offset and place can change; `recipient: "host"` is 422,
`active: true` while ratings are off is 409 `ratings_off`, deleting it while they are on is 409 `ratings_on`.

`action` instead of `recipient`, `subject` and `body` (`ContactAction` in `src/lib/contact-actions.ts`): the rule **sends nothing and changes the client's
contact**: `{kind: "list_add", listId}`, `{kind: "list_remove", listId}`, `{kind: "reminder", days: 0–365, text, byEmail?}` (≤ 300; under the booking host's own "To do", due that
many days after it runs; `byEmail: true`: also to their own address then) or `{kind: "deal", stageId}` (while deals are on: their newest deal that isn't in a closed stage moves there; without one, a deal named after the service is made).
The triggers, `offsetMin` and `conditions` are the same. It runs **once per booking and rule**, also when the booking moves. Nothing happens, and nothing fails, when the
list or the stage was deleted, deals are off or the client was erased. A client nothing is saved about yet, a guest too, is saved in Contacts as when staff do it by hand (not by `list_remove`).
In the list (`GET`) such a rule also has `runs: {lastAt, of, skipped}`: its last change, and how many of its newest runs (100 at most, of the last 30 days) changed nothing.
A removed stage takes the rules that move deals to it to `moveTo`.
Being on a list is never a yes to news. Making, changing or deleting one also needs `site:booking:manage` (or `_own`, for a rule of a service they host): else 403.
Sending any of `recipient`, `addressId`, `subject`, `body`, `texts`, `answerFallback`, `askAttending` with it is 422, and so is turning a message into a change or back.
The rule is answered with `action` (left out for a message), `recipient: "host"` and an empty `subject` and `body`.

Variables, in the subject or the body as `{{name}}` (an unknown one or a lone `{{` is 422):
`invitee_name`, `invitee_first_name`, `event` (the title), `when` (in the reader's zone: the guest's,
or the appointment's for hosts), `duration`, `location` (where, or how to join), `host_name`,
`booking_url` (the booking page), and in a rule of one service `answer_<question id>` (what they answered; without an answer
`answerFallback`, ≤ 80). In an email to a fixed address, answers that are an email or a phone number stay out unless whoever wrote the rule
may see addresses (`site:booking:emails`). The platform fills each reader's values in and escapes them
(`sendEmail` `template`); the server never builds html per person.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/automations?appointmentId=` | `{items: AutomationRule[]}` (`id, appointmentId, trigger, offsetMin, recipient, addressId, conditions, answerFallback, subject, body, active, askAttending, askRating, position, updatedAt`) in order; absent = the global ones (`manage` only, else 404); an appointment that isn't theirs: 404 |
| `POST /site-api/automations` | body `{appointmentId: id \| null, trigger, offsetMin, recipient, subject, body, active?, addressId?, conditions?, answerFallback?, askAttending?}`, or `action` in place of the words (above); 201 `{rule}` (last in its list); 409 `too_many_automations`; 422; 404 as GET; audited (`automation_created`) |
| `PATCH /site-api/automations/:id` | any of `offsetMin, recipient, addressId, conditions, answerFallback, subject, body, active` (or, for one that changes the contact, `offsetMin, conditions, action, active`); `{rule}`; `trigger` or `appointmentId`: 422 (make another); a new offset moves its planned emails; `active: false` cancels them (switching it on again arms the bookings made or changed after); 404; audited on/off |
| `DELETE /site-api/automations/:id` | `{ok: true}`; its planned emails go with it; 404; audited |
| `GET /site-api/automations/built-in` | `manage` or `site:setup:read`: `{services, cancelled, noShow}`: how many services there are, and for how many the client's "cancelled" and "no-show" emails are on |
| `PUT /site-api/automations/built-in` | `manage`; `{cancelled?: boolean, noShow?: boolean}`: on or off for every service, templates and their copies too; the same answer; audited (`built_in_email_on` / `_off`) |
| `PUT /site-api/automations/order` | body `{appointmentId, ids}`: every rule of that list once, in the new order; `{items}`; 409 when the list changed meanwhile |
| `POST /site-api/automations/preview` | body `{subject, body, recipient, answerFallback?, texts?, language?, askAttending?, askRating?, conditions?}`: `{preview: {subject, text}}` with sample values (the platform's `previewEmail`; sends nothing), as a client reads it in `language` (one they are offered, else their first), with its button (which opens the home page); 422; 503 `try_later`, `not_connected` |
| `POST /site-api/automations/test` | the preview's body; sends that email, subject starting `[Test] `, to the signed-in person's own address only (the owner's: Booking settings) and nothing is kept of it: `{to, test}` (`test: true`: a copy that emails nobody); one that brings the client back (`not_rebooked`) goes as news, as the real one; 409 `no_address`, `not_sent` (why, in words); 503 `not_sent`; 429 over 30 an hour per person |

**Fixed addresses** (`/site-api/notice-addresses`, `site:appointment:manage`; `site:setup:read` reads): at most 10, like the front desk. `GET`:
`{items, max}` (masked without `site:booking:emails`); `POST {label, email}`: 201 `{item, asked}`; `POST /:id/ask`: asked again, at most every 5
minutes; `DELETE /:id`: 409 while an automation uses it. An address gets nothing until somebody there pressed the button of the email it was sent
(`/confirm/<ref>/`: `GET` and `POST /site-api/notice-addresses/confirm/:ref`, public, the signed link is the key).

**When a rule applies.** To bookings made or changed after it is saved (a reschedule, a cancel, a
no-show): the drain arms them then. The appointment's reminder from before step 2.2 became its own
rules (the migration, same minutes and words); its waiting `booking-reminders` jobs arm that
booking's reminder when they run.

## Staff: single-use links (`site:appointment:manage`, or `_own` for appointments they host)

`GET /site-api/one-off-links` is also **read** (`site:setup:read`: every appointment's).

Another host's appointment or link is
404. A link is made for a DRAFT too (it books once the appointment is live). At most 50 ACTIVE links
(uses left, not expired) per appointment. `OneOffLink` = `{id, appointmentId, maxUses, uses,
expiresAt, createdAt}`: never the token or its hash.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/one-off-links?appointmentId=` | `{items: OneOffLink[]}`: the active ones, newest first (one page: the cap); `private, no-store` |
| `POST /site-api/one-off-links` | body `{appointmentId, maxUses? (1–100, default 1), expiresInDays? (1–90, default 30)}`; 201 `{link, path}`, `path` = `/book/<slug>/?link#<token>`: the ONLY time the token is shown (prefix the site's origin); 409 `too_many_links`; 422 (`fields.maxUses` / `expiresInDays`); audited (`one_off_link_created`) |
| `DELETE /site-api/one-off-links/:id` | revoke: the row is deleted and the link stops at once (`404 link_not_found` for the invitee); `{ok: true}`; bookings made through it stay; audited (`one_off_link_revoked`) |

### `POST /site-api/one-off-meetings`
`Idempotency-Key` required. Body `{title, durationMin, location: {kind, value}, hostId?, scheduleId?, timezone, lastDay}` →
201 `{id, slug, title, path, expiresAt}`: a LIVE, unlisted service for one meeting (`oneOff: true`) and its single-use link,
made together; the same answer when sent again with the same key. `path` = `/book/<slug>/?link#<token>`, shown this once.
Another `hostId` needs `site:appointment:manage`. `GET /site-api/appointments/manage` leaves these out unless
`type=ONE_OFF`. Its page: the first visit gets a neutral page (the same for any unknown `?link` address) whose script checks
the link, keeps its token in the cookie `booking_link` for that address only, and loads the page again.

A link may open on one time: `?time=<ISO start>` (and `duration=`). Free, the page goes straight to the details; gone, it
shows the calendar and says so. Nothing is kept for it.

## Owner: API keys (`site:api_key:manage`)

Keys for the public API (`/site-api/v1`) and AI assistants (`/site-api/mcp`): `docs/PUBLIC-API.md`. `ApiKeyItem` =
`{id, name, reach: 'read' | 'book' | 'all', hint, owner, mine, createdAt, expiresAt, lastUsedAt}` (`src/lib/api-keys.ts`).

| Request | Answer |
| --- | --- |
| `GET /site-api/api-keys` | `{items: ApiKeyItem[], max}`: every key, never the key itself |
| `POST /site-api/api-keys` | body `{name, reach, days?: 30 \| 90 \| 365}`; 201 `{key, secret}`: the ONLY time the key is shown; 409 `too_many_keys` (20); 422; audited (`api_key_created`) |
| `DELETE /site-api/api-keys/:id` | `{ok: true}`: it stops at once; audited (`api_key_deleted`) |

## Owner: outgoing webhooks (`site:webhook:manage`)

The two GETs (the list, a webhook's deliveries) are also **read** (`site:webhook:read`); nothing else is.

Booking events POSTed to the owner's other tools (`src/server/routes/webhooks.ts`,
`src/server/webhooks/`). No role has the permission by default: a webhook sends booking data out of the
site, so only the owner (`*`), or someone they grant it to, manages them. At most 20 per site.
`WebhookSubscription` = `{id, url, events, status, failingSince, secretHint, notifyEmail, includeClient, createdAt}`;
`status` is `active`, `off` (turned off here), `gone` (the receiver answered 410) or `failing` (every
delivery failed for 24 hours). Never the secret: `secretHint` is its last 4 characters.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/webhooks` | `{items: WebhookSubscription[], events, max, slack}` (`slack`: below); `private, no-store` |
| `POST /site-api/webhooks` | body `{url, events: ('booking.created' \| 'booking.rescheduled' \| 'booking.cancelled' \| 'booking.no_show')[], notifyEmail?, includeClient?}`; 201 `{subscription, secret}`: the ONLY time the secret is shown; 409 `too_many_webhooks`; 403 `includeClient` without `site:booking:emails`; 422 (`fields.url` / `events` / `notifyEmail`); audited (`webhook_created`) |
| `PATCH /site-api/webhooks/:id` | any of `{url, events, enabled, notifyEmail, includeClient}`; without `site:booking:emails`: 403 to turn `includeClient` on, or to give a webhook that has it another `url`; `enabled: true` turns it on and restarts its failing clock, `false` turns it off (its waiting deliveries are cancelled, not sent); `{subscription}`; audited |
| `POST /site-api/webhooks/:id/rotate` | `{subscription, secret}`: a new secret, shown once; the old one stops at once (waiting retries are signed with the new one) |
| `DELETE /site-api/webhooks/:id` | with its deliveries; `{ok: true}` |
| `POST /site-api/webhooks/:id/test` | one signed `webhook.test` now, no retry, kept in its deliveries, never moves its failing clock: `{ok, status, error, eventId}`; 429 `too_many_tests` within 10 s of the last |
| `PUT /site-api/webhooks/slack` | body `{on}`; `{slack: {link: 'ready' \| 'missing' \| 'invalid', secretName, status, failingSince}}`; 409 `slack_link_missing` to turn it on without a Slack link in the site secret; audited (`slack_on`, `slack_off`) |
| `POST /site-api/webhooks/slack/test` | one message now: `{ok, status, error}`; 409 `slack_off`; 429 as above |
| `GET /site-api/webhooks/:id/deliveries?before=<id>` | `{items, next}`: 25 a page, newest first; each `{id, eventId, event, bookingId, status, attempts, responseCode, error, createdAt, deliveredAt, nextAt}`, never the body or the receiver's answer |
| `POST /site-api/webhooks/:id/deliveries/:delivery/again` | a `failed` one once more, now, with its own `webhook-id` and body: `{ok, status, error}`; 409 `not_failed`: any other, a test, or pressed twice within 10 s |

**The address.** `https://` on the standard port, a public domain name: never an IP address (any
notation, v4 or v6), `localhost`, a single-label name, a private or reserved suffix (`.local`,
`.internal`, `.lan`, `.home.arpa`, `.corp`, `.test`…) or an "IP echo" name (`nip.io`, `sslip.io`,
`lvh.me`…). Checked on save and again before every send; a redirect is never followed.

**What is sent.** A JSON body, Standard Webhooks' shape:

```json
{"type": "booking.rescheduled", "timestamp": "2027-01-05T09:12:03.120Z", "data": {
  "booking": {"id": 77, "version": 2, "status": "CONFIRMED", "startsAt": "2027-01-06T10:00:00.000Z",
    "endsAt": "2027-01-06T11:00:00.000Z", "durationMin": 60, "timezone": "Europe/London",
    "appointment": {"id": 3, "slug": "intro-call", "title": "Intro call"}, "hostIds": [5],
    "userId": null, "guestCount": 1, "location": {"kind": "PLATFORM_MEETING"}},
  "previous": {"startsAt": "2027-01-05T10:00:00.000Z", "endsAt": "2027-01-05T11:00:00.000Z"}}}
```

`booking.cancelled` adds `cancellation: {by, at}` (`by`: `invitee`, `host`…); `booking.no_show` adds
`noShowAt`. Ids, times and the appointment only: never a token or link, an email address, a phone
number, a name, the answers or the cancel note (look the booking up in the dashboard). With `includeClient`
("Include the client's name, email and phone", off by default) `data.booking` also has
`client: {name, email, phone}`, each `null` when the client gave none: what Zapier needs to fill a sheet or write to
them. Such a delivery is deleted when the client is erased, and after 30 days like every other. Each change is
sent once: `booking.created` when a booking is confirmed (a paid one once paid), `booking.rescheduled`
when it moves (`previous`: where from; `null` if it was announced before webhooks existed),
`booking.cancelled` when a confirmed booking is cancelled, `booking.no_show` when a host marks it. A
no-show that is undone sends `booking.created` again, with the same id and a higher `version`.
**A reschedule is ONE `booking.rescheduled`**, not Calendly's `invitee.canceled` + `invitee.created`
pair: the booking keeps its id through a move here, so one event with both times is what a receiver
needs, and it can't see a cancel that isn't one.

**Headers** ([Standard Webhooks](https://www.standardwebhooks.com)): `webhook-id` (a ULID, the same on
every retry of that event: dedupe on it), `webhook-timestamp` (unix seconds of this try),
`webhook-signature` (`v1,<base64 HMAC-SHA256(secret, "<id>.<timestamp>.<body>")>`, the key being the
base64 after `whsec_`). Check it with the `standardwebhooks` library, over the RAW body:

```ts
import {Webhook} from 'standardwebhooks'; // npm i standardwebhooks (pip install standardwebhooks, …)

const wh = new Webhook(process.env.BOOKING_WEBHOOK_SECRET); // the whsec_… shown once
app.post('/bookings', express.raw({type: 'application/json'}), (req, res) => {
  try {
    const event = wh.verify(req.body.toString('utf8'), req.headers); // throws when forged or older than 5 minutes
    // seen req.headers['webhook-id'] before? answer 200 and stop
    res.sendStatus(200);
  } catch {
    res.sendStatus(400);
  }
});
```

**Delivery.** Queued by the outbox drain (below) and posted in the same `booking-effects` run, within
about a minute of the change: 5 s timeout, any 2xx is delivered. Anything else is tried again after 2, 5,
15, then 60 minutes, at most 8 tries or 24 hours, then given up. **410 Gone** turns the webhook off at
once (`gone`). A webhook whose deliveries have all failed for 24 hours is turned off (`failing`) and
`notifyEmail` (or the address of whoever made it; the platform owner's account has none: logged) gets
one email. Turn it back on here once the receiver works; deliveries are kept 30 days.

**Slack.** One line in the owner's channel per booked, moved or cancelled booking: `New booking: Haircut, Tuesday 29
December 10:00, with Sam` (the service's own time zone; never who the client is). Off by default. The link is Slack's
[incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/): a secret, so it is the site
secret `SLACK_WEBHOOK_URL`, never in the database or an answer. Only `https://hooks.slack.com/…` is ever called. Same queue,
retries and turning off as above (`src/server/webhooks/slack.ts`); it isn't one of the 20 webhooks.

## Host pages (`site:host_profile:manage`, or `_own` for their own)

A host's public page lives at `/u/<slug>/` (`host_profiles`, one row per host, the same row as
their meeting limits). No address = no page yet. Another host's profile (without `manage`) is 404.
The GET is also **read** (`site:setup:read`: any active host's); the PUT is not.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/hosts/manage?hostId=` | `{profile: {hostId, name, slug, suggestedSlug, timezone, pageOn, inSearch, headline, bio, website, photo: {fileId, url} \| null, accent, layout, border, corners, showDetails, showPrice, services}}`; `services`: everything the page could list, each with `id` and `hidden`; `slug` null = no page yet (`suggestedSlug` comes from the name); default me; another host needs `manage` or `site:setup:read` and must be active (else 404) |
| `GET /site-api/hosts/manage/people` | `site:user:read`: `{items: [{id, name, canHost}]}`, everybody who hosts here or has a role that can, by name (≤ 500); never the clients |
| `PUT /site-api/hosts/manage` | body `{hostId?, slug, bio?, …}`; of the rest, what is left out stays as it is: `timezone`, `pageOn` (off: the page is a 404 and nothing links to it), `inSearch`, `headline` ≤ 80, `website` (https, or null), `photoFileId` (a picture the caller uploaded through `/site-api/banners`; null = none), `accent` 1–6 or null, `layout` `LIST`/`GRID`, `border` `EDGE`/`THIN`/`BOLD`/`NONE`, `corners` `SOFT`/`SQUARE`/`ROUND`, `showDetails`, `showPrice`, `hiddenServices` (≤ 200 service ids; one hidden before that isn't live and public now stays hidden); `slug` 3–60 lower-case letters, digits and single dashes, not a reserved word (`RESERVED_HOST_SLUGS`: `manage`, `admin`, `sitemap`…); `bio` ≤ 500; `{profile}`; 409 `fields.slug` when another host has it; 422; 404 as GET; clears the sitemap; audited (`host_profile_changed`). Changing the address breaks links to the old one. |

### Teams (`site:group:manage`; read `site:setup:read`)

| Method + path | Answer |
| --- | --- |
| `GET /site-api/groups`, `/:id`, `/people` | the teams; one, with its members; who can be put in one |
| `GET /site-api/groups/mine` | the teams the caller is an admin of, with their people (any staff member) |
| `POST /site-api/groups`, `PUT /:id` | `{name, slug?, text?, pageOn?, members: [{userId, isAdmin}]}`, whole, in the page's order; 409 `fields.slug` |
| `DELETE /site-api/groups/:id` | its services stay, in no team |

### Skills and languages (`site:host_profile:manage`; read `site:setup:read`)

| Method + path | Answer |
| --- | --- |
| `GET /site-api/host-tags`, `/people` | the owner's list with who has each (`{kind: "Language", name: "French"}`); who can have one |
| `POST /site-api/host-tags`, `PUT /:id`, `DELETE /:id` | `{kind, name, people}`; `409 tag_in_use` while a form's rule asks for it |
| `GET`, `PUT /site-api/host-tags/match/:id` | how round-robin service `:id` matches (whoever manages the service): `{match: {questionId, kind, nobody: "ANYONE" or "MESSAGE", text} or null}`. The question has one answer out of a list and is asked of everybody; an answer named as a tag of that kind leaves its hosts, any other asks for nothing |
| `POST /site-api/host-tags/match/:id/ask` | `{kind}`: asks clients for it: uses the service's question that offers the whole list, or adds a required one at the end (the names on the list and "No preference"), and matches by it. Answers as `GET`; 422 `fields.kind`: nothing of that kind, too many to choose from, or a template's copy whose questions are locked |

Checked again on the server for a time kept, a booking (`409 no_match`), a request approved and a client's own move.

## Staff: availability schedules and time off (`site:schedule:manage`, or `_own` for their own)

A schedule is a host's named weekly hours + date overrides in one zone. Appointments LINK to it
(`scheduleId`), so editing it changes every appointment that uses it (each one's cached view is
cleared on save). One default per host: their first schedule; new appointments start on it in the
dashboard. Time off is time a host can't be booked on ANY appointment they host: slots inside it
are left out, and booking or rescheduling into it is `409 slot_unavailable`. Bookings already made
then stay. Another host's schedule or time off (without `site:schedule:manage`) is 404. The three
GETs are also **read** (`site:setup:read`: any host's, read-only); the writes need `manage` / `_own`.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/schedules?ownerId=` | `{items: ScheduleSummary[]}` (`id, ownerId, name, timezone, isDefault, appointmentCount, updatedAt`), the default first; at most 20 a host; default me; another host needs `manage` or `site:setup:read` (else 404) |
| `GET /site-api/schedules/:id` | `{schedule: ScheduleDetail}` (+ `weeklyHours`, `dateOverrides` as on an appointment); 404 |
| `POST /site-api/schedules` | body `{ownerId?, name (1–60), timezone, isDefault?, weeklyHours, dateOverrides, trips?}` (hours as on an appointment; `trips`: ≤ 10 `{from, until, timezone}`, days its weekly hours are read in that zone); 201 `{schedule}`; 409 `too_many_schedules` (20); 422; 404 another host without `manage`; audited |
| `PATCH /site-api/schedules/:id` | any of `name, timezone, isDefault: true, weeklyHours, dateOverrides`; a list REPLACES the whole list; clears every linked appointment's cached view; `{schedule}`; 422 `isDefault: false` on the default (make another the default instead); 404 |
| `DELETE /site-api/schedules/:id` | `{ok: true}`; 409 `schedule_in_use` while an appointment links it; deleting the default makes the host's oldest other schedule the default; 404; audited |
| `GET /site-api/schedules/holidays?country=&years=` | without a country `{countries, from, to}`; with one, `{country, items: [{date, name, regions}]}` (1–3 years; a file in the site, `src/server/holidays/`: nobody is asked) |
| `POST /site-api/schedules/:id/holidays` | body `{dates}`: each becomes a closed date override; `{added, skipped}`: a date the schedule already has is left as it is; 404; 422; audited |
| `GET /site-api/time-off/colleagues?hostId=` | `{items: [{id, name, same, page}], services}`: active hosts clients can be sent to while this one is away; `services`: the names of this host's own live one-host services, `same`: those the colleague has a public one of too, `page`: they have a public page for the others |
| `GET /site-api/time-off?hostId=&cursor=` | `{items: TimeOff[], nextCursor}` (`id, hostId, startsAt, endsAt, note, cover: {id, name} or null`): blocks still to come, soonest first, 50 a page; default me; another host needs `manage` or `site:setup:read` (else 404) |
| `GET /site-api/time-off/bookings?hostId=&startsAt=&endsAt=` | what is already booked with the host in that time: `{total, items: [{id, startsAt, endsAt, title, name}]}` (`total` counts to 100, the first 10 listed; `name` null without a right to read those bookings). Time off never moves or cancels them; 404 as above; 422 |
| `POST /site-api/time-off` | body `{hostId?, startsAt, endsAt, note?, coverId?}` (ISO 8601 instants with their zone; end after start, still to come, at most 366 days; note ≤ 80, private to the host and staff); 201 `{timeOff}`; 409 `too_much_time_off` (200 upcoming blocks); 422 |
| `PATCH /site-api/time-off/:id` | any of `startsAt, endsAt, note, coverId` (null = nobody); `{timeOff}`; 422; 404 |
| `DELETE /site-api/time-off/:id` | `{ok: true}`; 404 |

### A host's calendars

The same permissions as time off (the GET also `site:setup:read`). At most five a host. How it works:
`src/server/calendar-sync.ts`, `google-calendar.ts`, `calendar-cancel.ts`, `calendar-links.ts` and `ics-read.ts`.

- **Google**: the site signs in to Google as one service account (site secret `GOOGLE_CALENDAR_KEY`), and each host shares
  their calendar with that account's address: no host's Google login is ever asked for or stored.
- **A link** (`.ics`) of Google, iCloud, Outlook, Fastmail or Proton: only read, and works without the key. The link is
  matched against that provider's own form and built again from its parts before every read; nothing else is ever
  fetched. It is a secret: no answer has it.

Busy times are kept as times only, never an event's title or guests. Every change answers what the GET answers.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/calendars?hostId=` | `CalendarConnection` (`src/lib/booking.ts`): `state` of the key, `shareWith` (the address to share with), `calendars` (`HostCalendar[]`: what each does, `problem`, `unread`, `vanished`, `syncedAt`) and `services` (what a calendar may skip); a Google address is masked for who only holds `site:setup:read`; another host needs `manage` or `site:setup:read` (else 404) |
| `PUT /site-api/calendars` | body `{hostId?, calendarId}`: asks Google and reads its busy times; the first one also takes the bookings (those to come are written in). 409 `calendar_not_set_up` / `calendar_not_shared` (also for a calendar somebody else connected, or another account's address: whose it is is never said) / `calendar_api_off` / `calendar_key_refused` / `too_many_calendars`; 503 `calendar_unreachable`; 422; 429; 404; audited |
| `POST /site-api/calendars/links` | body `{hostId?, link, label}`: read once before it is kept; 201; 409 `calendar_link_refused` / `calendar_connected` / `too_many_calendars`; 503; 422 not a link of theirs; 429; audited |
| `POST /site-api/calendars/:id/read` | reads it now; 503; 404; 429 |
| `PATCH /site-api/calendars/:id` | any of `label` (≤ 60), `blocks`, `skips` (services it doesn't block, all of them), `addsBookings` (Google; `true` takes it from the one that had it and moves the entries still to come), `cancelOnDelete` (only where bookings are added; also takes `site:booking:manage`, or `_own` for one's own); 403; 409 `calendar_read_only`; 422; 404; audited |
| `DELETE /site-api/calendars/:id` | disconnects it: its busy times stop counting here and our events in it are no longer kept up to date; 404; audited |

**`cancelOnDelete`** (off unless the host turns it on): when an entry the site wrote is deleted in Google, the booking is
cancelled as its host would, within about 15 minutes. Only after a read of the whole calendar that worked, only when Google
itself says that entry is `cancelled`, and never for one the site moved or removed. More than five gone at once cancels
nothing: it is turned off and `vanished` says how many.

### Why can't people book this time?

`src/server/routes/why-not.ts`, on Availability. It reads what the booking page reads and asks the same slot code, now, not
the cached copy. `site:schedule:manage` or `site:setup:read` for every service; `site:schedule:manage_own` for the ones they
host or are in the team of. Of another host of the team, somebody with `_own` learns only that they can't.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/why-not/services` | `{items: [{id, title, status, durations, hosts}]}`, drafts too, at most 200 |
| `GET /site-api/why-not?service=&start=&duration=&hostId=` | `WhyNot`: `offered`, the service's own `reasons`, and `hosts` with theirs (`WhyReason`); a client's name only for who may read that booking (`site:booking:read`); 404; 422 |

## Staff: bookings (`site:booking:read` / `_own`; changes `site:booking:manage` / `_own`)

### `GET /site-api/bookings/admin`
Query (all optional): `when` = `upcoming` (default) | `today` | `week` (from the first day of the week in Booking settings, Monday unless set) | `month` |
`range` (+ `from`, `to`, inclusive, ≤ 366 days) | `past` | `all`; `tz` = the admin's browser
zone (Today/This week/This month are theirs, default UTC); `type`; `status` (CONFIRMED,
PENDING_APPROVAL, PENDING_PAYMENT, CANCELLED, NO_SHOW); `appointmentId`; `hostId` (booked with them); `needs` = `refund` (a refund
is owed) | `host` (still to come, and none of its hosts has an active account; always soonest first) | `answer` (a request waiting for its host) | `recording` (a recording nobody saved yet, the oldest first); `search` (first/last name; an email only
with `site:booking:emails`); `cursor`.
```jsonc
// 200 (upcoming/today/week/month/range: soonest first; past/all: latest first; 25 a page)
{"items": [{
  "id": 41, "status": "CONFIRMED", "startsAt": "…", "endsAt": "…", "timezone": "Europe/London",
  "appointment": {"id": 3, "slug": "intro-call", "title": "Intro call"},
  "location": {"kind": "PHONE_INVITEE", "value": "+442079460000"}, // the booking's place, every value whole (staff)
  "answersExcerpt": "Topic: Pricing",     // the first answer, ≤ 80 characters (… when cut); null when none
  "invitee": {"kind": "guest", "userId": null, "name": "Maria Lopez", "email": "m•••@example.com"},
  "priceKey": null, "cancelReason": null, // who cancelled: invitee, host, payment_failed, payment_timeout, paid_slot_taken (paid too late: refund owed); a request: declined, withdrawn, not_answered
  "cancelNote": null,                     // the reason typed when cancelling (≤ 500, plain text: show it as text)
  "needsRefund": false,                   // paid and cancelled, the money not yet back
  "guestCount": 0, "createdAt": "…",
  "hosts": [{"id": 12, "name": "Ana"}],   // who it is booked with: the host, the round-robin host, or every collective host
  "attending": false,                     // the client pressed "Yes, I'm coming"
  "toPay": false,                         // approved, and the client has yet to pay: staff may still cancel it
  "staffMade": false,                     // staff booked it for the client: nothing was paid online (`priceKey` is what they owe)
  "erased": false                         // the client's details were erased when they asked
}], "nextCursor": "1793786400000.41"}
// 422 invalid filter
```

| Method + path | Answer |
| --- | --- |
| `GET /site-api/bookings/admin/calendar?from=&to=&tz=&type=` | The calendar: every booking not cancelled starting in `from`..`to` (dates, inclusive, ≤ 42 days) in `tz` (default UTC), soonest first → `{items: [{id, status, startsAt, endsAt, appointment: {id, title, tag, type}, invitee: {name}, canMove, emailed}], truncated}` (names only: no addresses, no answers; `canMove`: confirmed, not over, and the viewer may move it (`…/move` decides again); `emailed`: a move is emailed to the client; `truncated`: more than the cap). Scope as the list; 422 bad dates or range |
| `GET /site-api/bookings/admin/:id` | `{booking: BookingAdminDetail}` (row + `answers: [{questionId, label, kind, value, values?}]` (`values`: ticked checkboxes; `kind` missing on old answers), `checkoutId`, `utm`: the link's campaign tags or null, `cancelledAt`, `keptQuiet` (staff chose not to tell the client that it was cancelled), `noShowAt`, `guests`: the guests' addresses, masked without `site:booking:emails`, `hostNote` (plain text or null), `canEditNote`, `bookedBy`: the staff member who booked it for the client, or null, `refundedAt`, `rating`: `{stars, comment, at}` or null; a request: `offers`, the starts to choose from, and `answerBy`); 404 |
| `POST /site-api/bookings/admin/:id/approve` | body `{start?, free?, takeKept?}` (`start` required when several times are offered: one of them) → `{ok: true, startsAt, endsAt, payUntil}`: the request is booked (`payUntil`: not yet, the client was asked to pay by then; `free: true` books it without payment), its time, seats, limits and the host's calendar checked again in one locked statement. Repeating it answers the same. 409 `slot_unavailable` / `already_booked` / `not_bookable` / `not_allowed` (answered, taken back or too late) / `booking_changed`; 422 `fields.start`; 404; audited `booking_approved` |
| `POST /site-api/bookings/admin/:id/confirm-unpaid` | body `{paid?}` (`cash`, `card` or `other`: how they paid outside the site, written on the booking as `due`, paid; left out or null = they don't pay); one approved and not paid yet: booked without an online payment → `{ok: true, changed}`; 409 `price_unavailable` (the amount can't be read); 422 `fields.paid`; `changed: false`: it was booked already, by a payment too. Under the hosts' locks: a payment that arrives later is a refund owed. 409 `not_allowed` (not approved, or too late); 404; audited `booking_confirmed_unpaid` |
| `POST /site-api/bookings/admin/:id/more-time` | body `{hours}` (one of 2, 12, 24, 48, 72, from now; never past the start) → `{ok: true, payUntil}`: the client is sent the link to pay again. 422 `fields.hours` (also when they have that long already); 409 `not_allowed`; 404; 429; audited `booking_pay_extended` |
| `POST /site-api/bookings/admin/:id/decline` | body `{reason?, emailClient?}` (`reason` ≤ 500, in the client's email; `emailClient: false` tells the client nothing, left out = they are told whatever the service's `notifyCancelled` says) → `{ok: true, status: 'CANCELLED'}`; 409 `not_allowed`; 404; 422; audited `booking_declined` |
| `PUT /site-api/bookings/admin/:id/note` | body `{note}` (≤ 2,000 after trimming; empty or blank clears it) → `{ok: true, hostNote}`. A host of the booking (its appointment's host, or booked with them) or `site:booking:manage`; anyone else who may see it 403 `not_host`, the rest 404; 422 too long or not text. ONE statement (it writes only when the text changed), then an audit row `booking_note_saved` with the note's length, never its words. The note is for staff: it is never in the invitee's or a guest's pages, emails, calendar file or `/bookings/mine`, nor in a webhook |
| `POST /site-api/bookings/admin/:id/no-show` | `{ok: true, status: 'NO_SHOW'}`; only a CONFIRMED booking that has started (409 `not_allowed`); emails the invitee when the appointment says so; audited |
| `POST /site-api/bookings/admin/:id/cancel` | body `{reason?, emailClient?}` (`reason` ≤ 500: kept, and in the invitee's cancelled email; `emailClient`: `false` tells the client nothing about it, automations to them included, `true` sends the email whatever the service says, left out = the service's `notifyCancelled`; kept with the booking, so a retry follows it; the hosts, webhooks and calendars are as always; 422 `fields.emailClient`); `{ok: true, status: 'CANCELLED'}`; CONFIRMED or PENDING_PAYMENT (409 otherwise); no cutoff for staff; emails both sides when the appointment says so; audited. A paid booking is NOT refunded automatically: it is marked "Refund owed" (`needsRefund`), the client's email says so, and staff refund it at the provider. |
| `POST /site-api/bookings/admin/:id/refunded` | the money went back: `{ok: true}`, clears "Refund owed" for good; repeating it answers the same; 409 `not_allowed` (none owed); 404; audited `booking_refunded`. A full refund reported by the platform, Stripe or PayPal does the same by itself; a partial one never does (it shows as `partRefund`), nor does Ezypay's (its answer doesn't tell them apart) |
| `POST /site-api/bookings/admin/:id/paid` | a payment at the location: body `{how: 'cash' \| 'card' \| 'other'}`, or `{how: null}` to take it back → `{ok: true, how}`. Only a confirmed booking or a no-show that is paid there; repeating it answers the same; 409 `not_allowed`; 422 `fields.how`; 404; audited `booking_paid` / `booking_not_paid`. Marked as paid, it owes a refund when it is cancelled. Rows have `due: {amountMinor, currency, paidAt, how} \| null`, the detail `paidBy`; `?needs=payment` lists the confirmed ones still to pay |
| `PUT /site-api/bookings/admin/:id/email` | body `{email}` → `{ok: true}`: a mistyped address corrected on a guest's confirmed booking still to come, or on one approved that waits for payment. The old link stops working and the confirmation (or the link to pay) goes to the new address with a new one. 409 `account_email` (an account's address is its own) / `already_booked` / `not_allowed`; 422 (not an address, or the one it has); 404; audited `booking_email_changed`, never the address |
| `POST /site-api/bookings/admin/:id/attended` | `{ok: true, status: 'CONFIRMED'}`: undoes a no-show. A client who was emailed about it is told it was a mistake; the statistics give it back; 409 `not_allowed`; audited `booking_attended` |
| `POST /site-api/bookings/admin/:id/cancel-session` | body `{reason?, emailClient?}` (as a cancel) → `{ok: true, cancelled}`: every booking of that group session (same service, start and end), as if each was cancelled; whoever is still at the checkout too (paying then is a refund owed). 404 when the service isn't a group one; 409 when nobody is booked any more; audited `booking_session_cancelled` |
| `POST /site-api/bookings/admin/:id/message` | body `{message}` (1 to 2,000) → `{ok: true}`: an email to the client. The writer never sees the address, a reply goes to the contact email, and the text is not kept. 30 an hour per staff account (429); 409 `no_email` / `not_allowed` (unpaid, and never approved); 503 `email_not_sent`; audited `booking_message_sent` |
| `PUT /site-api/bookings/admin/:id/place` | body `{value}` → `{ok: true, value}`: another address, number or link for this one booking (its kind stays), checked as on a service; the client and the hosts are emailed. 409 `not_allowed` / `booking_changed`; 422 `fields.value`; audited `booking_place_changed` |
| `POST /site-api/bookings/admin/:id/resend` | `{ok: true}`: emails the client their link again (at most once a minute); of one approved and not paid, the link to pay. 409 `not_allowed` / `no_email`; 503 `email_not_sent`; 404; audited `booking_link_resent` |
| `GET /site-api/bookings/admin/attention` | `{refunds, hostless, requests, recordings, waiting}` (`recordings`: ready and not saved yet, a group's once; `waiting`: people on their services' waiting lists): what waits for staff, each counted to 100, for the overview's notices. Scope as the list |
| `GET /site-api/bookings/admin/leaving/:userId` | `site:booking:manage`: before an account is suspended, `{upcoming, next: [{id, startsAt, name, title}], services: [{id, title}]}`: their confirmed bookings still to come (counted to 100, the first 5) and the live one-to-one services that stop |
| `POST /site-api/bookings/admin/:id/meeting/start` | `{url, expiresAt}`: the HOST's link into the booking's platform meeting (it goes live; open it at once, never store it). Only the booking's host (any of a collective booking's hosts; an appointment with no host: its staff), else 403 `not_host`; 404 outside the staff scope; 409 `not_active` / `no_meeting` / `minutes_out` / `needs_package`; 410 `meeting_over`; 503 `meetings_unavailable` |
| `POST /site-api/recordings/admin/:id` | `site:booking:read` / `_own`: `{state, deletesAfter?, link?}` of the booking's recorded meeting. `state`: `play` (+ `link`, short-lived), `ready` (save it to watch, before `deletesAfter`), `saving`, `failed` (save again), `not_ready`, `gone`, `none`. 404 outside the staff scope or when its room was not recorded; 403 the demo account; 503 `recording_unavailable` |
| `POST /site-api/recordings/admin/:id/save` | keeps the recording as one of the site's videos (it uses the owner's video hours), which is what makes it playable; the same answer. 409 `not_ready` / `video_plan`; 410 `gone` |
| `POST /site-api/recordings/admin/:id/client` | `site:booking:manage` / `_own`; body `{watch: boolean}` → `{recordingFor}`: whether THIS booking's client may watch it, before or after the meeting, whatever the service says; a new room after a move keeps it. Taken back, no link is made for them any more. 404 not recorded; 422 `fields.watch`; audited |

**Who hears of a recording** (`src/server/recordings.ts`, in `booking-cleanup`): the hosts, one email a room when it can be saved and one about 3 days before the
platform deletes it; each client who may watch, one email once it is saved and plays. Nothing is saved by itself. Rows carry
`recordingState` (`ready`, `saving`, `failed`, `saved`, `none`, `gone`; null = not known yet) and `recordingDeletesAt`; `needs=recording` lists
what waits to be saved. A client can't move a visit that has passed when its meeting was recorded.

Rows (and the detail) carry `platformMeeting`: a CONFIRMED booking with a platform meeting (the
dashboard's "Start meeting" action, from 15 minutes before the start until its end).

### Book for a client, move, hand over
Staff aren't bound by the client's rules on when to book (`minNoticeMin`, `bookingWindowDays`, `cancelCutoffMin`): they
book and move from now to a year ahead. The hours, other bookings, time off, buffers, meeting limits and "one
upcoming booking per person" (unless `allowRepeat`) still hold, decided in the same locked statement as a client's own booking.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/bookings/admin/services` | `{items: StaffService[], truncated}`: the LIVE services I may book, by title, at most 100 (`?id=`: that one only) (`id, slug, title, durations, locations` with their values, `assignment, hosts, anyHost, priceKeys, lengthPrices, paused, membersOnly, waitingList`; `hosts` for round robin only). `_own`: those they host, or are in the pool of |
| `GET /site-api/bookings/admin/services/:id/slots?from=&to=&tz=&duration=&hostId=` | the free times, shaped as the public slots route (≤ 42 days); `hostId`: one host of a round robin; `hostIds=1,2`: who joins, where clients choose that; 404 not one of mine or not LIVE; 422 |
| `POST /site-api/bookings/admin` | `Idempotency-Key` header required. Body `{appointmentId, start, timezone?, firstName, lastName?, email?, phone?, location?, duration?, hostId?, hostIds?, priceKey?, note?, contact?, waiting?, takeKept?}` → 201 `{id, startsAt, endsAt}`. `waiting`: somebody on this service's waiting list (see there). Confirmed at once, no payment taken (`priceKey`, required when there are several, says what is owed). No email: nobody is emailed but the host, and the client isn't in Contacts. The questions aren't asked. `contact` `{id, email, phone}` (from a contact's "Book"): use the address (`email: true`) or number (`phone: true`) on file, which the staff member may only see masked; 404 when they may not see that person. A number they only see masked is used only where the host calls the client (they need it then), never written in the answers. `phone` is kept as an answer, or as the location when the host calls the client. `note` is the host note. 409 `slot_unavailable` / `already_booked` / `idempotency_conflict`; 422; 404; 429 over 60 in 10 minutes; audited `booking_made` |
| `GET /site-api/bookings/admin/:id/slots?from=&to=&tz=&hostId=` | where this booking could move to, at its own length (its own time counts as free), on its host's calendar or `hostId`'s; 403 another host without `site:booking:manage`; 409 `not_bookable` (a draft); 422 (also when its host has left: name another); 404 |
| `GET /site-api/bookings/admin/:id/hosts` | `site:booking:manage` only: `{hosts: [{id, name}], fixed}`: the round robin's active pool, else everyone active who hosts here; `fixed` = `collective` (everyone attends) or `group` (one host for the session): it can't be handed over |
| `POST /site-api/bookings/admin/:id/move` | body `{start?, hostId?, place?, takeKept?}` (a start or a host; `place`: the new host's own number or link, 422 `fields.place`) → `{ok: true, startsAt, endsAt}`. A CONFIRMED booking until it ends. Another host needs `site:booking:manage` (403). Without `hostId` it stays with its host. Handed over at the same time, its start isn't checked against the hours. Booked back to back with others, a new start moves all that are still to come (`…/slots` then lists where they all fit). 409 `slot_unavailable` (taken, or that host isn't free) / `booking_changed` (changed meanwhile: reload) / `time_kept` (see the waiting list) / `not_allowed` / `not_bookable`; 422; 404; audited `booking_moved` / `booking_handed_over` |

A handover emails the client, the new host and the one before, each once; a platform meeting is made again for the new
host. It sends no webhook of its own (`hostIds` is in the next one). When the client later moves a one-host booking
themselves, it goes back to the service's own host, whose times they are shown. Changing the host of the service leaves
bookings that were handed to somebody else with them.

**Outside the hours.** `POST …/admin` and `POST …/admin/:id/move` take `outside: true` with a `start` that isn't among the
free times: the service's hours and its start times don't count, everything else still does (other bookings, busy calendars,
seats, limits; never in the past). 409 `slot_unavailable`.

**A limit per client.** With `maxUpcoming`, a client (account or address) at the limit gets 409 `too_many_bookings`, staff
booking for them too. Decided under a lock per client, so bookings sent at once can't pass it.

### More on a booking (`site:booking:manage` / `_own`)

| Method + path | Answer |
| --- | --- |
| `POST /site-api/bookings/admin/:id/ask-move` | body `{message?}` → `{ok: true}`: emails the client their manage link, asking for a new time. The booking stays as it is until they choose. 409 `not_allowed` / `not_bookable` / `no_email` / `booking_changed`; 422; 429; 503 `email_not_sent`; audited `booking_move_asked` |
| `GET /site-api/bookings/admin/:id/guests/links` | `{guests: GuestLink[]}`: each guest's own link again, for who may change the booking (`site:booking:manage` / `_own`) |
| `POST /site-api/bookings/admin/:id/guests` | body `{add: string[], remove: number[]}` (`remove`: their `position`) → `{guests: GuestLink[]}`, addresses masked without `site:booking:emails`. Nobody is emailed. 409 `not_allowed` / `booking_changed`; 422 `fields.add`; audited `booking_guests_changed` (how many, never who) |
| `POST /site-api/bookings/admin/:id/guests/:position/no-show` | body `{missed: boolean}`; once it has started (409 before); nobody is emailed; audited |
| `POST /site-api/bookings/admin/:id/host-no-show` | `site:booking:manage` only: body `{missed: boolean}`, the same |
| `POST /site-api/bookings/admin/bulk` | body `{ids (1–50), action: "cancel" \| "no_show" \| "approve" \| "decline", reason?, emailClient?}` (`emailClient`: for `cancel` and `decline`, as in the single one; the dashboard sends approvals 10 at a time, so each group has its own audit row) → `{done, skipped: [{id, reason}]}`: each by the rule of its own button, a booking that isn't mine is "No such booking."; one audit row with the ids |

### Blocked people (`site:booking:manage`)
Who may not book online: an address, or everyone at a domain (up to 1,000). Checked on every booking a client makes, never
on one staff make. What they have booked already stays. Erasing a contact keeps their address here, or they could book again.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/blocked-clients` | `{items: [{id, value, note, createdAt}]}`, newest first; addresses are masked without `site:booking:emails` |
| `POST /site-api/blocked-clients` | body `{value, note?}` (an address or a domain) or `{bookingId, note?}` (that booking's client) → 201 `{ok: true, added}` (`added: false`: already there); 404, 409 `no_email` / `too_many`, 422; audited `client_blocked`, never who |
| `DELETE /site-api/blocked-clients/:id` | `{ok: true}`; 404; audited `client_unblocked` |

## Staff: contacts (`site:booking:read` / `_own`)

The people who booked, one row each: a signed-in booker by their account, a guest by the address they
booked with (a guest who later books signed in is a second contact). Scope as the bookings list: `_own`
reaches a person only through bookings of appointments they host or were booked with, and counts only those.

What staff save about a person is one row in `contacts`, found by account id or by address (each unique, made under
one lock: two staff at once, or an import while they book, end with one row). Somebody added or imported who books
later with that address is the same contact. **Until then only `site:booking:read` sees them: `_own` gets a 404.**
Notes, lists, own fields and deals are shared by everybody who may see the person; reminders and favourites are each
staff member's own. Seeing a person is all it takes: a `_own` host who books somebody's address on their own service sees that
person from then on, with what colleagues saved about them (their email stays masked). Owners who don't want that keep
private things out of the notes. A name, phone or company staff wrote wins over the booking's.

### `GET /site-api/contacts?search=&list=&company=&favourites=1&cursor=`
`search` (≤ 80): the start of a first name, last name, full name, account name or company; the start of an address
only with `site:booking:emails` (`\`, `%`, `_` match themselves). `list`: a list's id; `company`: exactly, whatever
the case; `favourites`: my own. 25 a page: accounts first (by id), then guests (by address), then people who
haven't booked (by id); `cursor` is the last row's `id`.
```jsonc
// 200 (private, no-store)
{"items": [{
  "id": "g41",                  // u<userId> (an account), g<bookingId> (a guest: their newest booking you may see) or c<contactId> (hasn't booked); an address never goes in a URL
  "kind": "guest", "name": "Maria Lopez",          // the newest booking's name, else the account's
  "email": "m•••@example.com",  // whole with site:booking:emails
  "phone": "•••• 0000",         // the last number they gave for "the host calls you"; whole with site:booking:emails
  "bookings": 3,                // every status, the ones you may see
  "lastAt": "…", "nextAt": "…"  // the latest start that has come; the next confirmed or unpaid one (null: none)
  "company": "Lopez Ltd", "favourite": true, "lists": ["VIP"]
}], "nextCursor": "g41"}
// 401 signed out; 403 neither permission; 422 a search over 80 or a bad cursor
```
ONE statement: it walks accounts on `bookings (user_id, id)` and guests on `bookings (email, id)`, grouping as
it goes and stopping after a page (both index scans stop after 26 people; a search reads on until 26 match).

### `GET /site-api/contacts/:id?cursor=`
`{contact, bookings: [{id, status, startsAt, endsAt, appointment: {id, title}, hasNote}], nextCursor}`:
the person (as a list row) and their bookings you may see, newest first, 25 a page (`cursor` from
`nextCursor`). 404 for a person you may not see (another host's guest, a `g` id of a booking outside your
scope). TWO statements, side by side.

### `POST /site-api/contacts/:id/erase`
`site:booking:manage`. For a client who asks to be forgotten → `{ok: true, bookings: n}`. Their name, address, phone, answers,
notes, reasons and guests leave every booking they made, with every host, and their address the bookings they were a
guest of and these bookings' orders. What they paid for links, packages and tickets keeps its amount without them, their tickets of events stay counted without a name or address, and what they wrote about a visit is cleared. Everything saved about them goes too: their contact row with its fields, lists,
notes, deals, and every staff member's reminders and favourites (`c…`: that is all there is). An account (`u…`): also the bookings staff or they made with its address without
signing in. A guest (`g…`): every guest booking with that address, and those of the account that has it; a client staff booked without one isn't in Contacts, and is
erased one booking at a time as `g<bookingId>` (the booking's menu). The stored webhook deliveries of these bookings go
too. The bookings stay (time, service, host, status, price), so the numbers add up. It can't be undone, and an account, if they have one, stays theirs to delete. `t<id>`: whoever has that
ticket of an event (`people[].id`), who may be in no contact; the same everywhere. 409 `has_upcoming` (a booking or a ticket still to come: cancel it first) /
`refund_owed` (settle it first) / `has_visits` (prepaid visits are left: refund the package first); 404; audited `contact_erased` with the number of bookings, never whose. Emails already
sent, CSV files made before (kept 24 hours) and what a webhook already delivered are out of reach.

### What staff keep about a person
Reads need `site:booking:read` / `_own`, changes `site:booking:manage` / `_own`, both only for people in that scope
(else 404). A favourite and a reminder need only the read; the demo account can't make them. Changes are audited with
ids and field names, never words.

| Route | Answer |
| --- | --- |
| `POST /site-api/contacts` | `site:booking:manage`. `{firstName, lastName?, email, phone?, company?}` → 201 `{id}`; 409 `contact_exists` `{id, fields}` (they booked or were added before); 409 `too_many` over 100,000 |
| `GET /site-api/contacts/:id/card` | `ContactCard`: names, company, own fields' answers, lists, newest 20 notes, my reminders, deals, `canEdit` |
| `PATCH /site-api/contacts/:id/card` | `{firstName?, lastName?, phone?, company?, values?: {[fieldId]: text}}`: only what is sent changes, `null` or empty clears; 422 `fields` |
| `PUT /site-api/contacts/:id/lists/:list` · `/favourite` | `{on}` |
| `GET` · `POST /site-api/contacts/:id/notes` · `DELETE …/notes/:note` | older notes (`cursor`, 20 a page); `{body}` ≤ 2,000, at most 1,000 on one person; I delete my own, `site:booking:manage` any |
| `POST /site-api/contacts/:id/reminders` | `{body, dueAt, byEmail}`: mine; at most 300 to do, up to 5 years ahead |
| `GET /site-api/contacts/reminders` · `PATCH` · `DELETE …/reminders/:rid` | my reminders to do, soonest first; `{done}`; another's: 404 |
| `GET /site-api/contacts/companies?cursor=` | `{items: [{name, people}], nextCursor}` of the people I may see, by name, 50 a page |

A reminder with `byEmail` is emailed to the staff member's own account address (the owner's: the one in Booking
settings) by `booking-cleanup`, so up to 15 minutes late: what they typed and a link, never the client's name or
address added by us. It isn't tried after 20 hours.

### Fields, lists and stages: `/site-api/contacts/setup`
`GET` (whoever sees contacts): `{fields, lists, deals: {on, stages}, has: {companies, reminders}}` (`has`: whether there is anything to show
under those two tabs). The rest needs `site:booking:settings`, with
`:part` one of `fields` (12), `lists` (50), `stages` (12): `POST /:part` `{name, kind?, options?, closed?}` (kind: text, number,
date, choice; it can't change later; `closed`, stages only: `won`, `lost` or null = still going on; automations leave a deal in a closed stage), `PATCH /:part/:id`, `POST /:part/order` `{ids}` (every id; 409 `changed`),
`DELETE /:part/:id` (a field takes its answers; a stage with deals needs `?moveTo=`, 409 `stage_has_deals`; the last one
stays, 409 `last_stage`), `PUT /deals` `{on}`.

`POST /site-api/contacts/lists/:list` `{ids, on?}` (`site:booking:manage`): puts up to 50 people on a list at once, or takes them off it with `on: false` → `{changed}`.

### Import: `POST /site-api/contacts/import/check` and `/import`
`site:booking:manage`. `{header, rows: [{line, cells}], listId?}` → `{added, updated, same, skipped: [{line, reason}], …}`; `check`
saves nothing. The browser reads the file (2 MB, 5,000 lines, 80 columns) and sends parts of at most 200 lines, as a
request is 64 KB; the server checks every line again. Columns: name (or first and last), email, phone, company and the
own fields by name; Calendly's names too (`Invitee Name`, `Invitee Email`, `Text Reminder Number`…). An empty cell never clears what is saved; repeating a file changes nothing. **An import is no
agreement to marketing email: none is stored.**

### Deals: `/site-api/contacts/deals`
404 for everybody until the owner turns deals on (`platform_settings.deals_enabled`; turned off, they are kept). The
first time it makes the stages New, Talking, Offer sent, Won, Lost. `GET ?mine=1`: every stage with its count, totals
per currency and newest 20; `GET ?stage=&cursor=`: more of one; `GET /choices`: who can look after one. `POST
/site-api/contacts/:id/deals` `{title, stageId?, amountMinor, currency, expectedOn, ownerId}` (at most 50 on one
person); `PATCH /deals/:deal` `{version, …}` (409 `changed`: somebody was first); `DELETE`. Scope: the person's.

## Staff: CSV exports (`site:booking:export` / `_own`, and the matching read)

An export holds exactly what its list shows that person: the same filter, order, scope (`_own` when either the
export or the read permission is `_own`) and masking (addresses, phone numbers and email answers whole only with
`site:booking:emails`). It is made by a job (`booking-exports`) and stored as a private platform file; only its
requester reaches it (anyone else, the owner included, gets a 404).

| Route | Answer |
| --- | --- |
| `POST /site-api/exports/now` `{kind, filter}` (as below) | 200 `{file: {fileName, rows, csv} \| null}`: a list of at most 2,000 rows at once, nothing stored, so it works without file storage; `null` = longer: make it with the job below. Audited `booking_export_downloaded` (`direct: true`). 30 an hour per person (429) |
| `POST /site-api/exports` `{kind: "bookings" \| "contacts" \| "event", filter}` | 202 `{export: ExportStatus}` (`running`; locally the job has already run, so `ready`). Signed out 401 and without the permission 403, before the body is checked. `filter`: the list's query (`when`, `tz`, `from`, `to`, `status`, `type`, `appointmentId`, `hostId`, `needs`, `search` for bookings; `search`, `list`, `company`, `favourites` for contacts; `eventId`, whose people are exported, for event; `tz` for each: the zone the file's times are written in, named in their headers, else UTC), checked as the list checks it (422 with `fields`). 409 `export_running` `{export}` while one of theirs runs (one per person: a unique index decides; one running over 15 minutes is marked failed); 429 after ten in an hour; 503 `busy` when the job could not be queued |
| `GET /site-api/exports/latest?kind=` | `{export: ExportStatus \| null}`: their newest of that kind (the dashboard asks every 2 s while it runs) |
| `GET /site-api/exports/:id` | `{export: ExportStatus}`; 404 not theirs |
| `GET /site-api/exports/:id/download` | `{url, expiresAt}`: a 5-minute link to the file, opened at once (audited `booking_export_downloaded`). 403 `access_changed` when their export or read scope is gone or shrank since (an `all` export needs `all`
now), `site:booking:emails` was taken from an export made with whole addresses, or (an `own` export) they no
longer host, nor are in the pool of, an appointment whose bookings it holds (contacts: any appointment they hosted when it was made); 409 `not_ready`; 410 `expired`; 404 not theirs |

`ExportStatus`: `{id, kind, status: running|ready|failed|expired, rows, truncated, fileName, error, createdAt, finishedAt, expiresAt}`.

The file: UTF-8 with a BOM, CRLF, RFC 4180 quoting; a text cell starting with `=`, `+`, `-`, `@`, a tab or a
carriage return gets a leading `'` (so a spreadsheet never runs it as a formula), except a plain phone number
(`+` then only digits, spaces, dashes, parentheses and dots, as `+44 20 7946 0000`), which can't run anything.
Times are UTC. Bookings columns: Booking ID, Status, Starts, Ends, Guest time zone, Appointment, Hosts, Name,
Email, Booked as, Where, Where (details), Guests, Price, Cancelled by, Cancel reason, Host note, Answers, Booked
at, Campaign (`source=google; campaign=spring`), Guests who didn’t come, Host didn’t come, To pay at the location, Paid at the location, Paid with a package, Rating, What the client said. Contacts columns: Name, Email, Phone, Booked as, Bookings, Last booking, Next
booking, Company, Lists, then the own fields (the names an import knows, so the file can be read back in).

The job reads 1,000 rows a statement on the list's own keyset (bookings: the page and its hosts, 2 statements;
contacts: 1), builds the file in memory and stores it in one upload (a platform file needs its size up front).
It stops at 100,000 rows, at 32 MB (the file is built in a Worker's 128 MB) or after 40 s of reading with more
left: the file holds what was read, `truncated: true`
(narrow the filter). Done, it writes the row and audits `booking_export_made` (who, kind, rows, scope, whether
addresses were whole, the filter's fields; a search only as "searched", never its words). No file storage on the
site: failed at once with words for people. A file is kept 24 hours (`expired` after), then `booking-cleanup`
deletes it; the row goes after 30 days. The file's id is on the row before its bytes are sent, and the upload is
cut off 55 s into the run, so a run that fails or is stopped at the job's 60 s never leaves a file behind: the
cleanup marks a running export over 15 minutes old failed and deletes the file of any failed export.

## Owner: payments (`site:payments:manage`; look only: `site:payments:view`)

How paid bookings are paid (`src/server/routes/provider-admin.ts`, `provider-checkout.ts`, `provider-webhooks.ts`,
`src/server/payments/`; the rules: `docs/agent/payments-providers.md`). The pick is one row (`provider_settings`):
`platform` (the site's built-in payments, the default: everything above works as before) or the owner's OWN
`ezypay`, `stripe` or `paypal` account, whose keys they add on the app's Secrets page. Key values never leave the
server: the screen gets only which NAMES are set. An appointment charges its prices by KEY; the pick decides the
catalogue the key is found in (the platform's, or `provider_prices` for the picked provider in the mode its keys are in
now, not archived), so an appointment keeps charging when the owner switches and makes the same key there.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/payments` | `{provider, providers: [{provider, name, ready, mode, secrets: [{name, set}], keyLooksWrong, modesDiffer, liveInPreview, webhookUrl}], prices, canManage}` (`src/lib/provider-payments.ts`); view or manage; `private, no-store` |
| `PUT /site-api/payments` | `{provider: 'platform' \| 'ezypay' \| 'stripe' \| 'paypal'}` → `{provider}`; `409 provider_not_ready` unless every key is set and usable here (a live key in the Preview is not); audited (`payments_provider_changed`) |
| `POST /site-api/payments/prices` | `{key, name, amount: "49.50", currency: "USD", requestKey}` (one-time only; `requestKey` 16–64 chars, one per form opening) → 201 `{price}`. Stripe and Ezypay make it there with idempotency key `price:<requestKey>`; PayPal's is kept here (its Orders API takes the stored amount). `409 provider_not_ready` (pick is `platform` or not ready) · `409` key on sale already (checked before the provider is called) · `502/503 provider_error` · 422; audited |
| `POST /site-api/payments/prices/:id/archive` | `{price}`: stops selling it (a new amount is a new price); audited |
| `GET /site-api/payments/selling` | PUBLIC: `{provider, prices: [{key, name, amountCents, currency, interval}]}`: the picked provider's prices on sale now (`[]` for `platform`: the booking page reads the platform catalogue) |
| `GET /site-api/provider-checkout/:id` | signed in, the buyer's own (else 404): THE confirm for `/thanks-provider/`: re-reads the payment from the provider (PayPal: captures an approved order once, request id `capture:<id>`), checks ref, mode, price, amount and currency against the stored row, then settles the booking like the built-in checkout (`paid_slot_taken` + `needsRefund` when the time was taken). `{checkout: {id, provider, mode, status: open\|paid\|failed\|refunded, amountCents, currency}, booking}`. `booking` has the same shape as in `GET /site-api/checkout/:id` |
| `GET /site-api/provider-checkout/:id/status` | `{status}`: the stored status only (no provider call), for the booking page while the payment window is open |
| `POST /site-api/payment-webhooks/stripe` · `/paypal` · `/ezypay` | the provider's events, mounted before the same-origin and CSRF checks; rate-limited per IP first (429), body ≤ 256 KB; the signature is checked on the raw body (Stripe `Stripe-Signature` with a 5-minute window and PayPal `verify-webhook-signature`: bad, stale or missing → 400; Ezypay: a bad or stale `ezy-signature` → 400, and the event is always re-read from Ezypay by its id, so an unsigned or forged body can't make anything happen), nothing changed. Each event id is kept once (`provider_events`): a repeat answers 200 and does nothing. The payment is always RE-READ from the provider before acting; an event of the other mode is ignored (200). A payment that can't be confirmed yet answers 500 so the provider retries |

Webhook address to paste at the provider: `<the site's address>/site-api/payment-webhooks/<provider>` (the screen
shows it with the events to choose). Stripe: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`. Ezypay: `payment.succeeded`,
`payment.failed`, `payment.refunded`. PayPal: `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`,
`PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REFUNDED`.

A checkout at the provider is a `provider_checkouts` row (`id` = the `ref` sent to the provider, idempotency key
`checkout:<id>`); the booking's `checkoutId` is `ppc_<id>`. The same booking attempt again reuses its open checkout.
A failed or expired payment frees the seat like `payment_failed` and gives a single-use link its use back; an
abandoned one is freed by the hold's 30 minutes. A refund at the provider is recorded on the checkout (`refunded`),
a part of it on the booking or the sale (`partRefund: {amountMinor, currency}` in staff answers; it stays paid);
the booking itself is cancelled by staff as usual.

## Payment links (`site:payments:manage`; look only: `site:payments:view`)

Money for other work than a booking (`src/server/routes/pay-links.ts`, `src/server/sales.ts`, `src/server/sale-checkout.ts`).
A link is a page, `/pay/<id>.<token>/`: the token is an HMAC of the id with the site's secret, so nothing is stored for it.
Each payment is one row in `sales`, made by the server with the catalogue's price BEFORE the buyer pays, through whichever
payments the owner picked; only the provider's word makes it paid, and every event can come twice, late or out of order. A
link for one payment gives everybody the same open checkout and refuses once it is paid; a second payment that comes through
all the same is kept with `needsRefund`. A payment after the link ran out or was stopped still counts. Refunds are made at
the provider (its event marks them) or marked by hand.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/pay/:ref?checkout=` | PUBLIC: `{title, state: open \| paid \| refunded \| stopped \| expired, reusable, price: {amountMinor, currency} \| null, validUntil, payment: {status, amount} \| null}`; `payment` is this link's checkout, asked about where the money is; 404 for a wrong ref; `private, no-store` |
| `GET /site-api/pay/:ref/status?checkout=` | `{status}`: what is recorded, while a payment window is open; 404 when the checkout isn't this link's |
| `POST /site-api/pay/:ref/checkout` | `{gateway?}` with an `Idempotency-Key` → 201 `{checkout: {id, mode, embedded, redirectUrl}}` as a booking's. 409 `link_paid` · 410 `link_refunded` / `link_stopped` / `link_expired` · 409 `choose_gateway` with `gateways` · 409 `price_unavailable` · 409 `checkout_over` · 502/503 `checkout_failed` · 429 (20 per 10 minutes per IP) |
| `GET /site-api/pay-links?show=open\|paid\|refund&before=` | `{items, nextBefore}`, 20 at a time, newest first (`PayLinkRow` in `src/lib/sales.ts`); the client's address in full only with `site:booking:emails`; `path` only for who may change payments |
| `GET /site-api/pay-links/prices` | `{prices}`: what a link or a package can cost |
| `GET /site-api/pay-links/:id` | `{link, payments}` (the newest 100) |
| `POST /site-api/pay-links` | `{title, priceKey, email?, contactId?, reusable, validUntil?}` with an `Idempotency-Key` → 201 `{link}`; `contactId` = a contact the viewer may see (else 404); 422 `fields`; audited `pay_link_created` |
| `POST /site-api/pay-links/:id/stop` | `{stopped}` → `{link}`: stops it, or lets it be paid again; audited |
| `POST /site-api/pay-links/:id/send` | emails it to its client, only on this press (two presses in a minute: one email); 409 `no_email` / `not_allowed`; 503 `email_not_sent`; 429; audited `pay_link_sent` |
| `POST /site-api/pay-links/sales/:id/refunded` | writes down that a payment (a link's or a package's) went back; of a package, what is left stops; repeating it answers the same; 409 when it wasn't paid; audited `sale_refunded` |

## Packages: prepaid visits (`site:payments:manage`; look only: `site:payments:view`)

`src/server/routes/packages.ts`, `src/server/packages.ts`. A package on sale shows on `/packages/` and is linked from the
services it covers. It is sold to an account, as a `sales` row like a payment link's. What a client bought is a
`client_packages` row with its services, visits and last day as they were then. `visits_left` only changes in the statement
that also writes its line in `package_entries`, which adds up to it: a booking takes one visit in its own INSERT statement
(only when the time is free), and a cancel by the client in time or by the host gives it back in its own. A no-show and a
refunded package give nothing back.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/packages` | PUBLIC: `{items}` on sale (`PackageOffer`), with the live services they cover (`paused` on each); one whose services are all paused is left out; 503 when some are on sale and the prices can't be read |
| `GET /site-api/packages/mine` | signed in: `{items, closed}` (`closed`: ids on sale whose live services are all for members they aren't one of; buying one is 403 `members_only`); with `?appointment=<slug>`: `{usable: [{id, name, left, expiresAt}]}` for the booking form |
| `GET /site-api/packages/payment?checkout=` · `/payment/status?checkout=` | the viewer's own payment: `{status, title, amount}`, asked at the provider · `{status}` as recorded; else 404 |
| `POST /site-api/packages/:id/checkout` | `{gateway?}`, signed in → 201 `{checkout}`; a double click gets the same checkout; 409 `package_paid` when an earlier one turns out to be paid just now; 404 not on sale; otherwise as a payment link's |
| `POST /site-api/bookings` | `package: <id>` (from `mine`) books a priced service with a visit: `CONFIRMED`, no checkout, `booking.fromPackage: true`. 409 `package_unavailable` in plain words (used up, ran out, ends before the visit, another service, refunded); 401 for a guest; 422 `fields.package` |
| `GET /site-api/packages/admin` · `/services` | `{items}`: every package (50 at most; `closed`: none of its services takes bookings now, so it isn’t shown) · the services one can cover |
| `POST /site-api/packages/admin` · `/:id` | `{name, description, visits, priceKey, validFor, validUnit: DAYS \| MONTHS, serviceIds, onSale}` → `{package}`; once bought (or perhaps being paid for), its visits, services and time can't change: 409 `package_sold`; 422; audited `package_created` / `package_edited` |
| `GET /site-api/packages/admin/:id/bought?before=` | `{items, nextBefore}`: who bought it, 20 at a time; addresses in full only with `site:booking:emails` |
| `GET /site-api/packages/admin/bought/:id` | `{bought, entries, payment}`: its lines (the newest 200) |
| `POST /site-api/packages/admin/bought/:id/correct` | `{visits: -100..100, reason, expiresAt?}` → the same; never below none left (409); audited `package_corrected` without the reason |

### Members

A service can be for members: holders of a subscription sold with the site's built-in payments (`memberships`, open by `grantsAccess`:
past due still counts, cancelled until its end). Theirs when bought signed in, or with their address once that is verified. A service's
`members` names 1 to 10 of them by price key; answers have `plans: [{key, name}]`, the public page `plans` (names) and `keys`. Clients join on
`/memberships/?plans=<key,key>&next=<path>` (`joinPath`, `src/lib/members.ts`), signed in, with the site's own checkout. One switch or both:

- `only`: nobody else books it, on any way a client books (`POST /bookings`, paid or not, repeats, added services, `/bookings/hold`,
  `/waiting-list`): 401 `sign_in_required`, or 403 `members_only` with `join`, the way to become one. The page still opens and says for whom it is. In a frame it opens on the
  site; "talk now" isn't offered. A service can be added to it only when both are for the same members. Staff, the public API and MCP
  book for anybody, as by hand. A booking made before the membership ended stays, and can be moved or cancelled.
- `free`: on a priced service, members may send `member: true` with `POST /bookings`: `CONFIRMED`, no checkout, `booking.fromMembership: true`.
  `visits` (1–99, null = every time) is how often in a billing period, counted per membership and service when it is booked, by the
  day the period ends (`membership_uses`); without such a day, by calendar month. Used up: 409 `membership_unavailable`; without
  `member` they pay the normal price. A client's cancel gives the visit back as a package does, to the period it was taken from: once that
  is over it is gone, and the booking's page doesn't promise it (`visitBackUntil`, on `GET /bookings/by-token/:token`: the day the period
  ends, or null). A cancel by the host, a decline or an unanswered request gives it back into the period of now. Moving keeps it.
- A membership that ends (`accessEndsAt`) covers visits that start before then, on both kinds of service: later ones are a 409
  `membership_ends` with the date (`/bookings`, `/bookings/hold`, and moving an included visit, unless the host asked for a new time),
  and the waiting list offers its holder no later time.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/member-booking/mine?appointment=<slug>` | signed in: `{member, included: {left} \| null, until?}`; `left: null` = every time; `until`: the last day counted visits are for |
| `GET /site-api/member-booking/memberships` | signed in: `{memberships: [{id, subscriptionId, name, state, renewsAt, endsAt, theirs, services: [{id, slug, title, only, free, visits, used, left}]}]}`, the newest 10, open ones first; `state`: `open`, `past_due`, `ending`, `over`; only services on public pages. Cancel: `POST /site-api/memberships/:subscriptionId/cancel` |
| `GET /site-api/contacts/:id/memberships` | staff who may see the contact: `{memberships, offered, canCorrect}`, the same without `subscriptionId`; `_own`: only the services they reach. `theirs: false`: bought with their address, which no account has verified |
| `POST /site-api/contacts/:id/memberships/:membership/visits` | `site:payments:manage`: `{serviceId, visits: 1 \| -1}` adds or takes one included visit in the billing period of now → the same as the GET; 409 with none left to take; audited `membership_corrected` |
| `GET /site-api/memberships/plans` | PUBLIC: `{ready, items}`: the monthly and yearly prices (`MembershipOffer`), each with the listed services only its holders book (`opens`) and those it includes; 503 when the prices can't be read |
| `POST /site-api/checkout` | for a membership the signed-in buyer has already and that renews: 409 `already_member` |
| `GET /site-api/member-booking/plans` | staff who manage services, or see payments: `{plans, unavailable, ownProvider}`. `unavailable`: why the catalogue can't be read (no Site Key); chosen ones stay, new ones are a 422. `ownProvider`: bookings are paid to the owner's own account, which sells no memberships |

## Text reminders (`site:booking:settings`; look only: `site:setup:read`)

`src/server/texts.ts`, `src/server/routes/text-reminders.ts`. Off until the owner has the site secrets `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN` and `TWILIO_FROM` (a number, or a messaging service `MG…`) and turns the switch on. A client then sees "Text
me a reminder" on the form of a service whose clients get a reminder email (`PublicAppointment.textReminder`). When that email's
turn comes (`before_start`, to the client, its "only if" included) a text is queued beside it in `booking_texts`: one per
booking, rule and start, in the client's language and time zone, sent in the same `booking-effects` run. It is `skipped` when the
booking was cancelled, moved, erased or has begun. Twilio has no idempotency key, so a row is `sending` before it is asked: only
429 and 503 are tried again (after 2, 5, 15 and 60 minutes, 5 tries in all), no answer is not. STOP is answered by Twilio itself,
which then refuses that number (21610). The tick is kept on the booking (`text_phone`, `text_yes_at`); erasing the client
clears both and deletes the texts; `booking_texts` rows go after 30 days. Numbers and Twilio's sentences are never logged.

| Method + path | Answer |
| --- | --- |
| `GET /site-api/text-reminders` | `{on, keys: [{name, state: 'ready' \| 'missing' \| 'invalid'}], reminds, problem: {code, at} \| null}`: never a key's value |
| `PUT /site-api/text-reminders` | `{on}` → the same; 409 `texts_keys_missing`; audited `texts_on` / `texts_off` |
| `POST /site-api/bookings` | `textMe: true` with `textPhone` (not needed where the host calls the client: that number is used); 422 `fields.textPhone`; ignored while texts are off |

## Coupons (`site:payments:manage`; look only: `site:payments:view`)

`src/server/routes/coupons.ts`, `src/server/coupons.ts`. A code opens one cheaper price of the catalogue for one service at one
length. No page and no answer shows that price without the code; `PublicAppointment.coupons` only says that the form asks for
one. The server turns the code into the price key when it books, so the amount is the catalogue's as always: with the built-in
payments, the owner's own provider, and paid at the location. A use is taken in the booking's own INSERT statement (only when the
time is free), so two people never take the last one. It goes back when the payment fails or the unpaid booking lapses, as a
single-use link's does; a cancel of a booked visit gives nothing back. A payment that arrives after its hold lapsed takes the
use again, or is a refund owed when somebody else has it now.

| Method + path | Answer |
| --- | --- |
| `POST /site-api/coupons/check` | PUBLIC: `{appointment: slug, duration?, code}` → `{code, price: "£30.00"}`; 422 `fields.coupon` (unknown, another service or length, ended, all used); 409 `price_unavailable`; 429 (20 in 10 minutes from one IP) |
| `POST /site-api/bookings` | `coupon: <code>` books at its price (`priceKey` is then ignored); 422 `fields.coupon`; 409 `coupon_unavailable` with `fields.coupon` when its last use went meanwhile; not read for a free length, or with `package` |
| `GET /site-api/coupons` | `{items, services}`: those not stopped (100 at most), newest first, with `uses`; the services one can be for |
| `POST /site-api/coupons` | `{code, appointmentId, minutes, priceKey, maxUses?: 1..10000 \| null, expiresAt?}` → 201 `{coupon}`; the code is kept in capitals (3 to 32 of A-Z, 0-9, - and _); 422 when the price isn't lower than the service's own or is in other money; 409 `too_many`; audited `coupon_created` |
| `DELETE /site-api/coupons/:id` | stops it; bookings made with it keep their price; audited `coupon_stopped` |

## Ratings: how was your visit?

Off until `ratingsEnabled` (Booking settings). On, the site has one more automation for every appointment (`askRating`, an hour after the
end, to the client; 422 on the switch when there are 20 already): bookings made or changed from then on are asked once, and one client (by
address) at most once in 90 days. Its button
links to `/rate/<id>.<token>/`, made from the booking's id with the site's secret: nothing is stored for it, and it can only rate that visit.
Off again: the emails still to go are cancelled and every link is a 404.

| Request | Who | Body | Answer |
| --- | --- | --- | --- |
| `GET /site-api/ratings/:ref` | the link | — | `{title, startsAt, timezone, state: "open" \| "over", rating: {stars, comment, changeUntil} \| null}`, nothing about the client. Changes nothing. 404: ratings are off, or the visit is not over, was cancelled, missed or erased |
| `POST /site-api/ratings/:ref` | the link | `{stars: 1–5, comment?: ≤ 1,000}` | `{ok: true}`; one rating per visit, given up to 60 days after it and changeable for 7 days, then 409 `rating_over`; 404 as above; 422; 429 |
| `GET /site-api/analytics/ratings` | `site:booking:read` / `_own` | the query of `GET /site-api/analytics` | `{ratings: {from, to, average, count, low, services: [{id, name, average, count}], hosts: [...], said: [{id, stars, comment, startsAt, service, client}]}}`: of the visits that took place in these days, 50 rows a list, most rated first; `said`: the newest 5 a client wrote about; `_own`: their own visits, and only themselves among the hosts |

1 or 2 stars: the visit's hosts get one email about it unless they turned "Low ratings" off (no host to write to: the owner's or the contact address), without the comment; one that could not go is
tried again by the 15-minute cleanup. Staff read the comment on the booking and in the CSV. With `ratingsPublic`, `GET /site-api/appointments/:slug`
has `rating: {average, count}` once 5 different clients rated it (else null); a comment is never public. A visit marked as missed or cancelled afterwards stops
counting. Erasing a client clears the comment and closes the link; the number stays.

## Meeting polls, talk now, the waiting list and rooms

### Meeting polls (`site:appointment:manage`, or `_own` for polls of their own; choosing: `site:booking:manage` or `_own`)
Staff propose times, people tick the ones that suit them, staff choose one, which is then an ordinary booking (`src/server/polls.ts`,
`src/server/routes/polls.ts`: every request and answer is in its header). The page is `/poll/<id>.<token>/`; each person changes
only their own answer, with a link of their own after `#`. Everybody else sees counts, and names only with `showNames`; never an
address. Choosing goes through the staff booking rules: a clash or a full limit is refused in plain words. Everybody who answered
gets an email when a time is chosen. A closed poll that is opened again keeps its times again; `taken` lists the ones somebody booked meanwhile; those who come also when it moves or is cancelled. Answers are deleted 90 days after the last time.

Off unless a new poll says so: `oneEach` (two times in one answer: 422), `maxAnswers` (2 to 30; the next person gets 409 `poll_full`, who
answered can still change it; the page has `full`) and `autoBook` (needs `closesOn`, before the last time offered, and the right to choose).
With `autoBook` a `poll-booking` job books the time most people can come just after the last day (a tie: the earliest; not free: the next best), as
"choose" does and once. Staff who chose or closed first win. Nobody chose a time, or none is free: its maker gets one email and decides
(`autoFailed`).

`PATCH /site-api/polls/:id` `{title?, closesOn?, maxAnswers?, oneEach?, autoBook?}` changes a poll that isn't booked: 422 on the field when the
answers given don't allow it (fewer people than answered, `oneEach` after somebody chose two times), when its last day has passed and no
new one is given, and by the rules of `autoBook` above (403 for who may not book). 409 `not_allowed` once it became a meeting or every
time passed. `POST /:id/close` `{closed: false, closesOn?}` needs a new last day (or null) when the old one has passed. A full poll with
`autoBook` still waits for its last day: answers can change until then. Without `autoBook` its maker gets one email when voting ends or
the poll is full (`tellEndedPolls`, the 15-minute cleanup); it opens `/dashboard/appointments?poll=<id>`. A booking has
places for 10 guests: whoever comes beyond them joins an online meeting from their own poll page (`mine.joinHere`,
`POST /site-api/polls/by-link/:ref/join` `{vote}` → `{url}`), and its room is made that much larger.

### Pausing (`paused` of a service; off to begin with)

A paused LIVE service keeps its page, its embed and its place on lists, but the page says "Not taking bookings right now" (and
`pausedText`) instead of showing the calendar. `GET …/slots` answers no days and `paused: true`; booking, a single-use link, keeping a
time, a repeat, "talk now" and joining the waiting list answer 409 `paused`, and it can't be added to another service. The booking
statement itself checks it (`insertIfFree`), so a pause also wins over a booking on its way. Nobody on the waiting list is offered a
time until it is resumed. Staff (and API keys and AI tools, which book as staff) still book it; moves, cancels, reminders, requests
already made and payments already started go on.

With `pausedUntil` it takes bookings again by itself from the start of that day: no job runs. "Paused now" is one rule,
`src/server/paused.ts` (`isPaused`, `pausedSql`, `pausedNow` / `notPaused`), asked by every read, the cached service and the booking
statement; every answer's `paused` is that rule's, never the stored column. The page says "Bookings open again on …", unless the
owner's words name the day already. `paused: true` on a service that isn't paused starts without a day unless one is sent;
`paused: false` takes it away. The bulk `pause` clears the words and the day of an earlier pause, and a duplicate has neither.

While it is paused: a package none of whose services takes bookings isn't listed or sold (`closed` in `/packages/admin`), a form that
leads to it falls back as for a draft, and it doesn't count for "I'm available now". `GET /site-api/appointments/manage/paused` →
`{services}`: how many of the viewer's live services are paused (to 100), for the overview.

### Talk now (`connectNow` of a service; off to begin with)
For a free, one-to-one service in the site's own room that needs no account. The booking page shows it only while somebody is there: a
host who pressed "I'm available now" (two hours at most, while their dashboard is open, and not while they are in a meeting).

| Method + path | Answer |
| --- | --- |
| `GET /site-api/connect/available?appointment=<slug>` | PUBLIC: `{available}` |
| `POST /site-api/connect/requests` | `{appointment, name, email, timezone}` → 201 `{path}`, the page to wait on (`/connect/<id>.<token>/`); one waiting request per address, the newest (the older one's page says nobody is free); 409 `nobody_free`; 403 `not_allowed` (a blocked person); 404; 422; 429 |
| `GET /site-api/connect/by-link/:ref` | `{title, slug, state: waiting \| taken \| nobody, joinPath, until}`; asked every 10 seconds (every 30 with Realtime, which says it at once), which keeps the request alive; it waits 3 minutes at most |
| `POST /site-api/connect/by-link/:ref/leave` | stops waiting |
| `GET /site-api/connect/mine` | hosts: `{services, until, requests}`: only for the services they host, without addresses; asking also says they are there |
| `POST /site-api/connect/mine` | `{on}` → the same; 409 `needs_package` when the site has no meetings package (the room would not open) |
| `POST /site-api/connect/requests/:id/accept` | the first host gets it → 201 `{bookingId}`, a confirmed booking that starts now; 409 `gone` / `slot_unavailable` / `already_booked` / `needs_package`; audited `connect_answered` |
| `POST /site-api/realtime/token` | hosts: `{token}` for their own channel ("somebody asks to talk now"); 404 `not_enabled` while Realtime is off: the page then asks by itself |
| `POST /site-api/realtime/connect/:ref` | the waiting page: `{token}` for its one request; the same 404. Both are mounted before `csrf`: the platform's browser half sends no CSRF token, and they change nothing |

### The waiting list (`waitMin` of a service: 0 = none, or 15, 30, 60 or 120 minutes)
When a time opens (a cancel, a move, new hours), it is kept for the first person whose days it is in, and they get one email. Not
booked within `waitMin` it goes to the next one; after three offers a person is taken off. Nobody else can book a kept time
(`slot_holds`). Offers go out when a booking changes and with the 15-minute cleanup. None (`waitMin` reads 0 on the page) where clients
choose who joins, or where their answer picks the host: nor is "talk now". Switched off with people on it, the list offers nothing more:
staff still see it and may give them a time or take them off, and their page says it is closed.

Staff may book or move a booking over a kept time, once asked: the slots routes for staff list `kept: [{start, name, until}]` (`name` null
for a service that isn't theirs; a group with a seat to spare or another free host isn't kept), and `POST /bookings/admin` and
`/admin/:id/move` answer 409 `time_kept` with `fields: {kept, keptUntil}` until the same request has `takeKept: true`. That offer then ends
without counting as one of their three: they stay on the list, and get one email that the time is taken. The same goes for several services booked back to back (whichever
of them needs the time; `together` in the slots answer: how many move at once) and for `/admin/:id/approve` with one of several offered times.

| Method + path | Answer |
| --- | --- |
| `POST /site-api/waiting-list` | `{appointment, name, email?, timezone, from, until}` (60 days at most; an account's own address) → 201 `{path}` (`/waiting/<id>.<token>/`), `null` without an account: the page is emailed, since anybody can type somebody else's address; joining again changes the days; 409 `times_free` with `start` / `list_full`; 401 `sign_in_required` as for booking; 403; 404; 422; 429 |
| `GET /site-api/waiting-list/by-link/:ref` | `{title, from, until, timezone, offer: {start, until, path} \| null, closed?, book?}` (`closed`: the list isn't used any more; `book`: the booking page); 404 once booked, left or over |
| `POST /site-api/waiting-list/by-link/:ref/leave` | off the list; a time kept for them goes to the next one |
| `GET /site-api/waiting-list?appointmentId=` | staff (`site:booking:read`, or a host for their own service): `{items, state, timezone}` in the order they are asked; `state`: `on`, `off`, `draft`, `paused` or `unused` (an answer or the client picks the host); `timezone`: where the days are; addresses in full only with `site:booking:emails` |
| `GET /site-api/waiting-list/services` | the same staff: `{items: [{id, title, people}]}`, their services somebody waits for, the longest list first (200 at most) |
| `DELETE /site-api/waiting-list/:id` | staff who manage it; the person isn't told; audited `waiting_removed` |
| `POST /site-api/bookings/admin` with `waiting: <id>` | "Give a time": staff who manage the list book that person as any staff booking, with the name, address, zone and language they joined with (the request's own are ignored; `firstName` may be left out). In one transaction they leave the list and a time kept for them is let go; refused (409), they keep their place. 404 not on a list of theirs, or no longer; the same `Idempotency-Key` again answers the same booking. Their confirmation says the time was picked for them from the list. `…/services/:id/slots?waiting=<id>`: a time kept for them isn't marked as kept |

`offer.path` opens the booking page at the kept time; its token is after `#` and goes out only as `hold` in the booking's body.

### Rooms without a booking (`site:booking:manage` or `_own`, each their own)
`POST /site-api/rooms` starts an online meeting now and answers with a link to share, `/room-invite/<id>.<token>/`. Whoever opens it gives a
name and gets a joining link of their own, while the room is open (`src/server/routes/rooms.ts`). At most 3 open per person; the
minutes are the owner's meetings package's.

## Events: a sign-up page, a programme and tickets

Seats: `src/server/events.ts`. Requests and answers: the headers of `src/server/routes/events.ts` (people) and `event-admin.ts` (staff).
Words, limits and types: `src/lib/events.ts`. Not a service: no hours, no host, no booking.

- **Seats** are counted under the event's row lock, for the event and for the kind of ticket, so none is sold twice. A paid
  ticket is kept for 30 minutes while somebody pays; what is not paid by then goes back on sale by itself.
- **Paying** is a sale (`sales.event_signup_id`) with a quantity, by the rules of payment links: only the provider's word makes it
  paid. Paid after the seats went back: they get them if there is still room, else `needsRefund`. With Ezypay one ticket per payment.
- **A full refund** (from the provider, or marked by staff) of what pays for a ticket cancels it (`reason: "refunded"`), frees its
  seats and tells them. It stays when only a second payment went back, for a part of the amount, and once the event is over.
- **Guests** sign up by the booking rules (`guestBookingEnabled`; `guestPayEnabled` for a paid ticket). The site owner's account has no
  address: their ticket goes to the one in Booking settings, or by no email. `emails: false` on an event's page: emails aren't going out.

| Route | Who |
| --- | --- |
| `GET /site-api/events`, `GET …/by-slug/:slug`, `POST …/by-slug/:slug/sign-up` (Idempotency-Key) | everybody; a draft is a 404 |
| `GET …/by-link/:ref?checkout=`, `/status`, `/event.ics`, `POST …/checkout`, `/join`, `/leave` | whoever has the signed link of the ticket |
| `GET /site-api/events/admin`, `/:id` | `site:appointment:manage`, or `_own` for events they made; look only: `site:setup:read`; for the door: `site:booking:read` or `_own`, without the owner's own link of an online event (`form.place.value` is empty) |
| `POST`, `PUT`, `DELETE`, `/:id/cancel`, `/:id/notice/again`, `/:id/room` | `site:appointment:manage` or `_own` |
| `GET …/:id/people?show=&search=&before=` | `site:booking:read` or `_own`; addresses in full only with `site:booking:emails` |
| `POST …/:id/check-in`, `PUT …/people/:person/arrived`, `POST …/people/:person/cancel`, `/send` | `site:booking:manage` or `_own` |

- An event has a host (`hostId`, null = nobody): their time is taken while it is public (`busy_blocks.event_id`), so clients can't book them
  meanwhile. `hostBookings` says how many bookings they already have in it. `remind` (on): one email the day before.
- Saving another time or place of a public event answers 409 `confirm_move` with how many people have tickets; sent again with
  `tell: true` it is saved and each of them gets one email. A form somebody else saved in between is a 409 `changed`.
- `/send` emails somebody their ticket again → `{ok: true}`; three an hour for one ticket (429); 409 `not_allowed` (cancelled, or over),
  `no_email`; 503 `email_not_sent`.
- A kind of ticket keeps its price, and can't be removed, while somebody has it, is paying for it or there is a payment for it. `seats`:
  as many as are taken, 0 included, stops selling it. Removing one takes the sign-ups with it that never came to anything.
- An event somebody ever signed up for (`used`) can't be deleted; it can be cancelled, as a draft too.
- Cancelling the event cancels every ticket, marks paid ones as refund owed and sends one email to each address. Both emails go out
  as a list send (`campaigns.event_id`), a part at a time; `notice/again` sends what was left when one stopped.
- The link of an online event is only in `by-link` answers of a ticket that is theirs. The site's own room gives a fresh link for
  each press (`/join`), saved nowhere; staff open it from an hour before the start, later for an event over four hours, as a room lasts
  five (409 `too_early`). It closed while the event goes on: 409 `room_closed`, and staff can open it again. Cancelling or moving the
  event ends it. A public event there sells at most 299 tickets, or one less than the meetings package holds (422 `seats`).
- `/events/` is a 404, and not in the sitemap, while there is no public event to come. The QR of a ticket is drawn by the site and
  opens `/dashboard/appointments?tab=events&event=…&code=…`.

## Also served (each file's header has its requests and answers)

- `/site-api/checkout`: the template's payments routes (`src/server/routes/checkout.ts`, `docs/agent/payments.md`).
- `/site-api/role-access/*` (`site:role:read`, changes `site:user:update`): who has a role, and invitations to one
  (`src/server/routes/role-access.ts`).
- `GET /site-api/activity?before=&kind=&period=&who=` (`site:audit:read`): the audit log, filtered
  (`src/server/routes/activity.ts`). Each line has `targetName` (what it was done to; a booking: its client) and `targetNote` (a booking's or an email's
  service), both null when it is gone or the reader may not see that kind of record.

## Staff: analytics (`site:booking:read` / `_own`)

### `GET /site-api/analytics?from=&to=&appointmentId=&hostId=`
What happened to bookings over a range of days, for the Analytics screen. `from`, `to`: `YYYY-MM-DD`
days in the analytics zone (`STATS_TIMEZONE` in `src/lib/analytics.ts`: UTC), both included, at most 366
days, `to` never after today (default: the last 30 days to today); `appointmentId`, `hostId` narrow it.
Each event counts on the day it happened: `created` (bookings made; an unpaid hold that ran out or whose
checkout failed is not counted), `cancelled` (by the invitee or a host), `rescheduled` (moved; a booking
moved twice in one day counts once), `noShow` (marked a no-show).
```jsonc
// 200 (private, no-store)
{"report": {
  "from": "2026-11-19", "to": "2026-12-18", "timezone": "UTC",
  "scope": "all",                     // all: every booking; own: bookings of appointments they own or were booked with
  "summary": {"created": 41, "cancelled": 6, "rescheduled": 9, "noShow": 2},  // each booking once
  "series": [{"day": "2026-11-19", "created": 2, "cancelled": 0, "rescheduled": 1, "noShow": 0}, …], // every day, zeros too
  "appointments": {"items": [{"id": 3, "title": "Intro call", "tag": 2, "created": 30, …}], "more": false}, // ≤ 100, most booked first
  "hosts": {"items": [{"id": 12, "name": "Ana", "created": 25, …}], "more": false}, // bookings each host was booked with
  "gap": null,                        // {from, to}: days not counted yet (the nightly job is more than 7 days behind)
  "countsFrom": "2026-09-20"          // the first day analytics has numbers for (earlier days read 0); null before its first run
}}
// 401 signed out; 403 neither permission; 404 `_own` with another host's `hostId`; 422 a bad range or id (`fields`)
```
- `site:booking:read`: every booking; `hosts` lists every host (a collective booking counts once in the
  totals and once for each of its hosts). `_own` (as the bookings list): the bookings of appointments
  they own plus the ones they were booked with elsewhere (round robin, collective), each once; `hosts`
  holds only themselves; `hostId` may only be their own id.
- Past days come from `booking_daily_stats` (built by `stats-rollup`, below); the days after its last
  run (today, and yesterday until 04:00) are counted live from `bookings`, at most 7 days, on the event
  time indexes. The boundary is read in the same statement, so no day is counted twice. ONE database
  statement per read (beyond the sign-in check); not in the Site Cache (per viewer, read rarely, today
  changes by the minute): the dashboard keeps it 30 s.
- History starts 90 days before the first rollup run; moves count from step 2.7 on
  (`bookings.rescheduled_at`). Rows are kept for good (about 90 bytes each).

### `GET /site-api/analytics/campaigns`
The query, permissions and scope of `GET /site-api/analytics`. `{campaigns}`: bookings made through a link with campaign tags (`utm_…`), counted by source and
campaign.

### `GET /site-api/analytics/popular-times?from=&to=&appointmentId=&hostId=`
When meetings take place: the same query, permissions, scope and refusals as above, but by the day a meeting STARTS on the
service's own clock (its schedule's zone, or its own), read live from `bookings` in one statement.
`{popular: {from, to, timezone, meetings, times: [{weekday, hour, meetings}]}}`: `weekday` 0 = Sunday … 6 = Saturday, `hour`
0–23, only the hours with a meeting. `timezone`: the services' zone, or null when they are in different ones.
Confirmed and no-show meetings only: never a request, an unpaid or a cancelled one. A group
session counts once, however many people booked it.

---

## Embed (`/embed/<slug>/`)
Any live appointment can be shown inside OTHER sites (an `<iframe>`), and the booking is finished there. The page
reads the same public routes as `/book/<slug>/` (`GET /site-api/appointments/:slug`, `…/slots`) and shares its form, ticket
and script (`src/lib/booking-flow.ts`), but books through:

| Method + path | Auth | Answer |
| --- | --- | --- |
| `POST /site-api/embed-bookings` | none, always a guest | body, header and answers of `POST /site-api/bookings`; `409 open_site`: a paid service, or one that wants an account |
| `POST /site-api/embed-bookings/hold` | none | as `POST /site-api/bookings/hold` |
| `POST /site-api/embed-bookings/start`, `/carry` | none | as `POST /site-api/start` and `/start/carry` |

They take no CSRF token (a frame on another website gets no cookie from this one) and never read who is signed in, so a
forged post can do only what anybody can. `sameOrigin` still holds: the frame's page is this site's. What the page itself needs:

- Frameable: every other path sends `X-Frame-Options: DENY` (`src/platform/headers.ts`, managed).
  The embed page adds `frame-ancestors *` to Astro's own `Content-Security-Policy` (`Astro.csp.insertDirective`; a header set there is replaced), which
  browsers apply instead of X-Frame-Options; `/embed/start/<slug>/` does too; nothing else is frameable.
- Query: `mode=inline|pill`, `accent=1…6` (or `tag-1…6`; without it the owner's `bookingAccent`), `theme=auto|light|dark`,
  `text=` (the pill's words, trimmed, ≤ 40 characters, default "Book a time").
- Snippets (from `/dashboard/embeds`): inline is an `<iframe>` of `/embed/<slug>/`; the floating
  button is `<script src="<site>/embed.js" data-slug data-text data-accent data-theme data-lang async>`
  (`public/embed.js`; `data-lang`: one of the languages offered, else the visitor's browser says), which draws the pill on the host page and opens the embed in an overlay.
- A paid service, or one that wants an account, shows its calendar and opens `/book/<slug>/?start=` in a new tab (that page
  can't be framed, and nobody can sign in inside a frame).
- The thank-you page (`redirectUrl`) is a link in the whole window (`target="_top"`), pressed by the visitor.

## Emails that need a yes
Nobody gets one of these without a yes of their own, kept in `email_consents`: who, which kind (`news`, `unfinished`), when, where, and **the words they
agreed to**. Off until the owner turns them on (Emails › News; a booking not finished: Emails › Booking emails). Staff can stop a yes, never give one; an import or a contact staff added
has none. Sent as `marketing` email: the platform adds its unsubscribe link, and people who used it are not written to by the platform (the Sent list
still counts them: it isn't told who they are).

- **The yes.** `POST /site-api/bookings` takes `news: true` (the tick on the form, never ticked beforehand); it is saved with the booking, in the wording of
  the settings, and only while `newsEnabled`. It counts at once only for a signed-in client's own confirmed address. Any other address could be
  somebody else's: the words wait on the booking (`news_wording`) and its confirmation email has a "Yes, send me news" link to `/news/<ref>/` (signed for
  this booking and address). `GET /site-api/news/:ref`: `{wording, language, done}`, changes nothing (mail scanners open links); `POST`: the button on that
  page, saves the yes, `{done: true}`; 404 for a wrong link or while news is off; 429. Signed in: `GET` / `PUT /site-api/notice-choices` (below).
- **One email to many** (Emails › News; `site:booking:manage` **and** `site:booking:emails`): `POST /site-api/contacts/emails` `{subject ≤ 150, body ≤ 8000,
  audience}`: 201 `{id, total}`; `audience` = `{to: "all"}`, `{to: "list", listId}` or `{to: "people", ids}` (≤ 100). Only `{{first_name}}` is filled in.
  409 `nobody` (no one with a yes), 409 `sent_already` (the same email to the same people a moment ago). It goes in the background in parts of 1,000, each with a
  fixed key: a retry never sends one twice, and a yes stopped before its part is left out. Today's email limit: it waits and goes on by itself. A
  problem only the owner can fix: it stops and says so. `POST …/emails/audience` `{audience}`: `{yes, leftOut}`; `…/preview`, `…/test` `{subject, body}` (the
  test goes to your own address: `{to, test}`, counted with the tests of booking emails, 30 an hour); `GET …/emails/sent?cursor=` (25); `POST …/emails/:id/stop` and `/again`.
- **Automatic ones** (`GET …/emails`: `{yes, messages}`; `POST …/emails/messages`, `PATCH`/`DELETE …/messages/:id`; at most 10, off to begin with): `moment`
  `after_last` (`days` after the last visit, for who has nothing booked), `after_first`, or `date_field` (every year on a date field, 29 February on
  the 28th in other years). Once a day from 09:00 UTC, each once per visit or year, and at most one automatic email per person in 7 days.
- **A person's yes** as staff see it: `GET /site-api/contacts/:id/news` `{yes, since, stopped}`; `DELETE`: they asked to get no more.
- **A booking not finished.** With `unfinishedEnabled` the form offers "Email me once if I don't finish booking" (not in the embed, not through a single-use link),
  to signed-in clients only: an address somebody types could be anybody's.
  `POST /site-api/unfinished-bookings` `{appointment, on, firstName?, lastName?}` answers 202 whoever it is: only a signed-in account's own confirmed address is kept (no name sent: the account's). One email after `unfinishedHours`, unless they booked meanwhile. Its link (`/book/<slug>/#again=<ref>`) fills in the form
  (`POST …/open {ref}`: `{name, email}`); kept 14 days.

### What each person gets: `/site-api/notice-choices`
Any signed-in person. `GET`: `{choices: {booked, moved, cancelled, request, reminder, lowRating, monthly} | null, ratings: boolean, news: {on, text} | null}` (`choices` null for who has no bookings of
others to hear of: 403 to change; `ratings`: clients are asked for one, so `lowRating` means something; `news` null while the site sends none: 409). `PUT` any of them. All on but `monthly`: last month's numbers on the 1st, everybody's or their
own as Analytics shows them. Always sent: a booking handed over, a new place, a cancelled one that is owed a refund.

## Emails and background jobs
Every email goes through the platform's `sendEmail()` (`src/platform/email.ts`, transactional, keys
from the booking's ids). Nothing outside the database runs in a booking request: the booking's own
statement (book, reschedule, cancel, no-show; a paid booking once paid) upserts its row in the
outbox `booking_fx_queue`, and the request then asks for one run (`booking-effects`, keyed
`fx-<minute>`: at most one job added a minute however many bookings arrive). A refused ask loses
nothing: the row waits, and the 15-minute cleanup asks for a run again. No schedule polls the outbox:
every run ends by asking for one job at the minute the next row is due (an outbox back-off, the next
automation email, the next webhook retry; keyed `fx-<minute>`, so it collapses with the kicks). A run (`src/server/effects.ts`) claims due rows
with `FOR UPDATE SKIP LOCKED` (two runs never take the same booking), works up to 4 at once for at
most 25 s, and backs a failed row off 2, 5, 15, then 60 minutes (let go after 8 tries, logged).
Per booking, from its current state:

| Step | What |
| --- | --- |
| platform meeting | a booking that chose `PLATFORM_MEETING` (a booking from before step 2.4 with no place of its own: the appointment's first; `LINK`, `IN_PERSON` and the phone kinds never get one): one meeting per booking version (`externalRef` `booking-<id>-v<version>`), its id in `booking_syncs`; a reschedule cancels it and makes the next, a cancel cancels it. No meetings package / minutes used up: skipped and logged (the emails then say the host will send a link); the platform not answering: tried again later (the emails still go) |
| confirmation | CONFIRMED, not sent yet: invitee (when, the chosen place (their own number masked) or the join page, the calendar file with that place as `LOCATION`, Google Calendar, the manage link); host: "New booking" with the place in full |
| automations | ONE statement (`syncNotices`): a `booking_notices` row per rule the booking's state calls for (above); a new start re-arms the timed ones (`due_at` moved, a sent reminder goes again for the new start), a cancel or no-show marks the pending ones `cancelled`. A before-start notice due within a minute when armed is `skipped` (the confirmation says it all) |
| webhooks | the event this change is (`booking.created`, `.rescheduled`, `.cancelled`, `.no_show`) against what was last announced for the booking (`booking_syncs`, target `webhooks`): ONE statement queues a `webhook_deliveries` row per active webhook that wants it (each once per booking version) and records it. No webhook on: one read, nothing written |
| Google calendars | each host with a connected calendar that takes bookings: the booking's event is made, moved, or taken away (`booking_syncs`, target `google_event`, `calendar_id`: which calendar); Google not answering: tried again later, the emails still go |
| guests | never emailed: the invitee's confirmation lists each guest's own calendar and join links to forward (only the hashes are saved, in ONE statement) |
| rescheduled / cancelled / no-show | once per start, per the appointment's notification switches: invitee (+ the hosts for cancel and reschedule; guests are never emailed). A paid booking's cancelled email says the payment will be refunded (to the hosts: that a refund is owed). The cancel reason goes to the hosts, and to the invitee when a host cancelled, as a template value (`{{reason}}`: the platform fills it in and escapes it) |

Every email to a client ends with how to reach the business (`contactEmail`, `contactPhone`, when set), and a reply goes to the service's `replyTo`, else to `contactEmail`.

Then the same run sends the automation emails that are due (`drainNotices`, at most 15 s): it claims
up to 25 pending rows whose `due_at` has come (`FOR UPDATE SKIP LOCKED`, so two runs never take the
same row, and pushes `due_at` out by the back-off 2, 5, 15, 60 minutes in the same statement), reads
their bookings, rules and people in two queries, sends each (4 at once; `sendEmail` with a `template`,
key `booking-<id>-notice-<rule>-v<version>-<guest|hosts>`) and marks the batch in one statement:
`sent`, `cancelled` (switched off, or the booking is no longer in that state), `skipped` (a reminder
after the start; nobody to send to) or `failed` (email not set up, refused, or 5 tries). A row a
reschedule re-armed meanwhile keeps its new state.

Last, the run posts the webhook deliveries that are due (`drainWebhooks`, at most 10 s): the same claim
(25 a statement, `FOR UPDATE SKIP LOCKED`, back-off in the claim), 4 posts at once, the batch and its
webhooks marked in one statement. Each stage only starts within what is left of the run (50 s, less the
longest call it may wait on), and a run that leaves rows due asks for a continuation.

| List / schedule | When | Does |
| --- | --- | --- |
| `booking-effects` (list, no schedule) | a kick after each booking change, keyed continuations while rows are due, and one job at the minute the next row is due (asked for by every run and by the cleanup) | the table above |
| `booking-cleanup` (every 15 min) | schedule | asks for the outbox's next run again (the backstop for a refused kick), frees unpaid holds, emails staff's own due contact reminders, wakes news emails that waited, sends the automatic ones, the unfinished-booking emails and the monthly summaries that are due, clears the addresses of news emails sent 90 days ago, sweeps the rate-limit ledger, queues confirmations that never went out again, ends requests nobody answered in time (`not_answered`), deletes kept times (`slot_holds`) that ran out, deletes done automation notices 30 days after they were due, single-use links 30 days after they expired, webhook deliveries and text reminders 30 days after they were made (5,000 of each a run), rate-limit rows a day old (50,000 a run), calendar and meeting sync rows (`booking_syncs`) 90 days after their booking ended and inactive host intervals (`booking_hosts`) 13 months after they ended (5,000 of each a run); deletes CSV export files a day after they were finished and those of failed or stopped exports (10 a run) and their rows after 30 days |
| `calendar-sync` (list, no schedule) | asked for by the cleanup every 15 minutes, only when a calendar is connected and due (Google ones only with the owner's key) | reads the calendars and links that are due, rewrites their busy times (`src/server/calendar-sync.ts`), and cancels bookings whose entry was deleted where a host turned that on |
| `booking-exports` (retries 2, one at a time) | `POST /site-api/exports` | makes one CSV export (above); a refusal from file storage fails it at once |
| `stats-rollup` (daily 04:00 UTC, retries 3) | schedule; keyed continuations (`stats-<day>-c<k>`, at most 3) while a first run's backfill is unfinished | analytics: builds `booking_daily_stats` from the day after the last one built (the first run: the last 90 days) through yesterday, 15 days per statement, oldest first, within 40 s; each statement upserts that day's rows (only rows that changed are written), removes rows a day no longer has and moves `platform_settings.stats_through` with them. Yesterday is always built again, so a rerun writes nothing. A day: one row per appointment with any activity, plus one per host it was booked with |
| `contact-emails` (list, one at a time) | `POST /site-api/contacts/emails`, the cleanup, and continuations | sends the next part of a news email (above) |
| `booking-reminders` | retired (step 2.2): old jobs only | arms its booking's notices (when the booking still starts then and wasn't reminded) and asks for a drain; nothing sends this list now |
| `booking-emails` | old jobs from before the outbox only | each queues its booking for `booking-effects` |

The Jobs tab shows every run. Job adds per booking: one `booking-effects` kick (shared by every
booking in that minute); reminders and other automations add none; the site's limit (10 a minute by default) can be raised by
the owner in the Jobs tab. The owner needs a meetings package (dashboard **Plugins → Meetings**) and
email set up (**Plugins → Email**); without them bookings still work and those steps are skipped.
