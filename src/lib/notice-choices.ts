/**
 * What one staff member wants to hear of by email (Your account › Emails). Browser-safe. Everything is on until they turn
 * it off, except the monthly summary. A booking handed to or from them, a new place, and a refund that is owed always come.
 */
export const NOTICE_TOPICS = ['booked', 'moved', 'cancelled', 'request', 'reminder'] as const;
export type NoticeTopic = (typeof NOTICE_TOPICS)[number];

export type NoticeChoices = Record<NoticeTopic, boolean> & {monthly: boolean};

export const ALL_NOTICES: NoticeChoices = {booked: true, moved: true, cancelled: true, request: true, reminder: true, monthly: false};

export const NOTICE_LABELS: Record<keyof NoticeChoices, {title: string; description: string}> = {
  booked: {title: 'New bookings', description: 'Somebody booked you.'},
  moved: {title: 'Moved bookings', description: 'A booking of yours is at another time.'},
  cancelled: {title: 'Cancelled bookings', description: 'Always sent when a refund is owed.'},
  request: {title: 'Requests', description: 'Somebody waits for your yes or no.'},
  reminder: {title: 'Reminders', description: 'Before your bookings start, when the site sends them.'},
  monthly: {title: 'Monthly summary', description: 'On the 1st: last month’s bookings, cancellations and no-shows.'},
};

export interface NoticeChoicesAnswer {
  /** About bookings; null for somebody who has none to hear of. */
  choices: NoticeChoices | null;
  /** The site's news emails, in the owner's words; null when it sends none. */
  news: {on: boolean; text: string} | null;
}
