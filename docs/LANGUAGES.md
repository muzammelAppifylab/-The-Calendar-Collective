# Languages for clients

The owner can offer the pages for clients and the emails to them in more than one language (Booking settings › Languages for
clients). Off until they do: with English alone, pages, emails and answers are what they were, with no choice on the page. The
dashboard, and every email to staff and hosts, is in English.

**The translations are made by a machine.** Somebody who speaks the language should read them before a site offers it.

Languages: English (the source), Spanish (speaks to the client as *tú*), Arabic (written from the right; Gregorian dates and
the digits 0 to 9, as the clocks and prices on the page).

## Which language a client gets

1. What was made in a language keeps it, while it is offered: a booking's own pages (manage, coming, joining), a ticket, a
   rating, a place on the waiting list, a request to talk now.
2. Their own choice on the page (a cookie the page's script sets, `client_language`; an embed keeps it in its address, `?lang=`).
3. Their browser's language (`Accept-Language`), when it is offered.
4. The owner's default.

A booking keeps the language of its page (`bookings.locale`; null = the default, whatever that is later). Its emails use it,
whoever or whatever sends them: the client, staff, a job. Changing the language on the booking's own page changes the booking
too. A booking staff make, or another program does, has none.

So do a ticket, a poll answer, a place on the waiting list, a request to talk now and a booking not finished (their own
`locale`). News of an event goes to each holder in the language of their ticket. A payment link is staff's, so its email is in
the default. An erased person's ticket loses its language.

There is one address per page. `?lang=es` in a link opens it in Spanish, once; the page then takes it off the address. The "Book a time"
button for other websites takes `data-lang="es"`.

## Caching

One person's language is never served to another:

- A page is made for its visitor and is never shared (`private, no-store`). An embed (a booking page, a start form) is
  shared for a minute only while there is one language.
- What is shared (`booking:settings:v9`, the services, `GET /site-api/booking-settings`) holds codes and the owner's words,
  never one of our sentences.
- A page's script says its language with each request (`x-client-language`). Only answers that are `no-store` or an answer to
  a change use it.
- No answer sets a cookie for it.

## In code

| Where | What |
|---|---|
| `src/lib/i18n/languages.ts` | the list of languages, and the choice between them |
| `src/lib/i18n/en/` | the texts: `browser` (what the booking page's scripts say), `pages`, `emails`, `errors` (what the server refuses); `scripts`, `other-pages`, `other-emails`, `other-errors` are the same for everything besides booking |
| `src/lib/i18n/translate.ts` | variables (`{name}`), plurals (`Intl.PluralRules`), the owner's words, dates, lists and money |
| `src/server/client-language.ts` | the language of a page (`pageLanguage`), of a booking's email (`bookingLanguage`), of an answer (`answerIn`) |
| `src/components/booking/ClientTexts.astro` | gives a page's scripts the texts of its one language |

- A text for a client is a key in `en/`, said with `t('key', {name})`, never a sentence in the code. A text a language lacks
  is shown in English.
- A page is sent the texts its own scripts say, not all of them: the last argument of `pageLanguage` names the groups
  (`['form', 'poll']`; `[]` = none; left out = the booking page's `browser`). `tests/i18n.test.ts` finds a group left out.
- What the owner or a client wrote (a service, a question, a policy, a note) stays as written.
- The owner's words for host, guest and appointment take the place of `{@host}`, `{@guest}`, `{@guests}` and `{@appointment}`.
  In English they replace the plain words, as before.
- In styles use `inline-start` and `inline-end`, not left and right.

## Adding a language

1. Add it to `LANGUAGES` in `src/lib/i18n/languages.ts`: its own name, its direction, its `Intl` tag.
2. Copy `src/lib/i18n/es/` to its folder and translate it. A plural text needs every form the language has
   (`new Intl.PluralRules('fr').resolvedOptions().pluralCategories`). Keep the variables and the role words.
3. Add it to `TEXTS` in `src/server/client-language.ts`.
4. `npx vitest run tests/i18n.test.ts`: says each missing key, variable and plural form.
5. Have a speaker read it, and look at the booking page, a booking's page and one email in it.

## Still in English

- "My bookings" for a client who signed in, signing in and the account, the home page, the blog, and the page for an address
  that does not exist or a page that breaks (`404`, `500`).
- Emails to staff, hosts and an address staff added for them (the page that confirms such an address is translated).
- The owner's own words, which can't be written per language yet, their emails to contacts, and the site's description for
  search engines. The owner can't correct a translation in the dashboard.
