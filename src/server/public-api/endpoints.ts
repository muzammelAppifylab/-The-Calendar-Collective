import {API_KEY_LIMITS, API_PATH, type ApiReach} from '../../lib/api-keys';
import {BOOKING_FILTERS, BOOKING_LIMITS as L, BOOKING_STATUSES, LOCATION_KINDS} from '../../lib/booking';
import {CONTACT_LIMITS} from '../../lib/contacts';
import type {OperationName} from './operations';

/**
 * Every address of the public API, ONCE: the routes (`v1.ts`) and the OpenAPI file (`openApi`) are both made from this
 * list, so the file can't promise something the site doesn't answer.
 */

type Schema = Record<string, unknown>;
const text = (description: string, over: Schema = {}): Schema => ({type: 'string', description, ...over});
const int = (description: string, over: Schema = {}): Schema => ({type: 'integer', description, ...over});
const nullable = (type: string, description: string, over: Schema = {}): Schema => ({type: [type, 'null'], description, ...over});
const object = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({type: 'object', properties, required});
const list = (items: Schema, description?: string): Schema => ({type: 'array', items, ...(description ? {description} : {})});
const ref = (name: string): Schema => ({$ref: `#/components/schemas/${name}`});

const instant = (description: string) => text(description, {format: 'date-time'});
const timezone = (description: string) => text(description, {examples: ['Europe/London']});
const cursor = nullable('string', 'Send it back as `cursor` for the next page; null on the last page.');

/** What a new booking takes; an assistant's `book` tool takes the same. */
export const NEW_BOOKING = object(
  {
    serviceId: int('The service (`GET /services`).'),
    start: instant('One of the free times of the service (`GET /services/{id}/times`).'),
    timezone: timezone('The client’s time zone, for their emails. UTC when left out.'),
    firstName: text('The client’s first name.', {maxLength: L.firstName}),
    lastName: text('The client’s last name.', {maxLength: L.lastName}),
    email: text('Where the client gets the confirmation. Without one they get no email.', {format: 'email'}),
    phone: text('With its country code, like +44 20 7946 0000. Needed when the host calls the client.'),
    place: int('The `position` of one of the service’s places. The first when left out and there is only one.', {minimum: 0}),
    duration: int('One of the service’s `durations`, in minutes. The first when left out.'),
    hostId: int('One of the service’s `hosts`. Left out: the service decides.'),
    price: text('One of the service’s `prices` (or the price of that length in `lengthPrices`), when it has more than one. Nothing is charged: it is what the client owes.'),
    note: text('A private note for the hosts. The client never sees it.', {maxLength: CONTACT_LIMITS.hostNote}),
  },
  ['serviceId', 'start', 'firstName']
);
export const MOVE = object({start: instant('The new start.'), hostId: int('Hand it to another host. Needs permission to manage every booking.')}, []);
export const CANCEL = object({reason: text('Kept with the booking, and in the client’s email when one is sent.', {maxLength: L.cancelNote}), emailClient: {type: 'boolean', description: '`true` emails the client, `false` tells them nothing about it. Left out: the service’s own setting for cancellation emails decides.'}}, []);

const service = object({id: int('Its id.'), slug: text('Its address on the site: `/book/<slug>/`.'), title: text('Its name.'), paused: {type: 'boolean', description: 'Its bookings are paused, so clients can’t book it now. This API still can: ask the person first.'}, membersOnly: {type: 'boolean', description: 'Clients need a membership to book it themselves. This API can book anybody into it: ask the person first.'}, waitingList: {type: 'boolean', description: 'When it is full, clients can join its waiting list on the site. Who waits is not part of this API.'}, durations: list({type: 'integer'}, 'Minutes, the usual one first.'), places: list(object({position: int('What a booking names it by.'), kind: {type: 'string', enum: [...LOCATION_KINDS]}, value: nullable('string', 'The address, number or link, when it has one.')})), hosts: list(ref('Person'), 'The hosts to choose from; empty when the service decides.'), prices: list({type: 'string'}, 'Empty when it is free.'), lengthPrices: list(object({duration: int('Minutes.'), price: text('Its price key.')}), 'Lengths with a price of their own, instead of `prices`.')});
const booking = {
  id: int('Its id.'),
  status: {type: 'string', enum: [...BOOKING_STATUSES]},
  start: instant('Starts.'),
  end: instant('Ends.'),
  timezone: timezone('The client’s.'),
  service: object({id: int('Its id.'), slug: text('Its address.'), title: text('Its name.')}),
  hosts: list(ref('Person')),
  client: object({name: text('Their name.'), email: nullable('string', 'In full only when the key’s maker may see email addresses; `m•••@example.com` otherwise.')}),
  place: object({kind: {type: 'string', enum: [...LOCATION_KINDS]}, value: nullable('string', 'The address, number or link.')}),
  price: nullable('string', 'What it costs, by its price key; null when free.'),
  cancelledBy: nullable('string', '`invitee`, `host`, `declined`, `payment_failed` and others; null when it isn’t cancelled.'),
  cancelNote: nullable('string', 'The reason that was typed.'),
  refundOwed: {type: 'boolean', description: 'Paid, then cancelled, and not refunded yet.'},
  createdAt: instant('Booked at.'),
} satisfies Record<string, Schema>;
const contact = object({id: text('Its id, like `u12`, `g34` or `c56`. It can change after their next booking: read it fresh.'), name: text('Their name.'), email: nullable('string', 'Masked unless the key’s maker may see email addresses.'), phone: nullable('string', 'Masked the same way.'), company: nullable('string', 'What staff wrote.'), bookings: int('How many.'), lastVisit: nullable('string', 'The latest that has begun.', {format: 'date-time'}), nextVisit: nullable('string', 'The next one.', {format: 'date-time'})});

