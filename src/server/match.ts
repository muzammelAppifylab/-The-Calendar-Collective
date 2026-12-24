import {isRotating, type QuestionKind, type ShowIf} from '../lib/booking';
import type {MatchSettings, Nobody} from '../lib/host-tags';
import type {Say} from '../lib/i18n/translate';
import {ownText} from '../lib/own-texts';
import type {PrismaClient} from '../platform/db';
import {english} from './client-language';
import type {LiveAppointment} from './routes/appointments';

/**
 * A service whose hosts take turns and that matches its clients to its hosts by tags (`host_tags`): the answer to one of its questions, or
 * what a routing form's rule asks for, leaves only the hosts who have every tag (a fixed host always joins). Decided here, on the server, for the times
 * shown, a time kept, a booking, a request approved and a move by the client. Who has a tag is read fresh each time.
 * The pool is narrowed BEFORE the usual round robin, whose locks, order and counts stay as they are.
 */

type Raw = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;

export interface LiveMatch extends MatchSettings {
  /** The question's answers, as they were when the service was read. */
  options: string[];
}

/** Columns of `appointments` that say how it matches. */
export const matchSelect = {matchQuestionId: true, matchKind: true, matchNobody: true, matchText: true} as const;

/** Can this question pick a host? One answer out of a list, asked of everybody. Pure. */
export const canMatch = (q: {kind: QuestionKind; showIf: ShowIf | null}) => (q.kind === 'select' || q.kind === 'radio') && !q.showIf;

/** How a service matches now; null = it doesn't (never set, or its question changed into one that can't pick). Pure. */
export function matchOf(
  row: {assignment: string; matchQuestionId: number | null; matchKind: string; matchNobody: string; matchText: string},
  questions: LiveAppointment['questions']
): LiveMatch | null {
  const q = isRotating(row.assignment) && row.matchQuestionId ? questions.find(x => x.id === row.matchQuestionId) : undefined;
  if (!q || !canMatch(q)) return null;
  return {questionId: q.id, options: q.options, kind: row.matchKind, nobody: row.matchNobody as Nobody, text: row.matchText};
}

/** The hosts one is picked from (`rotatingOf`, which this file can't read: services read it). Pure. */
const turnsOf = (a: LiveAppointment) => (a.pool ?? []).filter(p => a.assignment === 'ROUND_ROBIN' || !p.fixed);

/** What a routing form asked of the hosts. */
export interface RoutedAsk {
  tags: number[];
  nobody: Nobody;
  text: string;
}

/** `tags`: kept with the booking, so a later move asks for them again. */
export type Narrowed = {a: LiveAppointment; tags: number[]} | {nobody: string};

/** The answer given to the question that picks. Pure. */
export function matchAnswer(a: LiveAppointment, answers: readonly {questionId: number; value: string}[]): string | null {
  return (a.match && answers.find(x => x.questionId === a.match!.questionId)?.value) || null;
}

/** The same, from the place of the answer in the question's list (what the times are asked with). Pure. */
export const matchOption = (a: LiveAppointment, place: number | null): string | null => (a.match && place !== null ? (a.match.options[place] ?? null) : null);

/**
 * `a` with only the hosts who have every tag asked for. No query for a service that matches nothing. An answer no tag is
 * named after asks for nothing ("I don't mind"). Nobody has them all: everybody, or the owner's message.
 */
export async function narrow(db: Raw, a: LiveAppointment, answer: string | null, routed: RoutedAsk | null = null, t: Say = english): Promise<Narrowed> {
  const pooled = a.pool ?? [];
  if (!isRotating(a.assignment) || (!answer && !routed?.tags.length)) return {a, tags: []};
  const rows = await db.$queryRaw<{id: number; hosts: number[] | null}[]>`
    SELECT t."id", ARRAY(SELECT p."user_id" FROM "host_tag_people" p WHERE p."tag_id" = t."id" AND p."user_id" = ANY(${pooled.map(p => p.userId)}::int[])) AS "hosts"
    FROM "host_tags" t
    WHERE t."id" = ANY(${routed?.tags ?? []}::int[])
      OR (lower(t."kind") = lower(${(answer && a.match?.kind) || ''}::text) AND lower(t."name") = lower(${answer ?? ''}::text))`;
  if (!rows.length) return {a, tags: []};
  const turns = turnsOf(a).filter(p => rows.every(r => r.hosts?.includes(p.userId)));
  const pool = pooled.filter(p => turns.includes(p) || !turnsOf(a).includes(p));
  if (turns.length) return {a: {...a, pool}, tags: rows.map(r => r.id)};
  const said = a.match?.nobody === 'MESSAGE' && answer ? ownText(a.texts, 'matchText', t.lang) || a.match.text : routed?.nobody === 'MESSAGE' ? routed.text : null;
  return said === null ? {a, tags: []} : {nobody: said || t('err.nobody')};
}

/** What was asked of the hosts of a booking just made, in its transaction. A tag deleted meanwhile is left out. */
export async function keepTags(tx: Raw, bookingId: number, tags: readonly number[]): Promise<void> {
  if (!tags.length) return;
  await tx.$executeRaw`
    INSERT INTO "booking_match_tags" ("booking_id", "tag_id")
    SELECT ${bookingId}, "id" FROM "host_tags" WHERE "id" = ANY(${[...tags]}::int[]) ON CONFLICT DO NOTHING`;
}

/**
 * The hosts a booking may move to when its client moves it, or when a request is approved: those with the tags it asked for,
 * and the host it has (`hostId`: chosen by staff, maybe). None left with them: everybody, or a booking could never move.
 */
export async function narrowMove(db: Raw, a: LiveAppointment, bookingId: number, hostId: number | null): Promise<LiveAppointment> {
  const pooled = a.pool ?? [];
  const turns = turnsOf(a);
  if (!isRotating(a.assignment) || turns.length < 2) return a;
  const [row] = await db.$queryRaw<{asked: number; hosts: number[] | null}[]>`
    SELECT count(*)::int AS "asked", ARRAY(
      SELECT p."user_id" FROM "host_tag_people" p JOIN "booking_match_tags" m ON m."tag_id" = p."tag_id" AND m."booking_id" = ${bookingId}
      WHERE p."user_id" = ANY(${pooled.map(p => p.userId)}::int[])
      GROUP BY p."user_id" HAVING count(*) = (SELECT count(*) FROM "booking_match_tags" n WHERE n."booking_id" = ${bookingId})
    ) AS "hosts"
    FROM "booking_match_tags" WHERE "booking_id" = ${bookingId}`;
  if (!row?.asked || !turns.some(p => row.hosts?.includes(p.userId))) return a;
  return {...a, pool: pooled.filter(p => p.userId === hostId || row.hosts!.includes(p.userId) || !turns.includes(p))};
}
