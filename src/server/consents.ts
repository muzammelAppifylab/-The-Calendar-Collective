import type {PrismaClient} from '../platform/db';
import {OWNER_EMAIL_DOMAIN} from '../platform/auth/owner';

/**
 * Yeses to marketing email (`email_consents`, docs/agent/email.md "Consent for marketing"): who, to what, when and to which
 * words. A yes is only ever a tick (or a switch) of the person themselves; adding, importing or booking somebody never is one.
 */
export type ConsentKind = 'news' | 'unfinished';

/** `wording`: the words they ticked, read from the settings by the server, never sent by the browser. */
export async function sayYes(db: Pick<PrismaClient, '$executeRaw'>, input: {email: string; kind: ConsentKind; wording: string; source: 'booking' | 'account'}): Promise<void> {
  const email = input.email.trim().toLowerCase();
  // The site owner's account has no address of its own.
  if (!email || email.endsWith(`@${OWNER_EMAIL_DOMAIN}`)) return;
  // Ticked again: the first yes and its words stay, unless it was stopped meanwhile.
  await db.$executeRaw`
    INSERT INTO "email_consents" AS e ("email", "kind", "wording", "source") VALUES (${email}, ${input.kind}, ${input.wording.slice(0, 300)}, ${input.source})
    ON CONFLICT ("email", "kind") DO UPDATE SET "wording" = excluded."wording", "source" = excluded."source", "said_at" = now(), "stopped_at" = NULL
    WHERE e."stopped_at" IS NOT NULL`;
}

/** Who of these said yes to news and never stopped it (lower-case addresses). */
export async function saidYes(db: Pick<PrismaClient, 'emailConsent'>, emails: readonly string[]): Promise<Set<string>> {
  const asked = [...new Set(emails)];
  if (!asked.length) return new Set();
  const rows = await db.emailConsent.findMany({where: {email: {in: asked}, kind: 'news', stoppedAt: null}, select: {email: true}, take: asked.length});
  return new Set(rows.map(r => r.email));
}

/** They want no more of it (every kind when none is named). */
export async function stopYes(db: Pick<PrismaClient, 'emailConsent'>, email: string, kind?: ConsentKind): Promise<number> {
  const done = await db.emailConsent.updateMany({where: {email: email.trim().toLowerCase(), stoppedAt: null, ...(kind ? {kind} : {})}, data: {stoppedAt: new Date()}});
  return done.count;
}
