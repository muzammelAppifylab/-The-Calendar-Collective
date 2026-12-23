---
title: Email this app sends: receipts, reminders, notices, newsletters
read-when: before any email the app itself sends: a receipt, an order or booking confirmation, a reminder, a notice to a customer or the owner's team, a newsletter, an offer to a list
---
The platform sends this app's email, from the owner's own domain. Nothing to install, no key or secret to ask
for. Helper: `src/platform/email.ts` (server code only; managed). It came with template 0.10.30: a site below
that has no helper, so upgrade it first (`upgrade.md`).

Sign-in and account emails (verify, reset, codes) are not this: `src/platform/auth/email.ts` already sends
those, with the platform's own words. Never rebuild them here.

## Always the platform's email
Every email the app sends goes through `sendEmail()` or `sendEmailBatch()`. Never offer, suggest or scaffold a
mail service's own account (an SMTP server, a mail API, a newsletter tool) unless the OWNER asks for one in so
many words. If they do, build it and tell them plainly that the platform doesn't support or watch over it, and
that its cost and its sender reputation are theirs.

The owner sets email up once on the dashboard: emails on the account and a sending domain on the **Plugins →
Email** page, then the address this app sends as on the app's **Plugins** tab. Until then every send answers
`not_set_up`, `no_emails` or `domain_not_verified`. Tell the owner in one plain line what is missing and where
to add it. Don't build a way around it.

