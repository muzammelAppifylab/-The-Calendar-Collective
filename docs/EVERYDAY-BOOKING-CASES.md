# Everyday booking cases

What ordinary people run into when they book, host or run appointments, and what this template does about it.

- **Goal:** a reusable template for many small businesses, with every Calendly and Cal.com feature that EzyStudio supports, kept simple: a setting nobody turned on is never seen by a client. The full list and what comes next: [FEATURE-LIST.md](FEATURE-LIST.md).
- **Where it stands (22 December 2026):** every Must item, 1 to 16, is built, each with tests. So are the 16 gaps found by walking through it as a user ([USER-JOURNEY-AUDIT.md](USER-JOURNEY-AUDIT.md)). Google Calendar has not been tried on a real calendar yet.
- **The first check:** commit `dc4aa22` (21 December 2026), by reading the code. Rows marked "Works" without "Item" come from that check, and their line numbers are from that commit.
- **Need:** Must = a normal business gets stuck or loses trust without it. Nice = helpful later. Skip = leave out.
- **Today:** Works, Partly or Missing.

## The Must items, in order

| # | Build this | Size | Why it was needed |
|---|---|---|---|
| 1 | **Done.** **Staff book for a client.** A "New booking" button: pick the service, time and client, with the same checks as the public page. | Medium | People still phone, message and walk in. Staff have no way to add them. |
| 2 | **Done.** **Staff move a booking**, or hand it to another host. The client gets an email. | Medium | Staff can only cancel and ask the client to start again. |
| 3 | **Done.** **A staff member leaves.** Show their upcoming bookings, make the owner move or cancel them, and stop new bookings for them. | Medium | Today their one-to-one services stay open, and nobody is emailed about new bookings. |
| 4 | **Done.** **Finish refunds.** A "Refund owed" list, a "Mark as refunded" button, clear it when the payment provider reports the refund, and tell the client in the cancel email. | Medium | The "Refund owed" mark never goes away, even after the refund. |
| 5 | **Done.** **Lost booking link.** "Email me my link" for clients, "Send again" for staff, and rescheduling from "Your bookings". | Small | The link exists in one email only. If it is lost, the client can't move the booking. |
| 6 | **Done.** **Regular clients.** Let the owner allow more than one upcoming booking per person. | Medium | A weekly client can't book next week and the week after. Two family members can't share an email address. |
| 7 | **Done.** **A page that lists every service**, and a home page that speaks to the business's clients. | Medium | There is no list. The home page asks visitors to create their own booking page. |
| 8 | **Done.** **Business contact details** on the booking page and in emails, and replies that reach the business. | Small | Clients are told to "contact the host" but never told how. |
| 9 | **Done.** **Mistyped email.** Show the full address on the confirmation, and let staff correct it and send again. | Small | The address is hidden (`j•••@gmail.com`), so the client can't see the mistake. |
| 10 | **Done.** **A proper "You're booked" page after paying:** service, time in the client's time zone, add to calendar. | Small | With built-in payments the page never mentions the booking. With the owner's own provider it shows the time in UTC. |
| 11 | **Done.** **Setup guide for a new owner:** first service, hours, payments, email, online meetings. Warn when online meetings are not set up. | Small | The guide covers only account safety. New services default to an online meeting, which may have no room. |
| 12 | **Done.** **A ready-made "Host" role.** | Small | Only Owner, Admin and Member exist. The owner has to build a role from separate permissions. |
| 13 | **Done.** **Time off over existing bookings:** list the bookings affected before saving. | Small | They stay on, and the screen says "Nobody can book you then". |
| 14 | **Done.** **Erase a client's details** when they ask. | Medium | There is no way to do it. Many countries' privacy laws give people this right. |
| 15 | **Done.** **Fix the text about added guests.** | Small | The page says guests get the emails. The system never emails them. |
| 16 | **Done, not yet tried on a real calendar.** **Google Calendar sync.** Busy times block bookings, and bookings show in the host's calendar. No login keys are stored: each host shares their calendar with the site. | Large | A host could be booked while busy in their own calendar. |

### How to turn things on

