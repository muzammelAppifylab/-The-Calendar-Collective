import type {Catalogue} from '../translate';

/**
 * A client's emails about something other than a booking: a poll, the waiting list, a visit to rate, a ticket.
 */
export const otherEmails = {
  // The answers of a poll (polls.ts).
  'mail.dear': 'Hello {name},',
  'mail.poll.set.subject': 'The time is set: {title}',
  'mail.poll.set': 'A time was chosen for {title}: {when}.',
  'mail.poll.moved.subject': 'New time: {title}',
  'mail.poll.moved': '{title} moved to a new time: {when}.',
  'mail.poll.cancelled': '{title}, on {when}, was cancelled.',
  'mail.poll.online': 'Online. The joining link is on your page below.',
  'mail.poll.link': 'Online: {link}',
  'mail.poll.later': 'It is online. The host will send you the joining link.',
  'mail.poll.without': 'You said this time doesn’t suit you, so you are not expected.',
  'mail.poll.calendar': 'Your page has a calendar file to add it to your calendar.',

  // The email after a visit, in the site’s own words (ratings.ts).
  'mail.rate.subject': 'How was {title}?',
  'mail.rate': 'Thank you for coming to {title}. How was it?',
  'mail.rate.why': 'It takes a few seconds, and it helps us do better.',
  'mail.rate.open': 'Rate your visit',

  // A payment link, when staff send it (pay-links.ts).
  'mail.greet': 'Hello,',
  'mail.paylink.subject': 'To pay: {title}',
  'mail.paylink': 'Here is the link to pay for {title}. The page shows the amount before you pay.',
} as const satisfies Catalogue;
