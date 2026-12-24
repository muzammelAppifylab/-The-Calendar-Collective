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
} as const satisfies Catalogue;
