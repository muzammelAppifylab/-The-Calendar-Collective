import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type ReactNode, useEffect, useState} from 'react';

import {API_KEY_LIMITS as L, API_PATH, type ApiKeyItem, type ApiReach, MCP_PATH} from '../../lib/api-keys';
import {rules} from '../../lib/rules';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText} from '../booking-shared';
import {apiKeysQuery} from '../queries';
import {ago, when} from '../shared';
import {Button, Card, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, FormGroup, Menu, PageHeader, RadioCards, Select, StatusBadge, useConfirm, useForm, useToast} from '../ui';

/**
 * The "API keys" tab of `/dashboard/webhooks` (holders of `manageApiKeys`: nobody by default, the owner always): keys
 * for other tools and AI assistants (docs/PUBLIC-API.md). A key is shown ONCE and acts as the person who made it.
 */

const REACH: Record<ApiReach, {title: string; description: string}> = {
  read: {title: 'Read only', description: 'See services, free times and bookings, with clients’ names and email addresses as you see them.'},
  book: {title: 'Read and book', description: 'Also book, move and cancel for clients, and mark no-shows.'},
  all: {title: 'Everything', description: 'Also see contacts and erase a client’s details for good.'},
};

/** The last day a key works, with its year: it can be next year. */
const dayOf = (iso: string) => new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: 'numeric'}).format(new Date(iso));

const LASTS = [{value: '', label: 'Until I remove it'}, ...L.days.map(days => ({value: String(days), label: days === 365 ? '1 year' : `${days} days`}))];

/** Something to copy, with its own button. */
function CopyField({id, label, value, hint, primary = false}: {id: string; label: string; value: string; hint?: string; primary?: boolean}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(value)) {
      setCopied(true);
      toast.success('Copied.');
    } else toast.danger('Copy did not work. Select the text and copy it.');
  };
  return (
    <Field id={id} label={label} hint={hint}>
      <div className="copy-line">
        <input id={id} value={value} readOnly onFocus={event => event.currentTarget.select()} aria-describedby={hint ? `${id}-hint` : undefined} />
        <Button variant={primary && !copied ? 'primary' : 'secondary'} icon={copied ? 'check' : 'copy'} onClick={() => void copy()} aria-label={`Copy: ${label}`}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </Field>
  );
}

function KeyDrawer({open, onClose}: {open: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<{name: string; days: string}>({name: '', days: ''}, {name: [rules.required('Name it after what uses it, like "Zapier".'), rules.maxLength(L.name)], days: []});
  const [reach, setReach] = useState<ApiReach>('read');
  // Shown once, gone when the drawer closes.
  const [secret, setSecret] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: {name: string; reach: ApiReach; days: number | null}) => bookingApi.createApiKey(body),
    onSuccess: data => {
      void queryClient.invalidateQueries({queryKey: ['api-keys']});
      setSecret(data.secret);
      toast.success('Key made. Copy it now: it is shown only once.');
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });

  useEffect(() => {
    setSecret(null);
    if (!open) return;
    save.reset();
    form.reset({name: '', days: ''});
    setReach('read');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = form.submit(values => save.mutate({name: values.name.trim(), reach, days: values.days ? Number(values.days) : null}));
  const otherError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);

  return (
    <Drawer
      open={open}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      dismissible={!save.isPending}
      unsaved={secret ? false : undefined}
      title={secret ? 'Your new key' : 'New API key'}
      description={secret ? undefined : 'It acts as you: it can never do more than you can do here, and stops working if you lose access.'}
      onSubmit={event => {
        if (secret) {
          event.preventDefault();
          onClose();
          return;
        }
        submit(event);
      }}
      footer={
        secret ? (
          <Button type="submit" variant="secondary">
            Done
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Making…">
              Make key
            </Button>
          </>
        )
      }>
      <div className="form-stack">
        {secret ? (
          <CopyField id="f-api-key" label="Key" value={secret} primary hint="Copy it now: it is shown only once. Whoever has it can do what you allowed, so keep it like a password." />
        ) : (
          <>
            <Field id="f-name" label="Name" error={form.error('name')} hint="What will use it.">
              <input {...form.field('name')} autoComplete="off" placeholder="Zapier" />
            </Field>
            <RadioCards
              legend="What it may do"
              name="reach"
              value={reach}
              onChange={setReach}
              columns={1}
              options={(Object.keys(REACH) as ApiReach[]).map(value => ({value, ...REACH[value]}))}
            />
            <Field id="f-days" label="How long it works" error={form.error('days')}>
              <Select {...form.field('days')} options={LASTS} />
            </Field>
            {otherError && <ErrorNote error={save.error!} title="No key made" />}
          </>
        )}
      </div>
    </Drawer>
  );
}

