import type {Catalogue} from '../translate';

/**
 * What the other client pages say, by the server: polls, ratings, paying a link, packages, forms, teams, events and tickets.
 */
export const otherPages = {
  // Which times suit you.
  'poll.label': 'Which times suit you?',
  'poll.meeting': 'Meeting',
  'poll.phone': 'By phone',
  'poll.broken': 'This poll doesn’t work',
  'poll.missing': 'The link may have been cut off, or the poll was deleted. Ask for the link again.',
  'poll.set': 'The time is set: {time}',
  'poll.over': 'The time to answer has passed.',
  'poll.closed': 'This poll is closed. No meeting was made of it.',
  'poll.cancelled': 'This meeting was cancelled.',
  'poll.every': 'Tick every time you can come',
  'poll.zone': 'Times in {zone}.',
  'poll.none': 'None of these suit me',
  'poll.names': 'To tell you which time is chosen. The others see your name, never your address.',
  'poll.private': 'To tell you which time is chosen. The others see neither your name nor your address.',
  'poll.send': 'Send my answer',
  'poll.until': 'You can answer until {time}.',
} as const satisfies Catalogue;