- **Google Calendar (16)** is off until the owner adds a key, once:
  1. In [Google Cloud](https://console.cloud.google.com/), make a project, turn on the **Google Calendar API**, create a **service account**, and download a JSON key for it.
  2. Paste the whole file as the site secret `GOOGLE_CALENDAR_KEY`, on the app's Secrets page.
  3. Each host opens **Availability**, shares their Google calendar with the address shown there ("Make changes to events"), and types their calendar's address.
  - Some company Google accounts block such keys, or block sharing outside the company. Their Google admin has to allow it.
  - Outlook and Apple calendars are not synced. Those hosts add time off, and use the calendar link in their emails.
- **The owner's own booking emails** need an address: **Booking settings**, "The site owner's own bookings". Until then they go to the contact email, or nowhere when there is none.
- **Privacy policy:** add its link in **Booking settings**. Until then, the footer's Privacy page lists what the site keeps.
- **Regular clients (6)** are off by default: edit the service, then "Regular clients".
- **Contact details (8)** are empty until the owner fills in **Booking settings**. Until then replies don't reach the business.
- **Refunds (4)** are still sent by hand at the payment provider. When the built-in payments, Stripe or PayPal report that all of it went back, the mark clears by itself. After a partial refund, or with Ezypay, press "Mark as refunded" yourself.
- **Hosts (12):** invite the person, then give them the Host role under **Users**.

## The client

| Case | Need | Today | What the code does |
|---|---|---|---|
| Finds the service | Must | Works | Item 7. Every service is on `/services/`, and the home page leads there (`src/pages/services/index.astro`). |
| Picks a day and time | Must | Works | Only free times show, with the next free day when one is empty (`src/lib/booking-picker.ts:534`). |
| Lives in another time zone | Must | Works | Uses the browser's zone, and the client can change it (`src/lib/booking-picker.ts:62`, `:341`). |
| Books without an account (free) | Must | Works | On by default (`prisma/schema.prisma:909`). |
| Pays without an account | Nice | Missing | Paid bookings always need an account (`src/server/routes/bookings.ts:1147`). This was a choice, but it adds steps before paying. |
| Pays while booking | Must | Works | Built-in payments, or the owner's own Ezypay, Stripe or PayPal (`bookings.ts:1327`, `:1361`). |
| Sees a clear result after paying | Must | Works | Item 10. "You're booked", with the service, the time in their time zone and calendar links (`src/components/booking/PaymentOutcome.astro`). |
| Leaves without paying | Must | Works | The time is held for 30 minutes, then freed. The same client can book again at once: their old hold is dropped. The checkout shows the service, the time and until when it is held. |
| Payment fails | Must | Works | The booking is cancelled and the time freed at once (`src/server/payments-hooks.ts:167`). |
| Pays after the hold ends | Must | Works | Confirmed if the time is still free. If not, client and host are told a refund is owed (`payments-hooks.ts:182`, `booking-notices.ts:565`). |
| Gets a confirmation email | Must | Works | Sent by a job that tries again on trouble (`booking-notices.ts:381`). |
| Adds it to a calendar | Must | Works | Links in the email and on the page. The email has a link to the calendar file, not an attachment (`booking-notices.ts:323`). |
| Gets a reminder | Must | Works | New services start with one email, 60 minutes before (`src/portal/screens/appointment-form.tsx:173`). More can be added. |
| Joins online | Must | Works | A fresh join link each time, with a clear message if it is too early (`bookings.ts:1515`, `src/pages/b/[token]/join.astro:53`). |
| Reschedules | Must | Works | Through the emailed link, until the cut-off, 4 hours by default (`bookings.ts:1437`). |
| Cancels | Must | Works | Through the emailed link or "Your bookings" (`bookings.ts:1403`, `:1572`). |
| Loses the email with the link | Must | Works | Item 5. "Find your booking" emails it again (`src/pages/book/manage/index.astro`), staff can too, and signed-in clients move it in "Your bookings". |
| Needs help after the cut-off | Must | Works | Item 8. The business's email and phone are on the page and in every email, once the owner has filled them in. |
| Types the wrong email | Must | Works | Item 9. The whole address is on the confirmation, and staff can correct it (`src/portal/screens/booking-email.tsx`). |
| Books again after a visit | Must | Works | Allowed once the earlier meeting has ended (`bookings.ts:369`). |
| Books several visits ahead | Must | Works | Item 6. When the owner turns on "Regular clients" for the service. |
| Brings other people | Must | Works | Item 15. Up to 10 guests, never emailed: the page now says so, and the client forwards their links. |
| Is owed a refund | Must | Works | Item 4. The cancel email says the payment will be refunded. Staff send it by hand. |
| Is running late | Nice | Partly | No message button, but the business's email and phone are on the page and in every email (item 8). |
| Books on a phone | Must | Works | The pages have small-screen layouts (`src/styles/book-page.css:1003`). Not tried on a real phone. |
| Reads another language | Nice | Missing | Pages and emails are in English only (`src/content/site.ts:17`, `booking-notices.ts:208`). |

## The host

| Case | Need | Today | What the code does |
|---|---|---|---|
| Sets weekly hours, breaks and notice | Must | Works | Shared schedules, special days, gaps and minimum notice (`src/server/slots.ts:206`, `:354`). |
| Takes a day off | Must | Works | Blocks new bookings on every service they host (`src/server/routes/time-off.ts:135`). |
| Takes time off when already booked | Must | Works | Item 13. The bookings in that time are listed before saving (`src/portal/screens/availability.tsx`). |
| Is busy in their own calendar | Must | Works | Item 16. Google only, once the owner has added the key. Read every 15 minutes, and again just before a booking is taken (`src/server/calendar-sync.ts`). |
| Sees bookings in their own calendar | Must | Works | Written to a connected Google calendar. Others get an "Add to Google Calendar" link in their emails. |
| Books for a client | Must | Works | "New booking" on the Bookings screen (`src/portal/screens/staff-booking.tsx`). No payment is taken. |
| Moves a client's booking | Must | Works | "Move" in the booking's menu, at any time until it ends (`src/portal/screens/staff-booking.tsx`). |
| Hands one booking to a colleague | Must | Works | "Move or hand over", with the new host's own link or number. The client and both hosts are emailed (`src/server/staff-bookings.ts`). |
| Cancels with a reason | Must | Works | Any time, and the client sees the reason (`bookings.ts:1776`, `booking-notices.ts:472`). |
| Client doesn't come | Must | Works | Mark a no-show, and the client is emailed (`bookings.ts:1751`). |
| Marks a no-show by mistake | Must | Works | "Undo the no-show". The client is told it was a mistake, and the reports are put right. |
| Is ill or late | Must | Works | "Email the client" on the booking. The host never sees the address. Replies go to the contact email. |
| Has a new address, number or link | Must | Works | Saving a service offers to update its upcoming bookings. One booking can be changed on its own. Clients are emailed. |
| Cancels a whole class | Must | Works | "Cancel the whole session", with one reason for everyone. |
| Keeps private notes | Must | Works | Clients never see them (`bookings.ts:1729`). |
| Starts the online meeting | Must | Works | Only the booking's host can start it (`bookings.ts:1811`). |

## The owner

| Case | Need | Today | What the code does |
|---|---|---|---|
| Sets up for the first time | Must | Works | Item 11. Their name, their own email, hours, first service, contact details, payments, email and online meetings (`src/portal/setup-steps.ts`). |
| Forgets to set up online meetings | Must | Works | Item 11. The dashboard warns when a live service needs them. |
| Adds services | Must | Works | One-to-one, group and team services (`appointments.ts:1618`). |
| Sets prices | Must | Works | The Payments screen lists them. With the built-in payments they are added in the EzyStudio editor, and the screen says how. |
| Changes a price | Must | Works | Existing bookings keep the price they were made with. A new amount is a new price (`payments.tsx:134`). |
| Deletes a service with bookings | Must | Works | Refused, with advice to hide it instead (`appointments.ts:1851`). |
| Hides a service with bookings | Must | Works | Bookings stay on, and staff can still move them. Clients contact the business to move one. |
| Gives a service to another host | Must | Works | The form says how many bookings go along. The clients and both hosts are emailed. |
| Is asked for a privacy policy | Must | Works | A link in Booking settings, shown on the booking form and in the footer. |
| Adds a staff member | Must | Works | Item 12. Invite them (the invitation survives signing in), then give them the Host role (`src/server/permissions.ts`). |
| Removes a staff member with bookings | Must | Works | Item 3. Their bookings and services are listed first, new bookings stop at once, and the rest are handed over or cancelled. |
| Refunds a cancelled booking | Must | Works | Item 4. A "Refund owed" list and "Mark as refunded". A full refund at the provider clears it by itself (not with Ezypay). |
| Refunds automatically | Nice | Missing | No code sends a refund to any provider. |
| Changes email wording | Nice | Partly | Reminders and follow-ups can be edited. The confirmation can't (`booking-notices.ts:397`). |
| Learns that emails aren't going out | Must | Works | The dashboard shows a warning (`src/server/email-status.ts:13`). |
| Puts booking on another website | Nice | Works | Booked there from start to finish; a paid service, or one that wants an account, opens in a new tab (`src/pages/embed/[slug].astro`). |
| Links with the name filled in, or campaign tags | Nice | Missing | The page reads only the time, length and private-link settings (`src/pages/book/[slug].astro:564`). |
| Shows staff photos | Nice | Missing | The page shows initials. A database field exists but nothing uses it (`prisma/schema.prisma:859`). |
| Sees reports and downloads data | Must | Works | Reports by day, service and host, plus CSV files (`src/server/analytics.ts:16`, `src/server/exports.ts`). |
| Is asked to erase a client's data | Must | Works | Item 14. "Erase details" on the contact (`src/server/erase.ts`). An account stays the client's own to delete. |

## Awkward moments

| Case | Need | Today | What the code does |
|---|---|---|---|
| Two people take the same time | Must | Works | One wins and the other is asked to choose again. The database also refuses overlaps (`bookings.ts:97`). |
| Client clicks twice | Must | Works | Both clicks give the same booking (`bookings.ts:1219`). |
| Clocks change | Must | Works | 9:00 stays 9:00 local time (`src/server/slots.ts:158`). The tests cover it (`tests/slots.test.ts:319`), but were not run for this check. |
| Spam bookings | Nice | Partly | 10 tries in 10 minutes per connection, 3 an hour per email (`bookings.ts:143`). The owner can require an account (for the site or one service), approve bookings first, and block an address or a whole domain. No robot check. |

## Not in the template yet

This used to be a "leave out" list. [FEATURE-LIST.md](FEATURE-LIST.md) replaces it: what is built, what comes next, what
EzyStudio needs first, and the few things that are not a fit.

## How this compares with Calendly and Cal.com

These pages were read through search results, not opened in full. Check a page before relying on its details.

- **Moving a booking:** both let the host pick a new time. Calendly limits this to paid plans. [Calendly](https://calendly.com/help/how-to-reschedule-a-meeting), [Cal.com](https://cal.com/help/bookings/manage-a-booking)
- **Booking for a client:** no Calendly help page on this was found. In its community, staff suggest filling in the public page for the client. Item 1 is our own judgement. [Community](https://community.calendly.com/how-do-i-40/how-to-set-meetings-on-behalf-of-meeting-host-4458)
- **Refunds:** Calendly also refunds by hand, at Stripe or PayPal. Cal.com has a refund rule per service. So automatic refunds are Nice, not Must. [Calendly](https://calendly.com/help/payments-faq), [Cal.com](https://cal.com/help/bookings/paid-bookings)
- **Staff leaving:** a Calendly community reply says bookings are not moved automatically, and to reassign them first. [Community](https://community.calendly.com/how-do-i-40/remove-a-user-with-a-scheduled-event-2515)
- **Time off:** Cal.com also keeps existing bookings, and can email people when someone away still has some. [Cal.com](https://cal.com/help/availabilities/out-of-office)
- **Several upcoming bookings:** in Cal.com the limit per person is a setting the owner turns on. Here there is always a limit of one, unless the owner turns on "Regular clients" for a service. [Cal.com](https://cal.com/help/event-types/booker-active-booking-limit)
- **Lost email:** Calendly tells clients to ask the host. [Community](https://community.calendly.com/asked-answered-79/what-to-do-if-you-didn-t-receive-your-calendly-email-invitation-or-confirmation-4960)
- **List of services:** Calendly has a landing page with all active services. [Calendly](https://calendly.com/help/about-scheduling)
- **Erasing data:** Calendly owners and admins can delete a client's data themselves. [Calendly](https://help.calendly.com/hc/en-us/articles/4412601189911-How-to-delete-personal-data-in-Calendly)
- **Spam:** Calendly can block a person, and suggests private links and email checks. [Block](https://calendly.com/help/how-to-block-someone-from-booking-with-you), [Prevention](https://calendly.com/help/abuse-prevention)
- **Calendar sync:** Calendly checks connected calendars and adds bookings to them. [Calendly](https://calendly.com/help/connect-your-calendar-to-calendly)
- **Website embed and filled-in links:** Calendly supports both. [Embed](https://developer.calendly.com/api-docs/overview/embedding/getting-started), [Fill in](https://calendly.com/help/how-to-pre-fill-invitee-information-in-an-embed)

## Not checked

- Payments, emails and online meetings were never tried for real: this copy has no Site Key. Tests stand in for them. Try one paid booking on the hosted site.
- A real phone. The pages were checked in a phone-sized browser window.
- Google Calendar with a real key and a real calendar. Tests stand in for Google. Google's pages say a calendar can be shared with a service account, but none says plainly that nothing else is needed: try it once before promising it.
- Whether Calendly clients can pay without an account. No page found says so directly.
- The exact privacy law in each country. Ask a lawyer before promising anything to owners.
