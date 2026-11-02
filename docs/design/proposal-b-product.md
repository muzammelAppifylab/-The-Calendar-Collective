# Proposal B — "Crisp modern product"

Designer B, design mob, Phase 0. One file; tokens below are meant to be pasted into
`src/styles/global.css` (the only place hex lives). Every other snippet uses `var(--…)` only.

## 1. Concept

The Calendar Collective should feel like a precision instrument: time is the product, so times,
dates and capacities are set in a tabular geometric sans on a tight 4px grid, and nothing on the
screen competes with them. One vivid "signal indigo" accent marks exactly one thing per view — the
next action or the chosen slot — while cool, quiet neutrals carry everything else. The guest flow
is calm and spacious; the dashboard is dense and scannable; both are the same system at two
densities.

**Adjectives:** precise, legible, quick.

## 2. Tokens (existing names, light + dark)

Fonts: **Geist** (UI + display) and **Geist Mono** (times in the dashboard, codes, embed snippet),
both on Google Fonts. Load once in `Base.astro`/`App.astro`:
`family=Geist:wght@400..700&family=Geist+Mono:wght@400..600&display=swap` (preconnect both hosts).
Fallback stack keeps Inter/system so nothing breaks offline.

```css
:root {
  color-scheme: light;

  --bg: #ffffff;
  --surface: #f6f7f9;
  --card: #ffffff;
  --ink: #0b0d12;
  --muted: #4a5263;
  --subtle: #646d80;
  --line: #e4e7ec;
  --line-strong: #c9ced8;
  --hover: #eef0f4;

  --accent: #3a4bf2;          /* signal indigo */
  --accent-hover: #2c3bd1;
  --accent-ink: #ffffff;
  --accent-soft: #e7eaff;
  --accent-text: #2a37c2;

  --success: #17734a;   --success-soft: #ddf3e6;
  --warning: #8a5300;   --warning-soft: #fcefd2;
  --danger: #b4231a;    --danger-hover: #931c15;  --danger-soft: #fde6e3;
  --info: #1d5aa6;      --info-soft: #e0ebfa;

  /* new */
  --field-border: #878fa0;     /* input/checkbox/slot outline: 3:1 non-text contrast */
  --focus-ring: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent);
  --slot-bg: var(--card);
  --slot-border: var(--line-strong);
  --slot-text: var(--accent-text);
  --slot-selected-bg: var(--accent);
  --slot-selected-ink: var(--accent-ink);
  --cal-day-available: var(--accent-soft);
  --cal-day-available-ink: var(--accent-text);
  --cal-today-mark: var(--accent);

  --shadow-sm: 0 1px 2px rgb(11 13 18 / 0.05), 0 1px 1px rgb(11 13 18 / 0.04);
  --shadow-md: 0 4px 12px -4px rgb(11 13 18 / 0.10), 0 2px 4px -2px rgb(11 13 18 / 0.06);
  --shadow-lg: 0 18px 40px -12px rgb(11 13 18 / 0.18), 0 4px 10px -4px rgb(11 13 18 / 0.08);
  --overlay: rgb(8 10 16 / 0.48);

  --radius-xs: 4px;    /* new: badges, kbd, calendar today dot box */
  --radius-sm: 6px;
  --radius: 10px;
  --radius-lg: 14px;
  --radius-pill: 999px; /* new: slot chips on mobile, segmented control */

  --font-sans: Geist, Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
  --font-display: var(--font-sans);
  --font-mono: 'Geist Mono', ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace;

  --ease-out: cubic-bezier(0.2, 0.8, 0.2, 1);
  --ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);
  --dur-fast: 120ms;  --dur: 180ms;  --dur-slow: 280ms;
}

/* Same block under :root[data-theme='dark'] AND
   @media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { … } } */
:root[data-theme='dark'] {
  color-scheme: dark;

  --bg: #0a0c10;
  --surface: #0f1218;
  --card: #151922;
  --ink: #eceef3;
  --muted: #a4abba;
  --subtle: #8a92a3;
  --line: #232836;
  --line-strong: #3a4256;
  --hover: #1b2029;

  --accent: #7d8bff;
  --accent-hover: #9aa6ff;
  --accent-ink: #070a1f;
  --accent-soft: #1c2252;
  --accent-text: #aab4ff;

  --success: #5fd197;   --success-soft: #12321f;
  --warning: #f2bc5a;   --warning-soft: #3a2b10;
  --danger: #ff8f86;    --danger-hover: #ffb0a9;  --danger-soft: #3d1916;
  --info: #80b6f4;      --info-soft: #15294a;

  --field-border: #5d6680;

  --shadow-sm: 0 1px 2px rgb(0 0 0 / 0.5);
  --shadow-md: 0 6px 14px -4px rgb(0 0 0 / 0.55);
  --shadow-lg: 0 20px 44px -12px rgb(0 0 0 / 0.7);
  --overlay: rgb(0 0 0 / 0.62);
}
```

