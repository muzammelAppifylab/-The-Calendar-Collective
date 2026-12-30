import type {Catalogue} from '../translate';

/**
 * What the server refuses, or says of a field, on the other client pages.
 */
export const otherErrors = {
  // A poll.
  'err.poll.gone': 'This poll does not work any more. Ask for a new link.',
  'err.poll.times': 'Choose from the times offered.',
  'err.poll.blocked': 'You can’t answer this poll online. Contact the host.',
  'err.poll.chosen': 'A time has been chosen already.',
  'err.poll.over': 'This poll takes no more answers.',
  'err.poll.changed': 'The times changed. Reload the page and choose again.',
  'err.poll.other': 'Somebody answered with this address already. To change that answer, use its own link or the browser it was given in.',
  'err.poll.full': 'This poll already has {max} answers, the most it can take.',
  'err.poll.one': 'Choose one time only.',
  'err.poll.again': 'Reload the page and answer again.',

  // A rating.
  'err.rate.none': 'This visit can’t be rated.',
  'err.rate.max': 'At most {max} characters.',
  'err.rate.over': 'This can’t be changed any more. Thank you for telling us.',

  // Paying a link, a package or a ticket.
  'err.sale.link': 'This payment link does not work. Ask for a new one.',
  'err.sale.paid': 'This has been paid already. Nothing more is owed.',
  'err.sale.refunded': 'This was paid and sent back. Ask for a new link.',
  'err.sale.stopped': 'This payment link was stopped. Ask for a new one.',
  'err.sale.expired': 'This payment link has run out. Ask for a new one.',
  'err.sale.reload': 'Reload the page and try again.',
  'err.sale.cant': 'This can’t be paid right now. Try again later, or contact us.',
  'err.sale.one': 'Tickets are paid one at a time here. Choose one, then sign up again for the next.',
  'err.sale.over': 'That payment is over. Start again.',
  'err.sale.package': 'This package isn’t for sale.',
  'err.sale.none': 'No such payment.',
  'err.sale.bought': 'You have just bought this package. Reload the page to see it.',
  'err.sale.members': 'This package is for members only. Become a member first, then buy it.',

  // Talk now, the waiting list, a room.
  'err.talk.gone': 'This page does not work any more. Ask again from the booking page.',
  'err.wait.gone': 'You are not on this waiting list any more.',
  'err.room.gone': 'This room does not exist. Ask for the link again.',
  'err.room.down': 'Meetings aren’t answering. Try again in a minute.',

  // A form that sends people to the right place.
  'err.start.gone': 'No such form.',

  // Signing up for an event, and a ticket.
  'err.event.none': 'No such event.',
  'err.event.ticket': 'This ticket link does not work. Use the whole link, or ask us to send it again.',
  'err.event.choose': 'Choose a ticket.',
  'err.event.many': 'Choose how many.',
  'err.event.soon': 'Sign-up isn’t open yet.',
  'err.event.closed': 'Sign-up is closed.',
  'err.event.over': 'This event is over.',
  'err.event.cancelled': 'This event was cancelled.',
  'err.event.changed': 'These tickets changed. Reload the page and choose again.',
  'err.event.max': 'At most {max} for one person.',
  'err.event.maxField': 'Choose at most {max}.',
  'err.event.waitingYou': 'You have tickets waiting to be paid. If they aren’t paid, they are let go within {minutes} minutes, and you can try again.',
  'err.event.waitingAddress': 'This address has tickets waiting to be paid. If they aren’t paid, they are let go within {minutes} minutes, and you can try again.',
  'err.event.oneYou': 'You have a ticket already. If you can’t find it, contact us.',
  'err.event.oneAddress': 'This address has a ticket already. If you can’t find it, contact us.',
  'err.event.someYou': 'You have {mine} already, and one person can have {max}.',
  'err.event.someAddress': 'This address has {mine} already, and one person can have {max}.',
  'err.event.left': {one: 'Only {count} left. Choose fewer.', other: 'Only {count} left. Choose fewer.'},
  'err.event.full': 'Somebody was faster: there are no seats left for this ticket.',
  'err.event.signIn': 'Sign in or create an account to get a ticket.',
  'err.event.blocked': 'You can’t sign up online. Please contact us instead.',
  'err.event.paid': 'This is paid already. Reload the page to see your ticket.',
  'err.event.free': 'There is nothing to pay.',
  'err.event.letGo': 'These seats aren’t kept for you any more. Sign up again on the event’s page.',
  'err.event.noRoom': 'This ticket doesn’t open a room.',
  'err.event.early': 'It hasn’t started yet. Try again in a minute.',
  'err.event.roomClosed': 'The room closed. The host can open it again.',
  'err.event.roomDown': 'The room isn’t answering. Try again in a minute.',
  'err.event.cantLeave': 'This ticket can’t be given back here. Contact us instead.',
} as const satisfies Catalogue;
