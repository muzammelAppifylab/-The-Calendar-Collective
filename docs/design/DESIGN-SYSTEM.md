# The Calendar Collective | EzyStudio Theme: design system

The single source of truth for the public site, the booking flow, the Magic Slot embed and the
dashboard. It replaces `proposal-a-editorial.md`, `proposal-b-product.md` and
`proposal-c-collective.md` (kept for history; do not build from them).

| What | Where |
| --- | --- |
| Tokens (every colour, light + dark), type utilities, global reduced-motion | `src/styles/global.css` |
| Shared booking components (calendar, slots, seats, summary, badges, tags, confirmation, agenda, embed) | `src/styles/booking.css` |
| Dashboard kit classes | `src/styles/app.css` |
| Home page | `src/styles/home.css` (scoped under `.home`) |

**Importing `booking.css`** (after `global.css`, and after `app.css` in the dashboard):
- Public booking, manage, embed pages and the home demo: `import '../styles/booking.css';` in the
  page frontmatter (or a booking layout). Not in `Base.astro`: pages that don't book don't pay for it.
- Dashboard: `import '../styles/booking.css';` in `src/layouts/App.astro`, right after `app.css`.

## 1. Concept

A well-kept studio appointment book. Warm paper, iron-gall ink, and one confident mark of
vermilion where a decision is made. Fraunces sets names, dates and headlines like a printed
programme; Inter does the quiet work, with tabular numerals for every time, date, price and seat.
Each appointment type wears its own colour from a six-hue "collective" palette, and that colour
follows the type everywhere. Calm and spacious for guests, dense and scannable for hosts.

**Adjectives:** calm, precise, warm.

## 2. The merge: what came from where, and why

| From | Took | Why |
| --- | --- | --- |
| **A, editorial (foundation)** | warm paper/ink palette + "lamp-lit paper" dark; Vermilion accent; Fraunces + Inter; crisp radii 6/10/14; near-flat hairline + small shadow; calm settling motion (no bounce); darkened `--subtle`; `--slot-line` 3:1 border; available days in Fraunces numerals, unavailable in Inter 400; summary card structure; "You're booked." confirmation; home hero | Most ownable look; restraint makes dense screens readable; dark mode is designed, not inverted |
| **B, product (precision)** | tabular numerals everywhere (without Geist); `--field-border` and `--focus-ring`; motion token names `--ease-*`, `--dur-*` and a global reduced-motion block; in-row "Next" on the selected slot; full slots stay in place; two densities; dashboard agenda grouped by day with sticky headers and a "Now / In 25 min" chip; Magic Slot inline + floating pill, accent only from presets | Makes time scannable and the system measurable; gives the dashboard its density |
| **C, collective (identity)** | `--tag-1..6` (+ `-soft`, `-ink`) applied by `.tag-N` classes that set local properties; type colour on calendar dots, type tiles, booking-row dots, embed accent; seat meter + "2 left" / "Last seat" chip; calendar keyboard model incl. Home/End; today as a ring; success AA check | The palette is functional (a host with five types scans their week by colour) and fits the "Collective" name |

**Rejected:** B's indigo and Geist/Geist Mono (cold, extra font cost, Google CDN blocked by
`font-src 'self'`); C's grape accent, Bricolage Grotesque, large radii (16/22/32), pills
everywhere, spring easing and the slot scale-pop (playful, conflicts with the paper look);
B's struck-through unavailable days (noisy, A's weight change is calmer); C's confetti dots.

**Re-tuned:** C's tag hues were bright on white and two of them (coral, grape) collided with
vermilion. The new set (marigold, fern, lagoon, slate, plum, berry) is warmer and duller to sit
on paper, steers clear of the accent, and passes AA (below). C's success fix (`#1f7a4d` →
darker) does not apply: A's `--success: #2f6b45` already gives 5.35:1 on its soft fill, so it
is kept.

## 3. Tokens

All hex lives in `global.css`. The three token blocks (`:root`, `:root[data-theme='dark']`, and
`@media (prefers-color-scheme: dark) :root:not([data-theme='light'])`) must stay in step: the
two dark blocks are identical copies. Existing token names keep their meaning.

