import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {type Audience, type AutoMessage, type CampaignItem, DEFAULT_WORDING, describeMoment, FIRST_NAME_TAG, MOMENT_LABELS, MOMENTS, type Moment, NEWS_LIMITS as L, newsTextProblem, readyNews} from '../../lib/news';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {contactApi, contactSetupQuery, type MessagePayload, newsAudienceQuery, newsQuery, newsSentQuery} from '../contact-api';
import {type OwnTexts, sameTexts} from '../../lib/own-texts';
import {bookingSettingsQuery, contactsQuery} from '../queries';
import {InsertTag, useInsertTag} from './insert-tag';
import {OtherLanguages} from './other-languages';
import {Badge, Button, Card, Drawer, EmptyState, ErrorNote, Field, IconButton, LoadingBlock, LoadMore, Menu, Notice, SearchInput, Select, Switch, useConfirm, useForm, useToast} from '../ui';

const people = (n: number) => (n === 1 ? '1 person' : `${n.toLocaleString()} people`);
const TEXT_RULES = {
  subject: [(v: string) => (v.trim() ? null : 'Write a subject.'), (v: string) => newsTextProblem(v)],
  body: [(v: string) => (v.trim() ? null : 'Write your email.'), (v: string) => newsTextProblem(v)],
};
const isFieldError = (error: unknown) => error instanceof ApiError && Object.keys(error.fields).length > 0;

const NEWS_TAGS = [{name: FIRST_NAME_TAG.replace(/[{}]/g, ''), label: 'Their first name'}];

/** The subject and the text of an email, with "Preview" and "Send me a test"; `form`: `useForm` with both. */
function EmailText({form}: {form: ReturnType<typeof useForm<{subject: string; body: string} & Record<string, string>>>}) {
  const toast = useToast();
  const {insert, used} = useInsertTag(form);
  const text = () => ({subject: form.values.subject.trim(), body: form.values.body.trim()});
  const ready = [...TEXT_RULES.subject.map(r => r(form.values.subject)), ...TEXT_RULES.body.map(r => r(form.values.body))].every(x => !x);
  const preview = useMutation({mutationFn: () => contactApi.previewNews(text())});
  const test = useMutation({mutationFn: () => contactApi.testNews(text()), onSuccess: data => toast.success(`Sent to ${data.to}.`)});
  return (
    <>
      <InsertTag tags={NEWS_TAGS} onInsert={insert} />
      <Field id="f-subject" label="Subject" error={form.error('subject')}>
        <input {...form.field('subject')} {...used('subject')} autoComplete="off" maxLength={L.subject} />
      </Field>
      <Field id="f-body" label="Email" error={form.error('body')} hint="Plain text: a blank line starts a new paragraph. An unsubscribe link is added below.">
        <textarea {...form.field('body')} {...used('body')} rows={10} maxLength={L.body} />
      </Field>
      <div className="form-actions">
        <Button variant="secondary" size="sm" icon="eye" disabled={!ready} pending={preview.isPending} pendingLabel="Previewing…" onClick={() => preview.mutate()}>
          Preview
        </Button>
        <Button variant="secondary" size="sm" icon="mail" disabled={!ready} pending={test.isPending} pendingLabel="Sending…" onClick={() => test.mutate()}>
          Send me a test
        </Button>
      </div>
      {preview.error && <ErrorNote error={preview.error} title="No preview" />}
      {test.error && <ErrorNote error={test.error} title="No test sent" />}
      {preview.data && (
        <Notice tone="info" title={preview.data.preview.subject}>
          <span className="automation-preview">{preview.data.preview.text}</span>
        </Notice>
      )}
    </>
  );
}

type Picked = {id: string; name: string};

