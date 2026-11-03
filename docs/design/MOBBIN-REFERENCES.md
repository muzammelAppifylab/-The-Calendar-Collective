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

## 7. Theme refresh: colour, type, header, footer (supersedes the paper/vermilion palette)
References: [Cal.com bookings](https://mobbin.com/screens/24d16d29-3905-4f2e-ac6f-36435e2dddb8),
[Fresha booker](https://mobbin.com/screens/1af27022-7642-40fe-86b7-6c445c78dd69),
[Hotjar booker](https://mobbin.com/screens/3ba92586-773a-400a-a6d2-090d378cc961),
[Riverside scheduled](https://mobbin.com/screens/10e8676d-bffb-4b93-8051-eb037cb4384f),
[Fresha hero](https://mobbin.com/sites/sections/2c510be9-3ea2-47ac-8fb3-18088cc142c4),
[Calendly hero + floating nav](https://mobbin.com/sites/sections/959d4e5e-ecc6-4995-b084-ed17dc74724f),
[Linear hero](https://mobbin.com/sites/sections/b3297fc3-e235-42d0-b693-b826a9aca786),
[Calendly footer](https://mobbin.com/sites/sections/b78f17db-eeb0-4276-bbfa-31d7c0812601),
[Sequence footer](https://mobbin.com/sites/sections/91ab3ff8-d285-4695-8ffd-15c86b43b467).
- **Colour**: white / cool grey neutrals (`--bg #fff`, `--surface #f6f7f9`, ink `#0f1222`) and ONE
  violet-indigo accent (`#5145e5`, dark `#8b83ff`); dark mode is a neutral near-black (`#0b0c10`).
  Every text pair checked at AA (4.5:1, controls 3:1). Tag colours unchanged. Values live in `global.css`.
- **Type**: Inter everywhere; display sizes 650–700 weight with tight tracking (−0.03 to −0.04em).
  The flourish is the accent colour, upright. Fraunces is no longer preloaded.
- **Header**: a floating rounded, frosted bar; text links; "Sign in" plain, "Get started" in dark ink.
- **Home**: centered hero (badge, headline, lede, actions, feature chips), the booking panel below in a
  soft violet glow frame; step cards with numbered tiles; closing CTA as a rounded accent panel.
- **Footer**: one dark rounded panel (both themes): big tagline + CTA, brand blurb, link columns,
  bottom bar with copyright, Sitemap, RSS, Back to top.

## 8. Blog and a unique footer
Blog references: [GitBook](https://mobbin.com/sites/sections/37fb52cf-9d27-4842-94ad-b49f6ea836c2),
[Linear](https://mobbin.com/sites/sections/32351256-278b-4627-b807-8e70534c9d39),
[Twingate](https://mobbin.com/sites/sections/30ac0d65-194c-4b01-807e-ad4bc829ab96),
[Mural](https://mobbin.com/sites/sections/412935b2-603d-435a-84d0-3c390ec95021).
- `/blog/`: centered header (badge, headline, lede), topic filter (segmented chips, a small
  script; hidden without JS), RSS link; the newest post as a wide featured card (words left,
  cover right), the rest as a 3-column card grid (`components/PostCard.astro`, `styles/blog.css`).
  A post without a cover gets a tinted placeholder in its tag's colour.
- `/blog/<slug>/`: "All posts" pill, tag + date + read time, big centered title, author, wide
  rounded cover, a 44rem Inter reading column, a CTA card, "Keep reading" as cards.

Footer references: [Cosmos](https://mobbin.com/sites/sections/277145c1-b152-4185-ba3a-5568988cc33a),
[BAGGU](https://mobbin.com/sites/sections/ddfad441-10db-4949-9baa-299e7e0edeee),
[Zellerfeld](https://mobbin.com/sites/sections/18df6730-6569-49da-9c23-3bee32fbe638).
- Our own twist, on theme: the dark panel sits on a faint calendar grid; the site's pages are a
  **day of time slots** (09:00 How it works …), each in an appointment colour; the site name is set
  huge and cropped at the bottom. Words in `FOOTER` (`src/content/site.ts`).

## 9. Calendly, Cal.com, Crisp review (home page)
References: [Calendly hero](https://mobbin.com/sites/sections/1aecb2bd-9275-46c8-bd6a-ab20e3847941),
[Calendly features](https://mobbin.com/sites/sections/9570fe25-8576-48b8-a118-25c7fd3e9ff2),
[Calendly platform](https://mobbin.com/sites/sections/c4e62478-feca-4e26-b52d-ae0a6d56f212),
[Cal.com app](https://mobbin.com/screens/e56eb43c-983f-49ef-96bb-8794d9cbb16b). Mobbin has no Crisp
pages and no Cal.com marketing pages, so cal.com and crisp.chat were read live.
- **Announcement pill** above the headline, a link with a "New" tag (Cal.com, Crisp, Calendly banner).
- **Hero in one big rounded tinted panel** with a faint plus-grid (Crisp), the booking picture rising
  out of its bottom edge (Calendly); a check-mark reassurance line under the buttons (all three).
- **How it works = 01 / 02 / 03 cards with a small product picture each** (Cal.com: hours, share link,
  booking confirmed).
- **Small print = icon feature cards** in a 3-column grid (Calendly "Easy scheduling ahead").
- Not taken: logo walls, testimonials, "No credit card required" (we have no real reviews or pricing to cite).

## 10. Home: Magic Slot section ("Your calendar, on any page.")
References: [Calendly popup-widget embed dialog](https://mobbin.com/screens/e78321a1-47f1-4ac5-9406-fe265947e5e6),
[Calendly booker with "Powered by" corner tag](https://mobbin.com/screens/ed85d6e0-dfc4-432c-8308-5b5cac2874ee).
- **The snippet as an editor card**: a file tab (`index.html`) and a "Copied" chip in its bar,
  the one line in coloured tokens (tag / attribute / string), not a grey box.
- **Options as three icon rows** (one line of HTML, inline or floating, light or dark), then
  **"Try an accent"**: six real swatch buttons that restyle the preview beside them.
- **The preview is a believable host site** (its own name, nav, copy, photo) with the widget
  outlined by a dashed accent ring and a "Magic Slot" corner tag, so it reads as "the part you
  pasted"; the floating pill sits in its own space below, never over the widget.