### Colour

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#fbf8f2` | `#171411` | page (paper / lamp-lit desk) |
| `--surface` | `#f3eee4` | `#1c1915` | bands, sidebar, day headers, icon tiles |
| `--card` | `#fffdf8` | `#221e1a` | sheets, cards, inputs, slots |
| `--ink` | `#1f1a15` | `#f1ebe1` | text |
| `--muted` | `#5e554b` | `#b8ad9f` | secondary text |
| `--subtle` | `#6c6256` | `#9a8f82` | labels, unavailable days, placeholders (AA everywhere) |
| `--line` | `#e6dfd2` | `#332d27` | hairline rules (decorative only) |
| `--line-strong` | `#d3c9b8` | `#4a423a` | stronger rules, dashed "Full" (decorative only) |
| `--hover` | `#f1ebdf` | `#2a2520` | row / item hover |
| `--accent` | `#b4432a` | `#ec8a68` | Vermilion: primary button, selected day, Next, focus ring |
| `--accent-hover` | `#953520` | `#f4a385` | |
| `--accent-ink` | `#fffdf8` | `#1a0c07` | text on accent (dark ink on the light dark-mode vermilion) |
| `--accent-soft` | `#f6e0d6` | `#3d231a` | selected slot, hover, "summary when" |
| `--accent-text` | `#9a3a22` | `#f2a084` | accent as text / links |
| `--success` / `-soft` | `#2f6b45` / `#e3efe3` | `#86c79a` / `#1d2e22` | Confirmed |
| `--warning` / `-soft` | `#8a5300` / `#f8ead0` | `#e8b765` / `#352a16` | Pending payment, seats left |
| `--danger` / `-hover` / `-soft` | `#a8261b` / `#861d14` / `#f9e1dc` | `#f4978a` / `#f8b3a9` / `#3c1e1a` | No-show, errors, destructive |
| `--danger-ink` **new** | `#fffdf8` | `#1a0c07` | text on a filled danger button |
| `--info` / `-soft` | `#2c5a86` / `#e1eaf3` | `#93bce4` / `#1b2a38` | notices |
| `--field-border` **new** | `#948670` | `#7d7163` | inputs, checkboxes, any control whose edge is its cue (3:1) |
| `--slot-line` **new** | `#928470` | `#7d7163` | available day / slot outline (3:1) |
| `--focus-ring` **new** | `0 0 0 2px var(--card), 0 0 0 4px var(--accent)` | same | `box-shadow` on `:focus-visible` |

### The collective: appointment-type colours (new)

`--tag-N` = dot / mark / seat; `--tag-N-soft` = chip and icon-tile fill; `--tag-N-ink` = chip
text and tile icon; `--tag-N-fill` = solid fill for an embed accent preset (light: the ink,
dark: the dot), always paired with `--accent-ink` text.

| N | Name | Light dot / soft / ink | Dark dot / soft / ink |
| --- | --- | --- | --- |
| 1 | Marigold | `#b07a12` / `#f6e8c8` / `#77500a` | `#e0b04f` / `#3a2d14` / `#f0cd85` |
| 2 | Fern | `#5a8a3a` / `#e3edd6` / `#3b6125` | `#92c06e` / `#233019` / `#b8d99c` |
| 3 | Lagoon | `#2a8590` / `#d8ecea` / `#1c5d65` | `#5fbfc6` / `#142f31` / `#94d8dc` |
| 4 | Slate | `#4a6fae` / `#e0e7f3` / `#33508a` | `#8eaee8` / `#1c2638` / `#b8ccf0` |
| 5 | Plum | `#8a5aa8` / `#ece2f1` / `#64407d` | `#c09ad8` / `#2e2236` / `#d7bfe6` |
| 6 | Berry | `#b9466f` / `#f6dfe6` / `#8e2e52` | `#ec8fb0` / `#3a1d27` / `#f4b6cb` |

The host picks a tag per appointment type in the dashboard (store `tag: 1..6`, default by
creation order). Apply with ONE class, `.tag-3`, on the element or an ancestor; it sets `--t`,
`--t-soft`, `--t-ink`, which components read. Never a `style` attribute, never a hex.

### Contrast (WCAG 2.x, computed by script)