/** People one by one: search, press to add. */
function PickPeople({picked, onChange}: {picked: Picked[]; onChange: (picked: Picked[]) => void}) {
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const found = useInfiniteQuery({...contactsQuery({search}), enabled: search.length > 0});
  const rows = found.data?.pages[0]?.items.slice(0, 8);
  const look = () => setSearch(typed.trim().replace(/\s+/g, ' '));
  return (
    <div className="form-stack">
      <div className="news-search">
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
        <Button variant="secondary" onClick={look}>
          Search
        </Button>
      </div>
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

/** "Write an email": who, what, and how many of them said yes, before it is sent. */
function ComposeNews({onClose}: {onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const setup = useQuery(contactSetupQuery);
  const form = useForm<{subject: string; body: string} & Record<string, string>>({subject: '', body: ''}, TEXT_RULES);
  const [to, setTo] = useState('all');
  const [picked, setPicked] = useState<Picked[]>([]);
  const audience: Audience | null = to === 'all' ? {to: 'all'} : to === 'people' ? (picked.length ? {to: 'people', ids: picked.map(p => p.id)} : null) : {to: 'list', listId: Number(to)};
  const count = useQuery(newsAudienceQuery(audience));
  const send = useMutation({
    mutationFn: (body: {subject: string; body: string; audience: Audience}) => contactApi.sendNews(body),
    onSuccess: made => {
      void queryClient.invalidateQueries({queryKey: ['contacts', 'news']});
      toast.success(`On its way to ${people(made.total)}.`);
      onClose();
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
      onClose={onClose}
      dismissible={!send.isPending}
      title="Write an email"
      description="Only people who said yes to news emails get it."
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
            Cancel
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
                  ? `Up to ${people(count.data.yes)} will get it.${count.data.leftOut ? ` ${people(count.data.leftOut)} left out: no yes to news emails, or no address.` : ''}`
                  : 'Nobody here said yes to news emails yet, so there is nobody to send it to.'}
        </p>
        <EmailText form={form} />
        {send.error && !isFieldError(send.error) && <ErrorNote error={send.error} title="Not sent" />}
      </div>
    </Drawer>
  );
}

/** What a new one starts with, per moment, until somebody types their own. */
const ready = (moment: Moment) => readyNews(moment, `${location.origin}/services/`);

/** One automatic email: when, and what. */
function MessageDrawer({message, canSetUp, onClose}: {message: AutoMessage | null; canSetUp: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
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
      title={message ? 'Change automatic email' : 'New automatic email'}
      description="Sent in the morning (from 09:00 UTC) to people who said yes to news emails, at most one automatic email a week each."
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
            {message ? 'Save' : 'Add automatic email'}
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
      }>
      {query.error ? (
        <ErrorNote error={query.error} />
      ) : !settings ? (
        <LoadingBlock rows={2} />
      ) : (
        <form className="form-stack" noValidate onSubmit={form.submit(v => save.mutate({newsText: v.newsText.trim(), ...(written ? {texts: {newsText: written.newsText ?? {}}} : {})}))}>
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
          {changed && !readOnly && (
            <div>
              <Button type="submit" variant="secondary" pending={saving('newsText')} pendingLabel="Saving…">
                Save
              </Button>
            </div>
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
  const turn = useMutation({mutationFn: (m: {id: number; active: boolean}) => contactApi.editMessage(m.id, {active: m.active}), onSuccess: saved, onError: error => toast.danger(error.message)});
  const remove = useMutation({mutationFn: (id: number) => contactApi.deleteMessage(id), onSuccess: saved, onError: error => toast.danger(error.message)});
  const askRemove = async (m: AutoMessage) => {
    if (await confirm({title: `Delete “${m.subject}”?`, body: 'Nothing more is sent for it.', confirmLabel: 'Delete', tone: 'danger'})) remove.mutate(m.id);
  };
  return (
    <Card
      title="Automatic emails"
      description="Like “We miss you” 30 days after the last visit, or a birthday wish."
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
                <span className="list-row-title">{m.subject}</span>
                <span className="list-row-sub">{`${describeMoment(m)} · ${m.sent.toLocaleString()} sent`}</span>
              </button>
              <Badge tone={m.active ? 'success' : 'neutral'}>{m.active ? 'On' : 'Off'}</Badge>
              <Menu
                label={`Actions for ${m.subject}`}
                disabled={turn.isPending || remove.isPending}
                items={[
                  {label: m.active ? 'Turn off' : 'Turn on', icon: 'zap', onSelect: () => turn.mutate({id: m.id, active: !m.active})},
                  {label: 'Change', icon: 'pencil', onSelect: () => setEditing(m)},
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
        <span className="list-row-title">{item.subject}</span>
        <span className="list-row-sub">
          {[formatWhen(item.createdAt), `sent to ${item.sent.toLocaleString()} of ${item.total.toLocaleString()}`, item.automatic ? 'automatic' : item.by].filter(Boolean).join(' · ')}
        </span>
        {item.problem && <span className="list-row-sub">{item.problem}</span>}
      </button>
      <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
      {item.status === 'sending' && left > 0 && <IconButton icon="x" size="sm" label={`Stop sending ${item.subject}`} pending={act.isPending} onClick={() => void stop()} />}
      {item.status === 'stopped' && left > 0 && (
        <Button variant="secondary" size="sm" pending={act.isPending} pendingLabel="Sending…" onClick={() => act.mutate('again')}>
          Send again
        </Button>
      )}
      {open && (
        <Drawer
          open
          onClose={() => setOpen(false)}
          title={item.subject}
          description={`Sent to ${item.sent.toLocaleString()} of ${people(item.total)}${item.leftOut ? `, ${item.leftOut.toLocaleString()} left out: they stopped news emails first` : ''}. Whoever used the unsubscribe link is skipped too, and still counted here.`}
          footer={
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Close
            </Button>
          }>
          <span className="automation-preview">{item.body}</span>
        </Drawer>
      )}
    </li>
  );
}

/**
 * Emails › News: who said yes, automatic emails, and what was sent. While news is off and there is nothing of it, only the
 * switch. `adding`: open on a new automatic email (a "come back" email).
 */
export function NewsEmails({canSetUp, adding, onAdded}: {canSetUp: boolean; adding: boolean; onAdded: () => void}) {
  const query = useQuery(newsQuery);
  const sent = useInfiniteQuery(newsSentQuery);
  const settings = useQuery(bookingSettingsQuery);
  const [writing, setWriting] = useState(false);
  const items = sent.data?.pages.flatMap(p => p.items);
  if (query.error && !query.data) return <ErrorNote error={query.error} />;
  if (!query.data || settings.isPending || sent.isPending) return <LoadingBlock rows={6} />;
  const {yes, messages} = query.data;
  // What was sent, a yes and an automatic email stay in sight when the question is turned off: they go on.
  if (settings.data && !settings.data.settings.newsEnabled && !yes && !messages.length && !items?.length && !sent.error)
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
      <Card
        title="Sent"
        flush={Boolean(items?.length)}
        actions={
          <Button icon="mail" onClick={() => setWriting(true)}>
            Write an email
          </Button>
        }>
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
      {writing && <ComposeNews onClose={() => setWriting(false)} />}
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
