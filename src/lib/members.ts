/** Services for members (docs/API.md "Members"): what the booking page, the dashboard and the Site API share. Browser-safe and pure. */

import type {OwnTexts} from './own-texts';

/** Memberships one service may name, and the slots one of them may include a month. */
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
  /** So many slots a month (also of a yearly membership); null = every time. */
  visits: number | null;
}

/** The same as an edit sends it: the keys, whose names the server looks up. */
export type MemberRulesInput = Omit<MemberRules, 'plans'> & {plans: string[]};

/** On the booking page: the memberships' names, and their keys for the way to join (`joinPath`). */
export type PublicMemberRules = Omit<MemberRules, 'plans'> & {plans: string[]; keys: string[]};

/** `GET /site-api/member-booking/mine`: what the visitor's membership gives them on one service. `left` null = every time. */
export interface MyMembership {
  member: boolean;
  included: {left: number | null} | null;
  /** The last day `left` counts for (`2027-01-31`); only where visits are counted. */
  until?: string;
}

/** What `/memberships/` sells (`GET /site-api/memberships/plans`). */
export interface MembershipOffer {
  key: string;
  name: string;
  description: string | null;
  amountCents: number;
  currency: string;
  interval: 'month' | 'year';
  intervalCount: number;
  trialDays: number;
  /** The listed services only its holders can book, and those it includes. */
  opens: MembershipService[];
  includes: MembershipService[];
}
export interface MembershipService {
  slug: string;
  title: string;
  /** Included so many times a month; left out: every time. */
  visits?: number;
  texts?: OwnTexts;
}

/** One of the visitor's own (`GET /site-api/memberships`). */
export interface OwnMembership {
  subscriptionId: string;
  priceKey: string;
  status: string;
  currentPeriodEnd: string | null;
  accessEndsAt: string | null;
}

export type MembershipState = 'active' | 'trial' | 'late' | 'ending' | 'ended';

/** Where it stands. Open as `grantsAccess` (src/platform/payments.ts) says; `accessEndsAt` is only set once it is cancelled. */
export function membershipState(m: Pick<OwnMembership, 'status' | 'accessEndsAt'>, now = Date.now()): MembershipState {
  if (m.accessEndsAt && Date.parse(m.accessEndsAt) > now) return 'ending';
  if (m.status === 'trialing') return 'trial';
  if (m.status === 'past_due') return 'late';
  return m.status === 'active' ? 'active' : 'ended';
}

/** The open ones, and of a membership with none open the newest that ended. `rows`: newest first. */
export const shownMemberships = <M extends OwnMembership>(rows: readonly M[]): M[] =>
  rows.filter((m, i) => membershipState(m) !== 'ended' || (!rows.some(o => o.priceKey === m.priceKey && membershipState(o) !== 'ended') && rows.findIndex(o => o.priceKey === m.priceKey) === i));

/** A page of this site to come back to after joining; null for anything else (another site, a trick, too long to carry along). */
export const pageAfter = (value: string | null | undefined): string | null => (value && value.length <= 300 && /^\/(?![/\\])[^\\\s\u0000-\u001f]*$/.test(value) ? value : null);

/** `/memberships/`: only these memberships, and the page to come back to. Short enough for a sign-in to carry (`nextPath`, 512). */
export function joinPath(plans: readonly string[], next?: string | null): string {
  const back = pageAfter(next);
  const only = plans.length ? `plans=${plans.map(encodeURIComponent).join(',')}` : '';
  const path = (parts: string[]) => `/memberships/${parts.some(Boolean) ? `?${parts.filter(Boolean).join('&')}` : ''}`;
  const rest = back ? `next=${encodeURIComponent(back)}` : '';
  const whole = path([only, rest]);
  return whole.length <= 500 ? whole : path([rest]);
}

