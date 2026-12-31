import type {PrismaClient} from '../platform/db';
import {config} from '../platform/config';
import {signedToken} from './booking-notices';

/**
 * "Yes, I'm coming" (`notification_rules.ask_attending`): a client's reminder links to `/book/coming/<id>.<token>/`, a page
 * with one button. The token is made from the booking and its start, so nothing is stored for it, it says nothing about the
 * client, it can't cancel or move anything, and it stops working when the booking moves. Opening the link changes nothing
 * (mail scanners open every link): only the button does.
 */
const tokenFor = async (id: number, startsAt: Date) => (await signedToken(`${id}:coming:${startsAt.getTime()}`)).token;

/** The page's path for this booking at this time; null without the site's secret (a local run). */
export const comingPath = async (id: number, startsAt: Date): Promise<string | null> => (config.jwtSecret ? `/book/coming/${id}.${await tokenFor(id, startsAt)}/` : null);

const select = {id: true, status: true, startsAt: true, endsAt: true, timezone: true, locale: true, attendingAt: true, appointment: {select: {title: true, texts: true, tag: true, allowCancel: true, allowMove: true, cancelCutoffMin: true}}} as const;

/** The booking a link is for, while it is at the time the link was made for; else null. */
export async function comingBooking(db: Pick<PrismaClient, 'booking'>, ref: string) {
  const match = /^(\d{1,10})\.([A-Za-z0-9_-]{43})$/.exec(ref);
  const id = Number(match?.[1]);
  if (!match || !config.jwtSecret || !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return null;
  const row = await db.booking.findUnique({where: {id}, select});
  // Made even for a booking that isn't there: how long the answer takes says nothing about which ids exist.
  const token = await tokenFor(id, row?.startsAt ?? new Date(0));
  let different = 0;
  for (let i = 0; i < token.length; i++) different |= token.charCodeAt(i) ^ match[2]!.charCodeAt(i);
  return row && different === 0 ? row : null;
}