| Pair | Light | Dark | Need |
| --- | --- | --- | --- |
| ink on bg / surface / card | 16.28 / 14.92 / 16.98 | 15.47 / 14.77 / 13.96 | 4.5 |
| muted on bg / surface / card / hover | 6.89 / 6.31 / 7.18 / 6.15 | 8.31 / 7.94 / 7.50 / 6.88 | 4.5 |
| subtle on bg / surface / card / hover | 5.63 / 5.16 / 5.87 / 5.03 | 5.79 / 5.52 / 5.22 / 4.79 | 4.5 |
| accent-ink on accent / accent-hover | 5.47 / 7.36 | 7.64 / 9.48 | 4.5 |
| accent-text on bg / card / accent-soft | 6.60 / 6.88 / 5.51 | 8.86 / 7.99 / 6.97 | 4.5 |
| ink / muted on accent-soft | 13.60 / 5.75 | 12.18 / 6.55 | 4.5 |
| accent as ring/mark on bg / card / surface | 5.25 / 5.47 / 4.81 | 7.34 / 6.62 / 7.01 | 3 |
| success / warning / danger / info on own -soft | 5.35 / 5.33 / 5.69 / 5.93 | 7.26 / 7.62 / 6.92 / 7.36 | 4.5 |
| success / warning / danger / info on card | 6.24 / 6.23 / 6.98 / 7.09 | 8.39 / 8.98 / 7.60 / 8.32 | 4.5 |
| danger-ink on danger / danger-hover | 7.1 / 9.5 | 8.77 / 10.92 | 4.5 |
| slot-line on bg / card / surface | 3.44 / 3.59 / 3.15 | 3.86 / 3.48 / 3.68 | 3 |
| field-border on bg / card / surface | 3.36 / 3.50 / 3.08 | 3.86 / 3.48 / 3.68 | 3 |
| tag-N-ink on tag-N-soft (1→6) | 5.89 / 5.94 / 6.10 / 6.36 / 6.50 / 6.24 | 8.80 / 8.91 / 8.86 / 9.35 / 8.93 / 8.95 | 4.5 |
| tag-N-ink on card (1→6) | 7.04 / 7.07 / 7.37 / 7.78 / 8.03 / 7.76 | 10.86 / 10.60 / 10.34 / 10.19 / 9.84 / 9.77 | 4.5 |
| tag-N dot on card (1→6) | 3.66 / 4.03 / 4.25 / 4.95 / 5.03 / 4.96 | 8.27 / 7.87 / 7.69 / 7.39 / 6.98 / 7.19 | 3 |
| tag-N dot on surface (1→6) | 3.22 / 3.54 / 3.74 / 4.35 / 4.42 / 4.36 | 8.75 / 8.33 / 8.13 / 7.81 / 7.38 / 7.61 | 3 |
| accent-ink on tag-N-fill (embed preset, 1→6) | 7.04 / 7.07 / 7.37 / 7.78 / 8.03 / 7.76 | 9.54 / 9.08 / 8.87 / 8.52 / 8.05 / 8.30 | 4.5 |

`--line` / `--line-strong` are never the only edge of a control: use `--field-border` (inputs,
checkboxes, radios, selects, search) or `--slot-line` (days, slots).

### Other tokens

| Group | Tokens |
| --- | --- |
| Shadow (near-flat) | `--shadow-sm` cards (with a 1px `--line` border), `--shadow-md` confirmation, hovered card, menus; `--shadow-lg` floating only: drawer, dialog, Magic Slot pill; `--overlay` scrim |
| Radius (crisp) | `--radius-xs` 4 (kbd, tiny marks), `--radius-sm` 6 (inputs, buttons, days, slots, icon tiles), `--radius` 10 (cards, menus), `--radius-lg` 14 (dialogs, confirmation, embed), `--radius-pill` 999 (badges, chips, embed pill) |
| Spacing (4px base) | `--space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 24, `-6` 32, `-7` 48, `-8` 72, `-9` 112 |
| Motion | `--ease-out` `cubic-bezier(0.22,1,0.36,1)`, `--ease-in-out` `cubic-bezier(0.65,0,0.35,1)`; `--dur-fast` 120ms (hover, press, colour), `--dur` 200ms (select, badge, popover, Next reveal), `--dur-slow` 320ms (step change, drawer, month slide, check draw) |
| Fonts | `--font-display` `'Fraunces', 'Fraunces Variable', 'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif`; `--font-sans` `'Inter', 'Inter Variable', ui-sans-serif, system-ui, …, sans-serif`; `--font-mono` system mono (snippets, codes) |

