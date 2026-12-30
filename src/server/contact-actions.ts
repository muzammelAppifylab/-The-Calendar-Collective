import type {Context} from 'hono';

import {Prisma} from '../generated/prisma/client';
import type {ContactAction} from '../lib/contact-actions';
import {CONTACT_LIMITS} from '../lib/contacts';
import type {PrismaClient} from '../platform/db';
import {permissionScope} from '../platform/guards';
import {contactOfSql, ensureContact} from './contact-store';
import {PERMISSIONS} from './permissions';
import {reachOf, servicesOfWho} from './reach';
import {dealsOn} from './routes/contact-setup';

/**
 * Automations that change the client's contact (`notification_rules.action`, src/lib/contact-actions.ts). They are armed,
 * claimed and checked ("only if") as the ones that send (automations.ts); this is only what they do.
 *
 * WHO. The contact of whoever booked, made now when nothing was saved about them yet, as staff doing it by hand would (coming
 * off a list makes none). Somebody who was erased is left alone.
 * ONCE. `booking_notices.acted_at` is set in the same transaction as the change and never cleared: a run that is tried again,
 * or a booking that moved, finds it set.
 * GONE. A list or a stage that was deleted, or deals that are off: nothing happens, and nothing fails.
 * NEWS. Being on a list is never a yes to news: that is `email_consents`, which nothing here writes.
 */

/** May the viewer change the contacts this scope's automations reach (null = every service)? Beside the right to edit the rule. */
export async function mayChangeContacts(c: Context, db: PrismaClient, appointmentId: number | null): Promise<boolean> {
  const scope = await permissionScope(c, PERMISSIONS.BOOKING_MANAGE);
  if (scope !== 'own') return scope === 'all';
  if (appointmentId === null) return false;
  const reach = await reachOf(c, PERMISSIONS.BOOKING_MANAGE);
  return Boolean(await db.appointment.findFirst({where: {AND: [{id: appointmentId}, servicesOfWho(reach)]}, select: {id: true}}));
}

/** The list or the stage is there to be used, or what is wrong, by field. */
export async function actionProblem(db: PrismaClient, action: ContactAction): Promise<Record<string, string> | null> {
  if (action.kind === 'reminder' || (await targetThere(db, action))) return null;
  if (action.kind !== 'deal') return {listId: 'That list is gone. Choose another.'};
  return (await dealsOn(db)) ? {stageId: 'That stage is gone. Choose another.'} : {action: 'Deals are off. Turn them on in Contacts first.'};
}

async function targetThere(db: PrismaClient, action: ContactAction): Promise<boolean> {
  switch (action.kind) {
    case 'reminder':
      return true;
    case 'deal': {
      const [on, stage] = await Promise.all([dealsOn(db), db.dealStage.findUnique({where: {id: action.stageId}, select: {id: true}})]);
      return on && stage !== null;
    }
    default:
      return (await db.contactList.findUnique({where: {id: action.listId}, select: {id: true}})) !== null;
  }
}

/** The contact of whoever booked, or null: nobody to change. */
async function contactOf(db: PrismaClient, bookingId: number, action: ContactAction, by: number): Promise<number | null> {
  const [who] = await db.$queryRaw<{user_id: number | null; email: string | null; contact_id: number | null}[]>`
    SELECT p."user_id", p."email", ct."id" AS contact_id FROM (
      SELECT u."id" AS "user_id", COALESCE(b."email", u."email") AS "email", COALESCE(u."id", eu."id") AS "account"
      FROM "bookings" b LEFT JOIN "users" u ON u."id" = b."user_id" LEFT JOIN "users" eu ON b."user_id" IS NULL AND eu."email" = b."email"
      WHERE b."id" = ${bookingId} AND b."erased_at" IS NULL
    ) p LEFT JOIN LATERAL (${contactOfSql(Prisma.sql`p."account"`, Prisma.sql`p."email"`)}) ct ON true`;
  if (!who) return null;
  if (who.contact_id !== null) return who.contact_id;
  // A list they can't be on.
  if (action.kind === 'list_remove') return null;
  // It reads the booking again under its lock: null when it was erased meanwhile, or has no address.
  const handle = who.user_id === null ? {kind: 'g' as const, id: bookingId} : {kind: 'u' as const, id: who.user_id};
  return ensureContact(db, {handle, userId: who.user_id, email: who.email, contactId: null}, by);
}

