# Languages for clients

The owner can offer the pages for clients and the emails to them in more than one language (Booking settings › Languages for
clients). Off until they do: with English alone, pages, emails and answers are what they were, with no choice on the page (the HTML has a few `<bdi>` around the owner's words, which show nothing). The
dashboard, and every email to staff and hosts, is in English.

**The translations are made by a machine.** Somebody who speaks the language should read them before a site offers it.

Languages: English (the source), Spanish (speaks to the client as *tú*), Arabic (written from the right; Gregorian dates and
the digits 0 to 9, as the clocks and prices on the page), French, German, Brazilian Portuguese (for every Portuguese reader),
Italian, Dutch and Bangla (the digits 0 to 9 too).

In English only: the dashboard with "My bookings", signing in and the account, the home, blog and privacy pages, and the error pages.

## Which language a client gets

1. What was made in a language keeps it, while it is offered: a booking's own pages (manage, coming, joining), a ticket, a
   rating, a place on the waiting list, a request to talk now. Such a page has no choice of language, but for the booking's own,
   where a choice is kept on the booking.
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
- What is shared (`booking:settings:v10`, the services, `GET /site-api/booking-settings`) holds codes, the owner's words in every language
  and their corrections, never what one visitor gets. The page picks its own language out of it. A change clears it.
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
- What a client wrote stays as written. What the owner wrote: see below.
- The owner's words for host, guest and appointment take the place of `{@host}`, `{@guest}`, `{@guests}` and `{@appointment}`.
  In English they replace the plain words, as before.
- In styles use `inline-start` and `inline-end`, not left and right.

## What the owner writes

The owner writes their own texts in each language they offer, in the closed group "In other languages" of the form where they
typed them (not there with one language). A text left empty is what they typed.

| Of | Fields |
|---|---|
| a service | title, description, cancellation policy, calendar entry title and text, the text when no host fits |
| its questions | the question, and each choice |
| an automation to the client | subject, text, "when they didn't answer" |
| the booking settings | the words for host, guest and appointment, the news tick box |

- **Stored** in the `texts` column of the same row, as `{field: {language: text}}`, so nothing more is read for it. It is saved
  with its form, by whoever may save that; in a host's copy of a template it is locked with its field.
- **A choice has one stored value**, the one that was typed. Its texts are the field `=<choice>`, and only the page shows them:
  staff, exports, conditions, routing and reports read what was typed.
- **Read it** with `src/lib/own-texts.ts`: select `texts` with the row, answer it with `...textsOf(row.texts, FIELDS)`, and say the
  thing in the reader's language with `inLanguage(thing, lang)` (`titleIn` for a title alone, `serviceIn` with its questions,
  `choiceText` for a choice, `bookingIn` for a booking).
- It may be in another direction than its page: give its paragraph `dir="auto"`, a name in a sentence `<bdi>`. An email with an
  owner's text says which language that text is in (`noticeHtml`).
- A list shows part of a description: `listTexts` takes the formatting off and cuts each language the same (the services, a host's and a team's page).
- Several of an owner's word ("coaches") follow the rule of the language it was written for.
- After a change of the default language, what was typed counts as the new default: the group then has the old texts of that
  language too, so they can be put right.

**Correct a text** (Booking settings › Languages for clients) changes the wording of one of our translations. It is kept in
`platform_settings.corrections` (`{language: {key: text}}`) and checked when saved and again when read
(`src/lib/i18n/corrections.ts`): the same variables, plain text, every plural form. One that no longer fits after an update is left
out, and ours is used. English can't be corrected. Give the settings to `pageLanguage`, `bookingLanguage` or `clientLanguage`
and the corrections are in `t`.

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
