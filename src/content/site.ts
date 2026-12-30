/**
 * The site's own words: navigation and home copy.
 *
 * Edit freely. The site's NAME and LOGO are not here: they come from the
 * platform (`GET /site-api/site`), so a rename in the dashboard shows
 * up without a Publish. Use `{name}` in any string below for the site name.
 */

import type {Offer} from '../lib/site-menu';

/** Search and social basics. The NAME comes from the platform (above). */
export const SITE = {
  /** The site's name when the platform has none to give (local dev, an outage): header, footer, titles. */
  name: 'The Calendar Collective',
  /** One sentence: the meta description of pages that have none of their own. Use `{name}`. */
  description:
    'Book an appointment with {name}: choose a service, see the times that are open in your own time zone, and pick the one that suits you.',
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
  /** Only while that page has something on it: posts (known when the site is built), or what is on sale (`src/lib/site-menu.ts`). */
  only?: 'posts' | Offer;
}

/**
 * Top navigation. Every href is a page of THIS site (`/`, `/blog/`,
 * `/dashboard`, `/account/…`) or a section of the home page: plain links.
 */
export const NAV: NavItem[] = [
  {label: 'Home', href: '/'},
  {label: 'Book', href: '/services/', prefetch: false},
  {label: 'Events', href: '/events/', prefetch: false, only: 'events'},
  {label: 'Packages', href: '/packages/', prefetch: false, only: 'packages'},
  {label: 'Memberships', href: '/memberships/', prefetch: false, only: 'memberships'},
  {label: 'How it works', href: '/#how'},
  {label: 'Blog', href: '/blog/', only: 'posts'},
];

/** The footer (src/layouts/Base.astro). The home page's has the headline and the button; every other page's just the links. */
export const FOOTER = {
  /** Words in *asterisks* are the serif italic. */
  heading: 'Make room for the *time that matters.*',
  body: 'Choose a service, pick a time that suits you, and it is yours.',
  cta: {label: 'Book an appointment', href: '/services/'},
  links: [
    {label: 'Book an appointment', href: '/services/'},
    {label: 'Events', href: '/events/', only: 'events'},
    {label: 'Packages', href: '/packages/', only: 'packages'},
    {label: 'Memberships', href: '/memberships/', only: 'memberships'},
    {label: 'Find your booking', href: '/book/manage/'},
    {label: 'How it works', href: '/#how'},
    {label: 'Blog', href: '/blog/', only: 'posts'},
  ] as {label: string; href: string; only?: NavItem['only']}[],
};

/**
 * The home page, top to bottom (`src/pages/index.astro`, styles in `src/styles/home.css`). It speaks to
 * the CLIENTS of whoever runs this site: people who came to book, not to set up a booking page. Kept true
 * for any business: every line is something the booking platform does (src/lib/booking.ts). No invented
 * reviews or numbers; the little widgets are illustrations (hidden from screen readers), not data.
 */