## Who you may email
- **Only an address its owner gave this app**, for the thing they gave it for: the email they signed up with,
  typed at checkout, or put on a booking. Never an address a visitor typed for someone else ("email this to a
  friend", "invite by email" with free text), never one from an import the owner can't vouch for, never a
  guessed or scraped one.
- **A form anyone can open must not send email to an address typed into it**, unless that address was
  confirmed first (a signed-in user's own verified email). An open form that emails whatever it is given is a
  spam tool with the owner's name on it.
- **The owner's team**: a notice about a new order goes to the address the owner saved in the app's settings,
  never one from the request.
- An email address is treasure (`AGENTS.md` "Never"): the address goes in `to`, never in `metadata`, `tags`, a
  log line or the idempotency key.
- **During the free trial, only the account's own team.** Every other address is refused (`trial_recipient`),
  and the team gets 100 emails a day at most. Tell the owner the app emails customers once the plan is active.
- **Not too often to one person.** An address that has had 50 emails from this app (or 100 from all sites) in
  the current hour gets no more that hour: the send still answers `ok`, that message is `queued` and never
  goes, and `emailStatus()` of it answers `not_found`. A receipt and a reminder are nowhere near it. A notice
  per order to the owner's own inbox during a big sale can be: send the owner a digest from a job instead.

## Transactional or marketing
| The email is… | `stream` |
| --- | --- |
| Caused by the person's own action, about that action: a receipt, a booking or order confirmation, a shipping notice, a reminder of their own appointment, a reply to their message | `transactional` (the default) |
| Sent to a list, or meant to bring someone back: a newsletter, an offer, a product announcement, "we miss you", a digest they didn't just ask for | `marketing` |

When unsure, it is `marketing`. An offer added under a receipt makes the receipt marketing: keep receipts clean.

A marketing email goes out from the domain's newsletter address. The platform adds the owner's postal address
and the recipient's own unsubscribe link under your content, and the headers that let a mail app unsubscribe
in one click. Never write your own unsubscribe link or footer address, and never build a page at
`/__platform/…`: that path is the platform's.

## Consent for marketing
Send marketing only to people who said yes to it, in this app:
1. A checkbox that is NOT ticked by default, with words that say what they will get ("Send me news and
   offers"). Never bundled into "I accept the terms".
2. Save the yes on the person's row: a boolean, when they said it, and where (`newsletterAt`, `newsletterFrom`).
   No row with a yes, no marketing email.
3. A settings screen where a signed-in person turns it off. Turn it off in YOUR table too when a send answers a
   message with `status: 'suppressed'` and `reason: 'suppressed_unsubscribe'`.
4. Buying something is not a yes to newsletters. Neither is creating an account.

A person who unsubscribes from the email itself still gets transactional email. An address that bounced or
complained gets nothing more: the platform accepts the send and answers that message `suppressed`. That is a
normal answer, not an error: don't retry it and don't tell the visitor.

## Sending one email
```ts
import {sendEmail} from '../platform/email'; // from src/server/

const sent = await sendEmail(c.req.url, {
  to: order.email,
  subject: `Your order ${order.number}`,
  html: receiptHtml(order),
  text: receiptText(order),
  idempotencyKey: `order-${order.id}-receipt`,
});
if (!sent.ok) console.warn(`receipt for order ${order.id} not sent: ${sent.problem}`);
```
1. **Save your own record first** (the order, the booking), then send. The email never decides whether the
   order exists.
2. **Never fail the visitor's request because an email didn't go.** The order is placed; the receipt can go
   again. Keep "receipt sent" on your row (`receiptSentAt`), and send what is missing from a background job
   (`background-jobs.md`) with the SAME key.
3. **`idempotencyKey` comes from your own ids**: the record's id and what the email is (`order-1042-receipt`,
   `booking-77-reminder-24h`). Never a random value, never the time: a retry must build the same key. The same
   key with the same email within 24 hours sends nothing new and answers what the first call answered. The
   same key with a different email is `conflict`: a bug in how you build keys.
4. Write the HTML yourself, with inline styles and every value escaped; anything a person typed goes through
   `sanitizeHtml` (`security.md`). Always send `text` as well. No tracking pixels or scripts of your own.
   `html` and `text` are 500,000 characters together at most, and the whole call (with recipients and
   `metadata`) 1 MB; the helper answers `invalid` past either. Link to large content, never inline it.
5. Each address in `to`, `cc` and `bcc` gets its own message with its own `id` (50 addresses at most). Keep
   the `id` if you will ask for its status.
6. `scheduledAt` (at most 30 days ahead) sends it later. For "24 hours before the booking", prefer a
   background job that sends at that time: a booking that moves or is cancelled needs no email to take back.

## Sending to a list
`sendEmailBatch()` sends the same email to up to 1,000 recipients in one call, each addressed alone. Use it
for newsletters and for any notice to more than a few people. Never loop `sendEmail()` over a list.
- **From a background job, never from a request** (`background-jobs.md`): the owner presses "Send", your route
  saves the campaign and sends a job, the job reads recipients a page at a time (keyset, 1,000 a page) and
  sends one batch per page.
- One key per page, built from your ids: `news-<campaign id>-part-<n>`, with the page boundaries saved on the
  campaign so a retry sends the same page under the same key.
- A refused batch sends nothing: fix the problem, send the same page again.
- Only recipients with a saved yes (above), read in the query's `where`, not filtered after loading.
- `daily_limit`: stop, keep where you got to, and continue the next day (`retryAfter` seconds). A new sending
  domain starts with a small daily limit that grows as its mail is delivered well. Tell the owner: "Your
  newsletter is going out over a few days."

## Each person's own values (templates)
"Hi Maya" to Maya and "Hi Ravi" to Ravi is ONE email with `{{name}}` tags and a `template`, not one html per
person. Never build an html (or a subject) per recipient, and never put a person's name, link or other value into
the html yourself: the platform fills each recipient's values in and escapes every one, so a name typed as
`<a href=…>` stays text.
```ts
await sendEmailBatch(Astro.url, {
  stream: 'marketing',
  subject: 'Your November offer, {{firstName}}',
  html: '<p>Hi {{firstName}},</p><p><a href="{{offerUrl}}">See your offer</a></p>',
  text: 'Hi {{firstName}}, see your offer: {{offerUrl}}',
  template: {
    ref: `newsletter-${campaign.id}`,
    variables: [
      {name: 'firstName', default: 'there'},
      {name: 'offerUrl', required: true, url: true},
    ],
  },
  idempotencyKey: `news-${campaign.id}-part-${part}`,
  recipients: page.map(m => ({email: m.email, variables: {firstName: m.firstName ?? '', offerUrl: offerUrl(m)}})),
});
```
- Declare every tag in `template.variables` (at most 50; a name is letters, digits and `_`). A `default` is used
  when a value is missing or empty; `required` refuses the send without one. Values are strings, at most 8 KB per
  recipient; format dates and prices yourself, in the reader's language.
- `ref` is your own name for the email (`newsletter-42`, `booking-reminder`): the owner sees it with each message.
- A tag may stand in an element's text and in a quoted `alt`, `title`, `class`, `value` or `placeholder`. A link is
  `href="{{offerUrl}}"`: the WHOLE value, a variable declared `url: true`, whose value is an absolute `https`,
  `http` or `mailto` address. `https://shop.example/u/{{id}}` works too (the text fixes the host). Never a tag in a
  `<style>`, a `<script>`, a comment, another attribute, or a `<!--[if mso]>` button. A literal `{{` is `\{{`.
- `sendEmail()` takes the same `template`, with one `variables` for all its addresses.
- The whole call is at most 1 MB: with long values, send fewer recipients a call.
- A wrong template or value refuses the WHOLE send with `invalid`; `message` names the field
  (`html (byte 120)`, `recipients[3].variables.offerUrl`) and the rule. In the Preview a template send is checked
  the same way, so test it there before the owner sends for real.
- **A composer the owner writes in** (a newsletter screen): its "Preview" button and its "Save" call
  `previewEmail(Astro.url, {subject, html, text, template, variables})` with sample values (or the first
  recipient's) and show the owner the answer's `preview.html` in a sandboxed `<iframe sandbox srcdoc>`, or the
  problem in plain words beside the field. It sends nothing and costs no email; a site has a few a minute, so call
  it when the owner presses the button, never on each keystroke.
- An older site whose `src/platform/email.ts` has no `template`: upgrade (`upgrade.md`). Until then, don't build
  one html per person: send the same email to everyone, without names.

## Problems to handle (`problem`)
Every function answers `{ok: true, test, …}` or `{ok: false, problem, code, status, message, retryAfter?}`.
Branch on `problem`. `message` is for the owner or a log line. **Never show `message`, `code` or `problem` to
a visitor**: a visitor sees their order confirmed, or "We couldn't send your email. We'll try again."

| `problem` | It means | Do |
| --- | --- | --- |
| `not_set_up` | the owner hasn't set this app's sender, or has no sending domain | keep the record; show the owner (admin screen): "Set up email on this app's Plugins tab"; don't retry until they do |
| `marketing_not_set_up` | a newsletter needs the sender's postal address | tell the owner to add it to the sender; receipts still go |
| `no_emails` | the account has no emails, or this month's are used up | tell the owner: "Add emails on the Plugins page"; send what is missing after they do |
| `marketing_not_included` | the account's emails don't include newsletters | tell the owner; don't offer the newsletter screen as working |
| `domain_not_verified` | the sending domain isn't verified (yet, or any more) | tell the owner to finish it on the Plugins page |
| `paused` | sending is paused for the account (too many bounces or complaints, or by support) | stop every send; tell the owner the dashboard says why; never look for another way to send |
| `daily_limit` | today's sending limit is reached | continue after `retryAfter` (the next day), from a job |
| `trial_recipient` | during the free trial, a recipient outside the account's team | keep the record; tell the owner emails to customers start once the plan is active; don't retry |
| `try_later` | busy, or not answering | send again after `retryAfter` seconds (or a minute), from a job, with the SAME key; never loop in a request |
| `invalid` | the email itself: an address, the subject, the body, the date, the key | a bug or bad data: fix it, don't retry as it is |
| `conflict` | this key was used for a different email | a bug in how you build keys |
| `not_found` | `emailStatus()`: not one of this app's messages | treat as unknown |

An admin screen that depends on email (a newsletter composer, "resend receipt") shows the owner the last
problem in plain words. It never shows the platform's codes.

## Did it arrive? (`emailStatus`)
`sendEmail()` answering `ok` means accepted, not delivered. A message goes `queued` → `sent` → `delivered`,
or ends `bounced`, `complained`, `rejected`, `failed`, `suppressed` or `cancelled`; `reason` says why. Most
features never need to ask: the owner sees every email, its status and the numbers on the app's **Plugins →
Email** view. Ask only where the app acts on the answer (mark an address as bad after `bounced`), from a
background job, a few minutes after sending, never in a loop inside a request.

## Test mode: the Preview and your own machine
In the editor's Preview, on a staging copy and in local development **nothing is emailed**. The platform
checks the request, then answers `ok` with `test: true`, ids that start `test_`, and status `delivered`.
`emailStatus()` of a test id answers `delivered` too. No email leaves, none is counted, and sample people in
the Preview database never hear from the app.
- Build and try every flow in the Preview as if the email went. Show the owner what it will look like with a
  preview route or screen of your own (render the HTML), never by emailing them from the Preview.
- A test answer can't tell you that email is set up. The live site finds out: handle every `problem` above
  even though the Preview never returns `not_set_up` or `no_emails`.
- Never branch on `test` to skip your own logic (saving `receiptSentAt`, the key). Use it only to label what
  the owner sees ("Preview: not sent").
- To see a real email arrive, the owner publishes and uses the live site.

## Never
- An email to an address the person didn't give this app, or for a purpose they didn't give it for.
- Marketing without a saved yes, or with the yes pre-ticked or bundled.
- A list sent from a request, or by looping `sendEmail()`.
- A random or time-based `idempotencyKey`, or a retry with a new key.
- Your own unsubscribe link, mail service, SMTP password or tracking pixel.
- A password, a sign-in code, a token or a full card number in an email (`AGENTS.md` "Never").
- The platform's `message` or `code` shown to a visitor.
