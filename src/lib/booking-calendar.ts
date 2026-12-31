/**
 * BROWSER: "Add to calendar" links for a confirmed booking (Google, Outlook, an .ics file).
 * Only the appointment's title, times, place and host name go into them: never the
 * guest's email or answers.
 */

export interface CalendarEvent {
  title: string;
  /** ISO instants (UTC). */
  start: string;
  end: string;
  location: string;
  details: string;
}

/** `20261106T103000Z` */
const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** RFC 5545 text: escape \ ; , and new lines. */
const icsText = (value: string) => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** `times`: every time of a repeat, all in the file; the Google and Outlook links hold the event's own only. */
export function calendarLinks(event: CalendarEvent, times: readonly Pick<CalendarEvent, 'start' | 'end'>[] = [event]): {google: string; outlook: string; ics: string} {
  const google = new URL('https://calendar.google.com/calendar/render');
  google.search = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${stamp(event.start)}/${stamp(event.end)}`,
    details: event.details,
    location: event.location,
  }).toString();

  const outlook = new URL('https://outlook.live.com/calendar/0/deeplink/compose');
  outlook.search = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: event.title,
    startdt: new Date(event.start).toISOString(),
    enddt: new Date(event.end).toISOString(),
    body: event.details,
    location: event.location,
  }).toString();

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//The Calendar Collective//Booking//EN',
    ...times.flatMap(({start, end}) => [
      'BEGIN:VEVENT',
      `UID:${stamp(start)}-${Math.random().toString(36).slice(2)}@calendar-collective`,
      `DTSTAMP:${stamp(new Date().toISOString())}`,
      `DTSTART:${stamp(start)}`,
      `DTEND:${stamp(end)}`,
      `SUMMARY:${icsText(event.title)}`,
      event.location ? `LOCATION:${icsText(event.location)}` : '',
      event.details ? `DESCRIPTION:${icsText(event.details)}` : '',
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
  const file = URL.createObjectURL(new Blob([ics], {type: 'text/calendar;charset=utf-8'}));
  return {google: google.href, outlook: outlook.href, ics: file};
}
