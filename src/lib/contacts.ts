import type {BookingStatus} from './booking';

/**
 * Contacts and host notes (docs/CALENDLY-PARITY-DESIGN.md step 2.8): the shapes and limits shared by the
 * route (`src/server/routes/contacts.ts`), the booking note route and the dashboard. Browser-safe.
 *
 * A contact is one person who booked: a signed-in booker by their account (`u<userId>`), a guest by the
 * address they booked with (`g<bookingId>`: the id of their newest booking the viewer may see, so an
 * address never travels in a URL). A guest who later books signed in is a second contact.
 */

export const CONTACT_LIMITS = {
  /** Contacts per page, and bookings per page of one contact. */
  page: 25,
  bookingsPage: 25,
  /** The search box: a name (or, with `site:booking:emails`, an address) prefix. */
  search: 80,
  /** A booking's host note. */
  hostNote: 2000,
} as const;

/** A contact's handle: `u<userId>` or `g<bookingId>`. */
export const CONTACT_ID_RE = /^[ug][1-9]\d{0,9}$/;

export interface ContactRow {
  /** `u<userId>` (an account) or `g<bookingId>` (a guest, by their newest booking you may see). */
  id: string;
  kind: 'user' | 'guest';
  /** From their newest booking, else their account's name. */
  name: string;
  /** Masked (`m•••@example.com`) without `site:booking:emails`. */
  email: string | null;
  /** The number they last gave for "the host calls you"; masked (`•••• 0000`) without `site:booking:emails`. */
  phone: string | null;
  /** Bookings you may see, every status. */
  bookings: number;
  /** The latest start that has come (any status); the next confirmed or unpaid start to come. */
  lastAt: string | null;
  nextAt: string | null;
}

export interface ContactsPage {
  items: ContactRow[];
  /** Pass back as `?cursor=`; null on the last page. */
  nextCursor: string | null;
}

export interface ContactBooking {
  id: number;
  status: BookingStatus;
  startsAt: string;
  endsAt: string;
  appointment: {id: number; title: string};
  /** The booking has a host note (read it in the booking's detail). */
  hasNote: boolean;
}

export interface ContactDetail {
  contact: ContactRow;
  bookings: ContactBooking[];
  /** Pass back as `?cursor=` for older bookings; null when that was all. */
  nextCursor: string | null;
}

/** The note as it is saved: trimmed, line ends as `\n`, empty = none. Pure. */
export function cleanHostNote(value: string): string | null {
  const text = value.replace(/\r\n?/g, '\n').trim();
  return text ? text : null;
}
