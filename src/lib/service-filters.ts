/** The services list's own filters (`GET /site-api/appointments/manage`, `/dashboard/appointments`). Pure: the server and the screen read the same words. */

/** By length, in minutes, both ends included. Any length a service offers counts. */
export const LENGTH_RANGES = {
  SHORT: {label: 'Up to 30 min', max: 30},
  MEDIUM: {label: '31 to 60 min', min: 31, max: 60},
  LONG: {label: 'Over 60 min', min: 61},
} as const satisfies Record<string, {label: string; min?: number; max?: number}>;
export type LengthFilter = keyof typeof LENGTH_RANGES;

/** By place: any place a service offers counts. Both ways to phone are one choice. */
export const PLACE_FILTERS = {
  IN_PERSON: {label: 'In person', kinds: ['IN_PERSON']},
  PHONE: {label: 'Phone', kinds: ['PHONE_INVITEE', 'PHONE_HOST']},
  ROOM: {label: 'Online meeting (here)', kinds: ['PLATFORM_MEETING']},
  LINK: {label: 'Your meeting link', kinds: ['LINK']},
} as const;
export type PlaceFilter = keyof typeof PLACE_FILTERS;

export const isLengthFilter = (value: unknown): value is LengthFilter => typeof value === 'string' && Object.hasOwn(LENGTH_RANGES, value);
export const isPlaceFilter = (value: unknown): value is PlaceFilter => typeof value === 'string' && Object.hasOwn(PLACE_FILTERS, value);
