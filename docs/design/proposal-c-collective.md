# Proposal C: "The Collective"

Design-mob proposal for The Calendar Collective | EzyStudio Theme. It uses the existing token
names in `src/styles/global.css`. Every hex below goes in that file only. Screens use `var(--…)`.

## 1. Concept

The Calendar Collective is a shared studio for coaches, teachers and makers, so the booking
experience should feel like walking into a friendly studio rather than filling in an admin
form. One confident grape-violet accent carries the actions. A six-hue "collective" palette
(coral, marigold, fern, lagoon, grape, berry) gives every appointment type its own colour, and
that colour follows the type everywhere: calendar dot, card chip, booking row and embed.
Soft pill shapes and a characterful display face (Bricolage Grotesque) add play. A calm warm
canvas, strict AA contrast and one primary action per screen keep it professional.

**Adjectives:** warm, expressive, trustworthy.

## 2. Tokens

The existing names keep their meaning. New tokens:
- `--tag-1..6` plus `-soft` and `-ink`: the appointment-type palette, chosen per type in the dashboard.
- `--cal-*` and `--slot-*`: aliases, so the booking components read clearly.
- `--font-display`: changed to Bricolage Grotesque.
- `--radius-pill` and `--radius-xl`.
- `--ease-*` and `--dur-*`: the motion tokens.

```css
:root {
  color-scheme: light;
  /* canvas: warm paper, never pure grey */
  --bg: #fffcf8;
  --surface: #f6f0e8;
  --card: #ffffff;
  --ink: #1d1530;
  --muted: #5a5268;
  --subtle: #6f6880;
  --line: #ebe3d8;
  --line-strong: #8c82a1;   /* interactive borders (inputs, slot pills): 3:1 */
  --hover: #f3ecf9;

  /* brand: grape */
  --accent: #5b3cc4;
  --accent-hover: #4a2fa6;
  --accent-ink: #ffffff;
  --accent-soft: #ebe4fc;
  --accent-text: #4a2fa6;

  --success: #1a6b42;  --success-soft: #dcf0e3;
  --warning: #8a5a00;  --warning-soft: #fbeccc;
  --danger: #b42318;   --danger-hover: #912018;  --danger-soft: #fde4e1;
  --info: #1d5fa8;     --info-soft: #dfeafa;

  /* collective palette: dot = mark, soft = chip fill, ink = chip text */
  --tag-1: #e0573a; --tag-1-soft: #fde3db; --tag-1-ink: #a3341f;  /* coral */
  --tag-2: #c08000; --tag-2-soft: #fcedc8; --tag-2-ink: #8a5300;  /* marigold */
  --tag-3: #4c9a35; --tag-3-soft: #e1f0d6; --tag-3-ink: #2f6b1f;  /* fern */
  --tag-4: #1a96a3; --tag-4-soft: #d5eff0; --tag-4-ink: #0b6670;  /* lagoon */
  --tag-5: #7a5ce8; --tag-5-soft: #ebe4fc; --tag-5-ink: #5b3cc4;  /* grape */
  --tag-6: #d6407f; --tag-6-soft: #fbe0ec; --tag-6-ink: #a3245e;  /* berry */

  /* booking aliases (no new colours) */
  --cal-today-ring: var(--accent);
  --cal-available: var(--accent-soft);
  --cal-available-ink: var(--accent-text);
  --cal-selected: var(--accent);
  --cal-selected-ink: var(--accent-ink);
  --slot-border: var(--line-strong);
  --slot-full: var(--surface);
  --slot-low: var(--warning);

  /* shadows: tinted with the ink hue, so they look soft and never muddy */
  --shadow-sm: 0 1px 2px rgb(29 21 48 / 0.06), 0 1px 3px rgb(29 21 48 / 0.08);
  --shadow-md: 0 6px 14px -4px rgb(29 21 48 / 0.10), 0 2px 4px -2px rgb(29 21 48 / 0.06);
  --shadow-lg: 0 18px 36px -10px rgb(29 21 48 / 0.18), 0 6px 12px -6px rgb(29 21 48 / 0.08);
  --overlay: rgb(20 14 34 / 0.5);

  --radius-sm: 10px;
  --radius: 16px;
  --radius-lg: 22px;
  --radius-xl: 32px;     /* hero panels, embed shell */
  --radius-pill: 999px;  /* slots, badges, chips, buttons */

  --font-sans: Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  --font-display: 'Bricolage Grotesque', var(--font-sans);
  --font-mono: ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace;

  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --dur-fast: 120ms;
  --dur: 200ms;
  --dur-slow: 320ms;
}

/* Copy this block to BOTH :root[data-theme='dark'] and
   @media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { … } } */
:root[data-theme='dark'] {
  color-scheme: dark;
  --bg: #15111d;  --surface: #1a1524;  --card: #1f1a2a;
  --ink: #f3eefa; --muted: #b5adc4;   --subtle: #9890a8;
  --line: #2d263b; --line-strong: #6f6488; --hover: #282138;

  --accent: #a993ff; --accent-hover: #bfadff; --accent-ink: #170d33;
  --accent-soft: #2e2350; --accent-text: #c4b5ff;

  --success: #6fd69e; --success-soft: #16302a;
  --warning: #f3be5c; --warning-soft: #3a2c12;
  --danger: #ff9a8f;  --danger-hover: #ffb8b0; --danger-soft: #3d1a18;
  --info: #8cbef5;    --info-soft: #172b44;

  --tag-1: #ff7a5c; --tag-1-soft: #3d1d17; --tag-1-ink: #ffb4a3;
  --tag-2: #f5b52e; --tag-2-soft: #3a2a0e; --tag-2-ink: #ffd27a;
  --tag-3: #79c75c; --tag-3-soft: #1c3018; --tag-3-ink: #a6dd8e;
  --tag-4: #3cc6d2; --tag-4-soft: #0f3034; --tag-4-ink: #7fdde6;
  --tag-5: #a993ff; --tag-5-soft: #2e2350; --tag-5-ink: #c4b5ff;
  --tag-6: #ff6fa8; --tag-6-soft: #3d1829; --tag-6-ink: #ffa8cb;

  --shadow-sm: 0 1px 2px rgb(0 0 0 / 0.45);
  --shadow-md: 0 6px 14px -4px rgb(0 0 0 / 0.5);
  --shadow-lg: 0 18px 36px -10px rgb(0 0 0 / 0.65);
  --overlay: rgb(6 3 12 / 0.65);
}
```
The `--cal-*` and `--slot-*` aliases point at other tokens, so they flip with the theme on their own.

