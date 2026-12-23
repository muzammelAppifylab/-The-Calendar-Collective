# User journey audit

What an ordinary client, host or owner would still find missing or broken.

- **How:** the journeys were traced by reading the code at commit `a162406`, 22 December 2026. Nothing was run.
- **Must:** a normal small business gets stuck, or loses trust, without it. **Nice:** helpful later.
- **Size:** small = about a day or less. Medium = a few days. Large = more.
- Google Calendar sync is not covered here. It is being looked at separately.

> **Update, 22 December 2026: all 16 Musts below are fixed**, each with a test in `tests/integration/user-journeys.test.ts` or a screen change. The text is kept as it was found, so its line numbers are from commit `a162406`. Where the fix differs from the advice:
>
> - **8:** hosts still never see an address. They write to the client from the booking ("Email the client"), and replies go to the contact email.
> - **11:** staff can move the bookings of a hidden service. Clients are still asked to contact the business.
> - **13:** a whole session can be cancelled. Giving one session to another teacher for a day is still not possible.
> - **15:** the link is Google's. A host whose Google calendar is connected doesn't get it, because the booking is already there.

**Short answer (as found):** the main paths hold up. The gaps are mostly people who are not told something: 16 Musts, 13 of them small. Fix 1 to 6 before any real business uses it.

## Must: confirmed in the code

### Fix first

**1. An owner who takes bookings gets no booking emails.** Small.
- **Who:** every business of one person: the solo tutor, coach or barber.
- **What happens:** a client books, moves or cancels. The email goes to a made-up address. The owner is not told, and nothing on the dashboard says so. Host reminders go to the same address.
- **Evidence:** the owner's account gets `owner-…@owner.invalid` (`src/platform/auth/owner.ts:52`), described as "a placeholder nothing can reach". Host emails use the account's address as it is (`src/server/booking-notices.ts:296-299`, `:460`). So do reminders (`src/server/automations.ts:351-353`). Webhook emails already skip that address (`src/server/webhooks/deliver.ts:341-356`). Bookings were missed. The setup guide does not mention it (`src/portal/setup-steps.ts`).
- **Fix:** ask the owner for "Send my booking emails to", and use the contact email until it is filled in. Add it to the setup guide.

**2. Changing who runs a service moves its bookings, and nobody is told.** Small.
- **Who:** clients, and both hosts. It happens when a staff member leaves, because the "suspend" window tells the owner to "Choose another host in Appointments" (`src/portal/screens/users.tsx:74`).
- **What happens:** all upcoming one-host bookings go to the new person. The client expects the old host. The new host does not know they have appointments.
- **Evidence:** `takeOverBookings` changes the host but not `handed_from_host_id` (`src/server/routes/appointments.ts:1496`). The "host has changed" emails need that field (`src/server/booking-notices.ts:288`, `:486-488`). The single "hand over" sets it (`src/server/routes/bookings.ts:708`). The form gives no warning.
- **Fix:** set the same field in that statement, so the same emails go out. Before saving, say "This also moves N upcoming bookings".

**3. A client who leaves the payment page is locked out for up to 30 minutes, with a wrong message.** Medium.
- **Who:** anyone who presses Back, closes the tab, or wants another time.
- **What happens:** they try again and read "This email already has an upcoming booking… Use the link in its confirmation email". There is no such email. Their own time shows as taken. A paying client is lost.
- **Evidence:** the "one upcoming booking" rule counts unpaid holds (`prisma/migrations/20261221140001*/migration.sql`). Only expired holds are freed (`src/server/routes/bookings.ts:402`). The message is at `:1461`. The checkout page shows a total, with no service, time, hold length or way back (`src/pages/checkout/index.astro:86-97`). "Your bookings" offers Cancel, but the server refuses it inside the cut-off (`bookings.ts:1788`).
- **Exception:** "Regular clients" services allow a second booking.
- **Fix:** when the same person books again, drop their old unpaid hold, or reopen its payment page. Late payments for a dropped hold are already handled (`src/server/payments-hooks.ts`). Show the service, time and "held for 30 minutes" at checkout.

