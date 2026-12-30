import {useQuery} from '@tanstack/react-query';
import {createContext, useContext} from 'react';

import type {Abilities, Viewer} from '../lib/types';
import {meQuery, siteQuery} from './queries';

/** Data helpers every portal screen uses. The visual pieces are the kit: `./ui`. */

/** The year only when it isn't this one. */
const yearOf = (date: Date) => (date.getFullYear() === new Date().getFullYear() ? {} : {year: 'numeric' as const});

/** "Wed, Dec 30, 5:00 PM", as `formatWhen` writes a booking's time, with the year of another year. */
export function when(iso: string | null): string {
  if (!iso) return '–';
  const date = new Date(iso);
  return new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', ...yearOf(date), hour: 'numeric', minute: '2-digit'}).format(date);
}

/** "3 minutes ago", "yesterday", "Oct 12": for activity feeds and "last seen". */
export function ago(iso: string | null): string {
  if (!iso) return '–';
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat('en', {numeric: 'auto'});
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return rtf.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return rtf.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 7 * 86_400) return rtf.format(-Math.floor(seconds / 86_400), 'day');
  const date = new Date(iso);
  return new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', ...yearOf(date)}).format(date);
}

export interface Me {
  viewer: Viewer;
  roles: string[];
  abilities: Abilities;
}

/** Who is signed in, and what the portal may SHOW them. Shared by every screen. */
export function useMe() {
  return useQuery(meQuery);
}

/** Opens the shell's "New booking" drawer (staff book for a client), from any screen. */
export const StartBookingContext = createContext<() => void>(() => undefined);
export const useStartBooking = () => useContext(StartBookingContext);

/** The brand, for the sidebar. Public and cached on the server. */
export function useSite() {
  return useQuery(siteQuery);
}

/**
 * A count for a stat tile from the FIRST page of a keyset list: "12", or
 * "25+" when there are more. Never a COUNT query per request; a total that
 * must be exact comes from a counter kept in the Site Database on write.
 */
export const pageCount = (rows: unknown[] | undefined, more: boolean) =>
  rows ? `${rows.length}${more ? '+' : ''}` : null;
