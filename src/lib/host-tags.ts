/**
 * What hosts speak or know (`host_tags`): the owner's own list, as "Language: French" or "Skill: Tax", and who has each.
 * A round-robin service may match its clients by one of its questions: the answer "French" leaves the hosts with the tag
 * French of the kind chosen (`src/server/match.ts`).
 */
export const TAG_LIMITS = {tags: 200, kind: 40, name: 60, people: 500, nobodyText: 300} as const;

export interface HostTag {
  id: number;
  /** "Language" */
  kind: string;
  /** "French" */
  name: string;
  /** Users who have it. */
  people: number[];
}

export interface TagInput {
  kind: string;
  name: string;
  people: number[];
}

/** What a tag's end would change. */
export interface TagUses {
  /** Services whose questions or matching change. */
  services: number;
  /** Automations that are on and look at its answer (or at a question that goes with it). */
  automations: number;
  /** Of those, the ones for everybody who did NOT answer it: they are switched off, or they would go to everybody. */
  off: number;
}

/** Nobody has the tags asked for: anyone of the service then, or a message in place of the times. */
export const NOBODY = ['ANYONE', 'MESSAGE'] as const;
export type Nobody = (typeof NOBODY)[number];

/** How a round-robin service matches its clients. */
export interface MatchSettings {
  /** The question whose answer picks (`invitee_questions.id`). */
  questionId: number;
  kind: string;
  nobody: Nobody;
  text: string;
}

/** The match screen of one service. */
export interface MatchDetail {
  match: MatchSettings | null;
  /** Only a question with one answer out of a list, and that everybody is asked, can pick. */
  questions: {id: number; label: string; options: string[]}[];
  /** `hosts`: how many of this service's hosts have it. */
  tags: {id: number; kind: string; name: string; hosts: number}[];
}

/** One name as another: how an answer finds its tag. Pure. */
export const sameTag = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A kind inside a sentence: "Skill" → "skill", but "MBA" stays "MBA". Pure. */
export const kindWords = (kind: string) => kind.replace(/\S+/g, word => (/\p{Lu}.*\p{Lu}/u.test(word) && word === word.toUpperCase() ? word : word.toLowerCase()));

/** Tags by kind, in the order they came. Pure. */
export function byKind<T extends {kind: string}>(tags: readonly T[]): {kind: string; tags: T[]}[] {
  const out: {kind: string; tags: T[]}[] = [];
  for (const tag of tags) {
    const group = out.find(g => sameTag(g.kind, tag.kind));
    if (group) group.tags.push(tag);
    else out.push({kind: tag.kind, tags: [tag]});
  }
  return out;
}
