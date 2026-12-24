import {type ChooseHosts, joinWords} from '../lib/choose-hosts';
import type {Say} from '../lib/i18n/translate';
import type {PrismaClient} from '../platform/db';
import {signedToken} from './booking-notices';
import {english} from './client-language';
import {isPooled, type LiveAppointment} from './routes/appointments';

/**
 * "Clients choose who joins" (a collective service, `appointments.choose_min` / `choose_max`): the client ticks hosts, and
 * from then on the service IS one with exactly those hosts. Everything after (free times, locks, limits, the booking)
 * is a collective one's. A booking made so keeps its own hosts when it moves (`bookings.hosts_chosen`).
 */

/** A host as the public page names them: a short code only this site can make, never their account's id. */
export const publicHostKey = async (appointmentId: number, userId: number): Promise<string> => (await signedToken(`${appointmentId}:${userId}:joins`)).token.slice(0, 16);

/** How many may join, and who there is to choose from; null = the service has every host there. */
export function chooseOf(a: LiveAppointment): ChooseHosts | null {
  if (!isPooled(a) || a.assignment !== 'COLLECTIVE' || a.chosen || !a.chooseMin || !a.chooseMax || a.pool.length < 2) return null;
  const max = Math.min(a.chooseMax, a.pool.length);
  return {min: Math.min(a.chooseMin, max), max, hosts: a.pool.map(p => ({key: p.key ?? '', name: p.name}))};
}

/** The service with only the hosts the client ticked. `keys` null: none sent yet, so the first ones, as the page starts. */
export function withChosen(a: LiveAppointment, keys: readonly string[] | null, t: Say = english): LiveAppointment | {error: string} {
  const choose = chooseOf(a);
  if (!choose) return a;
  return narrowed(a, choose, keys ? new Set(keys) : new Set(choose.hosts.slice(0, choose.min).map(h => h.key)), keys?.length ?? choose.min, p => p.key ?? '', t);
}

/** The same for staff, who name the hosts themselves. */
export function withStaffChoice(a: LiveAppointment, ids: readonly number[] | null): LiveAppointment | {error: string} {
  const choose = chooseOf(a);
  if (!choose) return a;
  const wanted = new Set((ids ?? a.pool!.slice(0, choose.min).map(p => p.userId)).map(String));
  return narrowed(a, choose, wanted, wanted.size, p => String(p.userId), english);
}

function narrowed(a: LiveAppointment, {min, max}: ChooseHosts, wanted: Set<string>, asked: number, keyOf: (p: NonNullable<LiveAppointment['pool']>[number]) => string, t: Say): LiveAppointment | {error: string} {
  if (asked < min || asked > max) return {error: joinWords(min, max, t)};
  const pool = a.pool!.filter(p => wanted.has(keyOf(p)));
  // Somebody who has left meanwhile: chosen again, never quietly left out.
  return pool.length === wanted.size ? {...a, pool, chosen: true} : {error: t('err.hostLeft')};
}

/** A collective booking its client chose the hosts of: the service with those of them who still take bookings; null = none does. */
export async function withOwnHosts(db: PrismaClient, a: LiveAppointment, bookingId: number): Promise<LiveAppointment | null> {
  if (a.assignment !== 'COLLECTIVE' || !isPooled(a)) return a;
  const row = await db.booking.findUnique({where: {id: bookingId}, select: {hostsChosen: true, hosts: {select: {hostId: true}, take: 20}}});
  if (!row?.hostsChosen) return a;
  const pool = a.pool.filter(p => row.hosts.some(h => h.hostId === p.userId));
  return pool.length ? {...a, pool, chosen: true} : null;
}
