# Mobbin references — refinement pass

Real scheduling products studied on Mobbin to make The Calendar Collective cleaner. The tokens,
fonts and palette in DESIGN-SYSTEM.md stay; this pass changes **layout, density and restraint**.

## 1. Booking page `/book/<slug>/`
References: [Cal.com booker](https://mobbin.com/screens/9ceabcf6-6119-419d-b2fb-e413c27151e4),
[Calendly booker](https://mobbin.com/screens/254dc09b-8dd5-4057-a1e6-261900b61f18),
[Hotjar booker](https://mobbin.com/screens/3ba92586-773a-400a-a6d2-090d378cc961),
[Apollo booker](https://mobbin.com/screens/f287b94c-0d99-4cfb-8f60-6468c8f20ea5).

Takeaways:
- **One panel, three columns** (details | calendar | times), split by hairline dividers, not three
  separate cards. Centered on a quiet `--surface` page, max ~1060px wide. Stacks on phones.
- **Available days = soft filled squares** (`--hover`/`--accent-soft`), no borders; unavailable days
  are plain muted numbers; selected = solid accent; today = small dot under the number. Less ink, faster scan.
- **Times column**: header "Tue 03" + a small 12h/24h segmented toggle (Cal.com); outlined slot
  buttons with a tiny availability dot; scrolls inside a fixed height; selected splits into time + Next.
- **Timezone** lives in the details column as a globe row with a select (Cal.com), not under the grid.
- Details column: host avatar + name, title in display font, then icon rows (duration, location, price, seats).
- Calm type: title ~24px, everything else 14–15px; no heavy section headings inside the panel.

## 2. Confirmation
References: [Calendly](https://mobbin.com/screens/456c3eb2-d9f9-4d08-b419-9776dad6552d),
[Apollo](https://mobbin.com/screens/31e9f0b8-1037-4bcc-a143-dcc579dff44d),
[Maze](https://mobbin.com/screens/dd5c804f-eb14-4836-b6ad-df23308425c6),
[User Interviews](https://mobbin.com/screens/088c9142-6025-444f-b4b0-4b13f8139879).
- Check mark + "You're booked." + one line; then a **details card** (what, who, when, timezone,
  where) with a **date ticket** (month / big day / time range) like Maze; Add to Google / Outlook /
  .ics as small buttons; "Need to change it? use the link in your email" footer row inside the card.
- No faded/half-opacity state after the entrance animation.

## 3. Dashboard — Appointments list
References: [Calendly event types](https://mobbin.com/screens/0fd5b8fa-d3e5-4075-9558-cb2c86668cfd),
[Cal.com event types](https://mobbin.com/screens/54a5cb92-d76f-4b55-9797-925c5feeeeb5).
- One bordered list, rows not cards: title + `/book/slug` muted; a line of **meta chips with icons**
  (30m, Online / In person, Group · 6, Free / price); right side: **Live switch**, Copy link,
  open-in-new, `⋯` menu. Type colour as a small tile/dot on the left (never a side stripe).
- Search field above; empty state with one primary action.

## 4. Dashboard — Bookings
References: [Cal.com bookings](https://mobbin.com/screens/463e79bf-4ff0-46c7-b66a-610e39cbbbf8),
[Time2book schedule](https://mobbin.com/screens/2afe0fd2-b990-47db-a9ee-f054831ec754),
[Riverside scheduled](https://mobbin.com/screens/10e8676d-bffb-4b93-8051-eb037cb4384f).
- **Tabs**: Upcoming · Pending payment · Past · Cancelled (status), then the date-range segmented
  filter (Today / This week / This month / Range) and search on one toolbar line.
- Row: left column date + time range + "Join" link / location; middle title + "with <guest>" +
  answers excerpt; right status badge + compact Cancel / `⋯`. Day group headers stay.

## 5. Dashboard — Availability editor (in the appointment drawer)
References: [Time2book weekly hours](https://mobbin.com/screens/c799549a-f459-497b-a3e8-7ae38a0a702f),
[Calendly availability](https://mobbin.com/screens/9da0fbd3-b4f3-46d1-a56b-3c3f54ff4ec3),
[Mercor availability](https://mobbin.com/screens/d2faf790-3c6f-49f3-80b2-387d528386b6).
- One row per weekday: **switch + day name**, then `09:00 – 17:00` inputs, `+` add range, copy-to
  icon; off days show a muted "Unavailable" pill. "Date-specific hours" below with "+ Add date"
  on the right and a list of date → hours rows with remove ×.

## 6. Home hero
References: [Calendly section](https://mobbin.com/sites/sections/959d4e5e-ecc6-4995-b084-ed17dc74724f),
[Clockwise hero](https://mobbin.com/sites/sections/e1b32404-e015-4c46-8844-9e85c5d3255a).
- Headline left, a **single clean product visual** right inside a soft tinted frame (no stacked
  ghost card peeking out behind it); a short feature list under the headline. More whitespace
  between sections; fewer borders.