The `--slot-*` / `--cal-*` aliases resolve through `var()`, so they flip with the theme for free.

**Contrast (WCAG 2.2, computed):**

| Pair | Light | Dark | Need |
| --- | --- | --- | --- |
| ink on bg / on card | 19.43 / 19.43 | 16.86 / 15.15 | 4.5 |
| ink on surface | 18.13 | — | 4.5 |
| muted on bg / surface (or card) | 7.84 / 7.31 | 8.49 / 7.63 | 4.5 |
| subtle on bg / surface (or card) | 5.20 / 4.85 | — / 5.63 | 4.5 |
| subtle on hover | 4.55 | — | 4.5 |
| accent-ink on accent | 6.05 | 6.54 | 4.5 |
| accent-ink on accent-hover | 7.91 | 8.65 | 4.5 |
| accent-text on bg (card) / on accent-soft | 8.66 / 7.27 | 8.95 / 7.63 | 4.5 |
| ink on accent-soft (selected row) | 16.30 | 12.92 | 4.5 |
| accent as focus ring vs surface / bg | 5.65 | 6.53 | 3.0 |
| field-border vs card | 3.25 | 3.08 | 3.0 |
| success / warning / danger / info on own -soft | 5.03 / 5.55 / 5.51 / 5.69 | 7.36 / 7.90 / 7.06 / 6.85 | 4.5 |

`--line` / `--line-strong` are decorative separators (1.6:1), never the only boundary of a control;
inputs, checkboxes and slot buttons use `--field-border`.

## 3. Type, spacing, radii, shadows, motion

**Type** (Geist, `font-feature-settings: 'ss01', 'cv11'` off by default; numerals always
`font-variant-numeric: tabular-nums` on `.num`, times, prices, dates, table cells).

| Role | Size / line | Weight | Tracking |
| --- | --- | --- | --- |
| Display (home hero) | clamp(40px, 6vw, 68px) / 1.02 | 650 | -0.035em |
| H1 page | 28 / 34 | 650 | -0.02em |
| H2 section | 22 / 28 | 600 | -0.015em |
| H3 card title | 16 / 22 | 600 | -0.01em |
| Body | 15 / 22 (guest) · 14 / 20 (dashboard) | 400 | 0 |
| Small / meta | 13 / 18 | 450 | 0 |
| Micro label (eyebrow, column head) | 11.5 / 16, uppercase | 550 | 0.06em |
| Time slot | 15 / 20 tabular | 550 | -0.005em |
| Big time (confirmation) | 32 / 36 tabular | 600 | -0.02em |

**Spacing:** 4px base. Scale `2 4 8 12 16 20 24 32 40 48 64 96`. Guest pages use 24/32 gutters;
dashboard rows 12px vertical padding (44px row height, 36px "compact" toggle).
Grid: 12 columns, max 1200px marketing, booking page 960px (two panes: 320 summary + 1fr picker).

**Radii:** xs 4 (badges), sm 6 (inputs, slots, day cells), 10 (cards, menus), lg 14 (dialogs,
booking shell, embed), pill for segmented controls. Small, consistent radii read "tool", not "toy".

