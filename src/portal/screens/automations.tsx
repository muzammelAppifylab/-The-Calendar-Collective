import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useEffect, useMemo, useState} from 'react';

import {
  answersIn,
  answerTag,
  AUTOMATION_LIMITS as L,
  type AutomationRule,
  type Condition,
  DEFAULT_TEXTS,
  describeConditions,
  describeWhen,
  OFFSET_LABELS,
  parseConditions,
  type Recipient,
  templateProblem,
  TRIGGER_LABELS,
  TRIGGERS,
  type Trigger,
  VARIABLES,
} from '../../lib/automations';
import {ApiError} from '../api';
import {type AutomationPayload, bookingApi} from '../booking-api';
import {appointmentQuery, appointmentsQuery, automationsQuery, hostsQuery, NO_APPOINTMENT_FILTER} from '../queries';
import {useMe} from '../shared';
import {type Choices, namesFrom, OnlyIf} from './automation-conditions';
import type {OwnTexts} from '../../lib/own-texts';
import {AddressPicker} from './notice-addresses';
import {OtherLanguages} from './other-languages';
import {
  Badge,
  Button,
  Card,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  IconButton,
  LoadingBlock,
  Menu,
  Notice,
  PageHeader,
  ReadOnlyBadge,
  ReadOnlyFields,
  rules,
  Select,
  Switch,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

/**
 * `/dashboard/automations` (holders of `manageAppointments`, or `manageOwnAppointments` for the
 * appointments they host): emails a booking sends by rule (`/site-api/automations`): reminders before
 * it starts, a note when it is booked, rescheduled, cancelled or missed, a follow-up after it ends.
 * Each list is one scope: every appointment (the global rules; `manage` only) or one appointment
 * (`?appointment=<id>`). The words are the owner's, with `{{variables}}` the platform fills in for each
 * reader. A rule's trigger and appointment are fixed once made. A viewer with only `seeSetup` (the store
 * demo) sees every scope's rules, read-only.
 */

const RECIPIENT_LABELS: Record<Recipient, string> = {guest: 'The guest', host: 'The host (every host of a group meeting)', address: 'A fixed address (the front desk)'};
const TO: Record<Recipient, string> = {guest: 'Guest', host: 'Host', address: 'Fixed address'};

type Values = {trigger: string; offsetMin: string; recipient: string; subject: string; body: string; answerFallback: string};
const EMPTY: Values = {answerFallback: '', trigger: 'before_start', offsetMin: '60', recipient: 'guest', subject: DEFAULT_TEXTS.guest.subject, body: DEFAULT_TEXTS.guest.body};

/** Under a text of ours that nobody rewrote. */
const OURS = 'Empty: our own reminder, already in their language.';

// Answers are checked against the service's questions on saving (`questionProblem`).
const tags = (value: string) => templateProblem(value, new Set(answersIn(value)));

/** What a new automation starts from: nothing, or the one it follows up. */
type Start = Pick<AutomationRule, 'trigger' | 'offsetMin' | 'recipient' | 'conditions'> | null;

/** The second email of two: to who hasn't answered the first, or hasn't come back. */
function followUp(rule: AutomationRule): Start {
  if (rule.trigger === 'before_start') {
    return {trigger: 'before_start', offsetMin: Math.max(L.beforeStartMin, Math.min(180, Math.floor(rule.offsetMin / 2))), recipient: 'guest', conditions: [{kind: 'not_coming'}]};
  }
  return rule.trigger === 'ended' ? {trigger: 'ended', offsetMin: Math.min(L.offsetMin.max, rule.offsetMin + 14 * 1440), recipient: 'guest', conditions: [{kind: 'not_rebooked'}]} : null;
}
const RULES = {
  subject: [rules.required('Write a subject.'), rules.maxLength(L.subject, `At most ${L.subject} characters.`), tags],
  body: [rules.required('Write the email.'), rules.maxLength(L.body, `At most ${L.body} characters.`), tags],
  offsetMin: [rules.wholeNumber(`Give 0 to ${L.offsetMin.max} minutes (30 days).`)],
};

/** The offset's own check (it depends on the trigger). */
function offsetError(trigger: Trigger, raw: string): string | undefined {
  if (trigger === 'at_start') return undefined;
  const n = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || n > L.offsetMin.max) return `Give 0 to ${L.offsetMin.max} minutes (30 days).`;
  if (trigger === 'before_start' && n < L.beforeStartMin) return `Send it at least ${L.beforeStartMin} minutes before the start.`;
  return undefined;
}

