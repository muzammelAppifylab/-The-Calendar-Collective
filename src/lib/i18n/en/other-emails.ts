import type {Catalogue} from '../translate';

/**
 * A client's emails about something other than a booking: a poll, the waiting list, a visit to rate, a ticket.
 */
export const otherEmails = {
  // The answers of a poll (polls.ts).
  'mail.dear': 'Hi {name},',
  'mail.poll.set.subject': 'The time is set: {title}',
  'mail.poll.set': 'A time was chosen for {title}: {when}.',
  'mail.poll.moved.subject': 'New time: {title}',
  'mail.poll.moved': '{title} moved to a new time: {when}.',
  'mail.poll.cancelled': '{title}, on {when}, was cancelled.',
  'mail.poll.online': 'Online. The joining link is on your page below.',
  'mail.poll.link': 'Online: {link}',
  'mail.poll.without': 'You said this time doesn’t suit you, so you are not expected.',
  'mail.poll.calendar': 'Your page has a calendar file to add it to your calendar.',

  // The email after a visit, in the site’s own words (ratings.ts).
  'mail.rate.subject': 'How was {title}?',
  'mail.rate': 'Thank you for coming to {title}. How was it?',
  'mail.rate.why': 'It takes a few seconds, and it helps us do better.',
  'mail.rate.open': 'Rate your visit',

  // A payment link, when staff send it (pay-links.ts).
  'mail.greet': 'Hi,',
  'mail.paylink.subject': 'To pay: {title}',
  'mail.paylink': 'Here is the link to pay for {title}. The page shows the amount before you pay.',

  // The waiting list (waitlist.ts), and a booking somebody didn’t finish (unfinished.ts).
  'mail.wait.subject': 'You are on the waiting list: {title}',
  'mail.wait': 'You are on the waiting list for {title}, from {from} to {until}. We email you when a time opens on these days.',
  'mail.waitDay': 'You are on the waiting list for {title} on {day}. We email you when a time opens on that day.',
  'mail.wait.page': 'Open the page below to see your place or to leave the list. If you didn’t ask for this, leave it there.',
  'mail.offer.subject': 'A time opened: {title}',
  'mail.offer': 'A time opened for {title}: {when}.',
  'mail.offer.keep': 'We keep it for you until {until}. Open the page below to book it, or to leave the waiting list. After that it goes to the next person.',
  'mail.offer.last': 'This is our last offer: after this we take you off the list. You can join it again on the booking page.',
  'mail.taken.subject': 'That time is taken: {title}',
  'mail.taken': 'We kept {when} for you for {title}, but that time is taken now. We are sorry.',
  'mail.taken.page': 'You are still on the waiting list. Open the page below to see your place or to leave the list.',
  'mail.unfinished.subject': 'Finish booking {title}?',
  'mail.unfinished': 'You started to book {title} but didn’t finish. Your details are still there: choose a time and it is booked.',
  'mail.unfinished.once': 'This is the only email about it.',
  'mail.unfinished.open': 'Choose a time',

  // Somebody’s ticket, and news of the event to everybody who has one (event-notices.ts).
  'mail.ticket.subject': 'Your ticket: {title}',
  'mail.ticket': 'You are coming to {title}.',
  'mail.ticket.kind': 'Ticket: {ticket}',
  'mail.ticket.code': 'Code: {code}',
  'mail.ticket.count': {one: '{kind}, {count} ticket', other: '{kind}, {count} tickets'},
  'mail.ticket.online': 'Online. The way in is on your ticket page.',
  'mail.ticket.door': 'Show the code at the door. The page below has it as a QR code too.',
  'mail.ticket.enter': 'Open the page below when it starts: the way in is there.',
  'mail.ticket.page': 'Your ticket',
  'mail.ticket.file': 'Your ticket: {link}',
  'mail.ticket.off.subject': 'Your ticket was cancelled: {title}',
  'mail.ticket.off': 'Your ticket for {title} on {when} was cancelled.',
  'mail.ticket.refunded': 'What you paid was sent back.',
  'mail.ticket.refund': 'What you paid will be refunded.',
  'mail.ticket.surprise': 'If this is a surprise, contact us.',
  'mail.ticket.late.subject': 'Your payment comes back: {title}',
  'mail.ticket.late': 'Your payment for {title} on {when} came in too late, so we could not give you a ticket.',
  'mail.event.moved.subject': 'New date or place: {title}',
  'mail.event.moved': '{title} has a new date or place.',
  'mail.event.good': 'Your ticket is still good, and its page shows the change. If you can’t come now, contact us.',
  'mail.event.soon.subject': 'Reminder: {title}',
  'mail.event.soon': '{title} is soon. We look forward to seeing you.',
  'mail.event.off.subject': 'Cancelled: {title}',
  'mail.event.off': '{title} on {when} was cancelled. We are sorry.',
  'mail.event.refund': 'If you paid for your ticket, what you paid will be refunded.',
} as const satisfies Catalogue;
