import {DontRetry} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {sendNotice} from './booking-notices';
import {tieAccounts} from './contact-store';
import {withOwnerAddress} from './owner-address';

/** Emails sent at once, and per run (every 15 minutes). */
const AT_ONCE = 5;
const PER_RUN = 50;

/**
 * Staff's reminders that are due and asked for an email ("call back on Tuesday"), from `booking-cleanup` every 15
 * minutes. Each goes to the staff member's OWN account address (the site owner's: the one they gave in Booking
 * settings; none yet: not sent) and holds what they typed and a link, never the client's name or address.
 *
 * Sent once: the email's key is the reminder's id, and the platform answers "already sent" for a key it has had in
 * the last 24 hours, so two runs at once or a lost write can't send it twice; after 20 hours it is no longer tried
 * (it is still under "To do"). Somebody whose account is off gets none.
 */
export async function sendContactReminders(db: PrismaClient): Promise<number> {
  const due = await db.$queryRaw<{id: number; body: string; email: string}[]>`
    SELECT r."id", r."body", u."email" FROM "contact_reminders" r JOIN "users" u ON u."id" = r."user_id" AND u."status" = 'active'
    WHERE r."by_email" AND r."emailed_at" IS NULL AND r."done_at" IS NULL AND r."due_at" <= now() AND r."due_at" > now() - interval '20 hours'
    ORDER BY r."due_at" LIMIT ${PER_RUN}`;
  if (!due.length) return 0;
  const reachable = await withOwnerAddress(db, due);
  const sent: number[] = [];
  for (let i = 0; i < reachable.length; i += AT_ONCE) {
    const answers = await Promise.all(
      reachable.slice(i, i + AT_ONCE).map(async r => {
        try {
          await sendNotice({
            to: r.email,
            key: `contact-reminder-${r.id}`,
            subject: 'Your reminder',
            text: 'Here is your reminder:\n\n{{reminder}}\n\nIt is under “To do” in your contacts.',
            path: '/dashboard/contacts?tab=todo',
            button: 'See your to-do list',
            template: {ref: 'contact-reminder', variables: {reminder: r.body}},
          });
          return r.id;
        } catch (error) {
          // Email isn't set up, or was refused: trying again won't help. Anything else: the next run.
          return error instanceof DontRetry ? r.id : null;
        }
      })
    );
    sent.push(...answers.filter((id): id is number => id !== null));
  }
  if (sent.length) await db.contactReminder.updateMany({where: {id: {in: sent}}, data: {emailedAt: new Date()}});
  return sent.length;
}

/** The personal things of an account that is gone (accounts are the platform's to delete, so nothing cascades). */
export async function purgeContactLeftovers(db: PrismaClient): Promise<void> {
  await tieAccounts(db);
  await db.$executeRaw`
    WITH f AS (DELETE FROM "contact_favourites" f WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = f."user_id"))
    DELETE FROM "contact_reminders" r WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = r."user_id")
      OR r."done_at" < now() - interval '30 days'`;
}
