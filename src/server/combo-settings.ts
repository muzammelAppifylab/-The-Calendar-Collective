import {COMBOS_MAX} from '../lib/combos';
import type {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';

/** "Can be combined with" in a service's settings: which services of the same host its clients may add (`chains.ts`). */

/** What another service has to be: one host, one client at a time, free. */
export const comboWhere = (hostId: number, except: number) =>
  ({hostId, id: {not: except}, assignment: 'SINGLE', capacity: 1, oneOff: false, prices: {none: {}}, lengthPrices: {none: {}}}) satisfies Prisma.AppointmentWhereInput;

/** The ids sent, each once, in order; undefined = not a list of them. */
export function parseComboIds(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length > COMBOS_MAX || !raw.every(id => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647)) return undefined;
  return [...new Set(raw as number[])];
}

/** Why these can't be combined with service `id` of `hostId`; null = they can. */
export async function comboProblem(db: PrismaClient, ids: readonly number[] | undefined, hostId: number | null, id: number): Promise<string | null> {
  if (!ids?.length) return null;
  const found = hostId ? await db.appointment.count({where: {AND: [comboWhere(hostId, id), {id: {in: [...ids]}}]}}) : 0;
  return found === ids.length ? null : 'Choose free one-to-one services of the same host.';
}

export const comboRows = (ids: readonly number[]) => ids.map((otherId, position) => ({otherId, position}));
export const comboSelect = {select: {otherId: true}, orderBy: {position: 'asc' as const}, take: COMBOS_MAX};