### Contrast (WCAG 2.x, computed)
| Pair | Light | Dark |
| --- | --- | --- |
| ink on bg / on surface | 17.08 / 15.43 | 16.30 / 15.66 |
| ink on card | 17.47 | 14.86 |
| muted on bg / on surface (or card in dark) | 7.23 / 6.53 | 8.62 / 7.86 |
| subtle on bg / on surface (or card in dark) | 5.17 / 4.67 | 6.10 / 5.56 |
| accent-ink on accent | 7.27 | 7.27 |
| accent-ink on accent-hover | 9.34 | 9.32 |
| accent-text on bg | 9.13 | 10.09 |
| accent-text on accent-soft (available day, chips) | 7.58 | 7.74 |
| accent as a mark on bg (focus ring, today ring) | 7.11 | n/a |
| tag-N-ink on tag-N-soft (1→6) | 5.60 / 5.45 / 5.44 / 5.54 / 5.90 / 5.71 | 8.88 / 9.72 / 8.99 / 8.97 / 7.74 / 8.61 |
| tag-N dot on card (non-text, needs 3:1) | 3.75 / 3.32 / 3.51 / 3.54 / 4.64 / 4.29 | 6.61 / 9.30 / 8.18 / 8.23 / 6.70 / 6.53 |
| success / warning / danger / info on their -soft | 5.46 / 5.07 / 5.44 / 5.31 | 7.91 / 7.96 / 7.56 / 7.37 |
| line-strong on bg (interactive borders, 3:1) | 3.53 | 3.41 |

Every text pair passes AA (4.5:1). Every mark and border passes 3:1.

Two notes on colour:
- `--success` darkens from #1f7a4d (4.46 on its soft fill) to #1a6b42.
- Colour is never the only signal. Each tag chip also shows the type name, and each status
  badge has an icon and a word.

## 3. Type, spacing, radii, shadows, motion

**Fonts**
- Display: **Bricolage Grotesque**, a variable font on Google Fonts (`opsz` 12–96, weights
  500–800). Self-host the woff2 in `public/fonts/` with `font-display: swap`, because the CSP
  may not allow Google's CDN.
- Body: Inter (unchanged).
- Use display only for h1–h3, the numbers on month and day headers, prices and the hero.
  Never use it in forms or tables.

**Type scale** (major third, 1.25)

