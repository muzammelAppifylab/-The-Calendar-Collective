import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {isAsked} from '../../lib/booking-page';
import {type HistoryRow, ROUTING_LIMITS as L, type RoutingQuestion, type RoutingSummary} from '../../lib/routing';
import {ApiError} from '../api';
import {copyText, formatWhen, saveBlob} from '../booking-shared';
import {type HistoryFilter, routingApi, routingFormQuery, routingFormsQuery, routingHistoryQuery, routingNumbersQuery, startEmbed, startUrl} from '../routing-api';
import {useMe} from '../shared';
import {Badge, Button, Card, Checkbox, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, FilterSelect, LoadingBlock, LoadMore, Menu, type MenuItem, Notice, Select, Toolbar, useConfirm, useToast} from '../ui';
import {RoutingDrawer} from './routing-form';

/**
 * The Forms tab on Appointments (`/site-api/routing`): a few questions that send somebody to the right service, host or page.
 * "Try it" shows which rule wins without saving anything; "Answers" is who came, where they went and if they booked.
 */

type Answer = string | boolean | string[];

function AskOne({q, id, value, error, onChange}: {q: RoutingQuestion; id: string; value: Answer | undefined; error?: string; onChange: (value: Answer) => void}) {
  const text = typeof value === 'string' ? value : '';
  if (q.kind === 'checkbox') return <Checkbox label={q.label} checked={value === true} onChange={onChange} />;
  if (q.kind === 'checkboxes') {
    const picked = Array.isArray(value) ? value : [];
    return (
      <div className="limit-services" role="group" aria-label={q.label}>
        <p>{q.label}</p>
        {q.options.map(o => (
          <Checkbox key={o} label={o} checked={picked.includes(o)} onChange={on => onChange(on ? [...picked, o] : picked.filter(x => x !== o))} />
        ))}
        {error && <p className="field-error">{error}</p>}
      </div>
    );
  }
  return (
    <Field id={id} label={q.label} optional={!q.required} error={error}>
      {q.kind === 'select' || q.kind === 'radio' ? (
        <Select id={id} value={text} onChange={event => onChange(event.target.value)} options={[{value: '', label: 'Choose…'}, ...q.options.map(o => ({value: o, label: o}))]} />
      ) : q.kind === 'long_text' ? (
        <textarea id={id} rows={2} value={text} maxLength={2000} onChange={event => onChange(event.target.value)} />
      ) : (
        <input id={id} type={q.kind === 'date' ? 'date' : 'text'} value={text} maxLength={500} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} onChange={event => onChange(event.target.value)} />
      )}
    </Field>
  );
}

/** Answer the form as a client would: which rule wins, and who is left. Nothing is kept. */
function TryDrawer({id, onClose}: {id: number | null; onClose: () => void}) {
  const detail = useQuery({...routingFormQuery(id ?? 0), enabled: id !== null});
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const run = useMutation({mutationFn: (body: Record<string, Answer>) => routingApi.tryIt(id!, body)});
  const form = detail.data?.form;
  const close = () => {
    setAnswers({});
    run.reset();
    onClose();
  };
  // Follow-on questions show as on the page.
  const given: (string[] | null)[] = [];
  const asked = (form?.questions ?? []).map((q, i) => {
    const on = isAsked(q, given);
    const a = answers[i];
    given[i] = !on ? null : q.kind === 'checkbox' ? [a === true ? 'Yes' : 'No'] : Array.isArray(a) ? a : [typeof a === 'string' ? a : ''];
    return on;
  });
  const errors = run.error instanceof ApiError ? run.error.fields : {};
  const result = run.data?.result;
  return (
    <Drawer
      open={id !== null}
      onClose={close}
      title="Try it"
      description={form ? `Answer “${form.title}” as a client would. Nothing is saved.` : undefined}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const body: Record<string, Answer> = {};
        form?.questions.forEach((q, i) => {
          const a = answers[i] ?? (q.kind === 'checkbox' ? false : undefined);
          if (asked[i] && a !== undefined) body[String(i)] = a;
        });
        run.mutate(body);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
          <Button type="submit" pending={run.isPending} pendingLabel="Checking…" disabled={!form}>
            See where it leads
          </Button>
        </>
      }>
      {detail.error ? (
        <ErrorNote error={detail.error} title="This form could not load" />
      ) : !form ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="form-stack">
          {form.questions.length === 0 && <p className="muted">This form has no questions yet.</p>}
          {form.questions.map(
            (q, i) =>
              asked[i] && (
                <AskOne
                  key={i}
                  q={q}
                  id={`try-${i}`}
                  value={answers[i]}
                  error={errors[`answers.${i}`]}
                  onChange={value => {
                    setAnswers(current => ({...current, [i]: value}));
                    run.reset();
                  }}
                />
              )
          )}
          {run.error && !Object.keys(errors).length && <ErrorNote error={run.error} title="Not checked" />}
          {result && (
            <Notice tone={result.gone || result.nobody ? 'warning' : 'success'} title={result.rule === null ? 'No rule fits: “Otherwise”' : `Rule ${result.rule + 1}${result.name ? `, ${result.name}` : ''}`}>
              {result.gone && <p>Where this rule leads is off or gone, so people get this instead:</p>}
              <p>{result.to === 'MESSAGE' ? `They read: “${result.label}”` : `They go to ${result.label}.`}</p>
              {result.nobody !== null ? <p>Nobody fits. They read: “{result.nobody}”</p> : result.hosts && <p>{result.hosts.length ? `Hosts they can meet: ${result.hosts.join(', ')}.` : 'It has no host who takes bookings now.'}</p>}
            </Notice>
          )}
        </div>
      )}
    </Drawer>
  );
}