function RuleDrawer({
  open,
  editing,
  start,
  appointmentId,
  choices,
  mayUseAddress,
  onClose,
  readOnly,
}: {
  open: boolean;
  editing: AutomationRule | null;
  start: Start;
  appointmentId: number | null;
  choices: Choices;
  /** A fixed address: only somebody who manages every service. */
  mayUseAddress: boolean;
  onClose: () => void;
  /** Shown, never saved or previewed (`seeSetup` only). */
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<Values>(EMPTY, RULES);
  const [active, setActive] = useState(true);
  const [ask, setAsk] = useState(false);
  // In other languages; undefined = none, and nothing about them is sent.
  const [texts, setTexts] = useState<OwnTexts | undefined>(undefined);
  const [tried, setTried] = useState(false);
  const [conditions, setConditions] = useState<Condition[]>([]);
  const [addressId, setAddressId] = useState<number | null>(null);
  const v = form.values;
  const trigger = v.trigger as Trigger;

  useEffect(() => {
    if (!open) return;
    setTried(false);
    save.reset();
    preview.reset();
    if (editing) {
      form.reset({trigger: editing.trigger, offsetMin: String(editing.offsetMin), recipient: editing.recipient, subject: editing.subject, body: editing.body, answerFallback: editing.answerFallback});
      setActive(editing.active);
      setAsk(editing.askAttending);
      setTexts(editing.texts);
      setConditions(editing.conditions);
      setAddressId(editing.addressId);
    } else {
      form.reset(start ? {...EMPTY, trigger: start.trigger, offsetMin: String(start.offsetMin), recipient: start.recipient} : EMPTY);
      setConditions(start?.conditions ?? []);
      setAddressId(null);
      setActive(true);
      setAsk(false);
      setTexts(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  const parsed = parseConditions(conditions, appointmentId !== null);
  const conditionError = form.error('conditions' as never) ?? (tried && 'error' in parsed ? parsed.error : undefined);
  const toAddress = v.recipient === 'address';
  const addressError = form.error('addressId' as never) ?? (tried && toAddress && addressId === null ? 'Choose an address.' : undefined);
  const asked = answersIn([v.subject, v.body, ...Object.values(texts ?? {}).flatMap(by => Object.values(by))].join('\n'));
  const insert = (tag: string) => form.set('body', `${v.body}${/\s$/.test(v.body) || !v.body ? '' : ' '}{{${tag}}}`);

  /** Only a client's email before the start can ask. */
  const canAsk = trigger === 'before_start' && v.recipient === 'guest';
  const offsetMessage = form.error('offsetMin') ?? (tried ? offsetError(trigger, v.offsetMin) : undefined);

  const save = useMutation({
    mutationFn: (body: AutomationPayload) =>
      editing ? bookingApi.updateAutomation(editing.id, body) : bookingApi.createAutomation({...body, appointmentId, trigger}),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['automations']});
      toast.success(editing ? 'Automation saved.' : 'Automation added. It applies to bookings made or changed from now on.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  const preview = useMutation({
    mutationFn: () => bookingApi.previewAutomation({subject: v.subject.trim(), body: v.body.trim(), recipient: v.recipient as Recipient, answerFallback: v.answerFallback.trim()}),
  });

  const submit = form.submit(values => {
    setTried(true);
    if (offsetError(trigger, values.offsetMin) || 'error' in parsed || (toAddress && addressId === null)) return;
    save.mutate({
      offsetMin: trigger === 'at_start' ? 0 : Number(values.offsetMin),
      recipient: values.recipient as Recipient,
      subject: values.subject.trim(),
      body: values.body.trim(),
      active,
      askAttending: canAsk && ask,
      addressId: toAddress ? addressId : null,
      conditions: parsed.conditions,
      answerFallback: values.answerFallback.trim(),
      ...(texts ? {texts} : {}),
    });
  });

  const close = () => {
    if (!save.isPending) onClose();
  };
  const otherError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);
  const offsetLabel = OFFSET_LABELS[trigger];

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title={readOnly ? 'Automation' : editing ? 'Edit automation' : 'New automation'}
      description={
        readOnly ? 'You can see this automation but not change it.' : 'An email each booking sends at the moment you choose. Bookings made or changed from now on follow it.'
      }
      onSubmit={event => {
        if (readOnly) return event.preventDefault();
        setTried(true);
        submit(event);
      }}
      footer={
        readOnly ? (
          <>
            <ReadOnlyBadge />
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
              {editing ? 'Save automation' : 'Add automation'}
            </Button>
          </>
        )
      }>
      <ReadOnlyFields readOnly={readOnly}>
        <div className="form-stack">
          <Field id="f-trigger" label="When" hint={editing ? 'Fixed once made: add a new automation for another moment.' : undefined}>
            <Select
              {...form.field('trigger')}
              disabled={Boolean(editing)}
              options={TRIGGERS.map(t => ({value: t, label: TRIGGER_LABELS[t]}))}
            />
          </Field>
          {offsetLabel && (
            <Field id="f-offsetMin" label={offsetLabel} error={offsetMessage} hint={`0 to ${L.offsetMin.max} (30 days). 60 = an hour, 1440 = a day.`}>
              <input {...form.field('offsetMin')} inputMode="numeric" />
            </Field>
          )}
          <Field id="f-recipient" label="To" hint={editing?.askRating ? 'Always the client: it has a “Rate your visit” button. Turn ratings on or off in Booking settings.' : undefined}>
            <Select
              {...form.field('recipient')}
              disabled={editing?.askRating}
              options={(['guest', 'host', ...(mayUseAddress || toAddress ? (['address'] as const) : [])] as const).map(r => ({value: r, label: RECIPIENT_LABELS[r]}))}
            />
          </Field>
          {toAddress && <AddressPicker value={addressId} onChange={setAddressId} error={addressError} readOnly={readOnly} />}
          <p className="field-hint automation-sentence">
            Sent {(offsetError(trigger, v.offsetMin) ? TRIGGER_LABELS[trigger] : describeWhen({trigger, offsetMin: Number(v.offsetMin)})).replace(/^./, ch => ch.toLowerCase())}
            {'error' in parsed || !parsed.conditions.length ? '' : `, ${describeConditions(parsed.conditions, namesFrom(choices))}`}.
          </p>
          <OnlyIf value={conditions} onChange={setConditions} choices={choices} error={conditionError} />
          <Field id="f-subject" label="Subject" error={form.error('subject')}>
            <input {...form.field('subject')} autoComplete="off" />
          </Field>
          <Field id="f-body" label="Email" error={form.error('body')} hint="Plain text: a blank line starts a new paragraph.">
            <textarea {...form.field('body')} rows={8} />
          </Field>
          {canAsk && (
            <Switch
              label="Ask if they are coming"
              description="Adds a “Yes, I’m coming” button. You see on the booking who pressed it."
              checked={ask}
              onChange={setAsk}
            />
          )}
          <Card title="Variables" description="Type one in the subject or the email: each reader gets their own value.">
            <ul className="automation-variables">
              {VARIABLES.map(variable => (
                <li key={variable.name}>
                  <code>{`{{${variable.name}}}`}</code> <span className="muted">{variable.help}</span>
                </li>
              ))}
              {choices.questions.map(q => (
                <li key={q.id}>
                  <code>{`{{${answerTag(q.id)}}}`}</code> <span className="muted">Their answer to “{q.label}”</span>{' '}
                  {!readOnly && (
                    <Button variant="link" size="sm" onClick={() => insert(answerTag(q.id))} aria-label={`Add the answer to “${q.label}”`}>
                      Add
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          {asked.length > 0 && (
            <Field id="f-answerFallback" label="When they didn’t answer" optional error={form.error('answerFallback')} hint="Written in place of the missing answer. Empty: nothing.">
              <input {...form.field('answerFallback')} maxLength={L.answerFallback} placeholder="not given" autoComplete="off" />
            </Field>
          )}
          {v.recipient === 'guest' && (
            <OtherLanguages
              alone
              readOnly={readOnly}
              errors={save.error instanceof ApiError ? save.error.fields : undefined}
              parts={[
                {
                  texts,
                  onChange: setTexts,
                  fields: [
                    {field: 'subject', label: 'Subject', typed: v.subject, max: L.subject, hint: v.subject === DEFAULT_TEXTS.guest.subject ? OURS : undefined},
                    {field: 'body', label: 'Email', typed: v.body, max: L.body, long: true, hint: v.body === DEFAULT_TEXTS.guest.body ? OURS : undefined},
                    ...(asked.length ? [{field: 'answerFallback', label: 'When they didn’t answer', typed: v.answerFallback, max: L.answerFallback}] : []),
                  ],
                },
              ]}
            />
          )}
          <Switch label="On" description="Off: nothing more is sent for it, and emails it had planned are cancelled." checked={active} onChange={setActive} />
          {!readOnly && (
            <div>
              <Button variant="secondary" icon="eye" pending={preview.isPending} pendingLabel="Previewing…" onClick={() => preview.mutate()}>
                Preview with sample values
              </Button>
            </div>
          )}
          {preview.error && <ErrorNote error={preview.error} title="No preview" />}
          {preview.data && (
            <Notice tone="info" title={preview.data.preview.subject}>
              <span className="automation-preview">{preview.data.preview.text}</span>
            </Notice>
          )}
          {otherError && <ErrorNote error={save.error!} title="Not saved" />}
        </div>
      </ReadOnlyFields>
    </Drawer>
  );
}

export function Automations() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const readOnly = Boolean(abilities && !abilities.manageAppointments && !abilities.manageOwnAppointments);
  // Every scope, the global rules included: `manageAppointments`, or seeing them read-only (`seeSetup`).
  const canAll = Boolean(abilities?.manageAppointments || readOnly);
  const search = useSearch({from: '/automations'});
  const navigate = useNavigate({from: '/automations'});
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();

  const appointments = useInfiniteQuery(appointmentsQuery(NO_APPOINTMENT_FILTER));
  const loaded = appointments.data?.pages.flatMap(page => page.items) ?? [];
  // The list shown: ?appointment=, else every appointment (manage), else the first one they host.
  const scope: number | null = search.appointment ?? (canAll ? null : (loaded[0]?.id ?? null));
  const waiting = !canAll && search.appointment === undefined && !loaded.length;
  const list = useQuery({...automationsQuery(scope), enabled: Boolean(me.data) && (scope !== null || canAll)});
  const items = list.data?.items;

  const [drawer, setDrawer] = useState<'new' | AutomationRule | {follow: AutomationRule} | null>(null);
  const following = drawer !== null && typeof drawer === 'object' && 'follow' in drawer ? drawer.follow : null;
  const editing = drawer !== null && typeof drawer === 'object' && !('follow' in drawer) ? drawer : null;
  // The service's questions (their answers may be used), and the hosts, for "only if".
  const service = useQuery({...appointmentQuery(scope ?? 0), enabled: scope !== null && Boolean(me.data)});
  const people = useQuery({...hostsQuery, enabled: Boolean(abilities?.manageUsers)});
  const viewer = me.data?.viewer;
  const choices: Choices = {
    one: scope !== null,
    services: loaded.map(a => ({id: a.id, title: a.title})),
    hosts: people.data?.users.map(u => ({id: u.id, name: u.name || `User ${u.id}`})) ?? (viewer?.id ? [{id: viewer.id, name: viewer.name ?? 'You'}] : []),
    questions: service.data?.appointment.questions ?? [],
  };

  const options = useMemo(() => {
    const list = loaded.map(a => ({value: String(a.id), label: a.title}));
    if (scope !== null && !list.some(o => o.value === String(scope))) list.unshift({value: String(scope), label: `Appointment #${scope}`});
    return canAll ? [{value: '', label: 'Every appointment'}, ...list] : list;
  }, [loaded, scope, canAll]);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['automations']});
  const toggle = useMutation({
    mutationFn: (rule: AutomationRule) => bookingApi.updateAutomation(rule.id, {active: !rule.active}),
    onSuccess: ({rule}) => {
      toast.success(rule.active ? 'Turned on.' : 'Turned off. Emails it had planned are cancelled.');
      return refresh();
    },
    onError: error => toast.danger(error.message),
  });
  const move = useMutation({
    mutationFn: ({rule, by}: {rule: AutomationRule; by: -1 | 1}) => {
      const ids = (items ?? []).map(r => r.id);
      const at = ids.indexOf(rule.id);
      [ids[at], ids[at + by]] = [ids[at + by]!, ids[at]!];
      return bookingApi.orderAutomations(scope, ids);
    },
    onSuccess: data => queryClient.setQueryData(automationsQuery(scope).queryKey, data),
    onError: error => toast.danger(error.message),
  });
  const remove = useMutation({mutationFn: (id: number) => bookingApi.deleteAutomation(id), onSuccess: refresh});

  const cap = scope === null ? L.globalRules : L.perAppointment;
  const full = (items?.length ?? 0) >= cap;

  const menu = (rule: AutomationRule, index: number) =>
    readOnly ? (
      <Menu label={`Actions for ${rule.subject}`} items={[{label: 'View', icon: 'eye', onSelect: () => setDrawer(rule)}]} />
    ) : (
      <Menu
        label={`Actions for ${rule.subject}`}
        items={[
          {label: 'Edit', icon: 'pencil', onSelect: () => setDrawer(rule)},
          ...(followUp(rule) && !full ? [{label: 'Add a follow-up', icon: 'plus' as const, onSelect: () => setDrawer({follow: rule})}] : []),
          {label: rule.active ? 'Turn off' : 'Turn on', icon: rule.active ? 'ban' : 'check', onSelect: () => toggle.mutate(rule)},
          {label: 'Move up', icon: 'arrow-up', disabled: index === 0, onSelect: () => move.mutate({rule, by: -1})},
          {label: 'Move down', icon: 'arrow-down', disabled: index === (items?.length ?? 0) - 1, onSelect: () => move.mutate({rule, by: 1})},
          'separator',
          {
            label: 'Delete',
            icon: 'trash',
            danger: true,
            onSelect: () =>
              void confirm({
                title: `Delete “${rule.subject}”?`,
                body: 'It is removed for good, and the emails it had planned are not sent.',
                confirmLabel: 'Delete automation',
                pendingLabel: 'Deleting…',
                action: () => remove.mutateAsync(rule.id),
              }).then(ok => ok && toast.success('Automation deleted.')),
          },
        ]}
      />
    );

  const orderColumn: Column<AutomationRule> = {
    key: 'order',
    header: 'Order',
    width: 'shrink',
    hideOnMobile: true,
    cell: rule => {
      const index = items?.indexOf(rule) ?? 0;
      return (
        <span className="row-actions">
          <IconButton icon="arrow-up" label="Move up" size="sm" disabled={index === 0 || move.isPending} onClick={() => move.mutate({rule, by: -1})} />
          <IconButton icon="arrow-down" label="Move down" size="sm" disabled={index === (items?.length ?? 0) - 1 || move.isPending} onClick={() => move.mutate({rule, by: 1})} />
        </span>
      );
    },
  };
  const columns: Column<AutomationRule>[] = [
    // Reordering is a change: not for a read-only viewer.
    ...(readOnly ? [] : [orderColumn]),
    {
      key: 'when',
      header: 'When',
      cell: rule => (
        <span className="cell-title">
          {describeWhen(rule)} {rule.askRating && <Badge tone="info">Asks for a rating</Badge>} {!rule.active && <Badge>Off</Badge>}
          {rule.conditions.length > 0 && <span className="automation-if">{describeConditions(rule.conditions, namesFrom(choices))}</span>}
        </span>
      ),
    },
    {key: 'to', header: 'To', width: 'shrink', cell: rule => TO[rule.recipient]},
    {key: 'subject', header: 'Subject', hideOnMobile: true, cell: rule => rule.subject},
    {key: 'actions', header: 'Actions', actions: true, cell: rule => menu(rule, items?.indexOf(rule) ?? 0)},
  ];

  const busy = (toggle.isPending && toggle.variables?.id) || (remove.isPending && remove.variables) || (move.isPending && move.variables?.rule.id) || null;

  return (
    <div className="app-page screen-automations">
      <PageHeader
        title="Automations"
        description="Reminders and other emails each booking sends on its own: before it starts, when it is booked, moved or cancelled, after it ends."
        actions={
          readOnly ? (
            <ReadOnlyBadge />
          ) : (
            <Button icon="plus" onClick={() => setDrawer('new')} disabled={full || waiting || (scope === null && !canAll)}>
              New automation
            </Button>
          )
        }
      />
      <Card>
        <Field id="f-automation-scope" label="Applies to" hint={scope === null ? 'Every appointment, as well as each appointment’s own automations.' : 'Only this appointment, as well as the ones for every appointment.'}>
          <Select
            id="f-automation-scope"
            value={scope === null ? '' : String(scope)}
            onChange={event => void navigate({search: event.target.value ? {appointment: Number(event.target.value)} : {}})}
            options={options}
            disabled={appointments.isPending && !canAll}
          />
        </Field>
        {appointments.hasNextPage && (
          <Button variant="link" pending={appointments.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void appointments.fetchNextPage()}>
            Load more appointments
          </Button>
        )}
      </Card>
      {waiting ? (
        appointments.isPending ? (
          <LoadingBlock rows={3} />
        ) : appointments.error ? (
          <ErrorNote error={appointments.error} title="Your appointments could not load" />
        ) : (
          <EmptyState icon="calendar" title="No appointments yet">
            Make an appointment first: its automations are set up here.
          </EmptyState>
        )
      ) : (
        <Card flush title="Emails" description={full ? `At most ${cap} automations here. Delete one to add another.` : 'Sent in this order when two are due at once.'}>
          <DataTable
            caption="Automations"
            columns={columns}
            rows={items}
            rowKey={rule => rule.id}
            loading={list.isPending}
            error={list.error}
            busyKey={busy}
            empty={
              <EmptyState
                icon="zap"
                title="No automations here yet"
                action={
                  readOnly ? undefined : (
                    <Button icon="plus" onClick={() => setDrawer('new')}>
                      New automation
                    </Button>
                  )
                }>
                Add a reminder before the start, a thank-you after the end, or a note when a booking is cancelled.
              </EmptyState>
            }
          />
        </Card>
      )}
      <RuleDrawer open={drawer !== null} editing={editing} start={following && followUp(following)} appointmentId={scope} choices={choices} mayUseAddress={Boolean(abilities?.manageAppointments)} onClose={() => setDrawer(null)} readOnly={readOnly} />
    </div>
  );
}
