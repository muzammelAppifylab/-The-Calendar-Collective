/** Services for members (docs/API.md "Members"): what the booking page, the dashboard and the Site API share. Browser-safe and pure. */

/** Memberships one service may name, and the visits one of them may include in a billing period. */
export const MEMBER_LIMITS = {plans: 10, visits: 99} as const;

/** A membership: a subscription price of the site's catalogue, with its name when it was chosen. */
export interface MemberPlan {
  key: string;
  name: string;
}

/** What a service says about members; null = nothing (everybody books, everybody pays). */
export interface MemberRules {
  plans: MemberPlan[];
  /** Nobody else may book it. */
  only: boolean;
  /** They book it without paying, while it has a price. */
  free: boolean;
  /** So many times a billing period; null = every time. */
  visits: number | null;
}

/** The same as an edit sends it: the keys, whose names the server looks up. */
export type MemberRulesInput = Omit<MemberRules, 'plans'> & {plans: string[]};

/** On the booking page: never a price key. */
export type PublicMemberRules = Omit<MemberRules, 'plans'> & {plans: string[]};

/** `GET /site-api/member-booking/mine`: what the visitor's membership gives them on one service. `left` null = every time. */
export interface MyMembership {
  member: boolean;
  included: {left: number | null} | null;
}

/** `GET /site-api/member-booking/plans`: the memberships a service can name. */
export interface MemberPlanChoices {
  plans: (MemberPlan & {amountCents: number; currency: string; interval: 'month' | 'year'})[];
  /** Why they can't be read now, in words. */
  unavailable: string | null;
  /** Bookings are paid to the owner's own account, where no memberships are sold. */
  ownProvider: boolean;
}

/** As stored, anything odd left out. */
export const plansOf = (json: unknown): MemberPlan[] =>
  Array.isArray(json) ? json.flatMap(p => (p && typeof p.key === 'string' && typeof p.name === 'string' ? [{key: p.key, name: p.name}] : [])).slice(0, MEMBER_LIMITS.plans) : [];

/** The columns of a service as its rules; null when neither is on. */
export function memberRulesOf(row: {memberPlans: unknown; membersOnly: boolean; memberFree: boolean; memberVisits: number | null}): MemberRules | null {
  if (!row.membersOnly && !row.memberFree) return null;
  return {plans: plansOf(row.memberPlans), only: row.membersOnly, free: row.memberFree, visits: row.memberFree ? row.memberVisits : null};
}

/** Both let in the same people: one booking of both asks nothing else of anybody. */
export const sameMembers = (a: MemberRules | null, b: MemberRules | null): boolean => {
  const who = (r: MemberRules | null) => (r?.only ? r.plans.map(p => p.key).sort().join() : '');
  return who(a) === who(b);
};
