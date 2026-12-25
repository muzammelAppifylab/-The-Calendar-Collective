/**
 * The bigger tools a small business can do without: each shows in the dashboard once the owner turns it on (Booking settings ›
 * More tools). Only the screens: what is public already keeps working while its tool is off. Browser-safe and pure.
 */
export const EXTRAS = ['events', 'polls', 'templates', 'teams', 'routing'] as const;
export type Extra = (typeof EXTRAS)[number];
export const isExtra = (value: unknown): value is Extra => (EXTRAS as readonly unknown[]).includes(value);

/** What each is for, and where it shows once it is on. */
export const EXTRA_WORDS: Record<Extra, {title: string; what: string; where: string}> = {
  events: {title: 'Events', what: 'Classes, talks and workshops with tickets and a sign-up page.', where: 'Appointments › Events'},
  polls: {title: 'Meeting polls', what: 'Propose a few times and let people vote for the best one.', where: 'Appointments › Meeting polls'},
  teams: {title: 'Teams and skills', what: 'For two or more hosts: group them, give a team its own admin, and match clients by skill or language.', where: 'Users › Teams'},
  templates: {title: 'Service templates', what: 'For two or more hosts: make a service once and give each host a copy.', where: 'Appointments › Templates'},
  routing: {title: 'Question forms', what: 'For several services: ask a few questions first, then send the client to the right one.', where: 'Appointments › Forms'},
};