/** A membership somebody has. `open`: it renews; `past_due`: still open, its last payment failed; `ending`: cancelled, open until `endsAt`; `over`. */
export interface MembershipCard {
  id: number;
  /** For `POST /site-api/memberships/:id/cancel`: only to its owner. */
  subscriptionId: string;
  name: string;
  state: 'open' | 'past_due' | 'ending' | 'over';
  /** `open`, and still free: the first payment comes on `renewsAt`. */
  trial?: true;
  renewsAt: string | null;
  endsAt: string | null;
  /** Theirs to book with. False (staff only): bought with their address, which no account has verified. */
  theirs: boolean;
  /** The slots of its package this month, which end `until`; null = it is no package's. */
  slots: {id: number; name: string; visits: number; left: number; until: string} | null;
  /** What it gives now. `visits` null = every time; `used`, `left`: this month. */
  services: {id: number; slug: string; title: string; only: boolean; free: boolean; visits: number | null; used: number; left: number | null}[];
}

/** "Renews on 3 June.", in the dashboard. */
export const membershipDate = (m: Pick<MembershipCard, 'state' | 'trial' | 'renewsAt' | 'endsAt'>, day: (iso: string) => string): string =>
  m.state === 'over'
    ? `Ended${m.endsAt ? ` on ${day(m.endsAt)}` : ''}.`
    : m.state === 'ending' && m.endsAt
      ? `Ends on ${day(m.endsAt)} and doesn’t renew.`
      : m.trial
        ? `Free trial${m.renewsAt ? ` until ${day(m.renewsAt)}, paid after that` : ''}.`
      : m.renewsAt
        ? `${m.state === 'past_due' ? 'This billing period ends' : 'Renews'} on ${day(m.renewsAt)}.`
        : 'Open now.';

/** `GET /site-api/contacts/:id/memberships`. `offered`: some service here is for members, so having none is worth saying. */
export interface ContactMemberships {
  memberships: Omit<MembershipCard, 'subscriptionId'>[];
  offered: boolean;
  canCorrect: boolean;
}

/** `GET /site-api/member-booking/plans`: the memberships a service can name. */
export interface MemberPlanChoices {
  plans: (MemberPlan & {amountCents: number; currency: string; interval: 'month' | 'year'; /** "Every 3 months"; left out for one. */ intervalCount?: number; /** Days free first; left out for none. */ trialDays?: number})[];
  /** Why they can't be read now, in words. */
  unavailable: string | null;
  /** Bookings are paid to the owner's own account, where no memberships are sold. */
  ownProvider: boolean;
}

/** "£30.00 a month", "£80.00 every 3 months", in the dashboard. */
export const planPrice = (p: {interval: 'month' | 'year'; intervalCount?: number}, amount: string): string =>
  (p.intervalCount ?? 1) > 1 ? `${amount} every ${p.intervalCount} ${p.interval}s` : `${amount} a ${p.interval}`;

/** As stored, anything odd left out. */
export const plansOf = (json: unknown): MemberPlan[] =>
  Array.isArray(json) ? json.flatMap(p => (p && typeof p.key === 'string' && typeof p.name === 'string' ? [{key: p.key, name: p.name}] : [])).slice(0, MEMBER_LIMITS.plans) : [];

/** The columns of a service as its rules; null when neither is on. */
export function memberRulesOf(row: {memberPlans: unknown; membersOnly: boolean; memberFree: boolean; memberVisits: number | null}): MemberRules | null {
  if (!row.membersOnly && !row.memberFree) return null;
  return {plans: plansOf(row.memberPlans), only: row.membersOnly, free: row.memberFree, visits: row.memberFree ? row.memberVisits : null};
}

/** Both let in the same people: one booking of both asks nothing else of anybody. */
export const sameMembers = (a: Pick<MemberRules, 'only' | 'plans'> | null, b: Pick<MemberRules, 'only' | 'plans'> | null): boolean => {
  const who = (r: Pick<MemberRules, 'only' | 'plans'> | null) => (r?.only ? r.plans.map(p => p.key).sort().join() : '');
  return who(a) === who(b);
};
