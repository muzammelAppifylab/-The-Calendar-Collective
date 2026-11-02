# Proposal A — "Warm editorial studio"

Design mob, designer A. Scope: tokens (light + dark), type, shape, motion, booking and dashboard
components, home page. Everything below uses the existing token names in `src/styles/global.css`;
new tokens are marked **new**.

## 1. Concept

The Calendar Collective should feel like a well-kept studio appointment book: warm paper, dark
ink, and one confident mark of vermilion where a decision is made. A soft-optical display serif
(Fraunces) carries names, dates and headlines like a printed programme, while Inter does the
quiet work of times, fields and tables. Time is shown as a calm, ruled page (hairlines, generous
margins, tabular numbers) rather than as a dashboard of coloured pills.

**Adjectives:** calm, crafted, assured.

## 2. Tokens

Accent: **Vermilion ink** (`#b4432a`), a fired-clay red that reads as a stamp or a signature,
never as an error (danger stays a cooler, deeper red and always ships with an icon + word).
Neutrals are warm (paper, not grey). Dark mode is "lamp-lit paper": brown-black, not blue-black.

Fonts: `font-src 'self'` in `astro.config.mjs` means NO Google Fonts CDN. Self-host the woff2
files from Google Fonts (OFL) in `public/fonts/`: **Fraunces** (variable: `opsz`, `wght`, `SOFT`;
roman + italic) and **Inter** (variable). Two `@font-face` blocks in `global.css`,
`font-display: swap`, preload Fraunces roman only.

```css
:root {
  color-scheme: light;

  --bg: #fbf8f2;            /* paper */
  --surface: #f3eee4;       /* desk: page bands, sidebar, calendar off-days */
  --card: #fffdf8;          /* sheet */
  --ink: #1f1a15;           /* iron-gall ink */
  --muted: #5e554b;
  --subtle: #6c6256;
  --line: #e6dfd2;          /* hairline rule */
  --line-strong: #d3c9b8;
  --hover: #f1ebdf;

  --accent: #b4432a;        /* vermilion ink */
  --accent-hover: #953520;
  --accent-ink: #fffdf8;
  --accent-soft: #f6e0d6;
  --accent-text: #9a3a22;

  --success: #2f6b45;   --success-soft: #e3efe3;
  --warning: #8a5300;   --warning-soft: #f8ead0;
  --danger: #a8261b;    --danger-hover: #861d14;  --danger-soft: #f9e1dc;
  --info: #2c5a86;      --info-soft: #e1eaf3;

  --shadow-sm: 0 1px 0 rgb(60 40 20 / 0.04), 0 1px 2px rgb(60 40 20 / 0.06);
  --shadow-md: 0 1px 0 rgb(60 40 20 / 0.04), 0 6px 14px -6px rgb(60 40 20 / 0.12);
  --shadow-lg: 0 2px 0 rgb(60 40 20 / 0.03), 0 18px 40px -12px rgb(60 40 20 / 0.20);
  --overlay: rgb(31 26 21 / 0.45);

  --radius-sm: 6px;
  --radius: 10px;
  --radius-lg: 14px;
  --radius-pill: 999px;                          /* new: badges, slot chips on phone */

  --font-sans: 'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
  --font-display: 'Fraunces', 'Iowan Old Style', 'Palatino Linotype', Georgia, serif;   /* new value */
  --font-mono: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace;

  /* new: booking surfaces (aliases so the calendar can be re-tuned without touching app tokens) */
  --slot-line: #9a8c76;                    /* available slot/day outline, 3.2:1 on --card */
  --slot-bg: var(--card);
  --slot-hover: var(--accent-soft);
  --slot-selected: var(--accent);
  --slot-selected-ink: var(--accent-ink);
  --slot-full: var(--surface);
  --cal-today: var(--accent-text);         /* today's numeral + dot */
  --cal-off: var(--subtle);                /* unavailable day numeral */
  --focus-ring: 0 0 0 2px var(--card), 0 0 0 4px var(--accent);   /* new */

  /* new: motion */
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
  --dur-1: 120ms;  /* hover, press */
  --dur-2: 200ms;  /* select, badge, focus */
  --dur-3: 320ms;  /* panel / step change, drawer */
}

:root[data-theme='dark'] {
  color-scheme: dark;

  --bg: #171411;            /* lamp-lit desk */
  --surface: #1c1915;
  --card: #221e1a;
  --ink: #f1ebe1;
  --muted: #b8ad9f;
  --subtle: #9a8f82;
  --line: #332d27;
  --line-strong: #4a423a;
  --hover: #2a2520;

  --accent: #ec8a68;
  --accent-hover: #f4a385;
  --accent-ink: #1a0c07;
  --accent-soft: #3d231a;
  --accent-text: #f2a084;

  --success: #86c79a;   --success-soft: #1d2e22;
  --warning: #e8b765;   --warning-soft: #352a16;
  --danger: #f4978a;    --danger-hover: #f8b3a9;  --danger-soft: #3c1e1a;
  --info: #93bce4;      --info-soft: #1b2a38;

  --shadow-sm: 0 1px 2px rgb(0 0 0 / 0.45);
  --shadow-md: 0 6px 14px -6px rgb(0 0 0 / 0.55);
  --shadow-lg: 0 20px 44px -12px rgb(0 0 0 / 0.65);
  --overlay: rgb(8 6 4 / 0.62);

  --slot-line: #7a6e60;     /* 3.3:1 on --card */
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    /* identical copy of the [data-theme='dark'] block above (the file's existing pattern) */
  }
}
```

