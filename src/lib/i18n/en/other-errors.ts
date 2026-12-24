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
  'err.poll.other': 'Somebody answered with this address already. To change that answer, use the browser it was given in.',
  'err.poll.full': 'This poll already has {max} answers, the most it can take.',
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

  // Talk now, the waiting list, a room.
  'err.talk.gone': 'This page does not work any more. Ask again from the booking page.',
  'err.wait.gone': 'You are not on this waiting list any more.',
  'err.room.gone': 'This room does not exist. Ask for the link again.',
  'err.room.down': 'Meetings aren’t answering. Try again in a minute.',

  // A form that sends people to the right place.
  'err.start.gone': 'No such form.',
} as const satisfies Catalogue;