**Fonts are self-hosted later** (CSP `font-src 'self'`, no Google CDN): Fraunces variable
(`opsz`, `wght`, `SOFT`; roman + italic) and Inter variable as woff2 in `public/fonts/`, two
`@font-face` blocks in `global.css` with `font-display: swap`, preload Fraunces roman only.
Until then the fallbacks render (Georgia/Palatino, system sans); nothing breaks.

## 4. Type

Scale 1.25 (major third), 16px base, `rem`. Utility classes live in `global.css`.

| Class | Size / line | Face | Use |
| --- | --- | --- | --- |
| `.t-display-xl` | clamp(2.75rem, 6vw, 4.5rem) / 1.02 | Fraunces 380, opsz 144, SOFT 50, -0.02em | home hero only |
| `.t-display-l` | clamp(2rem, 4vw, 2.75rem) / 1.08 | Fraunces 400, opsz 96 | home section heads, "You're booked." |
| `.t-display-m` | 1.75rem / 1.15 | Fraunces 450, opsz 48 | booking title, month name, page titles on public pages |
| `.t-display-s` | 1.25rem / 1.25 | Fraunces 500, opsz 24 | host name, card titles, slot-list date |
| `.t-lede` | 1.125rem / 1.6, `--muted`, ≤ 64ch | Inter 400 | intro paragraphs |
| body | 1rem / 1.55–1.6 | Inter 400 | default (`body` in global.css) |
| `.t-small` | 0.875rem / 1.45 | Inter 400/500 | fields, table cells, meta |
| `.t-label` | 0.75rem / 1.3, +0.08em, uppercase, `--subtle` | Inter 600 | eyebrows, weekday heads, agenda day heads. Badge text is NOT uppercase |
| `.t-flourish` | inherits | Fraunces italic | the ONE italic phrase per view |
| `.num` / `<time>` / `.tabular` | — | `font-variant-numeric: tabular-nums` | every time, date, price, count, capacity |

Rules: one italic phrase per view, max (the hero's "*your*", the summary's duration "*30 min*").
Dashboard chrome (`PageHeader`, tables, forms) stays Inter; Fraunces appears in the dashboard only
in date tickets, the booking summary and the embed preview. Never Fraunces in form fields or
table cells. Times read "9:30" / "14:30" per locale.

## 5. Layout, densities, motion

- Booking page: max 1040px, `.booking-shell` = summary 260–320px + picker; picker =
  calendar + slot column 220–280px. Stacks under 900px (summary on top), then 640px (slots under
  calendar). Text measure ≤ 64ch. Home sections `--space-9` (112) desktop / `--space-8` phone.
- Cards pad `--space-5` (24; 16 on phone). Targets ≥ 44px on guest pages.
- **Two densities, one system.** Calm is the default (day 44px, slot 48px, row 56px, 15px text).
  `.density-dense` (or `data-density="dense"`) on a dashboard ancestor sets day 40, slot 40,
  row 44, 14px text. Guest pages never use dense.
- **Motion settles, never bounces.** Hover/press `--dur-fast`; selection fill, badge swap and
  Next reveal `--dur` `--ease-out`; step change (calendar → form → confirmation, `.booking-step`)
  is a 12px rise + fade over `--dur-slow`; month change slides the grid 16px toward travel + fade
  (`.cal-grid[data-dir='next'|'prev']`). Only `opacity`/`transform` move. All movement sits
  inside `prefers-reduced-motion: no-preference`; `global.css` also has a global
  `reduce` block (1ms transitions/animations, except `.spinner`). Colour and border changes still
  happen under reduced motion.

## 6. Components (`booking.css`)

Universal rules: tokens only; no inline styles (CSP); **no one-sided stripes anywhere** (state
= full 1px border, soft fill, ring on all sides, icon tile, or badge); colour never alone;
`:focus-visible` → `box-shadow: var(--focus-ring)`; numbers tabular.

