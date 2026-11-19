/**
 * The site's own words: navigation and home copy.
 *
 * Edit freely. The site's NAME and LOGO are not here: they come from the
 * platform (`GET /site-api/site`), so a rename in the dashboard shows
 * up without a Publish. Use `{name}` in any string below for the site name.
 */

/** Search and social basics. The NAME comes from the platform (above). */
export const SITE = {
  /** The site's name when the platform has none to give (local dev, an outage): header, footer, titles. */
  name: 'The Calendar Collective',
  /** One sentence: the meta description of pages that have none of their own. Use `{name}`. */
  description:
    'The Calendar Collective: publish your hours once and let people book a 1:1 or a seat in a group, free or paid, on your own page or any website.',
  /** `en`, `fr`, … : the page language (screen readers, search engines). */
  lang: 'en',
  /**
   * The address search engines should treat as THE address (canonical URLs,
   * sitemap, social cards): set it to the custom domain once the owner has one
   * (`https://www.example.com`, no trailing slash). Empty = the address
   * The platform gives the site (`SITE_URL`, src/lib/seo.ts).
   */
  url: '',
};

export interface NavItem {
  label: string;
  href: string;
  /**
   * `false` for a page rendered on every visit (SSR, like `/book/<slug>/`): it is
   * private (`no-store`), so fetching it ahead would be wasted. Every other
   * item is prerendered and prefetched as soon as the nav is on screen.
   */
  prefetch?: false;
}

/**
 * Top navigation. Every href is a page of THIS site (`/`, `/blog/`,
 * `/dashboard`, `/account/…`) or a section of the home page: plain links.
 */
export const NAV: NavItem[] = [
  {label: 'Home', href: '/'},
  {label: 'How it works', href: '/#how'},
  {label: 'Magic Slot', href: '/#magic-slot'},
  {label: 'Blog', href: '/blog/'},
];

/**
 * The footer (src/layouts/Base.astro): a tagline, then the site's pages laid out as a day of
 * time slots (each a link, in one of the six appointment colours), the account links, and the
 * site name set huge at the bottom. The times are decoration, not data.
 */
export const FOOTER = {
  tagline: 'Make room for the time that matters.',
  body: 'One calm page for every kind of session you offer. Free to start.',
  dayLabel: 'A day with {name}',
  slots: [
    {time: '09:00', label: 'How it works', note: 'Three steps to a full, calm calendar', href: '/#how', tag: 3},
    {time: '10:30', label: 'Magic Slot', note: 'Booking on any website', href: '/#magic-slot', tag: 5},
    {time: '13:00', label: 'Blog', note: 'Stories, guides and updates', href: '/blog/', tag: 1},
  ],
};

/**
 * The home page, top to bottom (`src/pages/index.astro`, styles in `src/styles/home.css`).
 * The words follow docs/design/DESIGN-SYSTEM.md › 7. No invented reviews or numbers: every
 * figure is a real default of the booking platform (src/lib/booking.ts), and the little
 * widgets are illustrations (hidden from screen readers), not data.
 */
