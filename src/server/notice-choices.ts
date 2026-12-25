import {ALL_NOTICES, type NoticeChoices, type NoticeTopic} from '../lib/notice-choices';
import type {PrismaClient} from '../platform/db';

/** Which emails each staff member chose (`notice_choices`; no row: all of them). Read by the drain, once per batch. */

export const choicesSelect = {booked: true, moved: true, cancelled: true, request: true, reminder: true, lowRating: true, monthly: true} as const;

export async function choicesOf(db: Pick<PrismaClient, 'noticeChoice'>, userId: number): Promise<NoticeChoices> {
  return (await db.noticeChoice.findUnique({where: {userId}, select: choicesSelect})) ?? ALL_NOTICES;
}

/** Whether each of these people wants a kind of notice. */
export async function wantsNotice(db: Pick<PrismaClient, 'noticeChoice'>, userIds: readonly number[]): Promise<(userId: number, topic: NoticeTopic) => boolean> {
  if (!userIds.length) return () => true;
  const rows = await db.noticeChoice.findMany({where: {userId: {in: [...userIds]}}, select: {userId: true, ...choicesSelect}, take: userIds.length});
  const byId = new Map(rows.map(r => [r.userId, r]));
  return (userId, topic) => byId.get(userId)?.[topic] ?? ALL_NOTICES[topic];
}
