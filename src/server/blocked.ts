import type {PrismaClient} from '../platform/db';

/** Who may not book online (`blocked_clients`): an address, or everyone at a domain. */

/** One indexed read: this address, or its domain, is blocked. */
export async function isBlocked(db: Pick<PrismaClient, 'blockedClient'>, email: string | null | undefined): Promise<boolean> {
  const address = email?.trim().toLowerCase();
  if (!address?.includes('@')) return false;
  const found = await db.blockedClient.findFirst({where: {value: {in: [address, address.slice(address.lastIndexOf('@') + 1)]}}, select: {id: true}});
  return found !== null;
}