const SCHEMAS: Record<string, Schema> = {
  Person: object({id: int('Their id.'), name: text('Their name.')}),
  Service: service,
  Time: object({start: instant('Starts.'), end: instant('Ends.'), date: text('The day, in the zone asked for.', {format: 'date'}), time: text('The clock time, in the zone asked for.'), placesLeft: int('Places left at this time.')}),
  Booking: object(booking),
  BookingDetail: object({...booking, answers: list(object({question: text('What was asked.'), answer: text('What they answered.')})), guests: list({type: 'string'}, 'The guests’ addresses, masked like the client’s.'), note: nullable('string', 'The hosts’ private note.')}),
  Contact: contact,
  Problem: object({error: text('A short code that doesn’t change.'), message: text('What went wrong, in words.'), fields: {type: 'object', additionalProperties: {type: 'string'}, description: 'What is wrong with each field.'}}, ['error', 'message']),
};

export interface Endpoint {
  method: 'get' | 'post' | 'delete';
  /** Hono's way of writing it: `/bookings/:id`. */
  path: string;
  operation: OperationName;
  reach: ApiReach;
  summary: string;
  description?: string;
  query?: Record<string, Schema & {required?: boolean}>;
  body?: Schema;
  /** Needs an `Idempotency-Key` header. */
  once?: true;
  status?: 201;
  answer: Schema;
}

const range = {from: text('The first day.', {format: 'date'}), to: text('The last day.', {format: 'date'})};

export const ENDPOINTS: Endpoint[] = [
  {method: 'get', path: '/services', operation: 'listServices', reach: 'read', summary: 'List services', description: 'The live services the key’s maker may book clients into, by title, at most 100 (`more`: there are others).', answer: object({items: list(ref('Service')), more: {type: 'boolean'}})},
  {method: 'get', path: '/services/:id', operation: 'getService', reach: 'read', summary: 'Read one service', answer: object({service: ref('Service')})},
  {
    method: 'get',
    path: '/services/:id/times',
    operation: 'listTimes',
    reach: 'read',
    summary: 'Free times of a service',
    description: `At most ${L.slotRangeDays} days at a time. As in the dashboard, the notice and booking window that clients have don’t apply.`,
    query: {from: {...range.from, required: true}, to: {...range.to, required: true}, timezone: timezone('The zone the days are in. UTC when left out.'), duration: int('One of the service’s `durations`.'), hostId: int('Only this host’s times.')},
    answer: object({timezone: text('The zone the days are in.'), times: list(ref('Time'))}),
  },
  {
    method: 'get',
    path: '/bookings',
    operation: 'listBookings',
    reach: 'read',
    summary: 'List bookings',
    query: {
      period: {type: 'string', enum: [...BOOKING_FILTERS], description: '`upcoming` when left out. With `range`, send `from` and `to`. `past` and `all` come newest first.'},
      ...range,
      timezone: timezone('The zone of `today`, `week`, `month` and `range`. UTC when left out.'),
      status: {type: 'string', enum: [...BOOKING_STATUSES]},
      serviceId: int('Only this service.'),
      hostId: int('Only this host.'),
      search: text('Part of the client’s name (or address, when the key’s maker may see addresses).', {maxLength: 80}),
      cursor: text('From the page before.'),
    },
    answer: object({items: list(ref('Booking')), nextCursor: cursor}),
  },
  {method: 'get', path: '/bookings/:id', operation: 'getBooking', reach: 'read', summary: 'Read one booking', answer: object({booking: ref('BookingDetail')})},
  {method: 'post', path: '/bookings', operation: 'createBooking', reach: 'book', once: true, status: 201, summary: 'Book for a client', description: 'As "New booking" in the dashboard: confirmed at once, nothing is charged, and the client gets the usual confirmation when they have an email address. The same `Idempotency-Key` with the same details never books twice.', body: NEW_BOOKING, answer: object({booking: ref('BookingDetail')})},
  {method: 'post', path: '/bookings/:id/move', operation: 'moveBooking', reach: 'book', summary: 'Move a booking', description: 'To another time, another host, or both. The client is told.', body: MOVE, answer: object({booking: ref('BookingDetail')})},
  {method: 'post', path: '/bookings/:id/cancel', operation: 'cancelBooking', reach: 'book', summary: 'Cancel a booking', description: 'The client is emailed when the service sends cancellation emails, or as `emailClient` says. A paid one is marked as a refund owed; the refund itself is made with the payment provider.', body: CANCEL, answer: object({booking: ref('BookingDetail')})},
  {method: 'post', path: '/bookings/:id/no-show', operation: 'markNoShow', reach: 'book', summary: 'Mark a no-show', description: 'Once the booking has started.', answer: object({booking: ref('BookingDetail')})},
  {method: 'get', path: '/contacts', operation: 'listContacts', reach: 'all', summary: 'List contacts', query: {search: text('Part of a name.', {maxLength: CONTACT_LIMITS.search}), cursor: text('From the page before.')}, answer: object({items: list(ref('Contact')), nextCursor: cursor})},
  {
    method: 'get',
    path: '/contacts/:id',
    operation: 'getContact',
    reach: 'all',
    summary: 'Read one contact and their bookings',
    query: {cursor: text('From the page before.')},
    answer: object({contact: ref('Contact'), bookings: list(object({id: booking.id, status: booking.status, start: booking.start, end: booking.end, service: object({id: int('Its id.'), title: text('Its name.')})})), nextCursor: cursor}),
  },
  {method: 'post', path: '/contacts/erase', operation: 'eraseByEmail', reach: 'all', summary: 'Erase a client by email address', description: 'As `DELETE /contacts/{id}`, for when you only know the address.', body: object({email: text('Their address.', {format: 'email'})}), answer: object({ok: {type: 'boolean'}, bookings: int('How many bookings their details left.')})},
  {method: 'delete', path: '/contacts/:id', operation: 'eraseContact', reach: 'all', summary: 'Erase a client', description: 'As "Erase details" in the dashboard. There is no undo. Their name, address, phone, answers and notes go; the bookings stay as numbers. Refused (409) while they have a booking to come or a refund owed.', answer: object({ok: {type: 'boolean'}, bookings: int('How many bookings their details left.')})},
];

