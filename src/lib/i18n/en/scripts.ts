import type {Catalogue} from '../translate';

/**
 * What the scripts of the other client pages say (polls, ratings, tickets, forms …), a group per page: a page is sent only the
 * groups its own scripts need (`pageLanguage`). The booking page's are in `browser.ts`.
 */
export const scripts = {
  // Which times suit you (poll-form.ts, polls.ts).
  'poll.canCome': {one: '{count} can come', other: '{count} can come'},
  'poll.save': 'Save my answer',
  'poll.tick': 'Tick the times you can come, or “None of these suit me”.',
  'poll.saved': 'Thank you, your answer is saved. We email you when a time is chosen. You can change it here until then.',
} as const satisfies Catalogue;