### 6.1 Tags (`.tag-1` … `.tag-6`)
- `.type-dot` 8px circle in `--t` (falls back to `--accent`). Always next to the type name.
- `.type-tile` 40px icon tile (`.is-sm` 32px), `--t-soft` fill, `--t-ink` icon. Untagged:
  `--surface` / `--muted`.
- `.type-chip` pill: 8px dot + type name, `--t-soft` / `--t-ink`.
- Used on: calendar day dots, appointment type cards, summary card chip, agenda row dot, embed
  accent preset.

### 6.2 Month calendar (`.cal`)
```
<section class="cal" aria-labelledby="cal-title">
  <div class="cal-head"><h2 class="cal-title" id="cal-title">November 2026</h2>
    <div class="cal-nav"><IconButton "Previous month"/><IconButton "Next month"/></div></div>
  <table class="cal-grid" role="grid" data-dir="next"> <th class="cal-weekday" abbr="Monday">Mon</th> …
    <td class="cal-cell"><button class="cal-day" role="gridcell" …><span>6</span>
      <span class="cal-dots" aria-hidden="true"><i class="type-dot tag-2"></i></span></button></td>
  <p class="cal-tz">Times in Europe/London · <button>change</button></p>
```
| State | Markup | Look |
| --- | --- | --- |
| available | `button.cal-day` | `--card`, 1px `--slot-line`, Fraunces 600 numeral |
| hover / focus | | `--accent-soft` fill, `--accent` border; focus adds `--focus-ring` |
| selected | `aria-selected="true"` | `--accent` fill, `--accent-ink` numeral; dots turn `--accent-ink` |
| unavailable | `aria-disabled="true"` (still focusable for arrows) | no border, no fill, Inter 400 `--subtle`; label "6 November, no times" |
| today | `data-today` + "Today" in the label | 2px inset ring `--accent` on all sides; on selected the ring is `--accent-ink` |
| outside month | `data-outside` (or empty cell) | hidden |
| type dots | `.cal-dots` > up to 3 `.type-dot.tag-N` (4px) | which types have openings |

**Keyboard** (roving tabindex, one day tabbable: selected, else today, else first available):
←/→ day, ↑/↓ week, Home/End start/end of week, PageUp/PageDown previous/next month (keep the
weekday-of-month position, clamp), Enter/Space select. Moving into another month loads it.
`.cal-week` = compact 7-day strip (embed) using the same `.cal-day` buttons with `.cal-week-name`.

### 6.3 Slot list (`.slots`)
```
<div class="slots-head"><h3 class="slots-date">Thursday 6 November</h3><p class="cal-tz">…</p></div>
<ul class="slots [is-2col] [is-scroll]">
  <li class="slot-row is-selected">
    <button class="slot" aria-pressed="true"><span class="slot-time">10:30</span>
      <span class="slot-meta"><span class="seat-meter" role="img" aria-label="2 of 8 seats left">…</span>
      <span class="seat-chip">2 left</span></span></button>
    <button class="button slot-next">Next</button></li>
```
| State | Look |
| --- | --- |
| available | `--card`, 1px `--slot-line`, ink 600, tabular |
| hover | `--accent-soft`, `--accent` border, `--accent-text` |
| selected | the row becomes two equal columns: time on `--accent-soft` + full `--accent` border; a primary `Next` (`.button.slot-next`) is rendered only in that row and slides in 4px over `--dur`. One selected row at a time |
| group, ≤ 3 left | `.seat-meter` + `.seat-chip` "2 left"; 1 left: `.seat-chip.is-last` "Last seat" |
| full | `aria-disabled="true"`, kept in place, dashed `--line-strong`, `--surface`, `--subtle`, visible word `.slot-full` "Full" (shown when the host enables "show full times") |
| loading | 6 × `.slot-skeleton` |
| empty | `.slots-empty`: "Nothing open on Thursday. Next opening: Fri 7 Nov." + link button to that day |

`.is-2col` (embed, wide phones): the selected row spans both columns. `.is-scroll`: 420px max
height. Guests see "times", never "slots".

### 6.4 Seat meter
`.seat-meter` (role="img", aria-label "3 of 8 seats left") with one `.seat` per seat up to 10:
outlined ring in `--t` (open) / `.seat.is-taken` filled. Over 10 seats: show only the chip
("12 left"). `.seat-chip` (warning soft/text, pill) when remaining ≤ 3; `.is-last` adds a full
1px warning ring. Inside a full slot the dots go `--subtle`.