**4. A changed address, number or link does not reach clients who already booked.** Medium.
- **Who:** clients of a business that moves, or a host with a new number or video link.
- **What happens:** the client goes to the old address. Reminders repeat it.
- **Evidence:** a booking keeps its own copy, on purpose (`src/server/locations.ts:11-13`). Saving a service changes only the service (`src/server/routes/appointments.ts:1801-1803`). The form gives no warning (`src/portal/screens/appointment-form.tsx:811-891`). Staff cannot change the place on a booking.
- **Same gap on a hand over:** staff are warned (`src/portal/screens/staff-booking.tsx:326-330`), but the client's email still says "call the host on" the first host's number (`booking-notices.ts:681`, `locations.ts:90`).
- **Fix:** after such an edit, ask "Update N upcoming bookings and email them?". Allow a new number or link when handing over.

**5. An invited staff member loses the invitation when they sign in.** Small.
- **Who:** every new host who is not signed in already.
- **What happens:** they open the link, create an account, confirm their email, and read "This link is incomplete… ask for a new one". Opening the first link again does work, but nothing says so.
- **Evidence:** the secret is after the `#` (`src/portal/screens/invite.tsx:15`). The sign-in page's way back keeps only the path (`src/pages/dashboard/[...path].astro:24`, `:58-59`). The message is at `invite.tsx:39-42`.
- **Fix:** keep the secret in this tab's storage until they are back. Say "You have been invited" on the sign-in page, and "Open the link again" in the message.

**6. The owner is called "Site owner" in front of clients, and has no screen to change it.** Small.
- **Who:** the clients of every owner who takes bookings.
- **What happens:** the services list, booking page and confirmation say "Site owner". It looks unfinished.
- **Evidence:** the name is set at `src/platform/auth/owner.ts:53` and shown through `src/server/routes/appointments.ts:479-485` and `src/pages/services/index.astro:85`. The account page shows the owner no name form (`src/portal/screens/account.tsx:84-88`), and "Your page" has none (`profile.tsx:149-157`). The server already accepts a new name (`src/platform/auth/routes.ts:397-416`).
- **Fix:** show the name form to the owner. Add "Add your name" to the setup guide.

### Fix before real clients use it

**7. The client is not told who they are booked with.** Small.
- **What happens:** the emails and the manage page name no host. With "any available" services the booking page names nobody either, so the client never learns it. At a salon they arrive and don't know who to ask for.
- **Evidence:** `booking-notices.ts:419-429` and `:793-802`; `bookings.ts:1108-1122`; `appointments.ts:481`.
- **Fix:** add "With: name" to the emails, the manage page and the page after paying.

**8. A host cannot contact their own client.** Small, but the owner of this template must decide.
- **What happens:** the host is ill or late. They see a name, and no email address. On Contacts the phone number is partly hidden. The "New booking" email has no contact details or answers. A host sees a phone number only when the service is by phone, or a question asks for it.
- **Evidence:** no role gets the permission by default (`src/server/permissions.ts:129-135`; `docs/API.md:38`); `booking-notices.ts:463-469`. This is a deliberate privacy rule.
- **Fix:** let hosts see the email and phone of their own clients. If the rule must stay, tell the owner about the switch when they give someone the Host role.

**9. Turning off "Email the guest when a booking is cancelled" also stops the host's email.** Small.
- **What happens:** a client cancels, the host is not told, and waits for them.
- **Evidence:** the label names only the guest (`appointment-form.tsx:1301`). The code leaves before it reaches the hosts (`booking-notices.ts:498`, hosts at `:562`). It is on by default.
- **Fix:** let the switch stop only the guest's email.

**10. With the built-in payments, an owner is not told how to add a price.** Small.
- **What happens:** the service form says "Add a one-time price to the site's payments catalogue", with no link. The Payments page lists prices only for the owner's own Stripe, PayPal or Ezypay, and calls the built-in choice "Nothing to set up".
- **Evidence:** `appointment-form.tsx:1277`; `src/portal/screens/payments.tsx:38`, `:262`. The live site cannot create these prices. They are made in the editor (`docs/agent/payments.md:34-42`).
- **Fix:** list the built-in prices on the Payments page and say exactly where to add one.

