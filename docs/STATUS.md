# Status: 24 December 2026

Calendly and Cal.com have 147 features between them. **108 are in our template. 39 are not.**
All of the code is merged. 1,540 tests pass and the build works. It has not run on a real site yet.
On 30 December payment links and routing forms, with their checks and history (3 of the 108), were taken out again: this is for appointments.

| | Features |
|---|---|
| Done: in the template | **108** (23 before, 85 new) |
| EzyStudio has it, we didn't build it | **1** |
| EzyStudio allows it, but the owner needs an account at another company | **16** |
| EzyStudio doesn't have it yet | **18** |
| Left out on purpose | **4** |

## 1. EzyStudio has it, and we use it

| EzyStudio gives | What we built on it |
|---|---|
| Database and site hosting | Booking pages, 1-to-1, group, team and repeating bookings, polls, events, waiting lists, contacts, reports, 8 more languages |
| Email | Confirmations, reminders, message flows, emails to many contacts, monthly summary |
| Background jobs | Reminders, follow-ups, calendar checks |
| Payments | Paid bookings, packages, a price for each length |
| Meeting rooms | Online meetings, "Connect now", a room without a booking |
| Files | Banners and downloads |
| Sign-in and roles | Staff, admins, group admins, two-step sign-in |
| Site API | Public API with keys, webhooks, booking by AI assistants |

## 2. EzyStudio has it, and we didn't use it

| EzyStudio gives | Why not yet |
|---|---|
| Phone app builder | A paid add-on, and a separate project. This is the 1 in the table above |
| Meeting recording | EzyStudio can record. Our template doesn't turn it on |
| Live updates | Our dashboard doesn't show a new booking the moment it arrives. No feature on the list needs it |
| Video hosting | A booking site doesn't need it |

## 3. EzyStudio doesn't have it, so it isn't done (18)

**No way today (7).** EzyStudio must build these first.

| Feature | What is missing in EzyStudio |
|---|---|
| Send from the host's own Gmail or Outlook | A Google and Microsoft connection |
| Apple and other calendars (CalDAV) | A calendar connection |
| Notetaker: transcript and recap | Meeting transcripts |
| Send people to a page after the call | A setting on the meeting room |
| Company sign-in (SAML) | Sign-in code belongs to EzyStudio |
| Automatic staff accounts (SCIM) | Same |
| Admin signs in as a staff member | Same |

**A simpler way works today (4).**

| Feature | What works now | What is missing in EzyStudio |
|---|---|---|
| Google Calendar in one click | The host shares the calendar by hand | A Google connection |
| Google Meet links | The host pastes a link | Same |
| Microsoft Teams links | The host pastes a link | A Microsoft connection |
| Real calendar invites | A link to the calendar file | Email attachments, and a rule that lets us email guests |

**Possible for some owners only (7).** Not built. We can build these without waiting, but they won't work for every owner.

| Feature | Who it would work for | What is missing in EzyStudio |
|---|---|---|
| Coupons | Owners with their own Stripe, Ezypay or PayPal | A changed amount at checkout |
| Paid extras | Same | Same |
| Refund by rule | Owners with their own Stripe or PayPal | A site can't refund. The owner can, in the EzyStudio dashboard |
| No-show fee on a saved card | Owners with their own Stripe | Saved cards |
| Invoices | Owners with their own Stripe | Invoices for a site's customers |
| Outlook and Microsoft 365 | One company, with its own key | A Microsoft connection |
| Google Analytics and Meta Pixel | Everyone, but with partial numbers | Scripts from other companies are blocked |

## 4. The owner needs an account at another company (16)

EzyStudio allows the call but doesn't provide the service. The owner pays that company. None are built.

- **Messages:** SMS, booking with a phone number, WhatsApp, Slack or Teams chat
- **Meetings:** Zoom, Webex and GoTo
- **Sales tools:** Zapier, HubSpot and Mailchimp, Salesforce and Marketo, Microsoft Dynamics, routing by HubSpot or Salesforce owner
- **AI:** AI helper, AI summary of a contact, AI phone agent
- **Setup:** connect a whole team's calendars at once, import from Calendly

## 5. Left out on purpose (4)

Browser extensions, Mac app, public marketplace of hosts, domain control. They are separate products, or don't fit one site per business.

## What to do next

1. **Try it on a real site:** one real payment, email, online meeting and Google calendar. None of these has been tried.
2. **Ask EzyStudio for the Google and Microsoft connection first.** It covers 5 of the 18: Google Calendar, Outlook, Meet, Teams, and sending from Gmail or Outlook.
3. **Then payments** (5 of the 18): changed amount, refund, saved card, invoice.
4. **Choose the first outside service.** We suggest SMS or Zoom.
5. **Ask someone who speaks each language** to read the translations. A machine made them.

Checked against EzyStudio's code on 24 December 2026. More: [what is new](WHAT-IS-NEW.md), [all 147 features](FEATURE-LIST.md).
