/**
 * The bigger tools a small business can do without: each shows in the dashboard once the owner turns it on (Settings ›
 * Extra tools). Only the screens: what is public already keeps working while its tool is off. Browser-safe and pure.
 */
export const EXTRAS = ['events', 'polls', 'templates', 'teams', 'routing', 'packages', 'coupons', 'paylinks', 'news', 'webhooks', 'api', 'ownpay'] as const;
export type Extra = (typeof EXTRAS)[number];
export const isExtra = (value: unknown): value is Extra => (EXTRAS as readonly unknown[]).includes(value);

/** What each is for, and where it shows once it is on. */
export const EXTRA_WORDS: Record<Extra, {title: string; what: string; where: string}> = {
  events: {title: 'Events', what: 'Classes, talks and workshops with tickets and a sign-up page.', where: 'Services › Events'},
  polls: {title: 'Meeting polls', what: 'Propose a few times and let people vote for the best one.', where: 'Services › Meeting polls'},
  teams: {title: 'Teams and skills', what: 'For two or more hosts: group them, give a team its own admin, and match clients by skill or language.', where: 'People › Teams'},
  templates: {title: 'Service templates', what: 'For two or more hosts: make a service once and give each host a copy.', where: 'Services › Templates'},
  routing: {title: 'Question forms', what: 'For several services: ask a few questions first, then send the client to the right one.', where: 'Services › Forms'},
  packages: {title: 'Packages', what: 'Clients pay once for several visits, then book them one by one.', where: 'Packages, coupons and links'},
  coupons: {title: 'Coupons', what: 'A code a client types while booking to pay a lower price.', where: 'Packages, coupons and links'},
  paylinks: {title: 'Payment links', what: 'Send somebody a link to pay for something that isn’t a booking.', where: 'Packages, coupons and links'},
  news: {title: 'News emails', what: 'Write to clients who said yes to news. Automatic ones that are on keep going out while this is hidden.', where: 'Emails › News'},
  webhooks: {title: 'Slack and webhooks', what: 'Tell Slack or another tool about each booking. Ones that are on keep sending while this is hidden.', where: 'Webhooks and API'},
  api: {title: 'API keys and AI assistants', what: 'Let your own code or an AI assistant book for you. Keys you made keep working while this is hidden.', where: 'Webhooks and API'},
  ownpay: {title: 'Your own payment account', what: 'Advanced: be paid through your own Ezypay, Stripe or PayPal keys. Most sites use the built-in payments and don’t need this.', where: 'Settings › Payments'},
};
