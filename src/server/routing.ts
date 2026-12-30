import {Prisma} from '../generated/prisma/client';
import {type BookingAnswer, type InviteeQuestion, maskPhone} from '../lib/booking';
import type {Nobody} from '../lib/host-tags';
import {type Condition, firstRule, ROUTING_LIMITS as L, type RoutingDetail, type RoutingRule, type Said, type StartAnswer, type ToKind, type TryAnswer} from '../lib/routing';
import type {PrismaClient} from '../platform/db';
import {maskEmail} from './booking-queries';
import {narrow} from './match';
import {hostNameFor} from './owner-address';
import {isPooled, loadLiveAppointment, plainQuestionSelect, questionOf} from './routes/appointments';

/**
 * Forms that send people to the right place (src/lib/routing.ts has the rules themselves): reading one, deciding where a
 * visitor goes, and how the history shows it. What they carry to the booking: `started.ts`. The routes: `routes/routing.ts`
 * (staff), `routes/start.ts` (public).
 */

const ruleSelect = {
  id: true,
  name: true,
  isLast: true,
  matchAll: true,
  conditions: true,
  toKind: true,
  toAppointmentId: true,
  toHostId: true,
  toGroupId: true,
  toUrl: true,
  toText: true,
  nobody: true,
  nobodyText: true,
  tags: {select: {tagId: true}, orderBy: {tagId: 'asc' as const}, take: L.tags},
} satisfies Prisma.RoutingRuleSelect;

export const formSelect = {
  id: true,
  slug: true,
  title: true,
  intro: true,
  status: true,
  version: true,
  questions: {select: plainQuestionSelect, orderBy: {position: 'asc' as const}, take: L.questions},
  rules: {select: ruleSelect, orderBy: [{isLast: 'asc' as const}, {position: 'asc' as const}], take: L.rules + 1},
} satisfies Prisma.RoutingFormSelect;

export type FormRow = Prisma.RoutingFormGetPayload<{select: typeof formSelect}>;
/** A rule as stored, with its id. */
export type StoredRule = RoutingRule & {id: number};
export interface LoadedForm {
  id: number;
  slug: string;
  title: string;
  intro: string;
  live: boolean;
  version: number;
  questions: InviteeQuestion[];
  rules: StoredRule[];
  last: StoredRule;
}

const ruleOf = (r: FormRow['rules'][number]): StoredRule => ({
  id: r.id,
  name: r.name,
  matchAll: r.matchAll,
  conditions: r.conditions as unknown as Condition[],
  to: r.toKind as ToKind,
  toId: r.toAppointmentId ?? r.toHostId ?? r.toGroupId,
  toText: r.toUrl ?? r.toText ?? '',
  tags: r.tags.map(t => t.tagId),
  nobody: r.nobody as Nobody,
  nobodyText: r.nobodyText,
});

export function toForm(row: FormRow): LoadedForm {
  const rules = row.rules.filter(r => !r.isLast).map(ruleOf);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    intro: row.intro,
    live: row.status === 'LIVE',
    version: row.version,
    questions: row.questions.map(questionOf),
    rules,
    // Every form is saved with one; a message is where a form without any would lead.
    last: row.rules.filter(r => r.isLast).map(ruleOf)[0] ?? {id: 0, name: '', matchAll: true, conditions: [], to: 'MESSAGE', toId: null, toText: '', tags: [], nobody: 'ANYONE', nobodyText: ''},
  };
}

export const detailOf = (f: LoadedForm): RoutingDetail => ({...f, questions: f.questions.map(({id: _id, ...q}) => q)});

/** What each question was answered, by place, for the rules. Pure. */
export const saidOf = (questions: readonly {id: number}[], answers: readonly BookingAnswer[]): Said =>
  questions.map(q => {
    const a = answers.find(x => x.questionId === q.id);
    return a ? (a.values ?? [a.value]) : null;
  });

