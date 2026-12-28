import type {BookingStatus} from './booking';

/**
 * Contacts and host notes (docs/CALENDLY-PARITY-DESIGN.md step 2.8): the shapes and limits shared by the
 * routes (`src/server/routes/contacts.ts`, `contact-*.ts`), the booking note route and the dashboard. Browser-safe.
 *
 * A contact is one person: a signed-in booker by their account (`u<userId>`), a guest by the address they
 * booked with (`g<bookingId>`: the id of their newest booking the viewer may see, so an address never
 * travels in a URL), or somebody staff added or imported who hasn't booked (`c<contactId>`). A guest who
 * later books signed in is a second row, with the same card (notes, lists, fields).
 */

export const CONTACT_LIMITS = {
  /** Contacts per page, and bookings per page of one contact. */
  page: 25,
  bookingsPage: 25,
  /** The search box: a name (or, with `site:booking:emails`, an address) prefix. */
  search: 80,
  /** A booking's host note. */
  hostNote: 2000,
  name: 60,
  company: 120,
  /** People put on a list in one go. */
  tick: 50,
  /** The owner's own fields, the choices of one, and one answer. */
  fields: 12,
  fieldOptions: 30,
  fieldOption: 100,
  fieldValue: 500,
  lists: 50,
  label: 60,
  /** A note on a contact, notes per page, and the most one contact holds. */
  note: 2000,
  notesPage: 20,
  notes: 1000,
  /** People staff may hold (added or imported). */
  saved: 100_000,
} as const;

/** A contact's handle: `u<userId>`, `g<bookingId>` or `c<contactId>`. */
export const CONTACT_ID_RE = /^[ugc][1-9]\d{0,8}$/;

export interface ContactRow {
  /** `u<userId>` (an account), `g<bookingId>` (a guest, by their newest booking you may see) or `c<contactId>` (hasn't booked). */
  id: string;
  kind: 'user' | 'guest' | 'saved';
  /** What staff wrote, else their newest booking's, else their account's. */
  name: string;
  /** Masked (`m•••@example.com`) without `site:booking:emails`. */
  email: string | null;
  /** What staff wrote, else the number they last gave for "the host calls you"; masked (`•••• 0000`) without `site:booking:emails`. */
  phone: string | null;
  company: string | null;
  /** The viewer's own favourite. */
  favourite: boolean;
  /** The lists they are in (`ContactSetup.lists`). */
  lists: number[];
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

/* ------------------------------- the card: what staff keep about a person ------------------------------- */

export const FIELD_KINDS = ['text', 'number', 'date', 'choice'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface ContactFieldDef {
  id: number;
  name: string;
  kind: FieldKind;
  /** `choice`: what can be picked. */
  options: string[];
}

export interface NamedItem {
  id: number;
  name: string;
}

/** What the Contacts screen needs once: the owner's fields and lists. */
export interface ContactSetup {
  fields: ContactFieldDef[];
  lists: NamedItem[];
}

export interface ContactNote {
  id: number;
  body: string;
  /** Null when their account is gone. */
  author: string | null;
  createdAt: string;
  /** Theirs, or the viewer manages every booking. */
  canDelete: boolean;
}

export interface NotesPage {
  items: ContactNote[];
  nextCursor: string | null;
}

export interface ContactCard {
  /** Null: nothing saved about them yet. */
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  /** Masked without `site:booking:emails`. */
  phone: string | null;
  /** By field id. */
  values: Record<string, string>;
  lists: number[];
  favourite: boolean;
  notes: NotesPage;
  /** The viewer may change the card, write notes and change lists. */
  canEdit: boolean;
}

/** The Contacts list's filter. */
export interface ContactFilter {
  search?: string;
  list?: string;
  company?: string;
  /** `1`: the viewer's favourites. */
  favourites?: string;
}

/** Spaces folded, trimmed. Pure. */
export const cleanLine = (value: unknown): string => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

/** A real day, `YYYY-MM-DD`, from 1900 to 2199. Pure. */
export function isDay(value: string): boolean {
  if (!/^(19|2[01])\d\d-\d\d-\d\d$/.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

/** An answer to one of the owner's fields as it is saved (`''` = empty), or what is wrong with it. Pure. */
export function cleanFieldValue(field: Pick<ContactFieldDef, 'kind' | 'options'>, raw: unknown): {value: string} | {error: string} {
  const text = cleanLine(raw);
  if (!text) return {value: ''};
  if (text.length > CONTACT_LIMITS.fieldValue) return {error: `Use at most ${CONTACT_LIMITS.fieldValue} characters.`};
  if (field.kind === 'number') return /^-?\d{1,12}(\.\d{1,4})?$/.test(text) ? {value: text} : {error: 'Enter a number, like 12 or 12.5.'};
  if (field.kind === 'date') return isDay(text) ? {value: text} : {error: 'Enter a date like 2026-12-31.'};
  if (field.kind === 'choice') {
    const match = field.options.find(option => option.toLowerCase() === text.toLowerCase());
    return match ? {value: match} : {error: 'Choose one of the options.'};
  }
  return {value: text};
}