### Contrast (WCAG 2.x, computed)

| Pair | Light | Dark |
| --- | --- | --- |
| `--ink` on `--bg` / `--card` | 16.3 / 17.0 | 15.5 / 14.0 |
| `--muted` on `--bg` / `--surface` | 6.9 / 6.3 | 7.5 (on card) |
| `--subtle` on `--card` / `--surface` | 5.9 / 5.2 | 5.2 (on card) |
| `--accent-ink` on `--accent` (button text) | 5.5 | 7.6 |
| `--accent-ink` on `--accent-hover` | 7.4 | — |
| `--accent-text` on `--card` / on `--accent-soft` | 6.9 / 5.5 | 8.0 / 7.0 |
| `--muted` on `--accent-soft` (selected-day caption) | 5.8 | 6.6 |
| status text on its `-soft` (success / warning / danger / info) | 5.4 / 5.3 / 5.7 / 5.9 | 7.3 / 7.6 / 6.9 / 7.4 |
| `--slot-line` on `--card` (non-text, 1.4.11 ≥ 3) | 3.2 | 3.3 |
| `--accent` focus ring on `--bg` | 5.3 | 6.6 |

All text pairs pass AA (4.5); ink/muted/accent-text pass AAA in dark. `--line`/`--line-strong`
are decorative rules only; any control whose edge is its only cue uses `--slot-line`.

## 3. Type, spacing, shape, motion

**Type scale** (1.250 major third, 16px base; `rem`; display = Fraunces, rest = Inter):

| Token-ish class | Size / line | Font | Use |
| --- | --- | --- | --- |
| `display-xl` | clamp(2.75rem, 6vw, 4.5rem) / 1.02 | Fraunces 380, `opsz` 144, `SOFT` 50, -0.02em | home hero |
| `display-l` | clamp(2rem, 4vw, 2.75rem) / 1.08 | Fraunces 400, opsz 96 | section heads, confirmation "You're booked" |
| `display-m` | 1.75rem / 1.15 | Fraunces 450, opsz 48 | booking page title, month name, card titles |
| `display-s` | 1.25rem / 1.25 | Fraunces 500, opsz 24 | host name, appointment card title |
| `body-l` | 1.125rem / 1.6 | Inter 400 | lede |
| `body` | 1rem / 1.55 | Inter 400 | default |
| `body-s` | 0.875rem / 1.45 | Inter 400/500 | table cells, fields, slots |
| `label` | 0.75rem / 1.3, +0.08em, uppercase | Inter 600 | eyebrows, weekday heads, badge text is NOT uppercase |
| `numerals` | — | Inter `font-variant-numeric: tabular-nums` | every time, price, count |