**Shadows:** flat by default (border `--line`). `--shadow-sm` on cards only when they sit on
`--bg` without a border change; `--shadow-md` for popovers/menus; `--shadow-lg` for drawers,
modals, the floating embed.

**Motion:** `--dur-fast` hover/press color, `--dur` slot select + popover, `--dur-slow` drawer and
step transitions. Easing `--ease-out` for entrances, `--ease-in-out` for layout shifts. Only
`opacity` and `transform` animate (max 8px translate). Selected slot: background swap + the
"Next" button sliding in from 4px. No bounces, no spinners over 400ms without a skeleton.

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important;
    transition-duration: 1ms !important; scroll-behavior: auto !important; }
}
```

## 4. Components

All selectors scoped (`.booking …` on public pages in `home.css`/a new page sheet, `.screen-*` in
`app.css`). Focus: `box-shadow: var(--focus-ring)` on `:focus-visible` everywhere.

### 4.1 Month calendar grid
Structure: `<div class="cal" role="grid" aria-label="November 2026">` → header row (month name
H3 + prev/next `IconButton`s + timezone `Select`), a `row` of 7 weekday micro labels (Mon first by
locale), then 6 rows of `<button class="cal-day" role="gridcell" aria-selected aria-disabled>`.
Arrow keys move by day/week, PageUp/Down by month, Home/End to week bounds.

```css
.cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
.cal-day { aspect-ratio: 1; min-height: 40px; border-radius: var(--radius-sm); border: 0;
  font: 550 15px/1 var(--font-sans); font-variant-numeric: tabular-nums;
  background: transparent; color: var(--subtle); position: relative; }
.cal-day[data-available] { background: var(--cal-day-available); color: var(--cal-day-available-ink); cursor: pointer; }
.cal-day[data-available]:hover { background: var(--accent); color: var(--accent-ink); }
.cal-day[aria-selected='true'] { background: var(--accent); color: var(--accent-ink); }
.cal-day[aria-disabled='true'] { color: var(--subtle); text-decoration: line-through var(--line-strong); cursor: default; }
.cal-day[data-today]::after { content: ''; position: absolute; inset-inline: 40%; bottom: 6px;
  height: 3px; border-radius: var(--radius-pill); background: var(--cal-today-mark); }
.cal-day[data-today][aria-selected='true']::after { background: var(--accent-ink); }
.cal-day[data-outside] { visibility: hidden; }
```
Available = soft fill (shape signal, not only colour: unavailable days are struck through and
announce "No times"). Today = small underline dot, centred (not a side stripe).

### 4.2 Time-slot list
A single column of full-width buttons beside the calendar (stacks below on phones), heading
"Wednesday, Nov 4" + "Times in Asia/Dhaka (change)". Scrolls inside a 420px max-height list.
```css
.slots { display: grid; gap: 8px; }
.slot { display: flex; justify-content: space-between; align-items: center; height: 48px;
  padding: 0 16px; border: 1px solid var(--field-border); border-radius: var(--radius-sm);
  background: var(--slot-bg); color: var(--slot-text); font: 550 15px/1 var(--font-sans);
  font-variant-numeric: tabular-nums; transition: background var(--dur-fast) var(--ease-out); }
.slot:hover { background: var(--accent-soft); border-color: var(--accent); }
.slot[aria-pressed='true'] { background: var(--slot-selected-bg); color: var(--slot-selected-ink); border-color: var(--accent); }
.slot-cap { font: 500 12px/1 var(--font-sans); color: var(--warning); background: var(--warning-soft);
  padding: 3px 6px; border-radius: var(--radius-xs); }          /* "2 left" */
.slot:disabled { color: var(--subtle); background: var(--surface); border-color: var(--line);
  text-decoration: line-through; cursor: not-allowed; }           /* "Full" label kept */
