import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import type {ImportPart, ImportResult} from '../lib/contact-import';
import type {CompaniesPage, ContactCard, ContactSetup, Deal, DealBoard, DealChoices, FieldKind, NotesPage, TodoPage} from '../lib/contacts';
import {siteFetch} from '../platform/browser';
import {read} from './api';

/** What staff keep about their contacts: the calls (`src/server/routes/contact-*.ts`) and their queries. */

const BASE = '/site-api/contacts';
const send = <T>(method: string, path: string, body?: unknown) =>
  read<T>(siteFetch(`${BASE}${path}`, {method, ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})}));
const get = <T>(path: string) => read<T>(siteFetch(`${BASE}${path}`));
const after = (cursor: string | undefined) => (cursor ? `?cursor=${encodeURIComponent(cursor)}` : '');

export type SetupPart = 'fields' | 'lists' | 'stages';

export interface DealPayload {
  title?: string;
  stageId?: number;
  amountMinor?: number | null;
  currency?: string | null;
  expectedOn?: string | null;
  ownerId?: number | null;
}

export interface CardPatch {
  firstName?: string;
  lastName?: string;
  phone?: string;
  company?: string;
  values?: Record<string, string>;
}

type Done = {ok: true};

export const contactApi = {
  add: (body: {firstName: string; lastName: string; email: string; phone: string; company: string}) => send<{id: string}>('POST', '', body),
  card: (id: string) => get<ContactCard>(`/${id}/card`),
  edit: (id: string, body: CardPatch) => send<Done>('PATCH', `/${id}/card`, body),
  favourite: (id: string, on: boolean) => send<Done>('PUT', `/${id}/favourite`, {on}),
  onList: (id: string, list: number, on: boolean) => send<Done>('PUT', `/${id}/lists/${list}`, {on}),
  notes: (id: string, cursor?: string) => get<NotesPage>(`/${id}/notes${after(cursor)}`),
  addNote: (id: string, body: string) => send<{id: number}>('POST', `/${id}/notes`, {body}),
  deleteNote: (id: string, note: number) => send<Done>('DELETE', `/${id}/notes/${note}`),
  remind: (id: string, body: {body: string; dueAt: string; byEmail: boolean}) => send<{id: number}>('POST', `/${id}/reminders`, body),
  reminderDone: (id: number, done: boolean) => send<Done>('PATCH', `/reminders/${id}`, {done}),
  deleteReminder: (id: number) => send<Done>('DELETE', `/reminders/${id}`),
  checkImport: (part: ImportPart, listId: number | null) => send<ImportResult>('POST', '/import/check', {...part, listId}),
  runImport: (part: ImportPart, listId: number | null) => send<ImportResult>('POST', '/import', {...part, listId}),
  // ---- the setup (site:booking:settings) ----
  switchDeals: (on: boolean) => send<ContactSetup>('PUT', '/setup/deals', {on}),
  addItem: (part: SetupPart, body: {name: string; kind?: FieldKind; options?: string[]}) => send<{id: number}>('POST', `/setup/${part}`, body),
  editItem: (part: SetupPart, id: number, body: {name?: string; options?: string[]}) => send<Done>('PATCH', `/setup/${part}/${id}`, body),
  orderItems: (part: SetupPart, ids: number[]) => send<Done>('POST', `/setup/${part}/order`, {ids}),
  removeItem: (part: SetupPart, id: number, moveTo?: number) => send<Done>('DELETE', `/setup/${part}/${id}${moveTo ? `?moveTo=${moveTo}` : ''}`),
  // ---- deals (a 404 while they are off) ----
  moreDeals: (stage: number, cursor: string, mine: boolean) => get<{items: Deal[]; nextCursor: string | null}>(`/deals?stage=${stage}&cursor=${cursor}${mine ? '&mine=1' : ''}`),
  addDeal: (contact: string, body: DealPayload) => send<{id: number}>('POST', `/${contact}/deals`, body),
  editDeal: (id: number, version: number, body: DealPayload) => send<Done>('PATCH', `/deals/${id}`, {...body, version}),
  deleteDeal: (id: number) => send<Done>('DELETE', `/deals/${id}`),
};

/** The owner's fields and lists, and whether deals are on. */
export const contactSetupQuery = queryOptions({queryKey: ['contacts', 'setup'], queryFn: () => get<ContactSetup>('/setup')});
/** Everything staff keep about one contact. */
export const contactCardQuery = (id: string) => queryOptions({queryKey: ['contacts', 'card', id], queryFn: () => contactApi.card(id)});
export const companiesQuery = infiniteQueryOptions({
  queryKey: ['contacts', 'companies'],
  initialPageParam: undefined as string | undefined,
  queryFn: ({pageParam}) => get<CompaniesPage>(`/companies${after(pageParam)}`),
  getNextPageParam: last => last.nextCursor ?? undefined,
});
/** The viewer's own reminders still to do. */
export const todoQuery = infiniteQueryOptions({
  queryKey: ['contacts', 'todo'],
  initialPageParam: undefined as string | undefined,
  queryFn: ({pageParam}) => get<TodoPage>(`/reminders${after(pageParam)}`),
  getNextPageParam: last => last.nextCursor ?? undefined,
});
export const dealBoardQuery = (mine: boolean) => queryOptions({queryKey: ['contacts', 'deals', mine], queryFn: () => get<DealBoard>(`/deals${mine ? '?mine=1' : ''}`)});
export const dealChoicesQuery = queryOptions({queryKey: ['contacts', 'deal-choices'], queryFn: () => get<DealChoices>('/deals/choices')});
