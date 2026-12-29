import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type ReactNode, useMemo, useState} from 'react';

import {AUTOMATION_LIMITS as L, type AutomationRule, describeConditions, describeWhen, type Recipient} from '../../lib/automations';
import {BUILT_IN_EMAILS, type BuiltInEmail, type BuiltInSwitch, EMAIL_GROUPS, secondEmail} from '../../lib/built-in-emails';
import {NEWS_LIMITS, UNFINISHED_WORDING} from '../../lib/news';
import {bookingApi} from '../booking-api';
import {appointmentQuery, appointmentsQuery, automationsQuery, bookingSettingsQuery, builtInEmailsQuery, hostsQuery, NO_APPOINTMENT_FILTER} from '../queries';
import {useMe} from '../shared';
import {followUp, RuleDrawer} from './automation-editor';
import {type Choices, namesFrom} from './automation-conditions';
import {useActionWords} from './automation-contact';
import {TextRemindersCard} from './text-reminders';
import {Badge, Button, Card, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Menu, type MenuItem, ReadOnlyBadge, Select, StatusBadge, useConfirm, useForm, useToast} from '../ui';

/**
 * Emails › Booking emails: everything a booking sends, by moment. The built-in emails (src/lib/built-in-emails.ts) and the
 * owner's own (`/site-api/automations`), one list. Each list is one scope: every appointment (`manageAppointments`) or one
 * (`?appointment=<id>`; `manageOwnAppointments` for those they host). A rule's moment and appointment are fixed once made. A
 * viewer with only `seeSetup` sees every scope, read-only.
 */

const TO: Record<Recipient, string> = {guest: 'Client', host: 'Host', address: 'Fixed address'};

type Row = {kind: 'ours'; email: BuiltInEmail} | {kind: 'own'; rule: AutomationRule} | {kind: 'unfinished'};
const keyOf = (row: Row) => (row.kind === 'ours' ? row.email.id : row.kind === 'own' ? row.rule.id : row.kind);

const onOff = (on: boolean) => <StatusBadge tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</StatusBadge>;

