import {DontRetry} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {sendNotice} from './booking-notices';
import {refHolds, refId, signedRef} from './signed-ref';

/**
 * Fixed addresses automations may go to (the front desk): typed by staff, so each is asked once and gets nothing else until
 * somebody there pressed the button on `/confirm-address/<id>.<token>/` (docs/agent/email.md, who you may email). Opening the
 * link changes nothing: mail scanners open every link.
 */
const message = (id: number, email: string) => `address:${id}:${email}`;

export async function askAddress(row: {id: number; email: string; askedAt: Date}, site: string): Promise<'sent' | 'not_sent'> {
  const ref = await signedRef(row.id, message(row.id, row.email));
  if (!ref) return 'not_sent';
  try {
    await sendNotice({
      to: row.email,
      subject: 'Get booking emails at this address?',
      key: `notice-address-${row.id}-${row.askedAt.getTime()}`,
      text: ['{{site}} wants to send emails about its bookings to this address.', '', 'If that is right, open the link and press the button. If not, ignore this email: nothing more is sent.'].join('\n'),
      path: `/confirm-address/${ref}/`,
      button: 'Confirm this address',
      template: {ref: 'notice-address', variables: {site}},
    });
    return 'sent';
  } catch (error) {
    if (!(error instanceof DontRetry)) console.warn(`[automations] address ${row.id} not asked: ${(error as Error).message}`.slice(0, 200));
    return 'not_sent';
  }
}

/** The address a link is for, or null. */
export async function addressOf(db: Pick<PrismaClient, 'noticeAddress'>, ref: string) {
  const id = refId(ref);
  if (!id) return null;
  const row = await db.noticeAddress.findUnique({where: {id}, select: {id: true, email: true, confirmedAt: true}});
  // Made even when there is none: how long the answer takes says nothing.
  const ok = await refHolds(ref, message(id, row?.email ?? ''));
  return row && ok ? row : null;
}
