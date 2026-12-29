import type {Prisma} from '../generated/prisma/client';
import {BOOKING_LIMITS as L} from '../lib/booking';
import {LENGTH_RANGES, type LengthFilter, PLACE_FILTERS, type PlaceFilter} from '../lib/service-filters';

/** Prisma pieces of the services list's filters. Each may hold an `OR`: put them in an `AND`, next to the viewer's own scope. */

/** Services this host owns, or is one of the hosts of. */
export const ofHost = (hostId: number): Prisma.AppointmentWhereInput => ({OR: [{hostId}, {pool: {some: {userId: hostId}}}]});

/** Services that offer a length in the range: the usual one, or one of the (at most four) in the JSON list. */
export function ofLength(length: LengthFilter): Prisma.AppointmentWhereInput {
  const {min, max}: {min?: number; max?: number} = LENGTH_RANGES[length];
  const range = {...(min ? {gte: min} : {}), ...(max ? {lte: max} : {})};
  return {OR: [{durationMin: range}, ...Array.from({length: L.durationOptions}, (_, i) => ({durationOptions: {path: [String(i)], ...range}}))]};
}

/** Services that offer such a place. One saved before places had rows is read by its old columns, as `legacyLocation` does. */
export function ofPlace(place: PlaceFilter): Prisma.AppointmentWhereInput {
  const rows: Prisma.AppointmentWhereInput = {locations: {some: {kind: {in: [...PLACE_FILTERS[place].kinds]}}}};
  if (place === 'PHONE') return rows;
  const noLink: Prisma.AppointmentWhereInput = {OR: [{meetingUrl: null}, {meetingUrl: ''}]};
  const old: Prisma.AppointmentWhereInput =
    place === 'IN_PERSON' ? {locationKind: 'IN_PERSON'} : {locationKind: {not: 'IN_PERSON'}, ...(place === 'ROOM' ? noLink : {NOT: noLink})};
  return {OR: [rows, {locations: {none: {}}, ...old}]};
}
