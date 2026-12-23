import type {PrismaClient} from '../platform/db';
import {config} from '../platform/config';
import {signedToken} from './booking-notices';

/**
 * Payment links (`/pay/<id>.<token>/`): the token is made from the link's id with the site's secret, so nothing is stored for
 * it and staff can copy the same address again. It opens the payment page and says what it is for; it can't change anything.
 */
const tokenFor = async (id: number) => (await signedToken(`${id}:pay-link`)).token;

/** The link's page; null without the site's secret (a bare local run). */
export const payPath = async (id: number): Promise<string | null> => (config.jwtSecret ? `/pay/${id}.${await tokenFor(id)}/` : null);

export const PAY_REF = /^(\d{1,10})\.([A-Za-z0-9_-]{43})$/;

const same = (a: string, b: string) => {
  let different = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return different === 0;
};

/** The id a signed `<id>.<token>` is for, or null. Checked before the database is asked anything. */
export async function signedId(ref: string, tokenOf: (id: number) => Promise<string>): Promise<number | null> {
  const match = PAY_REF.exec(ref);
  const id = Number(match?.[1]);
  if (!match || !config.jwtSecret || !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return null;
  return same(await tokenOf(id), match[2]!) ? id : null;
}

export async function payLinkOf(db: Pick<PrismaClient, 'payLink' | 'sale'>, ref: string) {
  const id = await signedId(ref, tokenFor);
  if (!id) return null;
  const [link, counts] = await Promise.all([
    db.payLink.findUnique({where: {id}, select: {id: true, title: true, priceKey: true, email: true, reusable: true, validUntil: true, closedAt: true}}),
    db.sale.groupBy({by: ['status'], where: {payLinkId: id, status: {in: ['PAID', 'REFUNDED']}}, _count: {_all: true}}),
  ]);
  const count = (status: string) => counts.find(c => c.status === status)?._count._all ?? 0;
  return link && {...link, paid: count('PAID'), refunded: count('REFUNDED')};
}
