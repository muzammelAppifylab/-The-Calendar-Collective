import {scopeOf} from '../platform/auth/codenames';
import type {HostPageAppointment} from './booking';

/**
 * Teams of hosts (`host_groups`): who is in one, and which of them look after it (src/server/reach.ts has what that
 * reaches). A team's public page is `/team/<slug>/`. The words on screen say "team"; the code says group, as the tables do.
 */
export const GROUP_LIMITS = {groups: 50, members: 100, name: 60, slug: {min: 3, max: 60}, text: 500, pageServices: 50} as const;

/** Does a role with `codenames` let people host? As the server decides it (`CAN_HOST`, src/server/host-people.ts). Pure. */
export const mayHost = (codenames: readonly string[]): boolean => scopeOf(new Set(codenames), 'site:booking:read') !== 'none';

export interface GroupMember {
  userId: number;
  name: string;
  /** Looks after the team: its services, bookings, hours and clients. */
  isAdmin: boolean;
  /** Their role lets them see bookings: without it, being the team's admin does nothing. */
  canHost: boolean;
  active: boolean;
}

export interface GroupSummary {
  id: number;
  name: string;
  slug: string;
  pageOn: boolean;
  members: number;
  admins: string[];
  services: number;
}

export interface GroupDetail {
  id: number;
  name: string;
  slug: string;
  text: string;
  pageOn: boolean;
  members: GroupMember[];
}

export interface GroupInput {
  name: string;
  /** '' = made from the name. */
  slug: string;
  text: string;
  pageOn: boolean;
  /** In the order the page shows them. */
  members: {userId: number; isAdmin: boolean}[];
}

/** Somebody who can be put in a team. */
export interface GroupPerson {
  id: number;
  name: string;
  canHost: boolean;
}

/** The teams the viewer is an admin of, with everybody in them (themselves included). */
export interface MyGroups {
  items: {id: number; name: string; members: {id: number; name: string}[]}[];
}

/** `/team/<slug>/`, as everybody sees it. */
export interface PublicTeam {
  slug: string;
  name: string;
  text: string;
  /** `slug`: their own page, when they have one. */
  members: {name: string; slug: string | null}[];
  appointments: HostPageAppointment[];
}