Italic Fraunces is the one flourish: used for a single word in a headline ("*your* time") and for
the duration in the summary card ("*30 min*"). Never more than one italic phrase per view.

**Spacing**: 4px base: 4, 8, 12, 16, 24, 32, 48, 72, 112. Cards pad 24 (16 on phone); sections
on the home page 112 / 72 (phone). Booking page max width 1040px; text measure ≤ 64ch.

**Radii**: smaller than today (6/10/14): the paper look wants crisp corners. Slots and days use
`--radius-sm`; cards `--radius`; dialogs and the embed widget `--radius-lg`; badges pill.

**Shadows**: almost none. Cards rest on a 1px `--line` border + `--shadow-sm`; only floating
things (menu, drawer, the selected-slot confirm bar on phone, embed popover) use `--shadow-lg`.

**Motion**: things settle, they don't bounce. Hover/press `--dur-1`; selection fill and badge
swap `--dur-2 var(--ease-out)`; step change (calendar → form → confirmation) is a 12px rise +
fade over `--dur-3`. Month change slides the grid 16px in the direction of travel + fade.

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 1ms !important; animation-iteration-count: 1 !important;
    transition-duration: 1ms !important; scroll-behavior: auto !important;
  }
}
```
Under reduced motion state changes still happen (colour, border), only movement is removed.

## 4. Components

All live in `app.css` (dashboard) or a booking stylesheet (public), colours via tokens only, no
inline styles (computed sizes via SVG attributes or `element.style` in an effect), and state is
NEVER a stripe on one edge: full 1px border, soft fill, icon tile or badge.

### 4.1 Month calendar grid

`<section class="cal" aria-labelledby>` → `.cal-head` (month in `display-m`, prev/next
`IconButton`s with labels "Previous month"/"Next month") → `<table role="grid">` 7 columns,
weekday heads in `label` style `--subtle`. Each day is a `<button class="cal-day">` (or a plain
`<span>` when unavailable), min 44×44px, `aspect-ratio: 1`.

| State | CSS |
| --- | --- |
| available | `color: var(--ink); font-weight: 600; border: 1px solid var(--slot-line); background: var(--slot-bg)` |
| hover / focus-visible | `background: var(--slot-hover); border-color: var(--accent)`; focus adds `box-shadow: var(--focus-ring)` |
| selected | `background: var(--slot-selected); color: var(--slot-selected-ink); border-color: transparent`; `aria-pressed="true"` |
| unavailable | `color: var(--cal-off); border-color: transparent; background: none; font-weight: 400`; a `<span>`, not focusable, no strike-through (calm, not "forbidden") |
| today | numeral `color: var(--cal-today)` + 4px dot `::after` centred under the numeral (`background: currentColor`); on selected the dot takes `--accent-ink` |
| outside month | hidden (empty cell), keeps the grid calm |

Days with availability use the Fraunces numeral at `opsz 24` — the page reads like a printed
calendar; unavailable days fall back to Inter 400 so the difference is shape and weight, not only
colour. Arrow keys move by day/week, PageUp/PageDown by month (roving tabindex).

### 4.2 Time-slot list

Right of the calendar (below on phone). Head: selected date in `display-s` + timezone `Select`
("Times in Europe/London · change"). List: `<ul class="slots">` single column (desktop) /
2 columns (phone), each `<button class="slot">` 48px tall, `body-s` 600, tabular nums.

| State | CSS / content |
| --- | --- |
| available | `border: 1px solid var(--slot-line); background: var(--slot-bg); color: var(--ink)` |
| hover | `background: var(--slot-hover); border-color: var(--accent); color: var(--accent-text)` |
| selected | splits into two: `.slot` filled `--accent` / `--accent-ink` (`grid-template-columns: 1fr auto`) with a "Next" button inside, width transition `--dur-2` |
| "2 left" (group) | right-aligned `.slot-cap` `label`-size text "2 left" in `--warning` on `--warning-soft` pill; when 1 left the word is "Last seat" |
| full | `background: var(--slot-full); color: var(--subtle); border-style: dashed; border-color: var(--line-strong)`; text "10:30 · Full"; `aria-disabled`, kept in place so the day's rhythm doesn't jump |

Empty day: an `EmptyState` with a calm sentence ("Nothing open on Thursday. Next opening: Fri 7
Nov.") and a link that jumps there.

### 4.3 Booking summary card

Left column on desktop, a collapsible top card on phone. `.summary` = `Card`, padding 24.
Structure, top to bottom, separated by `--line` hairlines:
1. Host: `Avatar` 48px + host name (`display-s`) + "with The Calendar Collective" `--muted`.
2. Title: `display-m`.
3. Facts list `<dl>`: icon tile (32px square, `--surface` bg, `--muted` icon) + text: duration
   ("*30 min*", Fraunces italic), location ("Google Meet — link after booking" / address),
   price ("Free" or "£45.00", tabular, `--ink` 600), capacity ("Group · 8 seats").
4. When a slot is chosen: a `.summary-when` block on `--accent-soft`, radius `--radius-sm`:
   "Thu 6 Nov, 10:30–11:00" in `--accent-text` 600 + timezone in `--muted`.

### 4.4 Guest form

Kit `Field`s in one column (max 32rem): Name, Email, invitee questions in order, then a
`Checkbox` for terms if paid. Labels `body-s` 600 `--ink`; hints `--muted`; inputs 44px,
`--card` bg, 1px `--line-strong`, focus `border-color: var(--accent); box-shadow: var(--focus-ring)`;
error = `--danger` border + message with icon under the field. Above the form a quiet line:
"Have an account? Sign in" (link). Primary button full width on phone: "Confirm booking" (free)
or "Continue to payment · £45.00" (paid). Back link "← Change time" keeps the chosen slot.

### 4.5 Confirmation screen

A centred `.confirm` sheet (max 36rem, `--card`, `--radius-lg`, `--shadow-md`). Top: a 56px
circle icon tile on `--success-soft` with a `check` icon in `--success` (drawn in over
`--dur-3`, stroke-dashoffset). Headline `display-l`: "You're booked." Sub: "A confirmation is
on its way to sam@…". Then the same `<dl>` as the summary (when, with whom, where), an
"Add to calendar" `Menu` (Google / Outlook / .ics), and secondary links "Reschedule" · "Cancel".
Pending payment variant: icon tile `--warning-soft` / `clock`, headline "Almost there.", primary
"Complete payment". If `confirmationRedirectUrl` is set, show this sheet for 3s with "Taking you
back to … " and a "Go now" link (no auto-redirect under reduced motion; user clicks).

### 4.6 Status badges

Kit `StatusBadge`, pill, `body-s` 500, 4px 10px, a 6px dot + word. Never colour alone.

| Status | Tone | Fill / text | Icon |
| --- | --- | --- | --- |
| Confirmed | success | `--success-soft` / `--success` | check |
| Pending payment | warning | `--warning-soft` / `--warning` | clock |
| Cancelled | neutral | `--surface` / `--muted`, 1px `--line-strong` border, word not struck | x |
| No-show | danger | `--danger-soft` / `--danger` | user-x |

One `STATUS_TONES` map per screen, as `ui.md` requires.

### 4.7 Appointment type cards (Standard vs Magic Slot)

The create wizard's first step: `RadioCards`, two cards side by side (stacked on phone),
`--card`, 1px `--line`, padding 24, radius `--radius`.
- **Standard**: icon tile `calendar` on `--surface`; title `display-s` "Standard"; copy "A
  booking page at /book/your-link. Share the link."; meta row "1:1 or group · free or paid".
- **Magic Slot**: icon tile `sparkles` on `--accent-soft` / `--accent-text`; title "Magic
  Slot" + a small `Badge` "Owner only" (neutral); copy "Drop a booking widget onto any
  website."; a miniature embed preview drawn in pure CSS (three hairline slots) in the card.
- Checked: `border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent)` (full border,
  not a stripe), corner check icon tile. Disabled (no permission): `opacity: .6` + reason text.

### 4.8 Dashboard booking list row

`DataTable` in a flush `Card`. Columns: **When** (date in Fraunces `display-s`-ish 1rem
"Thu 6" over `body-s` "10:30–11:00" tabular, `--muted`), **Guest** (`Person` name + email),
**Appointment** (title + type `Badge`: "Magic Slot" accent-soft or plain), **Status**
(`StatusBadge`), **Paid** (price or "Free", tabular, right-aligned, hidden on mobile),
**Actions** (`Menu`: View, Reschedule, Mark no-show, Cancel — danger). Row height 64px, `--line`
between rows, hover `--hover`. Today's rows get a "Today" eyebrow group header (a `<tr>` with
`label` text on `--surface`), not a coloured edge. On phone each row is a card: date block left
(a 48px "ticket" tile: weekday label + Fraunces day number), the rest stacked.

### 4.9 Magic Slot embed widget

Rendered at `/embed/<slug>/` in an iframe; must look good on a stranger's site, so it is quieter:
- Container: `--card`, 1px `--line`, `--radius-lg`, no outer shadow (the host page owns that),
  min width 320px, padding 20. Respects `prefers-color-scheme`; `?theme=light|dark` forces one.
- Head: host avatar 32px + appointment title (Fraunces 1.125rem) + duration/price line.
- Compact week strip (7 days, scrollable, today marked by the dot) instead of a full month,
  then slots as 2-column chips; selecting a slot expands the guest form in place (height
  animated `--dur-3`, instant under reduced motion).
- Footer: "Booked with The Calendar Collective" `label` link in `--subtle` — one small,
  tasteful credit.
- Snippet screen in the dashboard: code block (`--font-mono`, `--surface`), "Copy" button,
  live preview beside it in light and dark.

## 5. Home page (`/`)

**Hero** (paper `--bg`, big margins): eyebrow `label` "THE CALENDAR COLLECTIVE";
headline `display-xl`: "Make room for the people who want *your* time." Lede: "Publish your
hours once. Let clients, students and teams book a 1:1 or a seat in a group — free or paid — and
show up to a calendar that already makes sense." Actions: primary "Create your booking page",
secondary "See a live example". Right: a booking card illustration built from real components
(summary + slot list) set slightly overlapping a paper "month page", no stock photo, no gradient.

**Sections**
1. *How it works*, three numbered steps in Fraunces numerals "1 2 3": Set your hours → Share
   a link or a Magic Slot → Get booked (and paid).
2. *For every kind of session*: four cards (Coaching 1:1, Group classes with seats, Paid
   consultations, Office hours) each with a tiny slot strip showing "2 left" / "Free" / "£60".
3. *Magic Slot*: split section on `--surface`: copy left ("Your calendar, on any page."),
   live embed right + the one-line snippet in mono.
4. *Paid, without the paperwork*: checkout, receipts, pending-payment states explained in three
   short lines with the status badges shown as-is.
5. *The host's desk*: a dashboard screenshot-in-components (booking list rows, filters Today /
   This week / This month).
6. *Small print that matters*: reminders, time zones auto-detected, cancel/reschedule links,
   one booking per email — a ruled two-column list, editorial style.
7. Closing band on `--ink` (inverted paper): "Your hours, kept beautifully." + primary button.

## 6. Why this beats a generic Calendly clone

- **Recognisable in one glance**: warm paper + Fraunces numerals + vermilion stamp is ownable;
  blue-on-white SaaS is everyone's. Hosts embed us on their own sites, so a crafted, neutral-warm
  widget sits well beside a yoga studio, a law firm or a design agency.
- **Calm under load**: hairlines, tabular numbers and a single accent make a dense day of slots
  and a 200-row booking list readable without colour noise; colour is reserved for decisions
  (selected, primary action) and status.
- **Honest states**: capacity ("2 left", "Last seat", "Full") and payment ("Pending payment")
  are first-class, worded, AA-contrast, and never colour-only.
- **Built on what exists**: exact current token names, the existing kit, no new library, fonts
  self-hosted to respect the CSP; dark mode is designed (lamp-lit paper), not inverted.
- **Restraint as a feature**: one italic phrase, one accent, one shadow level for most surfaces
  — easy for the dashboard and public agents to apply consistently.
