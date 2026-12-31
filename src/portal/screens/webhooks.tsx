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
import {extrasQuery, webhookDeliveriesQuery, webhooksQuery} from '../queries';
import {useMe, when} from '../shared';
import {ApiKeys} from './api-keys';
import {
  Badge,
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
  gone: {label: 'Off: receiver gone (410)', tone: 'danger'},
  failing: {label: 'Off: failing for 24 hours', tone: 'danger'},
};

const DELIVERY: Record<DeliveryStatus, {label: string; tone: Tone}> = {
  pending: {label: 'Waiting', tone: 'info'},
  delivered: {label: 'Delivered', tone: 'success'},
  failed: {label: 'Failed', tone: 'danger'},
  cancelled: {label: 'Not sent (off)', tone: 'neutral'},
};

const ERRORS: Record<string, string> = {
  timeout: 'No answer in 5 seconds',
  network: 'Could not connect',
  redirect: 'Redirected (not followed)',
  http: 'Error answer',
  refused_url: 'Address not allowed',
  no_link: 'The Slack link is missing',
  no_secret: 'Its secret can’t be read. Make a new one',
};

/** The host only in lists: a hook address's path is often its own secret. */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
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

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      unsaved={done ? false : undefined}
      title={editing ? 'Edit webhook' : 'New webhook'}
      description="Booking events are sent to this address as signed JSON (the Standard Webhooks format), within a minute of the change."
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
          <Button type="submit">Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
              {editing ? 'Save webhook' : 'Add webhook'}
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
              label="Email me if it is turned off"
              optional
              error={form.error('notifyEmail')}
              hint="If the receiver answers 410 or keeps failing for 24 hours, the site turns this webhook off and tells this address.">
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
  const owner = useMe().data?.viewer.platformOwner === true;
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
            {owner ? (
              <>
                In Slack, add the app “Incoming Webhooks” and copy its link. It starts with https://hooks.slack.com/. Then open this app’s Secrets page in the dashboard where you manage this site and save the link as <code>{slack.secretName}</code>. Anybody with the link can write in your channel, so never paste it anywhere else.
              </>
            ) : (
              'Only the site owner can add the link from Slack. Ask the owner to open this screen: it says how. Then you can turn Slack on here.'
            )}
          </Notice>
        )}
        {(slack.status === 'failing' || slack.status === 'gone') && (
          <Notice tone="warning" title="Slack was turned off">
            {owner ? 'The messages did not arrive. Make a new link in Slack, save it on the Secrets page, then turn Slack on again.' : 'The messages did not arrive. Ask the site owner to add a new link from Slack, then turn Slack on again.'}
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
  const columns: Column<WebhookDeliveryItem>[] = [
    {
      key: 'event',
      header: 'Event',
      cell: d => (
        <span className="cell-title">
          <code>{d.event}</code>
          {d.bookingId !== null && <span className="muted"> · booking #{d.bookingId}</span>}
        </span>
      ),
    },
    {key: 'status', header: 'Status', width: 'shrink', cell: d => <StatusBadge tone={DELIVERY[d.status].tone}>{DELIVERY[d.status].label}</StatusBadge>},
    {
      key: 'answer',
      header: 'Last answer',
      cell: d =>
        d.responseCode !== null ? (
          <span className="num">{d.responseCode}</span>
        ) : d.error ? (
          ERRORS[d.error] ?? d.error
        ) : (
          '—'
        ),
    },
    {key: 'tries', header: 'Tries', width: 'shrink', hideOnMobile: true, cell: d => <span className="num">{d.attempts}</span>},
    {key: 'when', header: 'Made', width: 'shrink', hideOnMobile: true, cell: d => (d.nextAt ? `${when(d.createdAt)} · next ${when(d.nextAt)}` : when(d.createdAt))},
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

/**
 * Both ways booking data leaves the site. Tabs only for whoever may see both and has both turned on (Settings › Extra tools);
 * else the one there is. With neither on (a link from an email), what they may see shows as before.
 */
export function Webhooks() {
  const me = useMe();
  const search = useSearch({from: '/webhooks'});
  const navigate = useNavigate();
  const on = useQuery(extrasQuery).data?.on ?? [];
  const abilities = me.data?.abilities;
  if (!abilities) return <div className="app-page">{me.error ? <ErrorNote error={me.error} /> : <LoadingBlock />}</div>;
  const neither = !on.includes('webhooks') && !on.includes('api');
  const hooks = (abilities.manageWebhooks || abilities.seeWebhooks) && (neither || on.includes('webhooks'));
  const keys = abilities.manageApiKeys && (neither || on.includes('api') || search.tab === 'keys');
  const tab = keys && (search.tab === 'keys' || !hooks) ? 'keys' : 'webhooks';
  const frame = (children: ReactNode) =>
    hooks && keys ? (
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

  const testColumn: Column<WebhookSubscription> = {
    key: 'test',
    header: 'Test',
    width: 'shrink',
    hideOnMobile: true,
    cell: w => (
      <Button size="sm" variant="secondary" icon="zap" pending={test.isPending && test.variables?.id === w.id} pendingLabel="Sending…" onClick={() => test.mutate(w)}>
        Send a test
      </Button>
    ),
  };
  const columns: Column<WebhookSubscription>[] = [
    {
      key: 'url',
      header: 'Receiver',
      cell: w => (
        <span className="cell-title webhook-url">
          {w.url}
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
    // A test sends a request: not for a read-only viewer.
    ...(readOnly ? [] : [testColumn]),
    {key: 'actions', header: 'Actions', actions: true, cell: menu},
  ];

  const max = list.data?.max ?? L.subscriptions;
  const full = (items?.length ?? 0) >= max;
  const busy = (toggle.isPending && toggle.variables?.id) || (remove.isPending && remove.variables) || (rotate.isPending && rotate.variables?.id) || null;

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
          {rotate.error && <ErrorNote error={rotate.error} title="No new secret made" />}
          <Card
            flush
            title="Receivers"
            description={
              full ? (
                `At most ${max} webhooks. Delete one to add another.`
              ) : (
                <>
                  Each request is signed the{' '}
                  <a href="https://www.standardwebhooks.com" target="_blank" rel="noopener noreferrer">
                    Standard Webhooks
                  </a>{' '}
                  way, so your developer can check it came from this site.
                </>
              )
            }>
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
      <DeliveriesDrawer webhook={log} readOnly={readOnly} onClose={() => setLog(null)} />
    </>
  );
}