.slot-row { display: grid; grid-template-columns: 1fr auto; gap: 8px; }  /* selected → [time][Next] */
```
States: available (outline), hover (soft), selected (filled + a "Next" primary button appears in
the same row), full (struck + word "Full", kept in place so the grid doesn't jump), capacity
(`2 left` warning chip shown when remaining ≤ 3 on group slots). Times are "9:30" + small "am",
24h by locale. Skeleton: 6 grey 48px bars.

### 4.3 Booking summary card
Left pane (sticky at ≥ 900px): host `Avatar` 40 + name (small, muted) → appointment title (H2) →
a definition list of meta rows, each `icon 16 + text`: duration ("30 min"), location (icon `video`
or `map-pin`, text), price ("৳1,500" / "Free" as an `accent-soft` badge), timezone. Once a slot is
picked a separated block shows "Wed, Nov 4 · 9:30 – 10:00 am" in tabular 16/600 ink.
`.summary { padding: 24px; border-right: 1px solid var(--line); } .summary dl { display: grid; grid-template-columns: 16px 1fr; gap: 10px 10px; color: var(--muted); }`

### 4.4 Guest form
Step 2 in the same right pane (back link "← Pick another time"). Fields: Name, Email, then the
host's `InviteeQuestion`s in order, optional "Add guests". Kit rules: visible labels (13/550 ink),
44px inputs, `border: 1px solid var(--field-border)`, focus ring, errors under the field in
`--danger` with `aria-invalid`/`aria-describedby`, `novalidate`. Footer: policy line in subtle
13px + primary button "Confirm booking" (free) or "Continue to payment · ৳1,500" (paid),
`pending` label "Booking…". Signed-in users see a prefilled read-only identity row instead.

### 4.5 Confirmation screen
Centered card 520px: icon tile (48px, `--success-soft` bg, `check` in `--success`), H1 "You're
booked", then the big tabular time "9:30 am" + date line + timezone, then a 3-row meta list (host,
location/meeting link with copy button, guests). Actions row: "Add to calendar" (secondary,
menu: Google / Outlook / .ics), "Reschedule" and "Cancel" as links (go to manage token page).
"A confirmation is on its way to name@…" in muted. Pending payment variant: icon tile
`--warning-soft`, title "Finish payment to confirm", primary "Pay ৳1,500". If the host set a
redirect URL: show this card 2s with "Taking you back to …" and a skip link.

### 4.6 Status badges
Kit `StatusBadge` (dot + word, 12/550, `--radius-xs`, 22px tall). One map per screen:
```ts
const BOOKING_TONES = {CONFIRMED: 'success', PENDING_PAYMENT: 'warning', CANCELLED: 'neutral', NO_SHOW: 'danger'} as const;
```
```css
.badge { display: inline-flex; gap: 6px; align-items: center; padding: 0 8px; height: 22px;
  border-radius: var(--radius-xs); font: 550 12px/1 var(--font-sans); }
