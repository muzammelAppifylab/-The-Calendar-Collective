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
} as const satisfies Catalogue;
