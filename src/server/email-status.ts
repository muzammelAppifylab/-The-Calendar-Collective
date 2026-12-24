import {getDb, type PrismaClient} from '../platform/db';

/**
 * The owner is told when booking emails can't go out (`docs/agent/email.md` › Problems to handle: "show the
 * owner"). A send refused for a reason only the owner can fix records it on `platform_settings` (at most one
 * write an hour per problem); the next email that goes clears it. The dashboard shows it
 * (`GET /site-api/booking-settings/email`). Never the platform's message or code: our own words.
 */
export const OWNER_EMAIL_PROBLEMS: Record<string, string> = {
  not_set_up: "Booking emails aren't going out: set up email on this app's Plugins tab in your dashboard.",
  no_emails: "Booking emails aren't going out: your account has no emails left this month. Add emails on the Plugins page.",
  domain_not_verified: "Booking emails aren't going out: finish verifying your sending domain on the Plugins page.",
  paused: 'Email sending is paused for your account. Your dashboard says why.',
  trial_recipient: 'During the free trial, booking emails only reach your own team. They reach customers once your plan is active.',
};

/** This isolate may have recorded a problem (or doesn't know): a sent email clears it. */
let maybeRecorded = true;

/** A send refused with `problem`: kept for the owner when it is theirs to fix. Never throws. */
export async function noteEmailProblem(problem: string): Promise<void> {
  if (!Object.hasOwn(OWNER_EMAIL_PROBLEMS, problem)) return;
  const db = getDb();
  if (!db) return;
  maybeRecorded = true;
  await db.$executeRaw`
    UPDATE "platform_settings" SET "email_problem" = ${problem}, "email_problem_at" = now()
    WHERE "id" = 1 AND ("email_problem" IS DISTINCT FROM ${problem} OR "email_problem_at" < now() - interval '1 hour')`.catch(
    (error: unknown) => console.warn(`[email] problem not recorded (${(error as Error).message.slice(0, 120)})`)
  );
}

/** An email went: the owner's notice goes away. One write at most per isolate until a problem comes back. */
export async function noteEmailSent(): Promise<void> {
  if (!maybeRecorded) return;
  const db = getDb();
  if (!db) return;
  maybeRecorded = false;
  await db.$executeRaw`UPDATE "platform_settings" SET "email_problem" = NULL, "email_problem_at" = NULL WHERE "id" = 1 AND "email_problem" IS NOT NULL`.catch(() => {
    maybeRecorded = true;
  });
}

/** As far as we know: nothing only the owner can fix is holding emails back. Asked before a page promises one. */
export async function emailsGoOut(db: Pick<PrismaClient, 'platformSetting'>): Promise<boolean> {
  return !(await db.platformSetting.findUnique({where: {id: 1}, select: {emailProblem: true}}))?.emailProblem;
}

/** For tests: forget what this isolate knows. */
export function resetEmailStatusForTests(): void {
  maybeRecorded = true;
}
