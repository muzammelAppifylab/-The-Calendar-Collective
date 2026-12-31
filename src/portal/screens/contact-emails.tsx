import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import {type Audience, type AutoMessage, type CampaignItem, DEFAULT_WORDING, describeMoment, FIRST_NAME_TAG, MOMENT_LABELS, MOMENTS, type Moment, NEWS_LIMITS as L, newsTextProblem, readableNews, readyNews} from '../../lib/news';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatTime, formatWhen} from '../booking-shared';
import {useLeaveCheck} from '../shared';
import {contactApi, contactSetupQuery, type MessagePayload, newsAudienceQuery, newsQuery, newsSentQuery} from '../contact-api';
import {type OwnTexts, sameTexts} from '../../lib/own-texts';
import {bookingSettingsQuery, contactsQuery} from '../queries';
import {InsertTag, useInsertTag} from './insert-tag';
import {OtherLanguages} from './other-languages';
import {PreviewAndTest} from './preview-and-test';
import {Badge, Button, Card, Drawer, EmptyState, ErrorNote, Field, IconButton, LoadingBlock, LoadMore, Menu, Notice, SearchInput, Select, StatusBadge, Switch, useConfirm, useForm, useToast} from '../ui';

const people = (n: number) => (n === 1 ? '1 person' : `${n.toLocaleString()} people`);
const TEXT_RULES = {
  subject: [(v: string) => (v.trim() ? null : 'Write a subject.'), (v: string) => newsTextProblem(v)],
  body: [(v: string) => (v.trim() ? null : 'Write your email.'), (v: string) => newsTextProblem(v)],
};
const isFieldError = (error: unknown) => error instanceof ApiError && Object.keys(error.fields).length > 0;

const NEWS_TAGS = [{name: FIRST_NAME_TAG.replace(/[{}]/g, ''), label: 'Their first name'}];

/** The subject and the text of an email, with "Preview" and "Send me a test"; `form`: `useForm` with both. */
function EmailText({form}: {form: ReturnType<typeof useForm<{subject: string; body: string} & Record<string, string>>>}) {
  const {insert, used} = useInsertTag(form);
  const ready = [...TEXT_RULES.subject.map(r => r(form.values.subject)), ...TEXT_RULES.body.map(r => r(form.values.body))].every(x => !x);
  return (
    <>
      <InsertTag tags={NEWS_TAGS} onInsert={insert} what="Their first name" />
      <Field id="f-subject" label="Subject" error={form.error('subject')}>
        <input {...form.field('subject')} {...used('subject')} autoComplete="off" maxLength={L.subject} />
      </Field>
      <Field id="f-body" label="Email" error={form.error('body')} hint={`${form.values.body.length >= L.body ? `This is as long as it can be (${L.body.toLocaleString()} characters): anything after it was cut. ` : ''}Plain text: a blank line starts a new paragraph. An unsubscribe link is added below.`}>
        <textarea {...form.field('body')} {...used('body')} rows={10} maxLength={L.body} />
      </Field>
      <PreviewAndTest draft={{subject: form.values.subject.trim(), body: form.values.body.trim()}} onPreview={contactApi.previewNews} onTest={contactApi.testNews} ready={ready} links />
    </>
  );
}

type Picked = {id: string; name: string};

