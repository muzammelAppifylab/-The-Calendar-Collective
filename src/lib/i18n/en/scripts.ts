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

  // How was your visit (rate/[ref].astro).
  'rate.choose': 'Choose how it was.',
  'rate.thanks': 'Thank you for telling us',

  // Paying a link, a package or a ticket (sale-flow.ts), and the question before a checkout (buy-button.ts).
  'sale.failed': 'The payment did not go through. Nothing was charged. Try again.',
  'sale.notHere': 'This way to pay can’t open here. Choose another one, or try again later.',
  'sale.notOpened': 'The payment could not be opened. Try again.',
  'sale.notLoaded': 'The payment window could not be loaded. Check your connection or turn off any content blocker, then try again.',
  'checkout.failed': 'Checkout did not open. Try again.',
  'checkout.offline': 'Checkout did not open. Check your connection and try again.',

  // Waiting for somebody to answer (connect-wait.ts), a place on a waiting list, a room, an address.
  'talk.ready': 'Somebody is ready for you',
  'talk.readyText': 'The meeting opens now. If it doesn’t, press the button.',
  'talk.nobody': 'Nobody could answer just now',
  'talk.nobodyText': 'Sorry about that. Choose a time that suits you instead.',
  'waiting.left': 'You left the waiting list',
  'waiting.leftText': 'We won’t email you about it any more.',
  'address.done': 'This address gets booking emails',
  'news.done': 'You get our news by email from now on',

  // A form that sends people to the right place (start-flow.ts).
  'start.tick': 'Tick this box to go on.',
  'start.sending': 'One moment…',
  'start.failed': 'Something went wrong. Try again.',
  'start.found': 'We found the right place for you. It opens in a new tab.',

  // An event, and a ticket (event-form.ts, events.ts).
  'event.when': '{date}, {from} to {until}',
  'event.days': '{date}, {from} to {last}, {until}',
  'event.yours': 'On your clock: {when}',
  'event.choose': 'Choose a ticket.',
  'event.get': 'Get my ticket',
  'event.pay': 'Go on to pay',
  'event.check': 'Check your email.',
  'event.checkLede': 'If {email} had no ticket for this yet, it has one now. If it already had its tickets, nothing new was added. We’ve emailed the tickets to it either way.',
} as const satisfies Catalogue;
