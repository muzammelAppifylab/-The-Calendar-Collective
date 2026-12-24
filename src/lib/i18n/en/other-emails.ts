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

  // The waiting list (waitlist.ts), and a booking somebody didn’t finish (unfinished.ts).
  'mail.wait.subject': 'You are on the waiting list: {title}',
  'mail.wait': 'You are on the waiting list for {title}, from {from} to {until}. We email you when a time opens on these days.',
  'mail.wait.page': 'Open the page below to see your place or to leave the list. If you didn’t ask for this, leave it there.',
  'mail.offer.subject': 'A time opened: {title}',
  'mail.offer': 'A time opened for {title}: {when}.',
  'mail.offer.keep': 'We keep it for you until {until}. Open the page below to book it, or to leave the waiting list. After that it goes to the next person.',
  'mail.unfinished.subject': 'Finish booking {title}?',
  'mail.unfinished': 'You started to book {title} but didn’t finish. Your details are still there: choose a time and it is booked.',
  'mail.unfinished.once': 'This is the only email about it.',
  'mail.unfinished.open': 'Choose a time',
} as const satisfies Catalogue;