| Token use | Size | Line | Weight / face |
| --- | --- | --- | --- |
| Hero h1 | clamp(40px, 6vw, 68px) | 1.02 | 750 display, opsz 96, -0.035em |
| h1 page | clamp(30px, 3.6vw, 40px) | 1.1 | 700 display, -0.025em |
| h2 | 28px | 1.15 | 700 display |
| h3 / card title | 20px | 1.25 | 650 display |
| Body | 16px | 1.6 | 400 Inter |
| Small / meta | 14px | 1.45 | 500 Inter |
| Micro (badge, weekday) | 12px | 1.3 | 600 Inter, 0.04em, uppercase weekdays only |

Use `font-variant-numeric: tabular-nums` for times, dates and prices.

**Spacing:** a 4px base. The steps are 4, 8, 12, 16, 20, 24, 32, 40, 56, 80. Cards use 24px
padding (20px on a phone). Sections on the home page use clamp(56px, 9vw, 112px).

**Radii**

| Radius | Used for |
| --- | --- |
| sm 10 | Inputs and day cells |
| 16 | Cards |
| lg 22 | Booking shell and drawers |
| xl 32 | Hero media and the embed widget |
| pill | Buttons, slots, badges, chips and segmented controls |

**Shadows**
- Cards stay flat: a `--line` border and `--shadow-sm`.
- `--shadow-md` is used on hover for clickable cards only.
- `--shadow-lg` is for popovers, modals and the floating Magic Slot button.

**Motion**
- `--dur-fast` (120ms): colour and border changes.
- `--dur` (200ms) with `--ease-out`: entering slots and changing months (cross-fade plus 6px slide).
- `--dur-slow` (320ms) with `--ease-spring`: the confirmation check pop, which runs once.
- Selection of a slot scales 1 → 1.03 → 1.
- Inside `@media (prefers-reduced-motion: reduce)`, set every transition to opacity only (or
  none), drop transforms and the spring, and show the confirmation check without the pop.
  Write motion inside `@media (prefers-reduced-motion: no-preference)`, as global.css already does.

**Focus:** `outline: 2px solid var(--accent); outline-offset: 2px` on everything.
Selected accent-filled controls get offset 3px, so the ring stays visible around the fill.

## 4. Components

These are class names for `home.css` (public) and `app.css` (dashboard). There is no inline
style anywhere. The tag colour is chosen by a class (`.tag-3`), never by `style`.

**Tag classes:** `.tag-1` … `.tag-6` only set local custom properties:
`.tag-3 { --t: var(--tag-3); --t-soft: var(--tag-3-soft); --t-ink: var(--tag-3-ink); }`.
Components then read `var(--t)`. This keeps hex out of components and makes per-type colour
a single class.

### Month calendar grid (`.cal`)
- **Structure:**
  - A header: the month name in display at 20px, plus prev and next `IconButton`s
    (`aria-label="Previous month"`).
  - A `role="grid"` table with 7 columns: weekday micro labels in `--subtle`, and day cells
    (`<button>` 44×44 minimum, `--radius-sm`).
  - A timezone line under the grid: "Times in Asia/Dhaka · change", in `--muted`.
- **Unavailable:** no fill, `--subtle` text, `aria-disabled="true"`, cursor default. Not struck
  through, which is noisy.
- **Available:** `--cal-available` fill, `--cal-available-ink` text, weight 600. On hover the
  fill becomes `--accent` at 20% via `color-mix` over the soft fill, still built from tokens.
  A tiny row of up to 3 `--t` dots below the number shows which types have openings that day
  (host pages with several types).
- **Selected:** `--cal-selected` fill, `--cal-selected-ink` text, `aria-pressed="true"`
  (or `aria-selected` in the grid). Selection keeps its radius. It does not turn into a circle.
- **Today:** a 2px `--cal-today-ring` inset ring (`box-shadow: inset 0 0 0 2px`, all four
  sides, so it is not a stripe) plus a "Today" label for screen readers. Today can be combined
  with any state.
- **Keyboard:** arrows move by day and week, PageUp and PageDown change month, Home and End
  go to the start or end of the week.

### Time-slot list (`.slots`)
- **Structure:** a day heading in display ("Thursday, 6 Nov"), then a 1-column list (2
  columns at 480px and up) of `<button class="slot">` pills, 48px tall, with tabular time text.
- **Available:** `--card` fill, 1.5px `--slot-border`, `--ink` text. Hover gives a `--hover`
  fill and an `--accent` border.
