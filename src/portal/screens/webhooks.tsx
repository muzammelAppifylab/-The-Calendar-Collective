import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type ReactNode, useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {
  EVENT_LABELS,
  type DeliveryStatus,
  type SlackNotices,
  type SubscriptionStatus,
  WEBHOOK_EVENTS,
  WEBHOOK_LIMITS as L,
  type WebhookDeliveryItem,
  type WebhookEvent,
  type WebhookSubscription,
} from '../../lib/webhooks';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText} from '../booking-shared';
import {webhookDeliveriesQuery, webhooksQuery} from '../queries';
import {useMe, when} from '../shared';
import {ApiKeys} from './api-keys';
import {
  Badge,
  Blank,
  Button,
  Card,
  Checkbox,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  LoadingBlock,
  LoadMore,
  Menu,
  Notice,
  PageHeader,
  ReadOnlyBadge,
  StatusBadge,
  Switch,
  Tabs,
  type Tone,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

/**
 * `/dashboard/webhooks` (holders of `manageWebhooks`: nobody by default, the owner always): booking events
 * sent to other services (`/site-api/webhooks`, docs/API.md). Add a receiver (its signing secret is shown
 * ONCE), choose its events, send a test, make a new secret, turn it off or on, delete it, and see its
 * recent deliveries. A receiver that answers 410, or fails for 24 hours, is turned off by the site.
 * The Slack card under them: one line in the owner's channel per booked, moved and cancelled booking.
 * Its second tab is API keys (`api-keys.tsx`). `seeWebhooks` alone (the store demo): the receivers and their deliveries, read-only (never a secret).
 */

const STATUS: Record<SubscriptionStatus, {label: string; tone: Tone}> = {
  active: {label: 'On', tone: 'success'},
  off: {label: 'Off', tone: 'neutral'},
  gone: {label: 'Off: the receiver is gone', tone: 'danger'},
  failing: {label: 'Off: failed for 24 hours', tone: 'danger'},
};

const DELIVERY: Record<DeliveryStatus, {label: string; tone: Tone}> = {
  pending: {label: 'Trying', tone: 'info'},
  delivered: {label: 'Delivered', tone: 'success'},
  failed: {label: 'Failed', tone: 'danger'},
  cancelled: {label: 'Not sent (off)', tone: 'neutral'},
};

const ERRORS: Record<string, string> = {
  timeout: 'No answer in 5 seconds',
  network: 'Could not connect',
  redirect: 'It sent us to another address',
  http: 'It answered with an error',
  refused_url: 'Address not allowed',
  no_link: 'The Slack link is missing',
  no_secret: 'Its secret can’t be read. Make a new one',
};

/** The host only: a hook address's path is often its own secret. */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** In the list: enough to tell two at one host apart, never the whole of what can be a secret. */
const shortUrl = (url: string) => {
  const path = url.replace(/^https:\/\/[^/]*\/?/i, '');
  return path ? `${hostOf(url)}/${path.length > 12 ? `…${path.slice(-6)}` : path}` : hostOf(url);
};

type Values = {url: string; notifyEmail: string};
const RULES = {
  url: [
    rules.required('Enter the receiver’s address.'),
    rules.maxLength(L.url, `Keep the address under ${L.url} characters.`),
    (value: string) => (/^https:\/\//i.test(value.trim()) ? null : 'The address must start with https://'),
  ],
  notifyEmail: [rules.email(), rules.maxLength(L.email)],
};

/** The secret, shown once (after a create or a new secret). */
function SecretBox({secret}: {secret: string}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(secret)) {
      setCopied(true);
      toast.success('Secret copied.');
    } else toast.danger('Copy did not work. Select the secret and copy it.');
  };
  return (
    <div className="webhook-secret" role="status">
      <Field id="f-webhook-secret" label="Signing secret" hint="Copy it now: for your security it is shown only once. Your receiver uses it to check each request came from this site.">
        <input id="f-webhook-secret" value={secret} readOnly onFocus={event => event.currentTarget.select()} aria-describedby="f-webhook-secret-hint" />
      </Field>
      <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy secret'}
      </Button>
    </div>
  );
}

