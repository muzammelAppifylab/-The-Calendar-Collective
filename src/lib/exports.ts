/**
 * CSV exports of the Bookings and Contacts lists and of who comes to an event (docs/CALENDLY-PARITY-DESIGN.md step 2.9): the shapes shared by
 * the route (`src/server/routes/exports.ts`), the job (`src/server/exports.ts`) and the dashboard. Browser-safe.
 */

export const EXPORT_KINDS = ['bookings', 'contacts', 'event'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const EXPORT_LIMITS = {
  /** Rows read per statement. */
  batch: 1000,
  /** The most rows one file holds; a bigger list is cut there (`truncated`): narrow the filter. */
  maxRows: 100_000,
  /** A list this small comes straight to the browser: no job, no file storage. */
  directRows: 2000,
  /** A finished file can be downloaded this long, then it is deleted. */
  keepHours: 24,
} as const;

export type ExportState = 'running' | 'ready' | 'failed' | 'expired';

export interface ExportStatus {
  id: number;
  kind: ExportKind;
  status: ExportState;
  /** Rows in the file (0 while it runs). */
  rows: number;
  /** The list had more than `EXPORT_LIMITS.maxRows` rows (or took too long to read): the file holds the first ones. */
  truncated: boolean;
  fileName: string;
  /** Words for people when it failed. */
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** When a ready file stops being downloadable (and is deleted). */
  expiresAt: string | null;
}

/** `POST /site-api/exports/now`: the whole file, or null when the list is too long for it. */
export interface DirectExport {
  file: {fileName: string; rows: number; csv: string} | null;
}

/** The Bookings list's filter, as `GET /site-api/bookings/admin` takes it. */
export interface BookingsExportFilter {
  when?: string;
  tz?: string;
  from?: string;
  to?: string;
  status?: string;
  type?: string;
  appointmentId?: string;
  hostId?: string;
  needs?: string;
  search?: string;
}

/** `event`: whose list. */
export interface EventExportFilter {
  eventId?: string;
  tz?: string;
}

/** The Contacts list's filter, as `GET /site-api/contacts` takes it. */
export interface ContactsExportFilter {
  search?: string;
  list?: string;
  company?: string;
  favourites?: string;
  /** The zone the file's times are written in. */
  tz?: string;
}