- **Selected:** the pill splits into two. The time shows in `--accent-soft` with
  `--accent-text`, and a "Next" pill button (`--accent` / `--accent-ink`) slides in next to it
  over `--dur`. This is the Calendly pattern, made rounder.
- **"2 left" (group capacity ≤ 3):** a trailing micro chip "2 left" with `--warning-soft`
  fill and `--warning` text, plus a 4-dot capacity meter in `--t` showing filled and
  outlined seats.
- **Full:** `--slot-full` fill, `--subtle` text, a dashed `--line-strong` border, the label
  "Full", and `aria-disabled`. Only show it when the host enables "show full slots".
- **Empty day:** "No times left on this day. Next opening: Mon 10 Nov →", with a link button.

### Booking summary card (`.booking-summary`)
- The card has a `--line` border and `--radius-lg`.
- **Top:** a host `Avatar` (48px), the host name in `--muted`, and the appointment title in
  display h3.
- **Under the title:** the type chip, a pill with `--t-soft` fill, `--t-ink` text and an 8px
  `--t` dot.
- **Meta list** (`<dl>`): each line is an icon (clock, map-pin or video, calendar, globe) plus
  text.
  - Duration: "45 min".
  - Location: "Google Meet, link after booking" or the address.
  - After a slot is picked: the date and time.
  - Timezone.
- **Price:** shown in display weight 700 at 20px, e.g. "৳1,500" or "$40". A free type shows a
  "Free" chip in `--success-soft`.
- On a phone it collapses into a sticky top summary.

### Guest form (`.guest-form`)
- It uses the existing `.field` look, with inputs at `--radius-sm`, 44px tall, and the
  `--accent-soft` focus halo.
- **Fields:** Name, Email, then the host's invitee questions in order. Required fields are
  marked with "(required)" text, not just an asterisk.
- **Sign-in prompt:** "Have an account? Sign in" as a link row above the form.
- **Paid types:** the primary button reads "Continue to payment · $40". Free types read
  "Confirm booking". The button is full width, a pill, and uses `pending` state labels.
- Errors stay inline (`.field-error`, `aria-describedby`).
- Policy copy ("Free cancellation up to 4 hours before") sits in `--muted` 14px.

### Confirmation screen (`.confirm`)
- A centred card at `--radius-xl`.
- **The check badge:** a 64px circle in `--success-soft` with a `--success` check that pops
  once.
- **Heading:** "You're booked in, Amina!" in display.
- **Body:** the summary card in compact form, then "A confirmation is on its way to
  a@example.com."
- **Buttons:** "Add to calendar" (Google, Outlook, .ics) as a secondary pill group, and
  "Reschedule" and "Cancel" as link buttons.
- **Paid but pending:** the same layout with a warning-soft clock tile and "Finish payment" as
  the primary action.
- **Decoration:** a ring of six tag-colour dots, scattered behind the check like confetti. It
  is a static SVG, `aria-hidden`, and does not animate under reduced motion.

### Status badges (`StatusBadge`)
Badges are pills: 12px text, weight 600, `4px 10px` padding, and an icon in front.

| Status | Fill / text | Icon |
| --- | --- | --- |
| Confirmed | `--success-soft` / `--success` | check-circle |
| Pending payment | `--warning-soft` / `--warning` | clock |
| Cancelled | `--danger-soft` / `--danger` | x-circle |
| No-show | `--surface` / `--muted`, 1px `--line-strong` border | user-x |

The map lives once, as `STATUS_TONES` in the bookings screen.

### Appointment type cards (`.type-card`)
- The card has a `--line` border, `--radius`, and 20px padding. Clicking anywhere on it opens
  the type.
- **Top row:** a 40px icon tile at `--radius-sm`, with a `--t-soft` fill and the icon in
  `--t-ink`. This tile carries the type colour instead of a stripe.
- **Then:** the title (h3), "45 min · Online · 1:1" or "Group · 8 seats" in `--muted`, and
  the price or a Free chip.
- **Footer:** a LIVE / Draft badge, "Copy link", and a ⋯ `Menu`.
- **Standard:** a plain card.
- **Magic Slot:** the same card, with a `--accent-soft` fill on the icon tile and a sparkle
  icon. It also gets a pill "Magic Slot" badge (`--accent-soft` / `--accent-text`) and an
  "Embed code" action. The card border is `--accent` at 1px, so the card is set apart by a
  full border, not a stripe. Only owners and admins see the create option.
- **Hover:** `--shadow-md` and translateY(-2px). Under reduced motion, only the shadow changes.

