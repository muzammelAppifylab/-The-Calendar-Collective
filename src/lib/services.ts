import type {Assignment, LocationKind} from './booking';
import {dateTag} from './i18n/dates';
import type {Say} from './i18n/translate';
import type {LengthPrice} from './prices';
import type {OwnTexts} from './own-texts';

/** The most services `/services/` lists (one page, one query; a business has a handful). */
export const SERVICES_MAX = 200;

/** One service on `/services/` (`GET /site-api/services`): a LIVE, PUBLIC, STANDARD appointment someone can take. */
export interface ServiceListItem {
  slug: string;
  title: string;
  /** Written in the other languages the owner offers (own-texts.ts); only then. */
  texts?: OwnTexts;
  /** Colour tag 1–6; null = the accent. */
  tag: number | null;
  /** The first 200 characters. */
  description: string;
  /** Every duration the client may choose (minutes), the default first. */
  durationOptions: number[];
  locationKinds: LocationKind[];
  capacity: number;
  assignment: Assignment;
  /** SINGLE: its host (empty: none was set); COLLECTIVE: every host who will be there; ROUND_ROBIN: empty (picked when it is booked); FIXED_ROTATING: those who will be there whoever else is. */
  hosts: string[];
  /** Price keys of the payments catalogue, in order; empty = free. */
  priceKeys: string[];
  /** Lengths with a price of their own. */
  lengthPrices: LengthPrice[];
  free: boolean;
  /** Listed, but takes no bookings now. */
  paused: boolean;
  /** Only members can book it. */
  membersOnly: boolean;
}

/**
 * `["Maya", "Sam", "Priya"]` → `Maya, Sam and Priya`; a round-robin service, or one without a host → `One of our team`;
 * with fixed hosts → `Maya and one of our team`.
 */
export function serviceHosts(service: Pick<ServiceListItem, 'assignment' | 'hosts'>, t?: Say): string {
  const {hosts} = service;
  if (service.assignment === 'ROUND_ROBIN' || hosts.length === 0) return t ? t('services.team') : 'One of our team';
  if (service.assignment === 'FIXED_ROTATING') return t ? t('services.andTeam', {names: hosts.join(t('comma'))}) : `${hosts.join(', ')} and one of our team`;
  return new Intl.ListFormat(dateTag(t)).format(hosts);
}