### 6.5 Booking summary card (`.booking-summary`, add `.is-sticky` on desktop)
Top to bottom, separated by `--line` hairlines:
1. `.summary-host`: `Avatar` 48 + `.summary-host-name` (Fraunces) + `.summary-host-org`
   "with The Calendar Collective".
2. `.summary-title` (display-m) + `.type-chip.tag-N`.
3. `<dl class="facts">` of `.fact` rows: `dt` = 32px icon tile (`--surface`/`--muted`, icon with
   visually-hidden label), `dd` = text (+ `.fact-hint`). Duration `.fact-duration` (Fraunces
   italic "30 min", the view's flourish), location ("Google Meet, link after booking" / address),
   price `.fact-price` ("Free" / "£45.00"), capacity ("Group · 8 seats"), timezone.
4. Once a time is picked: `.summary-when` on `--accent-soft`: "Thu 6 Nov, 10:30–11:00" +
   `<small>` timezone.
Phone: card on top; secondary facts in `<details class="summary-more">`.

### 6.6 Guest form (`.guest-form`, max 32rem)
Kit/global `.field`s: Name, Email, then invitee questions in order, optional "Add guests",
terms `Checkbox` if paid. Inputs 44px on guest pages, `--card`, 1px `--field-border`, focus
`--accent` border + `--focus-ring`, error `--danger` border + message with icon under the field
(`aria-invalid`, `aria-describedby`), `novalidate`. Above: `.guest-form-signin` "Have an
account? Sign in". Required fields say "(required)". Policy line `.guest-form-policy` ("Free
cancellation up to 4 hours before"). Primary: "Confirm booking" (free) or "Continue to payment ·
£45.00" (paid); pending "Booking…"; full width on phone. Back link "← Change time" keeps the slot.
Signed-in: a read-only identity row instead of Name/Email.

### 6.7 Confirmation (`.booking-confirm`)
Centred sheet, max 36rem, `--radius-lg`, `--shadow-md`. `.confirm-mark` 56px circle,
`--success-soft` with a `--success` check (`<path class="confirm-check" pathLength="1">` draws in
over `--dur-slow`, static under reduced motion). `.confirm-title` "You're booked."
`.confirm-lede` "A confirmation is on its way to s•••@example.com." Then the same `dl.facts`
(when, with whom, where/meeting link), `.confirm-actions`: "Add to calendar" `Menu` (Google /
Outlook / .ics) + links "Reschedule" · "Cancel".
- Pending payment: `.confirm-mark.is-pending` (warning, clock icon), title "Almost there.",
  primary "Complete payment · £45.00".
- Redirect URL set: `.confirm-redirect` "Taking you back to studio.example in 3 s · Go now";
  under reduced motion no auto-redirect, the link only.

### 6.8 Status badges (`.booking-status[data-status]`)
Dot + icon + word, pill, 0.8125rem 500, never uppercase, never colour alone.

| Status | `data-status` | Fill / text | Icon |
| --- | --- | --- | --- |
| Confirmed | `confirmed` | `--success-soft` / `--success` | check |
| Pending payment | `pending` | `--warning-soft` / `--warning` | clock |
| Cancelled | `cancelled` | `--surface` / `--muted` + 1px `--line-strong` ring; the row's time is struck | x |
| No-show | `no-show` | `--danger-soft` / `--danger` | user-x |

Markup: `<span class="booking-status" data-status="pending"><span class="booking-status-dot"
aria-hidden="true"></span><svg class="booking-status-icon" aria-hidden="true">…</svg>Pending
payment</span>`. In the dashboard the kit's `StatusBadge` may be used instead with ONE
`STATUS_TONES` map (`CONFIRMED: success, PENDING_PAYMENT: warning, CANCELLED: neutral,
NO_SHOW: danger`) plus the icon; same words.

### 6.9 Appointment type cards (`.type-card`)
`--card`, 1px `--line`, `--radius`, pad 24. `.type-card-head`: `.type-tile.tag-N` + `.type-card-title`
(Fraunces) + badges. `.type-card-meta` "45 min · Online · 1:1" / "Group · 8 seats" + price or
"Free". `.type-card-foot`: Live/Draft badge, "Copy link", "Embed code" (Magic Slot), ⋯ `Menu`.
- Standard: plain. Magic Slot: `.type-card.is-magic` (full 1px `--accent` border), sparkles
  icon, `Badge` "Magic Slot" (brand tone), "Owner & admin only".
- Hover: `--line-strong` border + `--shadow-md`, no lift.
- In the create wizard use the kit's `RadioCards`; checked = full accent border, never a stripe.

### 6.10 Dashboard bookings: agenda by day (`.agenda`)
Inside a flush `Card`, on a `.density-dense` screen:
```
<section class="agenda">
  <div class="agenda-day is-today">Today · Thu 6 Nov · <span class="num">6</span> bookings</div>
  <ul class="agenda-rows">
    <li class="agenda-row" data-status="confirmed">
      <div class="agenda-when"><span class="agenda-time">10:30–11:00</span><span class="when-chip">In 25 min</span></div>
      <div class="agenda-guest"><Person name detail/></div>
      <div class="agenda-appt tag-3"><i class="type-dot"></i><span class="agenda-appt-title">Coaching 1:1</span></div>
      <div class="agenda-status">…badge…</div><div class="agenda-paid">£45.00</div><div class="agenda-actions"><Menu/></div>
```
- `.agenda-day`: sticky (`top: var(--agenda-sticky-top, 0)`; set it to the top bar height),
  `--surface`, `.t-label` style, `.is-today` in `--accent-text`. Copy: "TODAY · 6 BOOKINGS",
  "FRI 7 NOV · 3 BOOKINGS".
- Row: 44px dense (56 calm), `--line` between rows, `--hover` on hover, `aria-busy` dims the
  acting row only.
- `.when-chip` "In 25 min" (accent-soft) when the start is < 60 min away; `.when-chip.is-now`
  "Now" (accent fill) while it runs. Update once a minute client-side.
- `.agenda-paid` right-aligned tabular; `.is-free` "Free" muted. Cancelled: time struck + muted.
- Under 760px rows become stacked cards (when | guest + actions / appointment / status + paid);
  `.date-ticket` (48px: weekday label over a Fraunces day numeral) can lead a row.
- Toolbar above (kit): `SegmentedControl` Upcoming / Today / This week / This month / Range,
  `SearchInput`, type and status `Select`s. Actions `Menu`: View, Reschedule, Mark no-show,
  Cancel (danger + `useConfirm`).

### 6.11 Magic Slot embed (`.ms-embed`)
Rendered at `/embed/<slug>/` in an iframe; quieter than the page.
- **Inline:** `.ms-embed` (`--card`, 1px `--line`, `--radius-lg`, no outer shadow, min 300px,
  pad 20). `.ms-embed-head`: Avatar 32 + `.ms-embed-title` (Fraunces) + `.ms-embed-meta`
  ("30 min · £45.00"). `.ms-embed-body`: `.cal-week` strip (or `.cal`) + `.slots.is-2col`; side by
  side when the embed is ≥ 640px wide (container query), stacked below. Picking a time expands the
  guest form in place (`.booking-step`). `.ms-embed-foot`: "Booked with The Calendar Collective".
- **Floating:** `.ms-pill` "Book a time" fixed bottom-right (safe-area aware), 44px, accent,
  `--shadow-lg`; opens `<dialog class="ms-dialog">` (backdrop `--overlay`) containing `.ms-embed`.
- **Theme:** follows `prefers-color-scheme`; `?theme=light|dark` sets `data-theme` on `<html>`.
- **Accent:** ONLY a preset: default Vermilion (no class) or `?accent=tag-N` → class
  `.ms-accent-tag-N` on `.ms-embed` / `.ms-pill` (remaps `--accent*` to `--tag-N-fill`/`-soft`/
  `-ink`; the focus ring follows). Never a free hex from the host.
- **Dashboard embed screen:** options (inline / floating, hide host, accent preset swatches
  with names), `pre.ms-snippet` (mono on `--surface`) + "Copy" button (toast "Snippet copied."),
  live preview in light and dark side by side.

## 7. Home page (`/`)

**Hero** (on `--bg`, generous margins)
- Eyebrow (`.t-label`): THE CALENDAR COLLECTIVE
- Headline (`.t-display-xl`): **Make room for the people who want *your* time.** (the italic
  "your" is the page's flourish; chosen over B's "Every open hour, one clean link." and C's
  "Your calendar, but make it a community." because it is warm, specific and speaks to the host)
- Lede (`.t-lede`): "Publish your hours once. Let clients, students and teams book a 1:1 or a
  seat in a group, free or paid, and drop a Magic Slot onto any site."
- Actions: primary "Create your booking page", secondary "See a live booking page".
- Visual: a live mini booking widget built from the real components (summary card + `.cal` +
  4 slots, one group slot showing "2 left"), slightly overlapping a paper month page; small
  `.type-chip`s ("Coaching", "Pottery class · 3 left", "Office hours") resting beside it. No stock
  photo, no gradient.

**Sections**
1. **Proof strip:** three tabular figures: "60-day booking window", "4-hour minimum notice",
   "1 booking per email, no double-booking".
2. **How it works:** three steps with Fraunces numerals 1 2 3: Set your hours → Share a link or a
   Magic Slot → Get booked (and paid).
3. **Every kind of session:** four cards, each with its tag tile and a tiny slot strip: Coaching
   1:1 ("Free"), Group classes (seat meter, "2 left"), Paid consultations ("£60"), Office hours.
4. **Colour your week:** a mini month where each type's dots light its days: the collective
   palette shown working.
5. **Magic Slot: "Your calendar, on any page."** Split on `--surface`: copy + one-line snippet in
   mono left; a mock site wearing the inline embed and the floating pill right.
6. **Paid, without the paperwork:** checkout, receipts, pending payment; the four status badges
   shown as they are.
7. **The host's desk:** the agenda (6.10) with Today / This week filter, "In 25 min" chip,
   reminders, no-show, reschedule links.
8. **Small print that matters:** reminders, time zones detected, cancel/reschedule links, one
   booking per email: a ruled two-column list.
9. **FAQ:** `<details>` list.
10. **Closing band** on `--ink` with `--bg` text: "Your hours, kept beautifully." + primary
    "Create your booking page".

Tone: warm second person, short sentences, no jargon ("times" not "slots" for guests).

## 8. Do / don't

| Do | Don't |
| --- | --- |
| Colours only via tokens; hex only in `global.css` | Hex, `style=""`/`style={}`, or `color-mix` with literals in components |
| One vermilion fill per view: the next action or the selected day | Accent on decoration, headings or multiple competing buttons |
| State by full border, soft fill, all-sides ring, icon tile, badge | A coloured stripe on one side of anything (left border, inset bar) |
| Status = dot + icon + word | Colour-only status, uppercase badge text |
| Tabular numerals for every time, date, price, seat count | Proportional digits in lists and tables |
| `--field-border` / `--slot-line` for control edges | `--line` / `--line-strong` as the only edge of a control |
| `:focus-visible` → `--focus-ring` | Removing outlines without the ring |
| Type colour via `.tag-N` and `--t*` | Picking tag colours per element or by hex |
| Fraunces for display; one italic phrase per view | Fraunces in fields or table cells; two italic phrases |
| Keep full slots in place with the word "Full" | Removing full slots (the day's rhythm jumps) |
| Motion inside `prefers-reduced-motion: no-preference`; settle, 8–16px max | Bounce, spring, scale-pop, spinners over 400ms without a skeleton |
| Calm density for guests, `.density-dense` for the dashboard | Dense rows on guest pages |
| Embed accent from the six presets | A free hex accent from the host |

## 9. Follow-ups for the UI agents

- **dashboard-ui:** import `booking.css` in `App.astro`; in `app.css` move control edges that use
  `--line-strong` (search input, toolbar select, checkbox/radio boxes) to `--field-border`, and
  use `--focus-ring` for focus; set `.density-dense` on the bookings screen.
- **public-ui:** import `booking.css` in the booking pages; self-host Fraunces + Inter woff2 in
  `public/fonts/` with `@font-face` (`font-display: swap`) in `global.css`; build the home page in
  `home.css` with the `.t-*` utilities.
- Already done in `global.css`: inputs use `--field-border` and `--focus-ring`; the danger button
  uses `--danger-ink`; form status colours use tokens.