### Dashboard booking list row (`DataTable`)
| Column | Content |
| --- | --- |
| Invitee | `Person`: avatar or initials, name, email |
| Appointment | 8px `--t` dot, title, and a muted duration |
| When | "Thu 6 Nov, 10:30" plus a muted relative time, tabular |
| Status | `StatusBadge` |
| Paid | Amount, or "Free" in `--muted` |
| Actions | `Menu` (view, reschedule, mark no-show, cancel) |

- Rows are 56px. On hover the row gets a `--hover` fill.
- On a phone the row becomes a card with the dot and title first.
- **Filters:** `SegmentedControl` (Upcoming, Today, This week, This month, Range), then
  `SearchInput`, then type and status `Select`s, all in `.toolbar`.
- **Today view:** group headers by hour in micro text.

### Magic Slot embed widget (`.ms-embed`)
- **Inline mode:** the full booking flow in an `--radius-xl` shell with `--shadow-lg`, in
  three steps (calendar, then slots, then form) at a 360–720px responsive width. The host
  avatar and title sit at the top. The footer reads "Booked with The Calendar Collective" in
  `--subtle` micro text.
- **Floating mode:** a pill button pinned bottom-right ("Book a session", `--accent`) that
  opens the same shell as a dialog.
- **Theme:** the embed follows `prefers-color-scheme`, or a `?theme=light|dark` query that
  sets `data-theme`. The host can pick an accent from the six tags (`?tag=3`), which maps
  `--accent` to `--tag-3-ink` in light and `--tag-3` in dark. That pairing has been checked:
  the text stays on `--accent-ink`, white in light (5.4:1 or more against every tag-ink), and
  a deep ink in dark.
- **Copy-paste snippet screen:** a code block in `--font-mono` on `--surface`, with a "Copy"
  button.

## 5. Home page (`/`)

**Hero**
- Headline (display): "Your calendar, but make it a community."
- Subhead: "Publish your hours, share one link, and let clients, students and teams book
  1:1 or group sessions, free or paid, without the back-and-forth."
- Primary button "Start booking free". Secondary button "See a booking page".
- Visual: a live-looking booking card (calendar plus slots) at `--radius-xl`, with floating
  tag-colour chips ("Coaching", "Pottery class · 3 left", "Office hours") orbiting it, built
  with CSS only.

**Sections**
1. **Logo-free social strip:** "Booked by 2,400 coaches, studios and teachers". Six avatar
   bubbles, each ringed in a tag colour.
2. **How it works:** 3 steps in pill-numbered cards: set your hours, share your link, get
   booked. Each card carries a small illustration in one tag hue.
3. **One link, every kind of session:** a tabbed showcase of 1:1, Group (with seat meter),
   Paid (price chip, checkout) and Free.
4. **Magic Slot:** "Drop a booking button on any site." A split layout with the embed snippet
   on one side and a mock website wearing the floating button on the other.
5. **For hosts:** dashboard preview showing booking rows with dots and badges, reminders,
   no-show tracking and filters.
6. **Colour your week:** an interactive mini month view where each tag lights its days.
   It shows the per-type colour idea directly.
7. **Testimonials:** soft cards with display-face quotes.
8. **FAQ:** a `<details>` accordion with a rounded plus icon.
9. **Closing CTA:** an `--accent-soft` panel at `--radius-xl` with "Open your doors this
   week."

**Tone:** warm second person, short sentences, no jargon ("slots" → "times" for guests).

## 6. Why this beats a generic Calendly clone

- **Colour that carries meaning.** The six-hue palette is part of how the product works, not
  decoration. Hosts give each appointment type an identity, and that identity follows the type
  from the dashboard to the calendar dots to the embed. A host with five offerings can scan
  their week at a glance, which a single-accent clone cannot offer.
- **Personality where it pays off.** The display face, pill shapes and the confirmation moment
  make booking feel like joining something. That fits a "Collective" of coaches and studios.
  Forms, tables and the dashboard stay quiet Inter.
- **Group-first details.** Seat meters, "2 left" urgency chips and Full states are designed
  in from the start, not bolted onto a 1:1 picker.
- **Accessible by construction.** Every pair is measured, colour always has a text or icon
  partner, targets are 44px, and there is full keyboard grid navigation and reduced-motion
  fallbacks.
- **Fits the codebase.** It keeps the existing token names, the existing kit components
  (`Badge`, `Card`, `DataTable`, `Menu`) and tag classes that set custom properties. There
  are no inline styles, no side stripes, and no hex outside `global.css`.