function WebhookDrawer({open, editing, onClose}: {open: boolean; editing: WebhookSubscription | null; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<Values>({url: '', notifyEmail: ''}, RULES);
  const [events, setEvents] = useState<WebhookEvent[]>([...WEBHOOK_EVENTS]);
  const [eventsError, setEventsError] = useState<string | undefined>();
  // The new secret: shown once, gone when the drawer closes.
  const [secret, setSecret] = useState<string | null>(null);
  const [includeClient, setIncludeClient] = useState(false);
  const mayShare = Boolean(useMe().data?.abilities.seeBookingEmails);

  useEffect(() => {
    if (!open) {
      setSecret(null);
      return;
    }
    save.reset();
    setEventsError(undefined);
    form.reset({url: editing?.url ?? '', notifyEmail: editing?.notifyEmail ?? ''});
    setEvents(editing ? editing.events : [...WEBHOOK_EVENTS]);
    setIncludeClient(editing?.includeClient ?? false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  const save = useMutation({
    mutationFn: (body: {url: string; events: WebhookEvent[]; notifyEmail: string | null; includeClient: boolean}): Promise<{subscription: WebhookSubscription; secret: string | null}> =>
      editing ? bookingApi.updateWebhook(editing.id, body).then(r => ({...r, secret: null})) : bookingApi.createWebhook(body),
    onSuccess: data => {
      void queryClient.invalidateQueries({queryKey: ['webhooks']});
      if (data.secret) {
        setSecret(data.secret);
        toast.success('Webhook added. Copy its secret now: it is shown only once.');
      } else {
        toast.success('Webhook saved.');
        onClose();
      }
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      form.setServerErrors(error.fields);
      if (error.fields.events) setEventsError(error.fields.events);
    },
  });

  const toggle = (event: WebhookEvent, on: boolean) => {
    setEventsError(undefined);
    setEvents(current => (on ? WEBHOOK_EVENTS.filter(e => e === event || current.includes(e)) : current.filter(e => e !== event)));
  };

  const submit = form.submit(values => {
    if (!events.length) {
      setEventsError('Choose at least one event.');
      return;
    }
    save.mutate({url: values.url.trim(), events, notifyEmail: values.notifyEmail.trim() || null, includeClient});
  });

  const close = () => {
    if (!save.isPending) onClose();
  };
  const otherError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);
  const done = Boolean(secret);
  const same =
    editing !== null &&
    form.values.url.trim() === editing.url &&
    form.values.notifyEmail.trim() === (editing.notifyEmail ?? '') &&
    includeClient === editing.includeClient &&
    events.join() === editing.events.join();

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      unsaved={done || same ? false : undefined}
      title={done ? 'Your new webhook' : editing ? 'Edit webhook' : 'New webhook'}
      description={done ? undefined : 'Each event you choose is sent to this address within a minute.'}
      onSubmit={event => {
        if (done) {
          event.preventDefault();
          onClose();
          return;
        }
        submit(event);
      }}
      footer={
        done ? (
          <Button type="submit" variant="secondary">
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={same}>
              {editing ? 'Save' : 'Add webhook'}
            </Button>
          </>
        )
      }>
      <div className="form-stack">
        {secret ? (
          <SecretBox secret={secret} />
        ) : (
          <>
            <Field id="f-url" label="Receiver address" error={form.error('url')} hint="Using Zapier? Start a Zap with “Webhooks by Zapier”, then paste your Zapier address here.">
              <input {...form.field('url')} type="url" inputMode="url" autoComplete="off" placeholder="https://hooks.example.com/bookings" />
            </Field>
            <fieldset className="webhook-events" aria-describedby={eventsError ? 'f-events-error' : undefined}>
              <legend>Events</legend>
              {WEBHOOK_EVENTS.map(event => (
                <Checkbox
                  key={event}
                  label={
                    <>
                      {EVENT_LABELS[event].label} <code>{event}</code>
                    </>
                  }
                  description={EVENT_LABELS[event].help}
                  checked={events.includes(event)}
                  onChange={on => toggle(event, on)}
                  disabled={save.isPending}
                />
              ))}
              {eventsError && (
                <p id="f-events-error" className="field-error" role="alert">
                  {eventsError}
                </p>
              )}
            </fieldset>
            <Checkbox
              label="Include the client’s name, email and phone"
              description={
                mayShare || includeClient
                  ? 'The other service then gets and keeps these details of everyone who books. Only tick this if you trust it. If a client asks you to erase their details, erase them there too.'
                  : 'Only somebody who may see clients’ full email addresses can turn this on.'
              }
              checked={includeClient}
              onChange={setIncludeClient}
              disabled={save.isPending || (!mayShare && !includeClient)}
            />
            <Field
              id="f-notifyEmail"
              label="Who to email if it is turned off"
              optional
              error={form.error('notifyEmail')}
              hint="A webhook that fails for 24 hours, or whose receiver is gone, is turned off. Leave this empty to email whoever added it.">
              <input {...form.field('notifyEmail')} type="email" autoComplete="email" />
            </Field>
            {otherError && <ErrorNote error={save.error!} title="Not saved" />}
          </>
        )}
      </div>
    </Drawer>
  );
}

/** One switch and a test. The link itself is a secret: it is on the app's Secrets page, never here. */
function SlackCard({slack, readOnly}: {slack: SlackNotices; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => queryClient.invalidateQueries({queryKey: ['webhooks']});
  const on = slack.status === 'active';
  const turn = useMutation({
    mutationFn: (next: boolean) => bookingApi.slackOn(next),
    onSuccess: (_, next) => {
      toast.success(next ? 'Slack is on.' : 'Slack is off.');
      return refresh();
    },
    onError: error => toast.danger(error.message),
  });
  const test = useMutation({
    mutationFn: () => bookingApi.testSlack(),
    onSuccess: r => {
      if (r.ok) toast.success('Test sent. Look in your Slack channel.');
      else toast.danger(r.status !== null ? `Slack refused the test (${r.status}). Make a new link in Slack.` : `Test not sent: ${(ERRORS[r.error ?? ''] ?? 'it failed').toLowerCase()}.`);
    },
    onError: error => toast.danger(error.message),
  });
  return (
    <Card title="Slack" description="A message in your Slack channel for each new, moved and cancelled booking. It never says who the client is.">
      <div className="form-stack">
        {slack.link !== 'ready' && (
          <Notice tone={slack.link === 'invalid' || on ? 'warning' : 'info'} title={slack.link === 'invalid' ? 'This is not a Slack link' : 'Add your Slack link first'}>
            In Slack, add the app “Incoming Webhooks” and copy its link. It starts with https://hooks.slack.com/. Then open this app’s Secrets page in your EzyStudio dashboard and save the link as <code>{slack.secretName}</code>. Anybody with the link can write in your channel, so never paste it anywhere else.
          </Notice>
        )}
        {on && slack.failingSince && (
          <Notice tone="warning" title="Messages are not arriving">
            Slack has not taken them since {when(slack.failingSince)}. We keep trying for 24 hours, then turn this off. Send a test to see why.
          </Notice>
        )}
        {(slack.status === 'failing' || slack.status === 'gone') && (
          <Notice tone="warning" title="Slack was turned off">
            The messages did not arrive. Make a new link in Slack, save it on the Secrets page, then turn Slack on again.
          </Notice>
        )}
        <Switch label="Send messages to Slack" checked={on} pending={turn.isPending} disabled={readOnly || (!on && slack.link !== 'ready')} onChange={next => turn.mutate(next)} />
        {on && !readOnly && (
          <div>
            <Button size="sm" variant="secondary" icon="zap" pending={test.isPending} pendingLabel="Sending…" onClick={() => test.mutate()}>
              Send a test
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function DeliveriesDrawer({webhook, readOnly, onClose}: {webhook: WebhookSubscription | null; readOnly: boolean; onClose: () => void}) {
  const toast = useToast();
  const open = webhook !== null;
  const deliveries = useInfiniteQuery({...webhookDeliveriesQuery(webhook?.id ?? 0), enabled: open});
  const rows = deliveries.data?.pages.flatMap(page => page.items);
  const again = useMutation({
    mutationFn: (delivery: string) => bookingApi.sendWebhookAgain(webhook!.id, delivery),
    onSuccess: r => {
      if (r.ok) toast.success('Sent. The receiver took it.');
      else toast.danger(`Not delivered: ${r.status ? `the receiver answered ${r.status}` : (ERRORS[r.error ?? ''] ?? 'no answer').toLowerCase()}.`);
    },
    onError: error => toast.danger(error.message),
    onSettled: () => deliveries.refetch(),
  });
  // Off: what still waits is never sent (the server drops it when its turn comes), unless the webhook is on again by then.
  const stateOf = (d: WebhookDeliveryItem): DeliveryStatus => (d.status === 'pending' && webhook?.status !== 'active' ? 'cancelled' : d.status);
  const columns: Column<WebhookDeliveryItem>[] = [
    {
      key: 'event',
      header: 'Event',
      cell: d => (
        <span className="cell-title">
          {d.event === 'webhook.test' ? 'Test' : EVENT_LABELS[d.event].label}
          {d.bookingId !== null && <span className="muted"> · booking #{d.bookingId}</span>}
        </span>
      ),
    },
    {key: 'status', header: 'Status', width: 'shrink', cell: d => <StatusBadge tone={DELIVERY[stateOf(d)].tone}>{DELIVERY[stateOf(d)].label}</StatusBadge>},
    {
      key: 'answer',
      header: 'Last answer',
      cell: d =>
        d.responseCode !== null ? (
          <span className="num">{d.responseCode}</span>
        ) : d.error ? (
          ERRORS[d.error] ?? d.error
        ) : (
          <Blank />
        ),
    },
    {key: 'tries', header: 'Tries', width: 'shrink', hideOnMobile: true, cell: d => <span className="num">{d.attempts}</span>},
    {key: 'when', header: 'When', width: 'shrink', hideOnMobile: true, cell: d => (d.nextAt && stateOf(d) === 'pending' ? `${when(d.createdAt)} · next try ${when(d.nextAt)}` : when(d.createdAt))},
    ...(readOnly
      ? []
      : [
          {
            key: 'again',
            header: 'Actions',
            actions: true as const,
            cell: (d: WebhookDeliveryItem) =>
              d.status === 'failed' &&
              d.event !== 'webhook.test' && (
                <Button size="sm" variant="ghost" pending={again.isPending && again.variables === d.id} pendingLabel="Sending…" disabled={again.isPending} onClick={() => again.mutate(d.id)}>
                  Send again
                </Button>
              ),
          },
        ]),
  ];
  return (
    <Drawer open={open} onClose={onClose} title="Recent deliveries" description={webhook ? `To ${hostOf(webhook.url)}, newest first. Kept 30 days.` : undefined}>
      <div className="form-stack">
        <DataTable
          caption="Deliveries"
          columns={columns}
          rows={rows}
          rowKey={d => d.id}
          loading={deliveries.isPending}
          error={deliveries.error}
          empty={
            <EmptyState icon="inbox" title="No deliveries yet">
              Events appear here once a booking is made, moved, cancelled or marked a no-show, or when you send a test.
            </EmptyState>
          }
        />
        <LoadMore query={deliveries} />
        <Button variant="secondary" icon="refresh" pending={deliveries.isRefetching} pendingLabel="Refreshing…" onClick={() => void deliveries.refetch()}>
          Refresh
        </Button>
      </div>
    </Drawer>
  );
}

const TABS = [
  {value: 'webhooks', label: 'Webhooks'},
  {value: 'keys', label: 'API keys'},
] as const;

/** Both ways booking data leaves the site. Tabs only for whoever may see both; else the one they may. */
export function Webhooks() {
  const me = useMe();
  const search = useSearch({from: '/webhooks'});
  const navigate = useNavigate();
  const abilities = me.data?.abilities;
  if (!abilities) return <div className="app-page">{me.error ? <ErrorNote error={me.error} /> : <LoadingBlock />}</div>;
  const hooks = abilities.manageWebhooks || abilities.seeWebhooks;
  const tab = abilities.manageApiKeys && (search.tab === 'keys' || !hooks) ? 'keys' : 'webhooks';
  const frame = (children: ReactNode) =>
    hooks && abilities.manageApiKeys ? (
      <Tabs label="Webhooks and API" items={[...TABS]} value={tab} onChange={next => void navigate({to: '/webhooks', search: next === 'keys' ? {tab: next} : {}, replace: true})}>
        {children}
      </Tabs>
    ) : (
      children
    );
  return <div className="app-page screen-webhooks">{tab === 'keys' ? <ApiKeys frame={frame} /> : <WebhooksPanel readOnly={!abilities.manageWebhooks} frame={frame} />}</div>;
}

function WebhooksPanel({readOnly, frame}: {readOnly: boolean; frame: (children: ReactNode) => ReactNode}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const list = useQuery(webhooksQuery);
  const items = list.data?.items;
  const [drawer, setDrawer] = useState<'new' | WebhookSubscription | null>(null);
  const [log, setLog] = useState<WebhookSubscription | null>(null);
  const [rotated, setRotated] = useState<{id: number; secret: string} | null>(null);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['webhooks']});
  const toggle = useMutation({
    mutationFn: (w: WebhookSubscription) => bookingApi.updateWebhook(w.id, {enabled: w.status !== 'active'}),
    onSuccess: ({subscription}) => {
      toast.success(subscription.status === 'active' ? 'Turned on.' : 'Turned off. Nothing more is sent to it.');
      return refresh();
    },
    onError: error => toast.danger(error.message),
  });
  const test = useMutation({
    mutationFn: (w: WebhookSubscription) => bookingApi.testWebhook(w.id),
    onSuccess: r => {
      if (r.ok) toast.success(`Test delivered (the receiver answered ${r.status}).`);
      else toast.danger(`Test not delivered: ${r.status !== null ? `the receiver answered ${r.status}` : (ERRORS[r.error ?? ''] ?? 'it failed').toLowerCase()}.`);
      return queryClient.invalidateQueries({queryKey: ['webhooks']});
    },
    onError: error => toast.danger(error.message),
  });
  const rotate = useMutation({
    mutationFn: (w: WebhookSubscription) => bookingApi.rotateWebhookSecret(w.id),
    onSuccess: ({subscription, secret}) => {
      setRotated({id: subscription.id, secret});
      return refresh();
    },
  });
  const remove = useMutation({mutationFn: (id: number) => bookingApi.deleteWebhook(id), onSuccess: refresh});

  const menu = (w: WebhookSubscription) =>
    readOnly ? (
      <Menu label={`Actions for the webhook to ${hostOf(w.url)}`} items={[{label: 'Recent deliveries', icon: 'list', onSelect: () => setLog(w)}]} />
    ) : (
      <Menu
        label={`Actions for the webhook to ${hostOf(w.url)}`}
        items={[
          {label: 'Edit', icon: 'pencil', onSelect: () => setDrawer(w)},
          {label: 'Send a test', icon: 'zap', onSelect: () => test.mutate(w)},
          {label: 'Recent deliveries', icon: 'list', onSelect: () => setLog(w)},
          {label: w.status === 'active' ? 'Turn off' : 'Turn on', icon: w.status === 'active' ? 'ban' : 'check', onSelect: () => toggle.mutate(w)},
          {
            label: 'New secret',
            icon: 'key',
            onSelect: () =>
              void confirm({
                title: 'Make a new secret?',
                body: 'The current secret stops working at once: requests are signed with the new one, so update your receiver straight after.',
                confirmLabel: 'Make a new secret',
                pendingLabel: 'Making…',
                action: () => rotate.mutateAsync(w),
              }),
          },
          'separator',
          {
            label: 'Delete',
            icon: 'trash',
            danger: true,
            onSelect: () =>
              void confirm({
                title: `Delete the webhook to ${hostOf(w.url)}?`,
                body: 'Nothing more is sent to it, and its delivery history is removed.',
                confirmLabel: 'Delete webhook',
                pendingLabel: 'Deleting…',
                action: () => remove.mutateAsync(w.id),
              }).then(ok => ok && toast.success('Webhook deleted.')),
          },
        ]}
      />
    );

  const columns: Column<WebhookSubscription>[] = [
    {
      key: 'url',
      header: 'Receiver',
      cell: w => (
        <span className="cell-title webhook-url">
          {shortUrl(w.url)}
          <span className="muted"> · secret …{w.secretHint}</span>
        </span>
      ),
    },
    {key: 'events', header: 'Events', hideOnMobile: true, cell: w => `${w.events.map(e => EVENT_LABELS[e].label).join(', ')}${w.includeClient ? '. With the client’s details' : ''}`},
    {
      key: 'status',
      header: 'Status',
      width: 'shrink',
      cell: w => (
        <span>
          <StatusBadge tone={STATUS[w.status].tone}>{STATUS[w.status].label}</StatusBadge>
          {w.status === 'active' && w.failingSince && <Badge tone="warning">Failing since {when(w.failingSince)}</Badge>}
        </span>
      ),
    },
    {key: 'actions', header: 'Actions', actions: true, cell: menu},
  ];

  const max = list.data?.max ?? L.subscriptions;
  const full = (items?.length ?? 0) >= max;
  const busy = (test.isPending && test.variables?.id) || (toggle.isPending && toggle.variables?.id) || (remove.isPending && remove.variables) || (rotate.isPending && rotate.variables?.id) || null;

  return (
    <>
      <PageHeader
        title="Webhooks and API"
        description="Send booking events to your other tools (a CRM, Zapier, your own app) the moment they happen."
        actions={
          readOnly ? (
            <ReadOnlyBadge />
          ) : (
            <Button icon="plus" onClick={() => setDrawer('new')} disabled={full || list.isPending}>
              New webhook
            </Button>
          )
        }
      />
      {frame(
        <>
          {rotated && (
            <Notice tone="warning" title="Your new secret" action={<Button variant="secondary" size="sm" onClick={() => setRotated(null)}>Done</Button>}>
              <SecretBox secret={rotated.secret} />
            </Notice>
          )}
          <Card
            flush
            title="Receivers"
            description={full ? `At most ${max} webhooks. Delete one to add another.` : 'Every message is signed the Standard Webhooks way, so a receiver can check that it came from this site.'}>
            <DataTable
              caption="Webhooks"
              columns={columns}
              rows={items}
              rowKey={w => w.id}
              loading={list.isPending}
              error={list.error}
              busyKey={busy}
              empty={
                <EmptyState
                  icon="code"
                  title="No webhooks yet"
                  action={
                    readOnly ? undefined : (
                      <Button icon="plus" onClick={() => setDrawer('new')}>
                        New webhook
                      </Button>
                    )
                  }>
                  Add a receiver to hear about new, moved, cancelled and missed bookings.
                </EmptyState>
              }
            />
          </Card>
          {list.data && <SlackCard slack={list.data.slack} readOnly={readOnly} />}
        </>
      )}
      <WebhookDrawer open={drawer !== null} editing={typeof drawer === 'object' ? drawer : null} onClose={() => setDrawer(null)} />
      <DeliveriesDrawer webhook={log && (items?.find(w => w.id === log.id) ?? log)} readOnly={readOnly} onClose={() => setLog(null)} />
    </>
  );
}