export const HOME = {
  hero: {
    /** The headline: `before` + the italic flourish (the page's one) + `after`. */
    title: {before: 'Book a time that suits ', flourish: 'you', after: '.'},
    body: 'Choose a service, see the times that are really open, and pick the one that fits your day. Your confirmation comes by email.',
    /** The one thing this page is for: every service, `/services/`. */
    primary: 'Book an appointment',
    /** Signed-in visitors: their own bookings in the dashboard. */
    user: 'Your bookings',
    /**
     * A LIVE appointment's slug to send guests straight to: the secondary button becomes
     * `demoLabel` → `/book/<slug>/`. Empty = "See how it works" (scrolls down).
     */
    demoSlug: '',
    demoLabel: 'Book a first session',
    howLabel: 'See how it works',
    /** A quiet line under the buttons. */
    points: ['Times in your own time zone', 'Confirmation by email', 'A private link to change your booking'],
  },
  /** The illustrative booking widget beside the headline (aria-hidden, not data). */
  visual: {
    host: 'Maya Okafor',
    title: 'Coaching session',
    tag: 'Coaching',
    duration: '45 min',
    month: 'November',
    day: 'Thursday 12',
    slots: [
      {time: '9:30 AM', left: 0, selected: false},
      {time: '11:00 AM', left: 0, selected: true},
      {time: '2:00 PM', left: 2, selected: false},
      {time: '4:30 PM', left: 0, selected: false},
    ],
    /** A group class peeking out behind the booking panel. */
    group: {title: 'Pottery class', when: 'Sat', date: '14', time: '10:00 AM – 12:00 PM', seats: 8, taken: 5, price: '€35'},
    /** The note that lands after a booking. */
    confirm: {title: 'You’re booked', body: 'Thu 12, 11:00 AM', meta: 'Confirmation sent'},
  },
  proof: [
    {figure: 'Open', label: 'times only: one that is taken is never offered to you'},
    {figure: 'Local', label: 'times, shown in your own time zone'},
    {figure: 'By email', label: 'your confirmation, with a private link to change it'},
  ],
  how: {
    eyebrow: 'How it works',
    title: 'Three steps to *a booked time*',
    steps: [
      {
        title: 'Choose a service',
        body: 'See everything you can book, who it is with, how long it takes and what it costs.',
      },
      {
        title: 'Pick a time',
        body: 'Open days and times are shown in your own time zone. Choose the one that fits your day.',
      },
      {
        title: 'You’re booked',
        body: 'Most bookings are confirmed at once, paid ones after checkout. If the host confirms them first, we email you.',
      },
    ],
    /** The first step's picture: a few services (an illustration, not this site's list). */
    services: [
      {tag: 1, title: 'Coaching session', facts: '45 min · Free'},
      {tag: 3, title: 'Pottery class', facts: '2 h · €35'},
      {tag: 6, title: 'Consultation', facts: '30 min · €50'},
    ],
    times: ['9:30 AM', '11:00 AM', '2:00 PM', '4:30 PM'],
    notes: [
      {icon: 'check', title: 'Booking confirmed', body: 'Coaching session, Thu 11:00 AM'},
      {icon: 'mail', title: 'Check your email', body: 'Your confirmation and calendar file'},
    ],
  },
  kinds: {
    eyebrow: 'Before you book',
    title: 'Know what you are booking *before you book it*',
    body: 'Every service says how it works up front, so there are no surprises on the day.',
    /** The day shown on each card's little booking widget. */
    day: 'Thu 12',
    items: [
      {tag: 1, icon: 'user', title: 'One-to-one', body: 'The time you pick is yours alone: nobody else can book it.', meta: 'Just you', times: ['9:30 AM', '11:00 AM', '2:00 PM'], seats: 0, taken: 0},
      {tag: 3, icon: 'users', title: 'Group sessions', body: 'You book a place, and see how many are left at each time.', meta: 'Group', times: ['10:00 AM', '6:30 PM'], seats: 8, taken: 6},
      {tag: 6, icon: 'card', title: 'Paid services', body: 'The price is shown first. You pay at checkout, and your time is held while you do.', meta: 'Paid', times: ['1:00 PM', '3:30 PM'], seats: 0, taken: 0},
      {tag: 4, icon: 'map-pin', title: 'Where you meet', body: 'In person, by phone or online: it is on the page before you choose.', meta: 'In person or online', times: ['4:00 PM', '4:15 PM', '4:30 PM'], seats: 0, taken: 0},
    ],
  },
  print: {
    eyebrow: 'After you book',
    title: 'The details *are taken care of*',
    items: [
      {icon: 'mail', title: 'A confirmation by email', body: 'The time, the place or how to join, all in one message.'},
      {icon: 'calendar', title: 'In your calendar', body: 'Add the booking to Google Calendar, Outlook or Apple Calendar.'},
      {icon: 'clock', title: 'Plans change', body: 'Use the private link in your confirmation to cancel or pick another time.'},
      {icon: 'globe', title: 'Time zones, worked out', body: 'You see times in your own zone, found by your browser. You can change it.'},
      {icon: 'user', title: 'Your bookings in one place', body: 'Sign in to see the bookings made with your account.'},
      {icon: 'lock', title: 'Your time is held', body: 'While you pay, the time you picked is kept for you for a short while.'},
    ],
  },
  faq: {
    eyebrow: 'Questions',
    title: 'Questions, *answered*',
    items: [
      {
        q: 'Do I need an account to book?',
        a: 'Often not: your name and email are enough. When a service needs an account, its booking page asks you to sign in or create one.',
      },
      {
        q: 'Which time zone are the times in?',
        a: 'Yours. Your browser tells the page where you are, and you can choose another time zone while you pick a time.',
      },
      {
        q: 'Can I cancel or move my booking?',
        a: 'Usually, until a set time before it starts. The booking page says how long before, and your confirmation email has a private link to cancel or pick a new time.',
      },
      {
        q: 'How do I pay?',
        a: 'When a service has a price, you pay at checkout while your time is held. Your booking is confirmed once the payment goes through. Some services let you pay when you come: the booking page says so.',
      },
      {
        q: 'My confirmation has not arrived. What now?',
        a: 'Give it a few minutes and look in your spam folder. Then use “Find your booking” at the bottom of this page: we email you the link again. If you booked with an account, your booking is also in your dashboard, under Your bookings.',
      },
    ],
  },
  cta: {
    eyebrow: 'Ready when you are',
    title: 'Find a time *that works.*',
    body: 'See every service and its open times, and book the one that suits you.',
    secondary: 'See how it works',
  },
};

/** Fill `{name}` with the site's name. */
export function withName(text: string, name: string): string {
  return text.replaceAll('{name}', name);
}
