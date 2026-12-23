import {config} from '../platform/config';
import {signedToken} from './booking-notices';

/**
 * A link made from a row's id and what must still be true of it (`<id>.<token>`): nothing is stored for it, and it stops
 * working when that changes. As "Yes, I'm coming" (attending.ts). Null without the site's secret (a local run).
 */
export const signedRef = async (id: number, message: string): Promise<string | null> => (config.jwtSecret ? `${id}.${(await signedToken(message)).token}` : null);

/** The id a link names, or null when it can't be one. */
export function refId(ref: string): number | null {
  const id = Number(/^(\d{1,10})\.[A-Za-z0-9_-]{43}$/.exec(ref)?.[1]);
  return config.jwtSecret && Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

/** Whether the link was made for this message, compared in constant time. */
export async function refHolds(ref: string, message: string): Promise<boolean> {
  const {token} = await signedToken(message);
  const given = ref.slice(ref.indexOf('.') + 1);
  let different = token.length ^ given.length;
  for (let i = 0; i < token.length; i++) different |= token.charCodeAt(i) ^ (given.charCodeAt(i) || 0);
  return different === 0;
}
