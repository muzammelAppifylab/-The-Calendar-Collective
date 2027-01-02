import {infiniteQueryOptions, keepPreviousData, queryOptions} from '@tanstack/react-query';

import type {ImportPart, ImportResult} from '../lib/contact-import';
import type {ContactCard, ContactSetup, FieldKind, NotesPage} from '../lib/contacts';
import type {Audience, AudienceCount, CampaignItem, Moment, NewsOverview} from '../lib/news';
import {siteFetch} from '../platform/browser';
import {read} from './api';

/** What staff keep about their contacts: the calls (`src/server/routes/contact-*.ts`) and their queries. */

const BASE = '/site-api/contacts';
const send = <T>(method: string, path: string, body?: unknown) =>
  read<T>(siteFetch(`${BASE}${path}`, {method, ...(body === undefined ? {} : {headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})}));
const get = <T>(path: string) => read<T>(siteFetch(`${BASE}${path}`));
const after = (cursor: string | undefined) => (cursor ? `?cursor=${encodeURIComponent(cursor)}` : '');

export type SetupPart = 'fields' | 'lists';

export interface CardPatch {
  firstName?: string;
  lastName?: string;
  phone?: string;
  company?: string;
  values?: Record<string, string>;
}

export interface MessagePayload {
  moment: Moment;
  days?: number;
  fieldId?: number;
  subject: string;
  body: string;
  active: boolean;
}

type Done = {ok: true};
type NewsText = {subject: string; body: string};

export const contactApi = {
  add: (body: {firstName: string; lastName: string; email: string; phone: string; company: string}) => send<{id: string}>('POST', '', body),
  companies: (search: string) => get<{items: string[]}>(`/company-names?search=${encodeURIComponent(search)}`),
  companyAt: (domain: string) => get<{items: string[]}>(`/company-names?domain=${encodeURIComponent(domain)}`),
  card: (id: string) => get<ContactCard>(`/${id}/card`),
  edit: (id: string, body: CardPatch) => send<Done>('PATCH', `/${id}/card`, body),
  favourite: (id: string, on: boolean) => send<Done>('PUT', `/${id}/favourite`, {on}),
  onList: (id: string, list: number, on: boolean) => send<Done>('PUT', `/${id}/lists/${list}`, {on}),
  manyOnList: (list: number, ids: string[]) => send<{added: number}>('POST', `/lists/${list}`, {ids}),
  notes: (id: string, cursor?: string) => get<NotesPage>(`/${id}/notes${after(cursor)}`),
  addNote: (id: string, body: string) => send<{id: number}>('POST', `/${id}/notes`, {body}),
  deleteNote: (id: string, note: number) => send<Done>('DELETE', `/${id}/notes/${note}`),
  checkImport: (part: ImportPart, listId: number | null) => send<ImportResult>('POST', '/import/check', {...part, listId}),
  runImport: (part: ImportPart, listId: number | null) => send<ImportResult>('POST', '/import', {...part, listId}),
  // ---- the setup (site:booking:settings) ----
  addItem: (part: SetupPart, body: {name: string; kind?: FieldKind; options?: string[]}) => send<{id: number}>('POST', `/setup/${part}`, body),
  editItem: (part: SetupPart, id: number, body: {name?: string; options?: string[]}) => send<Done>('PATCH', `/setup/${part}/${id}`, body),
  orderItems: (part: SetupPart, ids: number[]) => send<Done>('POST', `/setup/${part}/order`, {ids}),
  removeItem: (part: SetupPart, id: number) => send<Done>('DELETE', `/setup/${part}/${id}`),
  // ---- emails to those who said yes ----
  previewNews: (body: NewsText) => send<{preview: {subject: string; text: string}}>('POST', '/emails/preview', body),
  testNews: (body: NewsText) => send<{to: string}>('POST', '/emails/test', body),
  sendNews: (body: NewsText & {audience: Audience}) => send<{id: number; total: number}>('POST', '/emails', body),
  actOnNews: (id: number, what: 'stop' | 'again') => send<Done>('POST', `/emails/${id}/${what}`),
  addMessage: (body: MessagePayload) => send<{id: number}>('POST', '/emails/messages', body),
  editMessage: (id: number, body: MessagePayload | {active: boolean}) => send<Done>('PATCH', `/emails/messages/${id}`, body),
  deleteMessage: (id: number) => send<Done>('DELETE', `/emails/messages/${id}`),
  newsOf: (id: string) => get<{yes: boolean; since: string | null; stopped: string | null}>(`/${id}/news`),
  stopNews: (id: string) => send<Done>('DELETE', `/${id}/news`),
};

/** The owner's fields and lists. */
export const contactSetupQuery = queryOptions({queryKey: ['contacts', 'setup'], queryFn: () => get<ContactSetup>('/setup')});
/** Companies already saved, by part of their name. */
export const companiesQuery = (search: string) => queryOptions({queryKey: ['contacts', 'companies', search], queryFn: () => contactApi.companies(search), enabled: search.length > 0, staleTime: 60_000, placeholderData: keepPreviousData});
/** Where people with an address at this domain work, as far as their cards say. */
export const companyAtQuery = (domain: string) => queryOptions({queryKey: ['contacts', 'companies', 'at', domain], queryFn: () => contactApi.companyAt(domain), enabled: domain.length > 0, staleTime: 60_000});
/** Everything staff keep about one contact. */
export const contactCardQuery = (id: string) => queryOptions({queryKey: ['contacts', 'card', id], queryFn: () => contactApi.card(id)});
/** How many said yes to news emails, and the automatic ones. */
export const newsQuery = queryOptions({queryKey: ['contacts', 'news'], queryFn: () => get<NewsOverview>('/emails')});
/** What was sent; looked at again while one is on its way. */
export const newsSentQuery = infiniteQueryOptions({
  queryKey: ['contacts', 'news', 'sent'],
  initialPageParam: undefined as string | undefined,
  queryFn: ({pageParam}) => get<{items: CampaignItem[]; nextCursor: string | null}>(`/emails/sent${after(pageParam)}`),
  getNextPageParam: last => last.nextCursor ?? undefined,
  refetchInterval: query => (query.state.data?.pages.some(p => p.items.some(i => i.status === 'sending' && !i.problem)) ? 5000 : false),
});
export const newsAudienceQuery = (audience: Audience | null) =>
  queryOptions({queryKey: ['contacts', 'news', 'audience', audience], enabled: audience !== null, staleTime: 10_000, queryFn: () => send<AudienceCount>('POST', '/emails/audience', {audience})});