/** How long after they stopped the one email to who didn't finish booking goes. */
function UnfinishedDrawer({hours, onClose}: {hours: number; onClose: () => void}) {
  const queryClient = useQueryClient();
  const form = useForm({unfinishedHours: String(hours)}, {
    unfinishedHours: [v => (/^\d{1,2}$/.test(v.trim()) && Number(v) >= NEWS_LIMITS.unfinishedHours.min && Number(v) <= NEWS_LIMITS.unfinishedHours.max ? null : `Give ${NEWS_LIMITS.unfinishedHours.min} to ${NEWS_LIMITS.unfinishedHours.max} hours.`)],
  });
  const save = useMutation({
    mutationFn: (unfinishedHours: number) => bookingApi.saveSettings({unfinishedHours}),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      onClose();
    },
  });
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title="When they don’t finish booking"
      description="One email with a link that fills in what they had typed."
      onSubmit={form.submit(v => save.mutate(Number(v.unfinishedHours)))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            Save
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-unfinishedHours" label="Hours later" error={form.error('unfinishedHours')}>
          <input {...form.field('unfinishedHours')} inputMode="numeric" maxLength={2} autoComplete="off" />
        </Field>
        {save.error && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}

/** `emailing`: they see the emails that need a yes (Emails › News). `onComeBack`: a new "come back" email there. */
export function BookingEmails({appointment, onAppointment, emailing, onComeBack}: {appointment: number | undefined; onAppointment: (id: number | undefined) => void; emailing: boolean; onComeBack: () => void}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  // Who manages no appointments sees only the one email of the site's own settings here.
  const rulesToo = Boolean(abilities?.manageAppointments || abilities?.manageOwnAppointments || abilities?.seeSetup);
  const readOnly = !abilities?.manageAppointments && !abilities?.manageOwnAppointments;
  // Every scope, the global rules included: `manageAppointments`, or seeing them read-only (`seeSetup`).
  const canAll = Boolean(abilities?.manageAppointments || (readOnly && abilities?.seeSetup));
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();

  const appointments = useInfiniteQuery({...appointmentsQuery(NO_APPOINTMENT_FILTER), enabled: rulesToo});
  const loaded = appointments.data?.pages.flatMap(page => page.items) ?? [];
  // The list shown: ?appointment=, else every appointment (manage), else the first one they host.
  const scope: number | null = appointment ?? (canAll ? null : (loaded[0]?.id ?? null));
  const waiting = rulesToo && !canAll && appointment === undefined && !loaded.length;
  const list = useQuery({...automationsQuery(scope), enabled: rulesToo && (scope !== null || canAll)});
  // The ones for every appointment go out for this one too.
  const everywhere = useQuery({...automationsQuery(null), enabled: canAll && scope !== null});
  const items = list.data?.items;

  const [drawer, setDrawer] = useState<'new' | AutomationRule | {follow: AutomationRule} | null>(null);
  const [hours, setHours] = useState(false);
  const following = drawer !== null && typeof drawer === 'object' && 'follow' in drawer ? drawer.follow : null;
  const editing = drawer !== null && typeof drawer === 'object' && !('follow' in drawer) ? drawer : null;
  // The service's questions (their answers may be used) and its two switches; the hosts, for "only if".
  const service = useQuery({...appointmentQuery(scope ?? 0), enabled: rulesToo && scope !== null});
  const all = useQuery({...builtInEmailsQuery, enabled: canAll && scope === null});
  const settings = useQuery({...bookingSettingsQuery, enabled: emailing}).data?.settings;
  const people = useQuery({...hostsQuery, enabled: rulesToo && Boolean(abilities?.manageUsers)});
  const viewer = me.data?.viewer;
  const choicesFor = (of: number | null): Choices => ({
    one: of !== null,
    services: loaded.map(a => ({id: a.id, title: a.title})),
    hosts: people.data?.users.map(u => ({id: u.id, name: u.name || `User ${u.id}`})) ?? (viewer?.id ? [{id: viewer.id, name: viewer.name ?? 'You'}] : []),
    questions: of === null ? [] : (service.data?.appointment.questions ?? []),
  });
  const editScope = editing ? editing.appointmentId : following ? following.appointmentId : scope;

  const options = useMemo(() => {
    const list = loaded.map(a => ({value: String(a.id), label: a.title}));
    if (scope !== null && !list.some(o => o.value === String(scope))) list.unshift({value: String(scope), label: `Appointment #${scope}`});
    return canAll ? [{value: '', label: 'Every appointment'}, ...list] : list;
  }, [loaded, scope, canAll]);

  /** For how many of the services shown here a built-in email with a switch is on. */
  const one = service.data?.appointment;
  const counts = scope === null ? all.data : one && {services: 1, cancelled: Number(one.notifyCancelled), noShow: Number(one.notifyNoShow)};
  // Until it is known: on, as every service starts.
  const switches: Record<BuiltInSwitch, boolean> = {cancelled: counts?.cancelled !== 0, noShow: counts?.noShow !== 0};
  /** A host's copy of a template: its admin set these. */
  const locked = Boolean(one?.managed?.locks.includes('texts'));

  const refresh = () => queryClient.invalidateQueries({queryKey: ['automations']});
  const failed = (error: Error) => toast.danger(error.message);
  const toggle = useMutation({
    mutationFn: (rule: AutomationRule) => bookingApi.updateAutomation(rule.id, {active: !rule.active}),
    onSuccess: ({rule}) => {
      toast.success(rule.active ? 'Turned on.' : rule.action ? 'Turned off.' : 'Turned off. Emails it had planned are cancelled.');
      return refresh();
    },
    onError: failed,
  });
  const turn = useMutation({
    mutationFn: async ({email, on}: {email: BuiltInSwitch; on: boolean}) => {
      if (scope === null) queryClient.setQueryData(builtInEmailsQuery.queryKey, await bookingApi.turnBuiltInEmails({[email]: on}));
      else await bookingApi.updateAppointment(scope, email === 'cancelled' ? {notifyCancelled: on} : {notifyNoShow: on});
      await Promise.all([queryClient.invalidateQueries({queryKey: ['appointment']}), queryClient.invalidateQueries({queryKey: ['appointments']}), refresh()]);
    },
    onSuccess: (_, {on}) => toast.success(on ? 'Turned on.' : 'Turned off.'),
    onError: failed,
  });
  const unfinished = useMutation({
    mutationFn: (unfinishedEnabled: boolean) => bookingApi.saveSettings({unfinishedEnabled}),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      toast.success(data.settings.unfinishedEnabled ? 'Turned on.' : 'Turned off.');
    },
    onError: failed,
  });
  const remove = useMutation({mutationFn: (id: number) => bookingApi.deleteAutomation(id), onSuccess: refresh});

  /** May they make, change and remove the ones that change contacts, in this list? */
  const contactsOf = (of: number | null) => Boolean(abilities?.manageBookings || (of !== null && abilities?.manageOwnBookings));
  const actionWords = useActionWords([...(items ?? []), ...(everywhere.data?.items ?? [])].some(r => r.action));
  /** What it is called where it has no subject. */
  const nameOf = (rule: AutomationRule) => (rule.action ? actionWords(rule.action) : rule.subject);

  const cap = scope === null ? L.globalRules : L.perAppointment;
  const full = (items?.length ?? 0) >= cap;

  const menu = (rule: AutomationRule) => {
    const actions: MenuItem[] = [
      {label: 'Edit', icon: 'pencil', onSelect: () => setDrawer(rule)},
      ...(!rule.action && followUp(rule) && !(full && rule.appointmentId === scope) ? [{label: 'Add a second reminder', icon: 'plus' as const, onSelect: () => setDrawer({follow: rule})}] : []),
      ...(!rule.action && rule.trigger === 'ended' && emailing ? [{label: 'Add a “come back” email', icon: 'plus' as const, onSelect: onComeBack}] : []),
      {label: rule.active ? 'Turn off' : 'Turn on', icon: rule.active ? 'ban' : 'check', onSelect: () => toggle.mutate(rule)},
      'separator',
      {
        label: 'Delete',
        icon: 'trash',
        danger: true,
        onSelect: () =>
          void confirm({
            title: `Delete “${nameOf(rule)}”?`,
            body: rule.action ? 'It is removed for good. What it already changed in Contacts stays.' : 'It is removed for good, and the emails it had planned are not sent.',
            confirmLabel: rule.action ? 'Delete automation' : 'Delete email',
            pendingLabel: 'Deleting…',
            action: () => remove.mutateAsync(rule.id),
          }).then(ok => ok && toast.success(rule.action ? 'Automation deleted.' : 'Email deleted.')),
      },
    ];
    return <Menu label={`Actions for ${nameOf(rule)}`} items={readOnly || (rule.action && !contactsOf(rule.appointmentId)) ? [{label: 'View', icon: 'eye', onSelect: () => setDrawer(rule)}] : actions} />;
  };

  /** Its state, and what may be done about it. */
  const state = (row: Row): {status: ReactNode; actions: ReactNode} => {
    if (row.kind === 'own') return {status: onOff(row.rule.active), actions: menu(row.rule)};
    if (row.kind === 'unfinished') {
      const on = Boolean(settings?.unfinishedEnabled);
      return {
        status: settings ? onOff(on) : null,
        actions: abilities?.manageBookingSettings && settings && (
          <Menu
            label="Actions for the email to who doesn’t finish booking"
            disabled={unfinished.isPending}
            items={[
              {label: on ? 'Turn off' : 'Turn on', icon: on ? 'ban' : 'check', onSelect: () => unfinished.mutate(!on)},
              {label: 'Change when it goes', icon: 'clock', onSelect: () => setHours(true)},
            ]}
          />
        ),
      };
    }
    const {turns, when} = row.email;
    if (!turns) return {status: <span className="muted">Always on</span>, actions: null};
    if (!counts) return {status: null, actions: null};
    const on = counts[turns];
    const some = on > 0 && on < counts.services;
    return {
      status: some ? <StatusBadge tone="warning">{`On for ${on} of ${counts.services}`}</StatusBadge> : onOff(switches[turns]),
      actions: !readOnly && !locked && (
        <Menu
          label={`Actions for the client’s email: ${when.toLowerCase()}`}
          disabled={turn.isPending}
          items={[
            ...(some || !on ? [{label: some ? 'Turn on for every service' : 'Turn on', icon: 'check' as const, onSelect: () => turn.mutate({email: turns, on: true})}] : []),
            ...(on ? [{label: some ? 'Turn off for every service' : 'Turn off', icon: 'ban' as const, onSelect: () => turn.mutate({email: turns, on: false})}] : []),
          ]}
        />
      ),
    };
  };

  const twice = (rule: AutomationRule) => (rule.active && !rule.action && !rule.conditions.length ? secondEmail(rule, switches) : null);
  const columns: Column<Row>[] = [
    {
      key: 'when',
      header: 'When',
      cell: row =>
        row.kind === 'ours' ? (
          <span className="cell-title">
            {row.email.when} <Badge>Built in</Badge>
          </span>
        ) : row.kind === 'unfinished' ? (
          <span className="cell-title">
            When they don’t finish booking <Badge>Built in</Badge>
          </span>
        ) : (
          <span className="cell-title">
            {describeWhen(row.rule)} {row.rule.askRating && <Badge tone="info">Asks for a rating</Badge>} {scope !== null && row.rule.appointmentId === null && <Badge>Every appointment</Badge>}{' '}
            {twice(row.rule) && <Badge tone="warning">Second email</Badge>}
            {row.rule.conditions.length > 0 && <span className="automation-if">{describeConditions(row.rule.conditions, namesFrom(choicesFor(scope)))}</span>}
            {twice(row.rule) && <span className="automation-if">{`The built-in ${twice(row.rule)} goes to them at the same moment.`}</span>}
          </span>
        ),
    },
    {
      key: 'email',
      header: 'Email',
      cell: row =>
        row.kind === 'own' && row.rule.action ? (
          <>
            <span className="muted">Contact:</span> {actionWords(row.rule.action)}
          </>
        ) : row.kind === 'own' ? (
          <>
            <span className="muted">{TO[row.rule.recipient]}:</span> {row.rule.subject}
          </>
        ) : row.kind === 'unfinished' ? (
          <>
            <span className="muted">Client:</span> {`A link to go on, ${settings?.unfinishedHours ?? 24} hours later. Only to signed-in clients who ticked “${UNFINISHED_WORDING}”`}
          </>
        ) : (
          <>
            {row.email.guest && (
              <span className="booking-email-line">
                <span className="muted">Client:</span> {row.email.guest}
              </span>
            )}
            {row.email.host && (
              <span className="booking-email-line">
                <span className="muted">Host:</span> {row.email.host}
              </span>
            )}
          </>
        ),
    },
    {key: 'status', header: 'Status', width: 'shrink', cell: row => state(row).status},
    {key: 'actions', header: 'Actions', actions: true, cell: row => state(row).actions},
  ];

  // Of the ones for every appointment, those that can be about this one.
  const shared = (everywhere.data?.items ?? []).filter(r => r.conditions.every(c => c.kind !== 'service' || c.ids.includes(scope ?? 0)));
  const rows = (group: (typeof EMAIL_GROUPS)[number]): Row[] => {
    const own = [...(items ?? []), ...(scope === null ? [] : shared)].filter(r => group.triggers.includes(r.trigger));
    const ours = BUILT_IN_EMAILS.filter(e => e.group === group.value);
    const order = (r: AutomationRule) => group.triggers.indexOf(r.trigger);
    return [
      ...(group.value === 'visit' && emailing && scope === null ? [{kind: 'unfinished' as const}] : []),
      ...ours.map(email => ({kind: 'ours' as const, email})),
      ...own.sort((a, b) => order(a) - order(b) || a.offsetMin - b.offsetMin).map(rule => ({kind: 'own' as const, rule})),
    ];
  };
  const busy = (toggle.isPending && toggle.variables?.id) || (remove.isPending && remove.variables) || (turn.isPending && (turn.variables.email === 'cancelled' ? 'cancelled' : 'no_show')) || null;
  const table = (caption: string, list: Row[]) => <DataTable caption={caption} columns={columns} rows={list} rowKey={keyOf} busyKey={busy} />;
  const hoursDrawer = hours && settings && <UnfinishedDrawer hours={settings.unfinishedHours} onClose={() => setHours(false)} />;

  if (!rulesToo) {
    return (
      <div className="booking-emails">
        <Card flush title="Before and after">
          {table('Before and after', [{kind: 'unfinished'}])}
        </Card>
        {hoursDrawer}
      </div>
    );
  }
  return (
    <div className="booking-emails">
      <Card
        actions={
          readOnly ? (
            <ReadOnlyBadge />
          ) : (
            <Button icon="plus" onClick={() => setDrawer('new')} disabled={full || waiting || (scope === null && !canAll)}>
              {contactsOf(scope) ? 'New automation' : 'New email'}
            </Button>
          )
        }
        title="Emails for">
        <Select
          id="f-automation-scope"
          aria-label="Emails for"
          value={scope === null ? '' : String(scope)}
          onChange={event => onAppointment(event.target.value ? Number(event.target.value) : undefined)}
          options={options}
          disabled={appointments.isPending && !canAll}
        />
        {full && <p className="field-hint">{`At most ${cap} emails of your own here. Delete one to add another.`}</p>}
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
            Make an appointment first: its emails are set up here.
          </EmptyState>
        )
      ) : list.error && !items ? (
        <ErrorNote error={list.error} title="The emails could not load" />
      ) : !items ? (
        <LoadingBlock rows={6} />
      ) : (
        <>
        {everywhere.error && !everywhere.data && <ErrorNote error={everywhere.error} title="The emails for every service could not load" />}
        {EMAIL_GROUPS.map(group => (
          <Card key={group.value} flush title={group.label}>
            {table(group.label, rows(group))}
          </Card>
        ))}
        </>
      )}
      {/* One switch for the whole site: not under one service. */}
      {scope === null && canAll && <TextRemindersCard />}
      <RuleDrawer
        open={drawer !== null}
        editing={editing}
        start={following && followUp(following)}
        appointmentId={editScope}
        choices={choicesFor(editScope)}
        switches={switches}
        mayUseAddress={Boolean(abilities?.manageAppointments)}
        mayChangeContacts={contactsOf(editScope)}
        onClose={() => setDrawer(null)}
        readOnly={readOnly || Boolean(editing?.action && !contactsOf(editing.appointmentId))}
      />
      {hoursDrawer}
    </div>
  );
}