**11. Hiding a service blocks moving its bookings, for staff too.** Small.
- **What happens:** the owner stops offering a service. The window says "Bookings already made stay as they are". Then neither the client nor the staff can move one. Staff are told to publish the service again.
- **Evidence:** `src/portal/screens/appointments.tsx:136`; `bookings.ts:1305-1306`, `:2065-2066`.
- **Fix:** allow moves of existing bookings on a hidden service. Until then, suggest "Unlisted" in that window.

**12. A no-show marked by mistake cannot be undone.** Small.
- **What happens:** the client who did come reads "You were marked as not attending". The booking stays wrong in the reports.
- **Evidence:** `bookings.ts:2260-2283`; the email is at `booking-notices.ts:599-606`. There is a confirm step first (`src/portal/screens/bookings.tsx:329-336`).
- **Fix:** an "Undo no-show" menu item. Both [Calendly](https://calendly.com/help/how-to-mark-no-shows-for-meetings) and [Cal.com](https://cal.com/help/bookings/no-show) have one.

**13. A class cannot be cancelled in one go.** Medium.
- **Who:** any business with group sessions.
- **What happens:** the teacher is ill and 12 people are booked. Staff cancel 12 bookings, one by one. A group session cannot be given to another teacher for one day either.
- **Evidence:** cancel works on one booking (`bookings.ts:2285`). Hand over is refused for groups (`bookings.ts:2047`, `staff-booking.tsx:323-325`).
- **Fix:** "Cancel the whole session", with one reason. In [Calendly](https://calendly.com/help/how-to-cancel-a-meeting), cancelling a group meeting cancels it for everyone.

**14. "Your bookings" does not say where to go or how to join.** Small.
- **Who:** every paying client, because paying needs an account.
- **What happens:** they see "In person" with no address, or "Online meeting" with no Join button. The newest booking made is first, not the next one to attend.
- **Evidence:** `src/portal/screens/my-bookings.tsx:12-18`, `:79`. The server already sends the place (`bookings.ts:1765`). The order is at `bookings.ts:1759`.
- **Fix:** show the address, number or Join button, and put the next booking first.

**15. The host's emails have no "Add to calendar" link.** Small.
- **Why Must now:** there is no calendar sync yet, so a host copies every booking by hand.
- **Evidence:** `booking-notices.ts:456-471`.
- **Fix:** add the same links the client gets. It can go back to Nice once sync works.

**16. There is no place for a privacy policy.** Small.
- **What happens:** the site collects names, emails, phone numbers and answers. For a clinic these can be about health. The booking form and the footer have no privacy link, and the owner has no setting for one.
- **Evidence:** the footer has only Sitemap and RSS (`src/layouts/Base.astro:241`). A search of `src` found no privacy page or notice.
- **Fix:** a "Privacy policy link" in Booking settings, shown under the form and in the footer.
- **Note:** many countries ask for this. The law itself was not checked.

## Nice: confirmed in the code

- **Staff cannot book outside normal hours** (`src/server/staff-bookings.ts:7-10`). They must add special hours first. Medium.
- **A paid service booked by staff:** the client's email does not say what they owe (`booking-notices.ts:419-429`). Small.
- **"Rescheduled" and "host has changed" emails** have no change link. They point to the first email (`:590`, `:683`). "Find your booking" covers it. Small.
- **After paying,** only Google Calendar is offered there, not Apple or Outlook (`src/components/booking/PaymentOutcome.astro:105-109`). The email has them all. Small.
- **Moving a booking to a time just taken:** the client sees the error, but the old times stay on screen (`src/pages/book/manage/[token].astro:485-488`). Small.
- **"Tell us and we'll correct it"** leads nowhere when the owner gave no contact details (`src/pages/book/[slug].astro:948`). The setup guide asks for them. Small.
- **A client who deletes their account** is not warned about upcoming bookings (`src/portal/screens/account.tsx:602`). The bookings stay, but emails about them stop (`booking-notices.ts:291-307`). Small.
- **Email set up late:** clients who booked more than 3 days before never get a confirmation (`booking-notices.ts:886-900`). The dashboard does warn. Small.
- **The bookings calendar cannot show one host's day** (`src/portal/screens/bookings.tsx:637`, list only). The list can. Small.
- **"Magic Slot" services** never appear on the services page (`src/server/routes/services.ts:61`), and the form does not say so. Small.

## Only suspected

- **Reminders for a team meeting that includes the owner.** All hosts are in one send (`automations.ts:351-356`). If the platform refuses the owner's made-up address, the other hosts may miss the reminder too. Fixing item 1 removes the risk.
- **Bounced emails.** Sending again and again to a made-up address could hurt the site's email reputation.
- **Busy days.** A host's email is tried once and not repeated if the daily limit is reached (`booking-notices.ts:206-209`). It is probably rare.

## Rows to change in EVERYDAY-BOOKING-CASES.md

| Row | Now | Should be | Why |
|---|---|---|---|
| Marks a no-show by mistake | Nice, Missing | **Must** | The client gets a wrong email. Item 12. |
| Sees bookings in their own calendar | Nice, Missing | **Must until sync works** | The link is small. Item 15. |
| Hides a service with bookings | Nice, Partly | **Must** | Staff are blocked too. Item 11. |
| Is running late (client) | Nice, Missing | Nice for clients, **Must for hosts** | Clients have the contact details. Hosts have nothing. Item 8. |
| Leaves without paying | Must, Works | **Must, Partly** | The time is freed, but the client is locked out. Item 3. |
| Sets up for the first time | Must, Works | **Must, Partly** | Items 1, 6 and 10. |
| Sets prices | Must, Works | **Must, Partly** | Item 10. |
| Adds a staff member | Must, Works | **Must, Partly** | Item 5. |
| Removes a staff member with bookings | Must, Works | **Must, Partly** | Item 2. |
| Hands one booking to a colleague | Must, Works | **Must, Partly** | Wrong number or link. Item 4. |

**Keep as Nice:**
- **Pays without an account.** It adds steps, but the chosen time is kept and it works.
- **Refunds automatically.** Refunds are tracked and the client is told.
- **Changes email wording.** The fixed text is clear enough.
- **Booking on another website.** It finishes in a new tab, which works.
- **Links with the name filled in, and staff photos.**
- **Spam bookings.** There are limits, and the owner can ask for an account. Raise it if a real site is hit.
- **Another language.** A Must for any business whose clients don't read English. The owner should know this before choosing the template.

**Leave out:** everything on the "Leave out" list still belongs there. No journey got stuck for lack of it.

## Journeys that are fine

- Finding a service, choosing a time, changing time zone, and empty days.
- Booking free as a guest. Double clicks, and two people wanting one time.
- Failed payments, late payments, and the refund list.
- Cancelling and moving through the emailed link. Finding a lost booking. Correcting a wrong email address.
- The address or number for a new booking: it is in the confirmation, the email, the manage page and the calendar file.
- Joining online, with clear messages when it is too early or over.
- Time off over existing bookings. Today's list for hosts. Starting a meeting.
- Suspending a host: their bookings are listed first, and new ones stop.
- Clock changes: 9:00 stays 9:00 (`src/server/slots.ts:158-166`).
- Erasing a client's details.
- Keyboard and screen reader basics: labels, error links and focus are in the code.

## Not checked

- Nothing was run: no real payment, email, online meeting, phone or screen reader.
- What the email platform does with an `owner.invalid` address.
- Whether the EzyStudio dashboard has its own screen for built-in prices.
- Privacy law. Ask a lawyer.
- Roles, webhooks, single-use links and CSV files were only skimmed. The website embed was read in part.
- The small-screen styles were not read line by line.
- Calendar sync files were being added to this repo during the audit. They were not read.
- The Calendly and Cal.com pages linked above were read through a page-reading tool, not in the products themselves.