/** People one by one: type, press to add. */
function PickPeople({picked, onChange}: {picked: Picked[]; onChange: (picked: Picked[]) => void}) {
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const found = useInfiniteQuery({...contactsQuery({search}), enabled: search.length > 0});
  const rows = found.data?.pages[0]?.items.slice(0, 8);
  const look = () => setSearch(typed.trim().replace(/\s+/g, ' '));
  // By itself, a short pause after typing (`SearchBox` is a form, and this is inside one).
  useEffect(() => {
    const timer = window.setTimeout(look, typed.trim() ? 350 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);
  return (
    <div className="form-stack">
      <SearchInput
        label="Search contacts by the start of a name, company or email"
        placeholder="Name, company or email"
        value={typed}
        autoComplete="off"
        onChange={event => setTyped(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter') return;
          // The form around it is the email's.
          event.preventDefault();
          look();
        }}
      />
      {found.error && <ErrorNote error={found.error} />}
      {search && found.isPending && <LoadingBlock rows={2} />}
      {rows && !rows.length && <p className="muted">Nobody matches.</p>}
      {rows && rows.length > 0 && (
        <ul className="list" aria-label="People found">
          {rows.map(c => {
            const added = picked.some(p => p.id === c.id);
            return (
              <li key={c.id} className="list-row">
                <span className="list-row-text">
                  <span className="list-row-title">{c.name}</span>
                  <span className="list-row-sub">{c.email ?? 'No email address'}</span>
                </span>
                <Button variant="secondary" size="sm" disabled={added || !c.email || picked.length >= L.people} onClick={() => onChange([...picked, {id: c.id, name: c.name}])} aria-label={`Add ${c.name}`}>
                  {added ? 'Added' : 'Add'}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {picked.length > 0 && (
        <div className="news-picked">
          {picked.map(p => (
            <Badge key={p.id} tone="brand">
              {p.name}
              <button type="button" className="contact-chip-x" aria-label={`Take ${p.name} out`} onClick={() => onChange(picked.filter(x => x.id !== p.id))}>
                ×
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

/** An email that isn't sent yet. */
type NewsDraft = {subject: string; body: string; to: string; picked: Picked[]};
const NO_DRAFT: NewsDraft = {subject: '', body: '', to: 'all', picked: []};

/** "Write an email": who, what, and how many of them said yes, before it is sent. `onClose` gets what to go on with next time. */
function ComposeNews({draft, onClose}: {draft: NewsDraft; onClose: (draft: NewsDraft) => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const setup = useQuery(contactSetupQuery);
  const form = useForm<{subject: string; body: string} & Record<string, string>>({subject: draft.subject, body: draft.body}, TEXT_RULES);
  const [to, setTo] = useState(draft.to);
  const [picked, setPicked] = useState<Picked[]>(draft.picked);
  const close = () => onClose({subject: form.values.subject, body: form.values.body, to, picked});
  // Closing keeps it; leaving the page doesn't.
  useLeaveCheck(Boolean(form.values.subject.trim() || form.values.body.trim()));
  const audience: Audience | null = to === 'all' ? {to: 'all'} : to === 'people' ? (picked.length ? {to: 'people', ids: picked.map(p => p.id)} : null) : {to: 'list', listId: Number(to)};
  const count = useQuery(newsAudienceQuery(audience));
  const send = useMutation({
    mutationFn: (body: {subject: string; body: string; audience: Audience}) => contactApi.sendNews(body),
    onSuccess: made => {
      void queryClient.invalidateQueries({queryKey: ['contacts', 'news']});
      toast.success(`On its way to ${people(made.total)}.`);
      onClose(NO_DRAFT);
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  const submit = form.submit(async v => {
    if (!audience || !count.data?.yes) return;
    const sure = await confirm({title: `Send to up to ${people(count.data.yes)}?`, body: 'Once it is on its way it can’t be taken back.', confirmLabel: 'Send'});
    if (sure) send.mutate({subject: v.subject.trim(), body: v.body.trim(), audience});
  });
  return (
    <Drawer
      open
      onClose={close}
      dismissible={!send.isPending}
      ownCloseCheck
      title="Write an email"
      description="Only people who said yes to news emails get it. Close it any time: what you wrote stays while this page is open."
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={send.isPending}>
            Close
          </Button>
          <Button type="submit" icon="mail" disabled={!count.data?.yes} pending={send.isPending} pendingLabel="Sending…">
            Send
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="news-to" label="To">
          <Select
            id="news-to"
            value={to}
            onChange={event => setTo(event.target.value)}
            options={[{value: 'all', label: 'Everybody who said yes'}, ...(setup.data?.lists ?? []).map(l => ({value: String(l.id), label: `List: ${l.name}`})), {value: 'people', label: 'People I pick'}]}
          />
        </Field>
        {to === 'people' && <PickPeople picked={picked} onChange={setPicked} />}
        <p className="field-hint" role="status">
          {!audience
            ? 'Pick at least one person.'
            : count.error
              ? count.error.message
              : !count.data
                ? 'Counting…'
                : count.data.yes
                  ? `Up to ${people(count.data.yes)} will get it.${count.data.leftOut ? ` ${people(count.data.leftOut)} left out: no yes to news emails, no address, or blocked.` : ''}`
                  : 'Nobody here said yes to news emails yet, so there is nobody to send it to.'}
        </p>
        <EmailText form={form} />
        {send.error && !isFieldError(send.error) && <ErrorNote error={send.error} title="Not sent" />}
      </div>
    </Drawer>
  );
}

/** When the automatic ones start each day (`AUTO_HOUR`, src/server/campaigns.ts), on this reader's clock. */
const autoTime = () => formatTime(new Date(new Date().setUTCHours(9, 0, 0, 0)).toISOString());

/** What a new one starts with, per moment, until somebody types their own. */
const ready = (moment: Moment) => readyNews(moment, `${location.origin}/services/`);

/** One automatic email: when, and what. */
function MessageDrawer({message, canSetUp, onClose}: {message: AutoMessage | null; canSetUp: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const setup = useQuery(contactSetupQuery);
  const dates = setup.data?.fields.filter(f => f.kind === 'date') ?? [];
  const form = useForm<{subject: string; body: string} & Record<string, string>>(
    {moment: message?.moment ?? 'after_last', days: String(message?.days || 30), fieldId: message?.fieldId ? String(message.fieldId) : '', ...(message ? {subject: message.subject, body: message.body} : ready('after_last'))},
    TEXT_RULES
  );
  const [active, setActive] = useState(message?.active ?? true);
  const [tried, setTried] = useState(false);
  const moment = form.values.moment as Moment;
  const onDate = moment === 'date_field';
  const days = Number(form.values.days);
  const daysProblem = !onDate && !(/^\d{1,3}$/.test(form.values.days!.trim()) && days >= L.days.min && days <= L.days.max) ? `Give ${L.days.min} to ${L.days.max} days.` : null;
  const fieldProblem = onDate && !form.values.fieldId ? 'Choose a date.' : null;
  const pick = (next: Moment) => {
    const [ours, theirs] = [ready(moment), ready(next)];
    form.set('moment', next);
    for (const key of ['subject', 'body'] as const) if (!form.values[key].trim() || form.values[key] === ours[key]) form.set(key, theirs[key]);
  };
  const addBirthday = useMutation({
    mutationFn: () => contactApi.addItem('fields', {name: 'Birthday', kind: 'date'}),
    onSuccess: async made => {
      await queryClient.invalidateQueries({queryKey: contactSetupQuery.queryKey});
      form.set('fieldId', String(made.id));
    },
  });
  const save = useMutation<unknown, Error, MessagePayload>({
    mutationFn: body => (message ? contactApi.editMessage(message.id, body) : contactApi.addMessage(body)),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['contacts', 'news']});
      toast.success(message ? 'Email saved.' : 'Email added.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  const submit = form.submit(v => {
    if (daysProblem || fieldProblem) return;
    save.mutate({moment, ...(onDate ? {fieldId: Number(v.fieldId)} : {days}), subject: v.subject.trim(), body: v.body.trim(), active});
  });
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title={message ? 'Edit automatic email' : 'New automatic email'}
      description={`Goes out each day at about ${autoTime()} your time, only to people who said yes to news emails. Nobody gets more than one automatic email a week.`}
      onSubmit={event => {
        setTried(true);
        submit(event);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            {message ? 'Save email' : 'Add email'}
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-moment" label="When" hint={onDate ? undefined : moment === 'after_last' ? 'Not sent to somebody who has a booking still to come.' : undefined}>
          <Select {...form.field('moment')} onChange={event => pick(event.target.value as Moment)} options={MOMENTS.map(m => ({value: m, label: MOMENT_LABELS[m]}))} />
        </Field>
        {onDate ? (
          dates.length ? (
            <Field id="f-fieldId" label="Which date" error={form.error('fieldId') ?? (tried ? (fieldProblem ?? undefined) : undefined)}>
              <Select {...form.field('fieldId')} options={[{value: '', label: 'Choose…'}, ...dates.map(f => ({value: String(f.id), label: f.name}))]} />
            </Field>
          ) : (
            <Notice tone="info" title="You keep no dates about contacts yet">
              {canSetUp ? 'Add a Birthday field, then write each client’s birthday in their contact.' : 'Ask somebody who may change booking settings to add a Birthday field.'}
              {canSetUp && (
                <div>
                  <Button variant="secondary" size="sm" icon="plus" pending={addBirthday.isPending} pendingLabel="Adding…" onClick={() => addBirthday.mutate()}>
                    Add a Birthday field
                  </Button>
                </div>
              )}
              {addBirthday.error && <ErrorNote error={addBirthday.error} title="Not added" />}
              {tried && fieldProblem && !canSetUp && <span className="field-error">{fieldProblem}</span>}
            </Notice>
          )
        ) : (
          <Field id="f-days" label="How many days after" error={form.error('days') ?? (tried ? (daysProblem ?? undefined) : undefined)}>
            <input {...form.field('days')} inputMode="numeric" autoComplete="off" maxLength={3} />
          </Field>
        )}
        <EmailText form={form} />
        <Switch label="On" description="Off: nothing more is sent." checked={active} onChange={setActive} />
        {save.error && !isFieldError(save.error) && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}

/** The question on the booking form that somebody's yes comes from. Off, clients see nothing of it. `bare`: nothing else is here yet. */
function AskForYes({yes, readOnly, bare}: {yes: number; readOnly: boolean; bare: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useQuery(bookingSettingsQuery);
  const settings = query.data?.settings;
  // The words in other languages, once somebody writes them here; until then, as they are saved.
  const [written, setWritten] = useState<OwnTexts | undefined>(undefined);
  const texts = written ?? settings?.texts;
  const form = useForm({newsText: settings?.newsText ?? ''}, {newsText: []});
  const save = useMutation({
    mutationFn: (body: Parameters<typeof bookingApi.saveSettings>[0]) => bookingApi.saveSettings(body),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      form.reset({newsText: data.settings.newsText});
      setWritten(undefined);
      toast.success('Saved.');
    },
    onError: error => (error instanceof ApiError && Object.keys(error.fields).length ? form.setServerErrors(error.fields) : toast.danger(error.message)),
  });
  const saving = (key: string) => save.isPending && key in save.variables;
  const changed = settings && (form.values.newsText.trim() !== settings.newsText || !sameTexts(texts, settings.texts));
  return (
    <Card
      title={bare ? 'News emails' : 'Who said yes'}
      description={
        bare
          ? 'Write to your clients about offers and news. Only people who say yes get them: turn on a tick box on your booking form, and write your first email once somebody ticked it.'
          : `${yes ? `${people(yes)} said yes to news emails.` : 'Nobody said yes to news emails yet.'} An address typed without signing in counts once they press the link in their confirmation email.`
      }
      footer={
        settings?.newsEnabled && !readOnly ? (
          <Button type="submit" form="news-words" disabled={!changed} pending={saving('newsText')} pendingLabel="Saving…">
            Save
          </Button>
        ) : undefined
      }>
      {query.isLoadingError ? (
        <ErrorNote error={query.error} />
      ) : !settings ? (
        <LoadingBlock rows={2} />
      ) : (
        <form id="news-words" className="form-stack" noValidate onSubmit={form.submit(v => save.mutate({newsText: v.newsText.trim(), ...(written ? {texts: {newsText: written.newsText ?? {}}} : {})}))}>
          <Switch
            label="Ask on the booking form"
            description="A tick box, empty to begin with. Clients book the same with or without it."
            checked={settings.newsEnabled}
            pending={saving('newsEnabled')}
            disabled={readOnly || save.isPending}
            onChange={newsEnabled => save.mutate({newsEnabled})}
          />
          {settings.newsEnabled && (
            <Field id="f-newsText" label="Words beside the tick box" optional error={form.error('newsText')} hint="Say what they will get. Each yes keeps the words it was given to.">
              <input {...form.field('newsText')} maxLength={L.wording} placeholder={DEFAULT_WORDING} autoComplete="off" readOnly={readOnly} />
            </Field>
          )}
          {settings.newsEnabled && (
            <OtherLanguages
              alone
              readOnly={readOnly}
              errors={save.error instanceof ApiError ? save.error.fields : undefined}
              parts={[{texts, onChange: setWritten, fields: [{field: 'newsText', label: 'Words beside the tick box', typed: form.values.newsText, max: L.wording, empty: DEFAULT_WORDING}]}]}
            />
          )}
          {readOnly && <p className="muted">Only somebody who may change booking settings can change these.</p>}
        </form>
      )}
    </Card>
  );
}

function Automatic({messages, canSetUp, adding, onAdded}: {messages: AutoMessage[]; canSetUp: boolean; adding: boolean; onAdded: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<AutoMessage | 'new' | null>(null);
  const saved = () => queryClient.invalidateQueries({queryKey: ['contacts', 'news']});
  const turn = useMutation({
    mutationFn: (m: {id: number; active: boolean}) => contactApi.editMessage(m.id, {active: m.active}),
    onSuccess: (_, m) => {
      toast.success(m.active ? 'Turned on.' : 'Turned off.');
      return saved();
    },
    onError: error => toast.danger(error.message),
  });
  const remove = useMutation({mutationFn: (id: number) => contactApi.deleteMessage(id), onSuccess: saved});
  const askRemove = async (m: AutoMessage) => {
    const gone = await confirm({title: `Delete “${readableNews(m.subject)}”?`, body: 'It is removed for good, and nothing more is sent for it.', confirmLabel: 'Delete email', pendingLabel: 'Deleting…', action: () => remove.mutateAsync(m.id)});
    if (gone) toast.success('Email deleted.');
  };
  return (
    <Card
      title="Automatic emails"
      description="Like “We miss you” 30 days after the last appointment, or a birthday wish."
      flush={messages.length > 0}
      actions={
        messages.length < L.messages && (
          <Button variant="secondary" size="sm" icon="plus" onClick={() => setEditing('new')}>
            Add
          </Button>
        )
      }>
      {messages.length ? (
        <ul className="list" aria-label="Automatic emails">
          {messages.map(m => (
            <li key={m.id} className="list-row">
              <button type="button" className="link-button list-row-text" onClick={() => setEditing(m)}>
                <span className="list-row-title">{readableNews(m.subject)}</span>
                <span className="list-row-sub">{`${describeMoment(m)} · ${m.sent.toLocaleString()} sent in the last 90 days`}</span>
              </button>
              <StatusBadge tone={m.active ? 'success' : 'neutral'}>{m.active ? 'On' : 'Off'}</StatusBadge>
              <Menu
                label={`Actions for ${readableNews(m.subject)}`}
                disabled={turn.isPending || remove.isPending}
                items={[
                  {label: 'Edit', icon: 'pencil', onSelect: () => setEditing(m)},
                  {label: m.active ? 'Turn off' : 'Turn on', icon: m.active ? 'ban' : 'check', onSelect: () => turn.mutate({id: m.id, active: !m.active})},
                  'separator',
                  {label: 'Delete', icon: 'trash', danger: true, onSelect: () => void askRemove(m)},
                ]}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">None yet.</p>
      )}
      {(editing || adding) && (
        <MessageDrawer
          message={editing === 'new' ? null : editing}
          canSetUp={canSetUp}
          onClose={() => {
            setEditing(null);
            if (adding) onAdded();
          }}
        />
      )}
    </Card>
  );
}

const STATUS = {sending: {tone: 'brand', label: 'Sending'}, sent: {tone: 'success', label: 'Sent'}, stopped: {tone: 'danger', label: 'Stopped'}} as const;

function SentRow({item}: {item: CampaignItem}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const act = useMutation({
    mutationFn: (what: 'stop' | 'again') => contactApi.actOnNews(item.id, what),
    onSettled: () => queryClient.invalidateQueries({queryKey: ['contacts', 'news']}),
    onError: error => toast.danger(error.message),
  });
  const left = item.total - item.sent - item.leftOut;
  const stop = async () => {
    if (await confirm({title: 'Stop sending?', body: `${people(left)} won’t get it. Whoever has it already keeps it.`, confirmLabel: 'Stop', tone: 'danger'})) act.mutate('stop');
  };
  return (
    <li className="list-row">
      <button type="button" className="link-button list-row-text" onClick={() => setOpen(true)}>
        <span className="list-row-title">{readableNews(item.subject)}</span>
        <span className="list-row-sub">
          {[formatWhen(item.createdAt), `sent to ${item.sent.toLocaleString()} of ${item.total.toLocaleString()}`, item.automatic ? 'automatic' : item.by].filter(Boolean).join(' · ')}
        </span>
        {item.problem && <span className="list-row-sub">{item.problem}</span>}
      </button>
      <StatusBadge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</StatusBadge>
      {item.status === 'sending' && left > 0 && <IconButton icon="x" size="sm" label={`Stop sending ${readableNews(item.subject)}`} pending={act.isPending} onClick={() => void stop()} />}
      {item.status === 'stopped' && left > 0 && (
        <Button variant="secondary" size="sm" pending={act.isPending} pendingLabel="Sending…" onClick={() => act.mutate('again')}>
          Send again
        </Button>
      )}
      {open && (
        <Drawer
          open
          onClose={() => setOpen(false)}
          title={readableNews(item.subject)}
          description={`Sent to ${item.sent.toLocaleString()} of ${people(item.total)}${item.leftOut ? `, ${item.leftOut.toLocaleString()} left out: they stopped news emails first, or were blocked` : ''}. Whoever used the unsubscribe link is skipped too, and still counted here.`}
          footer={
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Close
            </Button>
          }>
          <span className="automation-preview">{readableNews(item.body)}</span>
        </Drawer>
      )}
    </li>
  );
}

/** What the News tab reads. `bare`: news is off and there is nothing of it. */
function useNews() {
  const query = useQuery(newsQuery);
  const sent = useInfiniteQuery(newsSentQuery);
  const settings = useQuery(bookingSettingsQuery);
  const items = sent.data?.pages.flatMap(p => p.items);
  const loading = !query.data || settings.isPending || sent.isPending;
  // What was sent, a yes and an automatic email stay in sight when the question is turned off: they go on.
  const bare = Boolean(!loading && settings.data && !settings.data.settings.newsEnabled && !query.data?.yes && !query.data?.messages.length && !items?.length && !sent.error);
  return {query, sent, items, loading, bare};
}

/** "Write an email", in the page's header, once there is news to send. */
export function WriteNews({onWrite}: {onWrite: () => void}) {
  const {loading, bare} = useNews();
  if (loading || bare) return null;
  return (
    <Button icon="mail" onClick={onWrite}>
      Write an email
    </Button>
  );
}

/**
 * Emails › News: who said yes, automatic emails, and what was sent. While news is off and there is nothing of it, only the
 * switch. `adding`: open on a new automatic email (a "come back" email); `writing`: the header's button was pressed.
 */
export function NewsEmails({canSetUp, adding, onAdded, writing, onWritten}: {canSetUp: boolean; adding: boolean; onAdded: () => void; writing: boolean; onWritten: () => void}) {
  const {query, sent, items, loading, bare} = useNews();
  const draft = useRef(NO_DRAFT);
  if (query.error && !query.data) return <ErrorNote error={query.error} />;
  if (loading || !query.data) return <LoadingBlock rows={6} />;
  const {yes, messages} = query.data;
  if (bare)
    return (
      <div className="news-stack">
        {adding && (
          <Notice tone="info" title="First, let clients say yes">
            A “come back” email goes only to people who said yes to news. {canSetUp ? 'Turn on “Ask on the booking form”, and your email opens here.' : 'Ask somebody who manages the booking settings to turn it on.'}
          </Notice>
        )}
        <AskForYes yes={0} readOnly={!canSetUp} bare />
      </div>
    );
  return (
    <div className="news-stack">
      <AskForYes yes={yes} readOnly={!canSetUp} bare={false} />
      <Automatic messages={messages} canSetUp={canSetUp} adding={adding} onAdded={onAdded} />
      <Card title="Sent" flush={Boolean(items?.length)}>
        {items?.length ? (
          <ul className="list" aria-label="Emails sent">
            {items.map(item => (
              <SentRow key={item.id} item={item} />
            ))}
          </ul>
        ) : sent.error ? (
          <ErrorNote error={sent.error} />
        ) : (
          <EmptyState icon="mail" title="Nothing sent yet">
            Press “Write an email” to send your first one.
          </EmptyState>
        )}
        {items?.length && sent.error ? <ErrorNote error={sent.error} /> : null}
      </Card>
      <LoadMore query={sent} />
      {writing && (
        <ComposeNews
          draft={draft.current}
          onClose={next => {
            draft.current = next;
            onWritten();
          }}
        />
      )}
    </div>
  );
}

/** In a contact's details: their yes to news emails, and stopping it when they ask. */
export function NewsYes({id, canStop}: {id: string; canStop: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const query = useQuery({queryKey: ['contacts', 'news-of', id], queryFn: () => contactApi.newsOf(id)});
  const stop = useMutation({
    mutationFn: () => contactApi.stopNews(id),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['contacts']}),
    onError: error => toast.danger(error.message),
  });
  const ask = async () => {
    if (await confirm({title: 'Stop news emails to them?', body: 'Only they can say yes again. Emails about their bookings still come.', confirmLabel: 'Stop', tone: 'danger'})) stop.mutate();
  };
  if (!query.data) return <span className="muted">{query.error ? 'Couldn’t load' : '…'}</span>;
  const {yes, since, stopped} = query.data;
  if (!yes) return <>{stopped ? `Stopped ${formatWhen(stopped)}` : 'Didn’t say yes'}</>;
  return (
    <>
      {`Yes, since ${formatWhen(since!)}`}{' '}
      {canStop && (
        <Button variant="link" size="sm" pending={stop.isPending} onClick={() => void ask()}>
          Stop
        </Button>
      )}
    </>
  );
}
