import type {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import type {Loaded} from './booking-notices';
import {siteLink} from './booking-notices';
import {refHolds, refId, signedRef} from './signed-ref';

/**
 * A tick for news beside an address nobody proved (docs/agent/email.md: a yes is the person's own). Anybody can type anybody's
 * address, so the words wait on the booking (`bookings.news_wording`) and the confirmation that address gets anyway has one
 * more link, `/news/<id>.<token>/`. Opening it changes nothing (mail scanners open every link): only its button is the yes.
 * The link names the address too: it stops working when staff correct it, or when the client is erased.
 */
const message = (id: number, email: string) => `news:${id}:${email.toLowerCase()}`;

/** Keeps the words on what was just booked, unless the address said yes before. */
export async function keepNewsTick(tx: Prisma.TransactionClient, ids: readonly number[], email: string, wording: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE "bookings" SET "news_wording" = ${wording.slice(0, 300)} WHERE "id" = ANY(${ids}::int[])
      AND NOT EXISTS (SELECT 1 FROM "email_consents" WHERE "email" = ${email.trim().toLowerCase()} AND "kind" = 'news' AND "stopped_at" IS NULL)`;
}

/** For the confirmation's links: "Yes, send me news by email", when they ticked it. */
export async function newsLinks({booking, inviteeEmail, news, language: {t}}: Pick<Loaded, 'booking' | 'inviteeEmail' | 'news' | 'language'>): Promise<{label: string; url: string}[]> {
  const ref = news && inviteeEmail ? await signedRef(booking.id, message(booking.id, inviteeEmail)) : null;
  return ref ? [{label: t('mail.news.yes'), url: siteLink(`/news/${ref}/`)}] : [];
}

/** Whose link it is, the words they ticked and the language they booked in, or null. */
export async function newsTickOf(db: Pick<PrismaClient, 'booking' | 'user'>, ref: string): Promise<{email: string; wording: string; language: string | null} | null> {
  const id = refId(ref);
  if (!id) return null;
  const b = await db.booking.findUnique({where: {id}, select: {email: true, userId: true, newsWording: true, locale: true}});
  const email = b?.email ?? (b?.userId ? (await db.user.findUnique({where: {id: b.userId}, select: {email: true}}))?.email : null) ?? '';
  // Made even when there is none: how long the answer takes says nothing.
  const ok = await refHolds(ref, message(id, email));
  return ok && email && b?.newsWording ? {email, wording: b.newsWording, language: b.locale} : null;
}