const REACH_WORDS: Record<ApiReach, string> = {read: 'Any key.', book: 'A key that can book.', all: 'A key that can do everything.'};

/** The OpenAPI 3.1 file. `origin`: this site's own address. */
export function openApi(origin: string): Schema {
  const paths: Record<string, Record<string, Schema>> = {};
  for (const e of ENDPOINTS) {
    const path = e.path.replace(/:(\w+)/g, '{$1}');
    const problem = (description: string): Schema => ({description, content: {'application/json': {schema: ref('Problem')}}});
    const parameters: Schema[] = [
      ...[...e.path.matchAll(/:(\w+)/g)].map(([, name]) => ({name, in: 'path', required: true, schema: {type: e.path.startsWith('/contacts') ? 'string' : 'integer'}})),
      ...Object.entries(e.query ?? {}).map(([name, {required, description, ...schema}]) => ({name, in: 'query', required: required === true, ...(description ? {description} : {}), schema})),
      ...(e.once ? [{name: 'Idempotency-Key', in: 'header', required: true, description: 'A new one per booking, the same one on every retry of it.', schema: {type: 'string', pattern: '^[A-Za-z0-9_-]{16,64}$'}}] : []),
    ];
    (paths[path] ??= {})[e.method] = {
      operationId: e.operation,
      summary: e.summary,
      description: [e.description, REACH_WORDS[e.reach]].filter(Boolean).join(' '),
      ...(parameters.length ? {parameters} : {}),
      ...(e.body ? {requestBody: {required: Boolean((e.body.required as string[]).length), content: {'application/json': {schema: e.body}}}} : {}),
      responses: {
        [String(e.status ?? 200)]: {description: 'OK', content: {'application/json': {schema: e.answer}}},
        '401': problem('The key is missing, wrong, expired or removed.'),
        '403': problem('The key, or the person who made it, may not do this.'),
        ...(e.path.includes(':') ? {'404': problem('No such record, or not one the key’s maker may see.')} : {}),
        ...(e.method !== 'get' ? {'409': problem('It can’t be done now: the time was taken, or the booking is over.')} : {}),
        ...(e.query || e.body ? {'422': problem('Something in the request is wrong: see `fields`.')} : {}),
        '429': problem('Too many calls: wait for `Retry-After` seconds.'),
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {title: 'Booking API', version: '1', description: `Read and make bookings with a key from the dashboard (Webhooks and API). A key acts as the person who made it. At most ${API_KEY_LIMITS.perMinute} calls a minute per key.`},
    servers: [{url: `${origin}${API_PATH}`}],
    security: [{key: []}, {keyHeader: []}],
    paths,
    components: {securitySchemes: {key: {type: 'http', scheme: 'bearer'}, keyHeader: {type: 'apiKey', in: 'header', name: 'X-API-Key'}}, schemas: SCHEMAS},
  };
}
