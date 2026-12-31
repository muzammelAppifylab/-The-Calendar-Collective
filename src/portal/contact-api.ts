import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import type {ImportPart, ImportResult} from '../lib/contact-import';
import type {CompaniesPage, ContactCard, ContactSetup, Deal, DealBoard, DealChoices, FieldKind, NotesPage, StageEnd, TodoPage} from '../lib/contacts';
import type {ContactMemberships} from '../lib/members';
import type {Audience, AudienceCount, CampaignItem, Moment, NewsOverview} from '../lib/news';
import {siteFetch} from '../platform/browser';
import {ApiError, read} from './api';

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

export interface MessagePayload {
  moment: Moment;
  days?: number;
  fieldId?: number;
  subject: string;
  body: string;
  active: boolean;
}

/** `contactApi.add`: this person is there already, as `contact`. */
export class ContactExists extends ApiError {
  constructor(
    message: string,
    fields: Record<string, string>,
    readonly contact: string
  ) {
    super(message, 409, fields, 'contact_exists');
  }
}

type NewContact = {firstName: string; lastName: string; email: string; phone: string; company: string};
type Done = {ok: true};
type NewsText = {subject: string; body: string};

export const contactApi = {
  add: async (body: NewContact) => {
    const sent = siteFetch(BASE, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
    // No answer at all: `read` says it in words.
    const answer = await sent.catch(() => null);
    if (answer?.status === 409) {
      const there = (await answer.clone().json().catch(() => null)) as {message?: string; fields?: Record<string, string>; id?: string} | null;
      if (there?.id) throw new ContactExists(there.message ?? 'This person is already in your contacts.', there.fields ?? {}, there.id);
    }
    return read<{id: string}>(sent);
  },
  card: (id: string) => get<ContactCard>(`/${id}/card`),
  edit: (id: string, body: CardPatch) => send<Done>('PATCH', `/${id}/card`, body),
  memberships: (id: string) => get<ContactMemberships>(`/${id}/memberships`),
  correctVisits: (id: string, membership: number, serviceId: number, visits: 1 | -1) => send<ContactMemberships>('POST', `/${id}/memberships/${membership}/visits`, {serviceId, visits}),
  favourite: (id: string, on: boolean) => send<Done>('PUT', `/${id}/favourite`, {on}),
  onList: (id: string, list: number, on: boolean) => send<Done>('PUT', `/${id}/lists/${list}`, {on}),
  manyOnList: (list: number, ids: string[], on: boolean) => send<{changed: number}>('POST', `/lists/${list}`, {ids, on}),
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
  addItem: (part: SetupPart, body: {name: string; kind?: FieldKind; options?: string[]; closed?: StageEnd | null}) => send<{id: number}>('POST', `/setup/${part}`, body),
  editItem: (part: SetupPart, id: number, body: {name?: string; options?: string[]; closed?: StageEnd | null}) => send<Done>('PATCH', `/setup/${part}/${id}`, body),
  orderItems: (part: SetupPart, ids: number[]) => send<Done>('POST', `/setup/${part}/order`, {ids}),
  removeItem: (part: SetupPart, id: number, moveTo?: number) => send<Done>('DELETE', `/setup/${part}/${id}${moveTo ? `?moveTo=${moveTo}` : ''}`),
  // ---- deals (a 404 while they are off) ----
  moreDeals: (stage: number, cursor: string, mine: boolean) => get<{items: Deal[]; nextCursor: string | null}>(`/deals?stage=${stage}&cursor=${cursor}${mine ? '&mine=1' : ''}`),
  addDeal: (contact: string, body: DealPayload) => send<{id: number}>('POST', `/${contact}/deals`, body),
  editDeal: (id: number, version: number, body: DealPayload) => send<Done>('PATCH', `/deals/${id}`, {...body, version}),
  deleteDeal: (id: number) => send<Done>('DELETE', `/deals/${id}`),
  // ---- emails to those who said yes ----
  previewNews: (body: NewsText) => send<{preview: {subject: string; text: string}}>('POST', '/emails/preview', body),
  testNews: (body: NewsText) => send<{to: string; test: boolean}>('POST', '/emails/test', body),
  sendNews: (body: NewsText & {audience: Audience}) => send<{id: number; total: number}>('POST', '/emails', body),
  actOnNews: (id: number, what: 'stop' | 'again') => send<Done>('POST', `/emails/${id}/${what}`),
  addMessage: (body: MessagePayload) => send<{id: number}>('POST', '/emails/messages', body),
  editMessage: (id: number, body: MessagePayload | {active: boolean}) => send<Done>('PATCH', `/emails/messages/${id}`, body),
  deleteMessage: (id: number) => send<Done>('DELETE', `/emails/messages/${id}`),
  newsOf: (id: string) => get<{yes: boolean; since: string | null; stopped: string | null}>(`/${id}/news`),
  stopNews: (id: string) => send<Done>('DELETE', `/${id}/news`),
};

/** The owner's fields and lists, and whether deals are on. */
export const contactSetupQuery = queryOptions({queryKey: ['contacts', 'setup'], queryFn: () => get<ContactSetup>('/setup')});
/** Everything staff keep about one contact. */
export const contactCardQuery = (id: string) => queryOptions({queryKey: ['contacts', 'card', id], queryFn: () => contactApi.card(id)});
export const contactMembershipsQuery = (id: string) => queryOptions({queryKey: ['contacts', 'memberships', id], queryFn: () => contactApi.memberships(id)});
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
