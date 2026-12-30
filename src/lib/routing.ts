import type {InviteeQuestion, QuestionKind, ShowIf} from './booking';
import type {Nobody} from './host-tags';

/**
 * Forms that send people to the right place (`/start/<slug>/`): a few questions, then rules read top to bottom. The first
 * rule whose conditions hold decides where to; the last one is "otherwise". The server decides (`src/server/routing.ts`); this
 * file is what the pages, the portal and the server share. The words on screen say "form"; the code says routing, as the
 * tables do.
 */
export const ROUTING_LIMITS = {
  forms: 50,
  questions: 10,
  rules: 20,
  conditions: 5,
  oneOf: 20,
  value: 100,
  title: 120,
  intro: 1000,
  slug: {min: 3, max: 60},
  ruleName: 60,
  url: 500,
  text: 500,
  nobodyText: 300,
  tags: 5,
  /** How long the browser may carry the answers to the booking form. */
  carryHours: 4,
  historyDays: 90,
  historyPage: 50,
  csvRows: 5000,
} as const;

/** Where a visitor's answers are named, on their way to the booking form: a header with the times, else the JSON body. */
export const START_HEADER = 'x-booking-start';

export const CONDITION_OPS = ['is', 'is_not', 'contains', 'one_of', 'more_than', 'less_than'] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

export interface Condition {
  /** The question's place in the form. */
  question: number;
  op: ConditionOp;
  /** `one_of`: several; else one. */
  values: string[];
}

export const TO_KINDS = ['SERVICE', 'HOST', 'GROUP', 'LINK', 'MESSAGE'] as const;
export type ToKind = (typeof TO_KINDS)[number];

export interface RoutingRule {
  /** The stored rule it is, so its numbers stay with it; none = a new one. */
  id?: number;
  name: string;
  /** Every condition, or any one of them. */
  matchAll: boolean;
  conditions: Condition[];
  to: ToKind;
  /** A service's, a host's or a team's id. */
  toId: number | null;
  /** LINK: an https address. MESSAGE: the words. */
  toText: string;
  /** SERVICE with a round robin: only the hosts who have all of these. */
  tags: number[];
  nobody: Nobody;
  nobodyText: string;
}

export type RoutingQuestion = Omit<InviteeQuestion, 'id'>;

/** A form as staff edit it. `rules`: without "otherwise", which is `last`. */
export interface RoutingInput {
  title: string;
  /** '' = made from the title. */
  slug: string;
  intro: string;
  live: boolean;
  questions: RoutingQuestion[];
  rules: RoutingRule[];
  last: RoutingRule;
}

export interface RoutingDetail extends RoutingInput {
  id: number;
  version: number;
}

export interface RoutingSummary {
  id: number;
  title: string;
  slug: string;
  live: boolean;
  questions: number;
  rules: number;
  /** Answered in the last 90 days, and of those, booked. */
  answered: number;
  booked: number;
}

/** What a rule can send to. */
export interface RoutingChoices {
  services: {id: number; title: string; live: boolean; paused: boolean; roundRobin: boolean}[];
  hosts: {id: number; name: string; pageOn: boolean}[];
  teams: {id: number; name: string; pageOn: boolean}[];
  tags: {id: number; kind: string; name: string}[];
}

/** `/start/<slug>/`, as everybody sees it. */
export interface PublicForm {
  slug: string;
  title: string;
  intro: string;
  questions: InviteeQuestion[];
}

/** Where the answers lead. `path`: a page of this site. */
export type StartAnswer =
  | {to: 'SERVICE'; slug: string; token: string}
  | {to: 'PAGE'; path: string}
  | {to: 'LINK'; url: string}
  | {to: 'MESSAGE'; text: string};

/** "Try it": which rule wins, and who is left. Nothing is saved. */
export interface TryAnswer {
  /** Its place among the rules; null = "otherwise". */
  rule: number | null;
  name: string;
  to: ToKind;
  label: string;
  /** Where it sends to is gone or off, so people get "otherwise", or a plain message. */
  gone: boolean;
  /** A service's hosts who are left; null = it isn't a service. */
  hosts: string[] | null;
  /** Nobody has the tags: what people read, or null = any host. */
  nobody: string | null;
}

export interface HistoryRow {
  id: string;
  at: string;
  answers: {label: string; value: string}[];
  email: string | null;
  /** '' = "otherwise". */
  rule: string;
  to: ToKind;
  label: string;
  bookingId: number | null;
}

export interface RoutingNumbers {
  /** `ruleId` null: rules that are gone. */
  rules: {ruleId: number | null; name: string; answered: number; booked: number}[];
}