/** Where to paste the key: each checked against that product's own documentation (docs/PUBLIC-API.md has the links). */
function Connect() {
  const origin = window.location.origin;
  const address = `${origin}${MCP_PATH}`;
  return (
    <Card title="Where to use a key" description="Make a key first, then follow the steps for what you are connecting.">
      <div className="form-groups">
        <FormGroup title="An AI assistant" summary="Ask Claude and others to find a time and book it">
          <CopyField id="f-mcp" label="Address" value={address} />
          <p>
            <strong>Claude:</strong> add a custom connector with this address. To sign in, choose an API key, paste your key, and choose to send it as <code>x-api-key</code>.
          </p>
          <CopyField id="f-claude-code" label="Claude Code (put your key at the end)" value={`claude mcp add --transport http bookings ${address} --header "Authorization: Bearer YOUR_KEY"`} />
          <p>
            <strong>VS Code and others:</strong> add an HTTP server with this address and the header <code>Authorization: Bearer YOUR_KEY</code>.
          </p>
          <p className="muted">ChatGPT can’t connect: it only takes servers with their own sign-in page, not a key.</p>
          <p className="muted">An assistant first says what it is about to book, move or cancel, and does it once you agree.</p>
        </FormGroup>
        <FormGroup title="Your own code or an automation tool" summary="The API: services, free times, bookings and contacts">
          <CopyField id="f-api" label="Address" value={`${origin}${API_PATH}`} />
          <CopyField id="f-openapi" label="Description for tools (OpenAPI)" value={`${origin}${API_PATH}/openapi.json`} />
          <p>
            Send the key with every call: <code>Authorization: Bearer YOUR_KEY</code>. At most {L.perMinute} calls a minute.
          </p>
        </FormGroup>
      </div>
    </Card>
  );
}

const expired = (key: ApiKeyItem) => key.expiresAt !== null && new Date(key.expiresAt).getTime() <= Date.now();

export function ApiKeys({frame}: {frame: (children: ReactNode) => ReactNode}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const list = useQuery(apiKeysQuery);
  const [adding, setAdding] = useState(false);
  const remove = useMutation({mutationFn: (id: number) => bookingApi.deleteApiKey(id), onSettled: () => queryClient.invalidateQueries({queryKey: ['api-keys']})});
  const items = list.data?.items;
  const max = list.data?.max ?? L.keys;
  const full = (items?.length ?? 0) >= max;

  const ask = (key: ApiKeyItem) =>
    void confirm({
      title: `Remove the key “${key.name}”?`,
      body: 'It stops working at once, and what uses it can’t reach this site any more. There is no undo: you would make a new one.',
      confirmLabel: 'Remove key',
      pendingLabel: 'Removing…',
      action: () => remove.mutateAsync(key.id),
    }).then(ok => ok && toast.success('Key removed.'));

  const columns: Column<ApiKeyItem>[] = [
    {
      key: 'name',
      header: 'Key',
      cell: k => (
        <span className="cell-title">
          {k.name}
          <span className="muted"> · …{k.hint}</span>
        </span>
      ),
    },
    {key: 'reach', header: 'Can', cell: k => REACH[k.reach].title},
    {key: 'owner', header: 'Acts as', hideOnMobile: true, cell: k => (k.mine ? 'You' : k.owner)},
    {key: 'used', header: 'Last used', width: 'shrink', cell: k => (k.lastUsedAt ? <span title={when(k.lastUsedAt)}>{ago(k.lastUsedAt)}</span> : 'Never')},
    {
      key: 'until',
      header: 'Works until',
      width: 'shrink',
      hideOnMobile: true,
      cell: k => (expired(k) ? <StatusBadge tone="danger">Expired</StatusBadge> : k.expiresAt ? dayOf(k.expiresAt) : 'No end date'),
    },
    {
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: k => <Menu label={`Actions for the key ${k.name}`} items={[{label: 'Remove', icon: 'trash', danger: true, onSelect: () => ask(k)}]} />,
    },
  ];

  return (
    <>
      <PageHeader
        title="Webhooks and API"
        description="Keys let other tools and AI assistants read and make bookings for you."
        actions={
          <Button icon="plus" onClick={() => setAdding(true)} disabled={full || list.isPending}>
            New key
          </Button>
        }
      />
      {frame(
        <div className="api-keys">
          <Card flush title="Keys" description={full ? `At most ${max} keys. Remove one to add another.` : undefined}>
            <DataTable
              caption="API keys"
              columns={columns}
              rows={items}
              rowKey={k => k.id}
              loading={list.isPending}
              error={list.error}
              busyKey={(remove.isPending && remove.variables) || null}
              empty={
                <EmptyState icon="key" title="No keys yet">
                  Nothing outside this site can read or make bookings until you make a key.
                </EmptyState>
              }
            />
          </Card>
          <Connect />
        </div>
      )}
      <KeyDrawer open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