const NO_FILTER: HistoryFilter = {rule: '', booked: ''};

/** Who answered, where they went, and if they booked; the numbers of each rule above it. */
function HistoryDrawer({form, onClose}: {form: RoutingSummary | null; onClose: () => void}) {
  const abilities = useMe().data?.abilities;
  const toast = useToast();
  const id = form?.id ?? 0;
  const [filter, setFilter] = useState<HistoryFilter>(NO_FILTER);
  const numbers = useQuery({...routingNumbersQuery(id), enabled: form !== null});
  const list = useInfiniteQuery({...routingHistoryQuery(id, filter), enabled: form !== null});
  const rows = list.data?.pages.flatMap(page => page.items);
  const csv = useMutation({
    mutationFn: () => routingApi.csv(id, filter),
    onSuccess: blob => saveBlob(blob, `${form?.slug ?? 'form'}-answers.csv`),
    onError: error => toast.danger(error.message),
  });
  const columns: Column<HistoryRow>[] = [
    {
      key: 'answers',
      header: 'Answers',
      cell: r => (
        <ul className="routing-answers">
          <li className="muted num">{formatWhen(r.at)}</li>
          {r.answers.map((a, i) => (
            <li key={i}>
              <span className="muted">{a.label}:</span> {a.value || <span className="muted">no answer</span>}
            </li>
          ))}
        </ul>
      ),
    },
    {
      key: 'to',
      header: 'Sent to',
      cell: r => (
        <>
          <p>{r.label}</p>
          <p className="muted">{r.rule || 'Otherwise'}</p>
        </>
      ),
    },
    {key: 'booked', header: 'Booked', width: 'shrink', cell: r => (r.bookingId ? <Badge tone="success">Yes</Badge> : <span className="muted">No</span>)},
  ];
  const close = () => {
    setFilter(NO_FILTER);
    onClose();
  };
  const ruleNames = (numbers.data?.rules ?? []).filter(r => r.ruleId !== null);
  const filtered = Boolean(filter.rule || filter.booked);
  /** Nobody answered yet: no table of noughts, nothing to filter. */
  const some = Boolean(numbers.data?.rules.some(r => r.answered > 0));
  return (
    <Drawer
      open={form !== null}
      onClose={close}
      title="Answers"
      description={form ? `“${form.title}”, the last ${L.historyDays} days. Older answers are deleted.` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
          {abilities?.exportBookings && (
            <Button variant="secondary" icon="download" pending={csv.isPending} pendingLabel="Making the file…" disabled={!rows?.length} onClick={() => csv.mutate()}>
              Export CSV
            </Button>
          )}
        </>
      }>
      <div className="form-stack routing-history">
        {numbers.error ? (
          <ErrorNote error={numbers.error} title="The numbers could not load" />
        ) : some && (
          <table className="match-table">
            <caption>By rule</caption>
            <thead>
              <tr>
                <th scope="col">Rule</th>
                <th scope="col">Answered</th>
                <th scope="col">Booked</th>
              </tr>
            </thead>
            <tbody>
              {(numbers.data?.rules ?? []).map((r, i) => (
                <tr key={r.ruleId ?? 'gone'}>
                  <th scope="row">{r.name || `Rule ${i + 1}`}</th>
                  <td className="num">{r.answered}</td>
                  <td className="num">{r.booked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(some || filtered) && (
          <Toolbar filtered={filtered} onClear={() => setFilter(NO_FILTER)}>
            <FilterSelect label="Rule" icon="list" value={filter.rule} onChange={rule => setFilter(f => ({...f, rule}))} options={[{value: '', label: 'All'}, ...ruleNames.map((r, i) => ({value: String(r.ruleId), label: r.name || `Rule ${i + 1}`}))]} />
            <FilterSelect
              label="Booked"
              icon="calendar-check"
              value={filter.booked}
              onChange={booked => setFilter(f => ({...f, booked: booked as HistoryFilter['booked']}))}
              options={[
                {value: '', label: 'All'},
                {value: 'yes', label: 'Yes'},
                {value: 'no', label: 'No'},
              ]}
            />
          </Toolbar>
        )}
        <DataTable
          caption="Answers"
          columns={columns}
          rows={rows}
          rowKey={r => r.id}
          loading={list.isPending}
          error={list.error}
          empty={
            <EmptyState icon="inbox" title={filtered ? 'Nothing matches' : 'No answers yet'}>
              {filtered ? 'Try another filter.' : 'Share the link, and whoever answers shows here.'}
            </EmptyState>
          }
        />
        <LoadMore query={list} />
      </div>
    </Drawer>
  );
}

/** `creating`, `onCreating`: "New form" in the page's header opens the form; without them the button is here. */
export function RoutingForms({readOnly, creating = false, onCreating}: {readOnly: boolean; creating?: boolean; onCreating?: (on: boolean) => void}) {
  const abilities = useMe().data?.abilities;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const list = useQuery(routingFormsQuery);
  const [chosen, setChosen] = useState<number | 'new' | null>(null);
  const editing = creating ? 'new' : chosen;
  const setEditing = (next: number | 'new' | null) => {
    if (onCreating) onCreating(next === 'new');
    setChosen(onCreating && next === 'new' ? null : next);
  };
  const [trying, setTrying] = useState<number | null>(null);
  const [history, setHistory] = useState<RoutingSummary | null>(null);
  const seesAnswers = Boolean(!readOnly && abilities?.seeBookings);
  const remove = useMutation({mutationFn: (id: number) => routingApi.remove(id), onSuccess: () => queryClient.invalidateQueries({queryKey: ['routing', 'list']})});
  const askRemove = async (f: RoutingSummary) => {
    const done = await confirm({
      title: `Delete the form “${f.title}”?`,
      body: 'Its link stops working and its answers are deleted. Bookings already made stay.',
      confirmLabel: 'Delete form',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(f.id),
    });
    if (done) toast.success(`Deleted “${f.title}”.`);
  };
  const copy = async (text: string, what: string) => ((await copyText(text)) ? toast.success(`${what} copied.`) : toast.danger('Could not copy. Copy it by hand.'));
  const columns: Column<RoutingSummary>[] = [
    {
      key: 'title',
      header: 'Form',
      cell: f => (
        <>
          <button type="button" className="link-button cell-title" onClick={() => setEditing(f.id)}>
            {f.title}
          </button>
          <p className="muted">/start/{f.slug}/</p>
        </>
      ),
    },
    {key: 'live', header: 'Status', width: 'shrink', cell: f => (f.live ? <Badge tone="success">Live</Badge> : <Badge>Draft</Badge>)},
    {key: 'rules', header: 'Rules', width: 'shrink', cell: f => <span className="num">{f.rules}</span>},
    {key: 'answered', header: 'Answered', width: 'shrink', cell: f => <span className="num">{f.answered}</span>},
    {key: 'booked', header: 'Booked', width: 'shrink', cell: f => <span className="num">{f.booked}</span>},
    {
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: f => {
        const items: MenuItem[] = [
          {label: readOnly ? 'View' : 'Edit', icon: readOnly ? 'eye' : 'pencil', onSelect: () => setEditing(f.id)},
          ...(readOnly ? [] : ([{label: 'Try it', icon: 'check-circle', onSelect: () => setTrying(f.id)}] satisfies MenuItem[])),
          ...(seesAnswers ? ([{label: 'Answers', icon: 'inbox', onSelect: () => setHistory(f)}] satisfies MenuItem[]) : []),
          // A draft has no page yet: nothing to share.
          ...(f.live
            ? ([
                {label: 'Copy link', icon: 'link', onSelect: () => void copy(startUrl(f.slug), 'Link')},
                {label: 'Copy embed code', icon: 'code', onSelect: () => void copy(startEmbed(f.slug, f.title), 'Embed code')},
                {label: 'See its page', icon: 'external', onSelect: () => void window.open(startUrl(f.slug), '_blank', 'noopener,noreferrer')},
              ] satisfies MenuItem[])
            : []),
          ...(readOnly ? [] : (['separator', {label: 'Delete', icon: 'trash', danger: true, onSelect: () => void askRemove(f)}] satisfies MenuItem[])),
        ];
        return <Menu label={`Actions for ${f.title}`} items={items} />;
      },
    },
  ];
  const add = !readOnly && (
    <Button icon="plus" onClick={() => setEditing('new')}>
      New form
    </Button>
  );
  return (
    <div className="users-panel">
      {Boolean(list.data?.items.length) && add && !onCreating && <div className="toolbar admin-toolbar">{add}</div>}
      <Card flush>
        <DataTable
          caption="Forms"
          columns={columns}
          rows={list.data?.items}
          rowKey={f => f.id}
          loading={list.isPending}
          error={list.error}
          empty={
            <EmptyState icon="list" title="No forms yet" action={add}>
              Ask a few questions, and send each person to the right appointment, host or page.
            </EmptyState>
          }
        />
      </Card>
      <RoutingDrawer id={editing} readOnly={readOnly} onClose={() => setEditing(null)} />
      <TryDrawer id={trying} onClose={() => setTrying(null)} />
      <HistoryDrawer form={history} onClose={() => setHistory(null)} />
    </div>
  );
}