export interface ActionRun {
  noticeId: bigint;
  bookingId: number;
  /** The booking's own host: whose reminder it is, and who looks after a new deal. */
  hostId: number | null;
  /** What a new deal is called. */
  service: string;
}

/** `done`: changed now, or before by the same booking and rule. `nothing`: nobody or nothing to change. Throws to be tried again. */
export async function runContactAction(db: PrismaClient, action: ContactAction, run: ActionRun): Promise<'done' | 'nothing'> {
  const {hostId} = run;
  // Both belong to a member of staff.
  if (hostId === null && (action.kind === 'reminder' || action.kind === 'deal')) return 'nothing';
  if (!(await targetThere(db, action))) return 'nothing';
  const contactId = await contactOf(db, run.bookingId, action, hostId ?? 0);
  if (contactId === null) return 'nothing';
  return db.$transaction(async tx => {
    // Locked: an erase waits, or has been (then there is no row); two automations never both start somebody's first deal.
    const [there] = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "contacts" WHERE "id" = ${contactId} FOR NO KEY UPDATE`;
    if (!there) return 'nothing';
    const mine = await tx.$executeRaw`UPDATE "booking_notices" SET "acted_at" = now() WHERE "id" = ${run.noticeId} AND "status" = 'pending' AND "acted_at" IS NULL`;
    if (!mine) return 'done';
    switch (action.kind) {
      case 'list_add':
        await tx.$executeRaw`
          INSERT INTO "contact_list_members" ("contact_id", "list_id") SELECT ${contactId}::int, l."id" FROM "contact_lists" l WHERE l."id" = ${action.listId}
          ON CONFLICT ("contact_id", "list_id") DO NOTHING`;
        return 'done';
      case 'list_remove':
        await tx.contactListMember.deleteMany({where: {contactId, listId: action.listId}});
        return 'done';
      case 'reminder': {
        const made = await tx.$executeRaw`
          INSERT INTO "contact_reminders" ("contact_id", "user_id", "body", "due_at", "by_email")
          SELECT ${contactId}::int, u."id", ${action.text}, now() + make_interval(days => ${action.days}::int), ${action.byEmail === true} FROM "users" u
          WHERE u."id" = ${hostId}::int AND u."status" = 'active'
            AND (SELECT count(*) FROM "contact_reminders" r WHERE r."user_id" = u."id" AND r."done_at" IS NULL) < ${CONTACT_LIMITS.reminders}`;
        return made ? 'done' : 'nothing';
      }
      case 'deal': {
        // Their newest open deal; `version`: somebody editing it now is told. One won or lost is over: it stays where it is.
        const newest = await tx.deal.findFirst({where: {contactId, stage: {closed: null}}, select: {id: true}, orderBy: {id: 'desc'}});
        // None open: "Visit ended → Won" makes no new one at every visit, and "Cancelled → Lost" none beside one that is over.
        if (!newest) {
          const stage = await tx.dealStage.findUnique({where: {id: action.stageId}, select: {closed: true}});
          const losing = stage?.closed === 'lost';
          if (await tx.deal.findFirst({where: {contactId, ...(losing ? {} : {stageId: action.stageId})}, select: {id: true}})) return 'done';
        }
        if (newest) {
          await tx.$executeRaw`
            UPDATE "deals" SET "stage_id" = ${action.stageId}, "version" = "version" + 1, "updated_at" = now() WHERE "id" = ${newest.id} AND "stage_id" <> ${action.stageId}`;
        } else {
          await tx.$executeRaw`
            INSERT INTO "deals" ("contact_id", "stage_id", "title", "owner_id", "created_by_id")
            SELECT ${contactId}::int, s."id", ${run.service.slice(0, CONTACT_LIMITS.dealTitle)}, (SELECT u."id" FROM "users" u WHERE u."id" = ${hostId}::int AND u."status" = 'active'), ${hostId}::int
            FROM "deal_stages" s WHERE s."id" = ${action.stageId}`;
        }
        return 'done';
      }
    }
  });
}
