import {REFUND_HOW} from '../lib/sales';
import type {OwedSale} from '../lib/booking';
import type {PrismaClient} from '../platform/db';
import {bestEffort} from './booking-notices';
import {ownerAddress} from './owner-address';

/**
 * Payments that aren't for a booking and have to go back (`sales.needs_refund`): an event called off, a paid ticket given
 * back, a link or a ticket paid twice. Only the site owner can send money back, so they get an email; the overview says it
 * too. A booking's refund has its own (`booking-notices.ts`).
 */
type Row = OwedSale & {last: number; changed: Date};

const rows = (db: PrismaClient) => db.$queryRaw<Row[]>`
  SELECT s."kind", e."id" AS "eventId", COALESCE(e."title", s."title") AS "title", count(*)::int AS "count", max(s."id")::int AS "last", max(s."updated_at") AS "changed"
  FROM "sales" s
  LEFT JOIN "event_signups" g ON g."id" = s."event_signup_id"
  LEFT JOIN "events" e ON e."id" = g."event_id"
  WHERE s."needs_refund"
  GROUP BY 1, 2, 3 ORDER BY "changed" DESC LIMIT 20`;

export const owedSales = async (db: PrismaClient): Promise<OwedSale[]> => (await rows(db)).map(({kind, eventId, title, count}) => ({kind, eventId, title, count}));

/** Where the dashboard lists them. */
const PLACES = {EVENT: '/dashboard/appointments?tab=events', LINK: '/dashboard/payments?tab=links', PACKAGE: '/dashboard/payments?tab=packages'} as const;

/** Runs with the cleanup, every 15 minutes: what became owed since the runs before. The same email has the same key, so it goes once. */
export async function tellOwedSales(db: PrismaClient, now = new Date()): Promise<void> {
  const fresh = (await rows(db)).filter(r => now.getTime() - r.changed.getTime() < 40 * 60_000);
  const to = fresh.length ? await ownerAddress(db) : '';
  if (!to) return;
  for (const r of fresh) {
    await bestEffort(
      {
        to,
        subject: 'Refund owed: {{title}}',
        key: `refund-owed-${r.kind.toLowerCase()}-${r.last}-${r.count}`,
        text: [r.count === 1 ? 'A payment for {{title}} has to go back: it was cancelled, or paid twice.' : '{{count}} payments for {{title}} have to go back: they were cancelled, or paid twice.', '', REFUND_HOW].join('\n'),
        path: `${PLACES[r.kind]}${r.eventId ? `&event=${r.eventId}` : ''}`,
        template: {ref: 'refund-owed-sale', variables: {title: r.title, ...(r.count === 1 ? {} : {count: String(r.count)})}},
      },
      `refund notice of ${r.kind.toLowerCase()} sale ${r.last}`
    );
  }
}
