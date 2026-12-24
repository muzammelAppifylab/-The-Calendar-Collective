/** Keys for the public API and AI assistants: shapes and limits shared by the routes and the dashboard. Browser-safe. */

/** What a key may do, each with everything before it. */
export const API_REACHES = ['read', 'book', 'all'] as const;
export type ApiReach = (typeof API_REACHES)[number];
export const isApiReach = (value: unknown): value is ApiReach => (API_REACHES as readonly unknown[]).includes(value);

/** Does a key of reach `held` cover something that needs `needed`? */
export const reaches = (held: ApiReach, needed: ApiReach) => API_REACHES.indexOf(held) >= API_REACHES.indexOf(needed);

export const API_KEY_LIMITS = {
  /** Keys per site. */
  keys: 20,
  name: 60,
  /** Calls a minute with one key. */
  perMinute: 120,
  /** How long a new key may last, in days (null: until it is removed). */
  days: [30, 90, 365],
} as const;

export interface ApiKeyItem {
  id: number;
  name: string;
  reach: ApiReach;
  /** The key's last 4 characters. */
  hint: string;
  /** Who made it: it acts as them. */
  owner: string;
  mine: boolean;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
}

/** Where they live on this site. */
export const API_PATH = '/site-api/v1';
export const MCP_PATH = '/site-api/mcp';