export const HOME = {
  hero: {
    eyebrow: 'The Calendar Collective',
    /** The pill above the headline (Cal.com, Crisp): a short "new" note that links to a section. */
    announce: {tag: 'New', label: 'Magic Slot: take bookings on any website', href: '#magic-slot'},
    /** The headline: `before` + the italic flourish (the page's one) + `after`. */
    title: {before: 'Make room for the people who want ', flourish: 'your', after: ' time.'},
    body: 'Publish your hours once. Let clients, students and teams book a 1:1 or a seat in a group, free or paid, and drop a Magic Slot onto any site.',
    /** Guests start as a host; signed-in visitors open the dashboard. */
    guest: {primary: 'Create your booking page'},
    user: {primary: 'Open your dashboard'},
    /**
     * A LIVE appointment's slug to show off: the secondary button becomes
     * "See a live booking page" → `/book/<slug>/`. Empty = "See how it works" (scrolls down).
     */
    demoSlug: '',
    demoLabel: 'See a live booking page',
    howLabel: 'See how it works',
  },
  /** The illustrative booking widget beside the headline (aria-hidden, not data). */
  visual: {
    host: 'Maya Okafor',
    title: 'Coaching session',
    tag: 'Coaching',
    duration: '45 min',
    location: 'Online, link after booking',
    month: 'November',
    day: 'Thursday 12',
    slots: [
      {time: '09:30', left: 0, selected: false},
      {time: '11:00', left: 0, selected: true},
      {time: '14:00', left: 2, selected: false},
      {time: '16:30', left: 0, selected: false},
    ],
    /** A group class peeking out behind the booking panel. */
    group: {title: 'Pottery class', when: 'Sat', date: '14', time: '10:00 – 12:00', seats: 8, taken: 5, price: '€35'},
    /** The note that lands after a booking. */
    confirm: {title: 'Booking confirmed', body: 'Sam booked Thu 11:00', meta: 'Receipt sent'},
    chips: [
      {tag: 1, label: 'Coaching'},
      {tag: 3, label: 'Pottery class · 3 left'},
      {tag: 5, label: 'Office hours'},
    ],
  },
  proof: [
    {figure: '60-day', label: 'booking window, adjustable per appointment'},
    {figure: '4-hour', label: 'minimum notice, so nobody surprises you'},
    {figure: '1 booking', label: 'per email, and no double-booking'},
  ],
  how: {
    eyebrow: 'How it works',
    title: 'Three steps to a *full, calm calendar*',
    steps: [
      {
        title: 'Set your hours',
        body: 'Choose the days and times you take bookings, how long each session runs and the breaks you need around it.',
      },
      {
        title: 'Share a link or a Magic Slot',
        body: 'Send people your booking page, or put a Magic Slot on your own website so they book without leaving it.',
      },
      {
        title: 'Get booked (and paid)',
        body: 'People pick a time in their own time zone. Free sessions confirm at once; paid ones go through checkout first.',
      },
    ],
  },
  kinds: {
    eyebrow: 'Every kind of session',
    title: 'One page for every *kind of time* you offer',
    body: 'Set each kind up once: its length, its seats, its price. People see only the times that are still free.',
    /** The day shown on each card's little booking widget. */
    day: 'Thu 12',
    items: [
      {tag: 1, icon: 'user', title: 'Coaching 1:1', body: 'One person, one time, with a reminder before it starts.', meta: 'Free', times: ['09:30', '11:00', '14:00'], seats: 0, taken: 0},
      {tag: 3, icon: 'users', title: 'Group classes', body: 'Several seats at the same time. People see how many are left.', meta: 'Group', times: ['10:00', '18:30'], seats: 8, taken: 6},
      {tag: 6, icon: 'card', title: 'Paid consultations', body: 'The fee is taken at checkout before the time is confirmed.', meta: 'Paid', times: ['13:00', '15:30'], seats: 0, taken: 0},
      {tag: 4, icon: 'clock', title: 'Office hours', body: 'Short drop-in times for questions, open to whoever needs one.', meta: 'Free', times: ['16:00', '16:15', '16:30'], seats: 0, taken: 0},
    ],
  },
  colour: {
    eyebrow: 'Colour your week',
    title: 'Each kind of session wears *its own colour*',
    body: 'Pick a colour for every appointment type. It follows that type everywhere: on the calendar, in your bookings list, on the embed. A busy week reads at a glance.',
    legend: [
      {tag: 1, label: 'Coaching'},
      {tag: 3, label: 'Pottery class'},
      {tag: 4, label: 'Office hours'},
      {tag: 6, label: 'Consultation'},
    ],
  },
  magic: {
    eyebrow: 'Magic Slot',
    title: 'Your calendar, on *any page.*',
    body: 'Paste one line into your website and a booking widget appears right in the page. Visitors pick a time without ever leaving your site.',
    /** The snippet card: rendered as coloured tokens, so kept in parts. */
    file: 'index.html',
    copied: 'Copied',
    snippet: {href: 'https://your-site/embed/coaching/', text: 'Book a time'},
    points: [
      {icon: 'code', title: 'One line of HTML', body: 'Copy it from your dashboard; paste it anywhere that takes HTML.'},
      {icon: 'calendar', title: 'Inline or floating', body: 'Sit the calendar in your page, or open it from a “Book a time” button.'},
      {icon: 'globe', title: 'Light or dark, by itself', body: 'It follows each visitor’s own light or dark mode.'},
    ],
    /** The six accent presets (`?accent=tag-N`); the buttons restyle the preview beside them. */
    tryLabel: 'Try an accent',
    accents: [
      {tag: 1, label: 'Marigold'},
      {tag: 2, label: 'Fern'},
      {tag: 3, label: 'Lagoon'},
      {tag: 4, label: 'Slate'},
      {tag: 5, label: 'Plum'},
      {tag: 6, label: 'Berry'},
    ],
    defaultAccent: 3,
    site: 'studio.example',
    siteName: 'Clay & Co.',
    badge: 'Magic Slot',
    pill: 'Book a time',
  },
  paid: {
    eyebrow: 'Paid, without the paperwork',
    title: 'Charge for your time without *chasing anyone*',
    body: 'Add a price and checkout opens right on your booking page. The time is held while they pay, then confirmed, with a receipt. Every booking carries a clear status.',
    statuses: [
      {status: 'confirmed', label: 'Confirmed'},
      {status: 'pending', label: 'Pending payment'},
      {status: 'cancelled', label: 'Cancelled'},
      {status: 'no-show', label: 'No-show'},
    ],
  },
  desk: {
    eyebrow: 'The host’s desk',
    title: 'Your day, *in order*',
    body: 'Bookings are grouped by day in your dashboard, with what is about to start marked.',
    points: ['Grouped by day, the next one marked', 'Today, this week or this month', 'No-show or cancel in one click'],
    filters: ['Today', 'This week', 'This month'],
    day: 'Today · Thursday',
    rows: [
      {time: '10:30–11:15', chip: 'In 25 min', name: 'Sam Rivera', tag: 1, appt: 'Coaching 1:1', status: 'confirmed', label: 'Confirmed', paid: 'Free'},
      {time: '13:00–13:30', chip: '', name: 'Priya Shah', tag: 6, appt: 'Consultation', status: 'pending', label: 'Pending payment', paid: 'Paid'},
      {time: '18:30–20:00', chip: '', name: 'Group · 6 of 8', tag: 3, appt: 'Pottery class', status: 'confirmed', label: 'Confirmed', paid: 'Free'},
    ],
  },
  print: {
    eyebrow: 'Small print that matters',
    title: 'The details *people notice*',
    items: [
      {icon: 'bell', title: 'Reminders', body: 'An email before every session, for the guest and, if you like, for you.'},
      {icon: 'globe', title: 'Time zones, detected', body: 'Guests see your hours in their own time zone, worked out by their browser.'},
      {icon: 'calendar', title: 'Cancel and reschedule links', body: 'Every confirmation carries a private link to change the booking, up to 4 hours before.'},
      {icon: 'mail', title: 'One booking per email', body: 'The same person can’t take two places on one appointment by accident.'},
      {icon: 'user', title: 'Guest booking, your call', body: 'Let people book free sessions without an account, or ask everyone to sign in.'},
      {icon: 'sparkles', title: 'Your own thank-you page', body: 'Send people to a page of your choosing once they have booked.'},
    ],
  },
  faq: {
    eyebrow: 'Questions',
    title: 'Questions, *answered*',
    items: [
      {
        q: 'Do the people booking need an account?',
        a: 'Not for free sessions while guest booking is on: they give their name and email. Paid sessions ask them to sign in or create an account first, so the payment and the booking stay together.',
      },
      {
        q: 'How do time zones work?',
        a: 'You set your hours in your own time zone. Each visitor sees the open times in theirs, detected by their browser, and can change it.',
      },
      {
        q: 'Can people cancel or move a booking?',
        a: 'Yes. Their confirmation email has a private link to cancel or pick a new time, up to 4 hours before the start.',
      },
      {
        q: 'Can I run group sessions?',
        a: 'Yes. Give an appointment more than one seat and people book a place until it is full. They see how many seats are left.',
      },
      {
        q: 'What is a Magic Slot?',
        a: 'A booking widget for your own website: copy the snippet from your dashboard, paste it into your page, and people book from there.',
      },
    ],
  },
  cta: {
    eyebrow: 'Free to start',
    title: 'Your hours, *kept beautifully.*',
    body: 'Set up your first booking page in a few minutes, then share the link or drop it into your own site.',
    primary: 'Create your booking page',
    user: 'Open your dashboard',
    secondary: 'See how it works',
  },
};

/** Fill `{name}` with the site's name. */
export function withName(text: string, name: string): string {
  return text.replaceAll('{name}', name);
}