/** Which ways of comparing suit a question. Pure. */
export function opsFor(kind: QuestionKind): readonly ConditionOp[] {
  if (kind === 'checkbox') return ['is'];
  if (kind === 'select' || kind === 'radio' || kind === 'checkboxes') return ['is', 'is_not', 'one_of'];
  if (kind === 'number') return ['is', 'more_than', 'less_than'];
  if (kind === 'date') return ['is', 'more_than', 'less_than'];
  return ['contains', 'is', 'is_not', 'one_of'];
}

/** The same, in words ("more than", or "after" for a date). Pure. */
export const opLabel = (op: ConditionOp, kind: QuestionKind): string =>
  ({
    is: 'is',
    is_not: 'is not',
    contains: 'contains',
    one_of: 'is one of',
    more_than: kind === 'date' ? 'is after' : 'is more than',
    less_than: kind === 'date' ? 'is before' : 'is less than',
  })[op];

const plain = (s: string) => s.trim().toLowerCase();
const numberOf = (s: string) => Number(s.replace(',', '.'));

/** What each question was answered, by place; null = it wasn't asked, [] = left empty. */
export type Said = readonly (readonly string[] | null)[];

/** Does the condition hold? A question that wasn't answered only passes "is not". Pure. */
export function holds(c: Condition, said: Said, kind: QuestionKind): boolean {
  const given = (said[c.question] ?? []).map(plain).filter(Boolean);
  const wanted = c.values.map(plain);
  switch (c.op) {
    case 'is':
    case 'one_of':
      return given.some(g => wanted.includes(g));
    case 'is_not':
      return !given.some(g => wanted.includes(g));
    case 'contains':
      return given.some(g => wanted.some(w => g.includes(w)));
    case 'more_than':
    case 'less_than': {
      if (!given.length) return false;
      // Dates are written 2026-03-14: in order as they are.
      const [a, b] = kind === 'date' ? [given[0]!, wanted[0]!] : [numberOf(given[0]!), numberOf(wanted[0]!)];
      if (typeof a === 'number' && (Number.isNaN(a) || Number.isNaN(b as number))) return false;
      return c.op === 'more_than' ? a > b : a < b;
    }
  }
}

/** The place of the first rule that holds; null = "otherwise". Pure. */
export function firstRule(rules: readonly Pick<RoutingRule, 'matchAll' | 'conditions'>[], said: Said, questions: readonly {kind: QuestionKind}[]): number | null {
  const at = rules.findIndex(r => {
    const test = (c: Condition) => holds(c, said, questions[c.question]?.kind ?? 'text');
    return r.conditions.length > 0 && (r.matchAll ? r.conditions.every(test) : r.conditions.some(test));
  });
  return at === -1 ? null : at;
}

/** A rule in one line: "Country is France and Size is more than 10". Pure. */
export function ruleText(rule: Pick<RoutingRule, 'matchAll' | 'conditions'>, questions: readonly {label: string; kind: QuestionKind}[]): string {
  return rule.conditions
    .map(c => {
      const q = questions[c.question];
      return q ? `${q.label} ${opLabel(c.op, q.kind)} ${c.values.join(', ')}` : '';
    })
    .filter(Boolean)
    .join(rule.matchAll ? ' and ' : ' or ');
}

/** A form's question list as the server and the form take it: a follow-on names an earlier one. */
export const showIfOf = (position: number | null, answer: string | null): ShowIf | null => (position === null || answer === null ? null : {position, answer});

const NAME_LABELS = new Set(['name', 'your name', 'full name', 'your full name']);
const same = (a: string, b: string) => plain(a) === plain(b);

/**
 * What the answers fill in on the booking form (`src/lib/booking-prefill.ts`): name, email and phone, and the service's own
 * questions with the same words (`a1` = its first question). Pure.
 */
export function carriedValues(answers: readonly {label: string; kind?: string; value: string}[], questions: readonly {label: string}[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of answers) {
    if (!a.value) continue;
    if (a.kind === 'email') out.email ??= a.value;
    else if (a.kind === 'phone') out.phone ??= a.value;
    else if (a.kind === 'text' && NAME_LABELS.has(plain(a.label))) out.name ??= a.value;
    const at = questions.findIndex(q => same(q.label, a.label));
    if (at !== -1) out[`a${at + 1}`] ??= a.value;
  }
  return out;
}

/**
 * The form's answers the booking keeps beside its own: each one whose question the service doesn't ask itself. `questionId`
 * 0: none of the service's questions (as the phone number staff write down). Pure.
 */
export function keptAnswers<T extends {questionId: number; label: string; value: string}>(answers: readonly T[], own: readonly {label: string}[]): T[] {
  return answers.filter(a => a.value && !own.some(q => same(q.label, a.label))).map(a => ({...a, questionId: 0}));
}
