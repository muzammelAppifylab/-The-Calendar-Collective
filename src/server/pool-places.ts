import {Prisma} from '../generated/prisma/client';
import {BOOKING_LIMITS as L, isLocationKind, type LocationKind, normalizePhone, OWN_PLACE_KINDS, type OwnPlaceKind} from '../lib/booking';
import type {StoredLocation} from './locations';
import {safeHttpsUrl} from './routes/appointments';

/**
 * A rotating host's own link, number or address (`appointment_hosts.place_*`): a booking they get meets there instead of
 * at the service's place of the same kind, and one handed to another host takes that host's. The value is copied onto the
 * booking, as every booking's place is, so a later change of the pool never moves a booking.
 */

export type HostPlaces = {placeLink: string | null; placePhone: string | null; placeAddress: string | null};

export const hostPlaceSelect = {placeLink: true, placePhone: true, placeAddress: true} as const;

const isOwnKind = (kind: string | null): kind is OwnPlaceKind => isLocationKind(kind) && (OWN_PLACE_KINDS as readonly LocationKind[]).includes(kind);

/** The kinds of place this host has of their own. */
export const ownKindsOf = (p: HostPlaces): OwnPlaceKind[] => [...(p.placeLink ? (['LINK'] as const) : []), ...(p.placePhone ? (['PHONE_HOST'] as const) : []), ...(p.placeAddress ? (['IN_PERSON'] as const) : [])];

/** `{link?, phone?, address?}` as sent with a host of the pool, checked as a service's places are; a message when one is wrong. */
export function parseHostPlaces(raw: unknown): HostPlaces | {error: string} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof v[key] === 'string' ? (v[key] as string).trim() : '');
  const [link, phone, address] = [text('link'), text('phone'), text('address')];
  const url = link && link.length <= L.url ? safeHttpsUrl(link) : null;
  if (link && !url) return {error: 'A host’s own meeting link must be an https:// link.'};
  const number = phone ? normalizePhone(phone) : null;
  if (phone && !number) return {error: 'Add a host’s own number with its country code, like +44 20 7946 0000.'};
  if (address.length > L.locationText) return {error: `A host’s own address has at most ${L.locationText} characters.`};
  return {placeLink: url || null, placePhone: number || null, placeAddress: address || null};
}

const ownValue = (kind: Prisma.Sql) => Prisma.sql`(CASE ${kind} WHEN 'LINK' THEN ah."place_link" WHEN 'PHONE_HOST' THEN ah."place_phone" WHEN 'IN_PERSON' THEN ah."place_address" END)`;

/** SQL: where a new booking with `hostId` meets: at their own place of the kind chosen, else at `chosen`. */
export const placeWith = (appointmentId: number, hostId: number, chosen: StoredLocation): Prisma.Sql =>
  isOwnKind(chosen.kind)
    ? Prisma.sql`COALESCE((SELECT ${ownValue(Prisma.sql`${chosen.kind}::text`)} FROM "appointment_hosts" ah WHERE ah."appointment_id" = ${appointmentId} AND ah."user_id" = ${hostId}), ${chosen.value})`
    : Prisma.sql`${chosen.value}`;

/**
 * SQL, in an UPDATE of "bookings": where the booking meets once `hostId` has it. Another host than before: at their own
 * place of its kind; without one, where the hosts of this service have their own and it was at one of those, at the
 * service's. The same host, or a service whose hosts have none: as it is.
 */
export const placeAfter = (appointmentId: number, hostId: number): Prisma.Sql => {
  const kind = Prisma.sql`"bookings"."location_kind"`;
  return Prisma.sql`CASE WHEN "host_id" IS DISTINCT FROM ${hostId}::int THEN COALESCE(
      (SELECT ${ownValue(kind)} FROM "appointment_hosts" ah WHERE ah."appointment_id" = ${appointmentId} AND ah."user_id" = ${hostId}),
      (SELECT l."value" FROM "appointment_locations" l
        WHERE l."appointment_id" = ${appointmentId} AND l."kind" = ${kind}
          AND EXISTS (SELECT 1 FROM "appointment_hosts" ah WHERE ah."appointment_id" = ${appointmentId} AND ${ownValue(kind)} IS NOT NULL)
        ORDER BY (l."value" = "bookings"."location_value") DESC NULLS LAST, l."position" LIMIT 1),
      "location_value") ELSE "location_value" END`;
};
