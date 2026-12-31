import {useQuery} from '@tanstack/react-query';
import {type FormEvent, useEffect, useState} from 'react';

import type {Abilities, Viewer} from '../lib/types';
import {meQuery, siteQuery} from './queries';

/** Data helpers every portal screen uses. The visual pieces are the kit: `./ui`. */

export const when = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'}).format(new Date(iso))
    : '—';

/** "3 min ago", "yesterday", "12 Oct": for activity feeds and "last seen". */
export function ago(iso: string | null): string {
  if (!iso) return '—';
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat('en', {numeric: 'auto'});
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return rtf.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return rtf.format(-Math.floor(seconds / 3600), 'hour');
  if (seconds < 7 * 86_400) return rtf.format(-Math.floor(seconds / 86_400), 'day');
  return new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'}).format(new Date(iso));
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

const SEARCH_PAUSE_MS = 350;
const cleanSearch = (text: string) => text.trim().replace(/\s+/g, ' ');

/**
 * A list's search box: typed freely, applied after a short pause, at once with Enter, and followed when `applied`
 * changes elsewhere ("Clear all", the Back button).
 */
export function useSearchBox(applied: string, apply: (words: string) => void) {
  const [text, setText] = useState(applied);
  const [last, setLast] = useState(applied);
  if (last !== applied) {
    setLast(applied);
    // Not while it is this very text, still being typed: its last space must stay.
    if (cleanSearch(text) !== applied) setText(applied);
  }
  useEffect(() => {
    const words = cleanSearch(text);
    if (words === applied) return;
    const timer = window.setTimeout(() => apply(words), words ? SEARCH_PAUSE_MS : 0);
    return () => window.clearTimeout(timer);
    // Only the typed words restart the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    apply(cleanSearch(text));
  };
  return {text, setText, onSubmit};
}

/** A value once it has stood still for a moment: what is being typed, for suggestions. */
export function usePaused<T>(value: T): T {
  const [paused, setPaused] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setPaused(value), SEARCH_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [value]);
  return paused;
}