.badge[data-tone='success'] { background: var(--success-soft); color: var(--success); }
.badge[data-tone='warning'] { background: var(--warning-soft); color: var(--warning); }
.badge[data-tone='danger']  { background: var(--danger-soft);  color: var(--danger); }
.badge[data-tone='neutral'] { background: var(--hover); color: var(--muted); }
.badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
```
Labels: Confirmed, Pending payment, Cancelled (also strikes the row's time), No-show.

### 4.7 Appointment type cards (Standard vs Magic Slot)
`RadioCards` in the create wizard, and the list of appointment types. Card: 1px `--line` border,
`--radius`, 20px padding, header row = icon tile (36px, `--radius-sm`) + title + type badge.
- **Standard:** icon tile `--hover` / `--ink`, `calendar` icon, badge neutral "Standard".
- **Magic Slot:** icon tile `--accent-soft` / `--accent-text`, `sparkles` icon, badge accent
  "Magic Slot", plus a footer line "Embeddable · Owner & admin only".
Body: duration · location · price chips (tabular), host avatar stack, status `Live`/`Draft`.
Footer: "Copy link" (secondary sm), "Embed code" (Magic Slot only), `Menu` ⋯. Selected (in
RadioCards) = full 2px accent border via `box-shadow: 0 0 0 1px var(--accent)` + `--accent-soft`
fill on the icon tile; never a side stripe.

### 4.8 Dashboard booking list row
`DataTable` columns, 44px rows, `--line` separators, hover `--hover`:
| When (shrink) | Invitee | Appointment | Status | Paid | ⋯ |
- **When:** two lines, `Mon 4 Nov` (12/500 muted) over `09:30–10:00` in Geist Mono 13/500 ink,
  tabular; a "Today" row gets an accent-soft `Now`/`In 25 min` chip when < 1h away.
- **Invitee:** `Person` (avatar initials, name, email muted). Guests show "+2".
- **Appointment:** title + type mini-badge (Magic Slot accent, Standard none).
- **Status:** `StatusBadge`. **Paid:** "৳1,500" tabular right-aligned or "—".
- **Actions:** `Menu`: View, Reschedule, Mark no-show, Cancel (danger, confirm dialog).
Toolbar above: `SegmentedControl` Upcoming / Today / This week / This month / Range, `SearchInput`,
type + status `Select`s, a density toggle. Groups by day with sticky 11.5px uppercase day headers
("TODAY · 6 BOOKINGS") so the list scans like an agenda. Phone: card rows, time first.

### 4.9 Magic Slot embed widget
Two modes, one component, rendered at `/embed/<slug>/` in an iframe:
- **Inline:** the booking shell without site chrome; 14px radius, 1px `--line`, no shadow, a
  compact header (host avatar + title + duration) and the calendar/slots side by side ≥ 640px,
  stacked below. Footer micro line "Scheduling by The Calendar Collective" (subtle 11.5px).
- **Popup button:** a floating pill (`--accent` / `--accent-ink`, 44px, `--shadow-lg`) "Book a
  time" that opens the inline view in a dialog over `--overlay`.
Host-side: the dashboard Embed screen shows a live preview (light/dark toggle), the snippet in a
Geist Mono 13px code block on `--surface` with a "Copy" button, and options (inline/popup, hide
host, accent override from a fixed list of presets — mapped to tokens, never free hex).
Embed respects `prefers-color-scheme` and an optional `?theme=light|dark`.

## 5. Home page (The Calendar Collective)

1. **Hero** — eyebrow `SCHEDULING, SHARED`; H1 "Every open hour, one clean link."; sub "Publish
   your availability, let people book 1:1 or group slots — free or paid — and drop a Magic Slot
   onto any site." CTAs: "Start booking free" (primary), "See a live booking page" (secondary).
   Right: a real, interactive mini booking widget (calendar + 4 slots, demo data) instead of a
   screenshot; selecting a slot animates the summary card.
2. **Proof strip** — three tabular stats: "60-day booking window", "4-hour minimum notice",
   "0 double-bookings" (one booking per email per appointment).
3. **How it works** — 3 numbered columns (Set hours → Share link or embed → Get booked), each with
   a small UI crop drawn from real components.
4. **Two ways to book** — Standard vs Magic Slot cards (4.7), side by side.
5. **Paid sessions** — price chip + "Continue to payment" button mock; copy on checkout and
   pending-payment protection.
6. **Built for hosts** — dashboard row crop (4.8) with Today/This week filter; reminders, no-show,
   reschedule links.
7. **Embed anywhere** — code snippet block next to the popup pill on a faux site.
8. **FAQ** + closing band "Your calendar, collectively booked." with one CTA.

## 6. Why this beats a generic Calendly clone

- **Time is typeset, not just displayed:** tabular numerals and Geist Mono make slot lists,
  agendas and prices align to the pixel, so scanning 40 bookings or 20 slots is genuinely faster.
- **One accent, one meaning:** indigo only ever means "your choice / next step", so the selected
  slot and the primary action are found instantly; statuses use their own soft tones.
- **Capacity is visible:** "2 left" and "Full (kept in place)" make group slots honest and keep
  the grid stable — Calendly hides this.
- **Two densities, one system:** calm guest flow, information-dense dashboard grouped by day.
- **Accessible by construction:** every pair measured ≥ AA, 3:1 control borders, struck-through
  unavailable days, word + dot badges, full keyboard grid, reduced-motion honoured.
- **Embed that belongs:** Magic Slot inherits light/dark and preset accents, so it looks native on
  the host's site instead of a foreign iframe.