/** Where a rule leads right now; null = that is gone, or off. `label`: what it is called. */
async function placeOf(db: PrismaClient, rule: RoutingRule): Promise<{answer: StartAnswer | {to: 'SERVICE'; slug: string}; label: string; appointmentId?: number} | null> {
  if (rule.to === 'LINK') return rule.toText ? {answer: {to: 'LINK', url: rule.toText}, label: rule.toText.slice(0, 200)} : null;
  if (rule.to === 'MESSAGE') return {answer: {to: 'MESSAGE', text: rule.toText || GONE_TEXT}, label: 'A message'};
  if (!rule.toId) return null;
  if (rule.to === 'SERVICE') {
    const row = await db.appointment.findFirst({where: {id: rule.toId, status: 'LIVE', oneOff: false}, select: {id: true, slug: true, title: true}});
    // Its host has left, or its bookings are paused: its page takes none.
    const open = row && (await loadLiveAppointment(db, row.slug));
    return open && !open.hostGone && !open.paused ? {answer: {to: 'SERVICE', slug: row.slug}, label: row.title.slice(0, 200), appointmentId: row.id} : null;
  }
  if (rule.to === 'HOST') {
    const [row] = await db.$queryRaw<{slug: string; name: string}[]>`
      SELECT hp."slug", u."name" FROM "host_profiles" hp JOIN "users" u ON u."id" = hp."user_id" AND u."status" = 'active' WHERE hp."user_id" = ${rule.toId} AND hp."slug" IS NOT NULL AND hp."page_on"`;
    return row ? {answer: {to: 'PAGE', path: `/u/${encodeURIComponent(row.slug)}/`}, label: hostNameFor(row.name) || 'A host'} : null;
  }
  const team = await db.hostGroup.findFirst({where: {id: rule.toId, pageOn: true}, select: {slug: true, name: true}});
  return team && {answer: {to: 'PAGE', path: `/team/${encodeURIComponent(team.slug)}/`}, label: team.name};
}

const GONE_TEXT = 'Thank you. We don’t have a time to offer you here right now. Contact us, and we will help you.';

/** Which rule decides, and where it leads. Its place is gone: "otherwise"; that is gone too: a plain message. */
export async function decide(db: PrismaClient, form: Pick<LoadedForm, 'questions' | 'rules' | 'last'>, answers: readonly BookingAnswer[]) {
  const at = firstRule(form.rules, saidOf(form.questions, answers), form.questions);
  const won = at === null ? form.last : form.rules[at]!;
  const place = await placeOf(db, won);
  const used = place ? won : form.last;
  const found = place ?? (at === null ? null : await placeOf(db, form.last)) ?? {answer: {to: 'MESSAGE' as const, text: GONE_TEXT}, label: 'A message'};
  return {at, won, gone: !place, used, ...found};
}

/** "Try it": the same decision, and who is left of a round robin. */
export async function tryForm(db: PrismaClient, form: LoadedForm, answers: readonly BookingAnswer[]): Promise<TryAnswer> {
  const d = await decide(db, form, answers);
  const base = {rule: d.at, name: d.won.name, to: d.answer.to === 'PAGE' ? d.used.to : d.answer.to, label: d.answer.to === 'MESSAGE' ? d.answer.text : d.label, gone: d.gone};
  if (d.answer.to !== 'SERVICE') return {...base, hosts: null, nobody: null};
  const a = await loadLiveAppointment(db, d.answer.slug);
  if (!a || a.hostGone) return {...base, hosts: [], nobody: null};
  const left = await narrow(db, a, null, {tags: d.used.tags, nobody: d.used.nobody, text: d.used.nobodyText});
  if ('nobody' in left) return {...base, hosts: [], nobody: left.nobody};
  return {...base, hosts: isPooled(left.a) ? left.a.pool.map(p => p.name) : a.hostName ? [a.hostName] : [], nobody: null};
}

/** SQL: the entry `e` became a booking (one that was never paid didn't). */
export const BOOKED = Prisma.sql`EXISTS (SELECT 1 FROM "bookings" b WHERE b."id" = e."booking_id" AND b."status" <> 'PENDING_PAYMENT' AND COALESCE(b."cancel_reason", '') NOT IN ('payment_timeout', 'payment_failed'))`;

/** An answer as somebody without `site:booking:emails` reads it. Pure. */
export const shownAnswer = (a: BookingAnswer, full: boolean): {label: string; value: string} => ({
  label: a.label,
  value: full ? a.value : a.kind === 'email' ? maskEmail(a.value) : a.kind === 'phone' ? maskPhone(a.value) : a.value,
});
