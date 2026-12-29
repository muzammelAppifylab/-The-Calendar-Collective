import {OWNER_EMAIL_DOMAIN} from '../platform/auth/owner';
import {SOURCE} from '../lib/i18n/languages';
import type {Say} from '../lib/i18n/translate';
import type {PrismaClient} from '../platform/db';

/**
 * The site owner signs in through the platform, so their account has a placeholder address nothing can reach
 * (`owner-…@owner.invalid`) and, until they change it, the name "Site owner". When they host, their booking emails go
 * to the address they gave in Booking settings (`owner_email`), else to the business's contact address.
 */
const isPlaceholder = (email: string) => email.endsWith(`@${OWNER_EMAIL_DOMAIN}`);

const PLACEHOLDER_NAME = 'Site owner';

/** A host's name as a client may read it: null while the owner hasn't given theirs. */
export const hostNameFor = (name: string | null | undefined): string | null => (name && name !== PLACEHOLDER_NAME ? name : null);

/** "Ana", "Ana and Ben", "Ana, Ben and Chris"; `t`: as a client's language joins them. */
export const joinNames = (list: string[], t?: Pick<Say, 'lang' | 'tag'>): string =>
  t && t.lang !== SOURCE ? new Intl.ListFormat(t.tag).format(list) : (list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** The address the site owner gave for their own emails, else the business's; `''` when there is none yet. */
export async function ownerAddress(db: Pick<PrismaClient, 'platformSetting'>): Promise<string> {
  const row = await db.platformSetting.findUnique({where: {id: 1}, select: {ownerEmail: true, contactEmail: true}});
  return row?.ownerEmail ?? row?.contactEmail ?? '';
}

/** The signed-in person's own address; the owner's account has none (`viewer.email` is empty), so theirs is the one above. */
export const myAddress = async (db: Pick<PrismaClient, 'platformSetting'>, viewer: {email: string | null}): Promise<string> => viewer.email || (await ownerAddress(db));

/**
 * These people, with the owner's placeholder address replaced by one that reaches them; `''` when there is none yet
 * (an email to nobody is skipped). One small read, and only when the owner is among them.
 */
export async function withOwnerAddress<T extends {email: string}>(db: Pick<PrismaClient, 'platformSetting'>, people: T[]): Promise<T[]> {
  if (!people.some(p => isPlaceholder(p.email))) return people;
  const email = await ownerAddress(db);
  return people.map(p => (isPlaceholder(p.email) ? {...p, email} : p));
}
