import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {AUTOMATION_LIMITS as L, type NoticeAddressItem} from '../../lib/automations';
import {rules} from '../../lib/rules';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {noticeAddressesQuery} from '../queries';
import {Button, ErrorNote, Field, IconButton, LoadingBlock, Select, StatusBadge, useConfirm, useForm, useToast} from '../ui';

/**
 * The fixed addresses booking emails may go to (the front desk). Each gets a link first, and nothing else before somebody
 * there pressed the button (src/server/notice-addresses.ts). `onRemoved`: one is gone.
 */
export function AddressList({readOnly, onRemoved}: {readOnly: boolean; onRemoved?: (id: number) => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const list = useQuery(noticeAddressesQuery);
  const items = list.data?.items ?? [];
  const [adding, setAdding] = useState(false);
  const form = useForm({label: '', email: ''}, {label: [rules.required('Name it, like “Front desk”.'), rules.maxLength(L.addressLabel)], email: [rules.required('Enter an email address.'), rules.email()]});
  const refresh = () => queryClient.invalidateQueries({queryKey: ['notice-addresses']});
  const said = (asked: string) => (asked === 'sent' ? toast.success('Sent. They have to press the button in the email first.') : toast.danger('The email could not go out. Check that this site can send email.'));
  const add = useMutation({
    mutationFn: (body: {label: string; email: string}) => bookingApi.addNoticeAddress(body),
    onSuccess: data => {
      said(data.asked);
      setAdding(false);
      form.reset({label: '', email: ''});
      return refresh();
    },
    onError: e => e instanceof ApiError && form.setServerErrors(e.fields),
  });
  const again = useMutation({
    mutationFn: (id: number) => bookingApi.askNoticeAddress(id),
    onSuccess: data => {
      said(data.asked);
      return refresh();
    },
    onError: e => toast.danger(e.message),
  });
  const remove = useMutation({mutationFn: (id: number) => bookingApi.removeNoticeAddress(id), onSuccess: refresh});
  const askRemove = (item: NoticeAddressItem) =>
    void confirm({
      title: `Remove “${item.label}”?`,
      body: 'Nothing more is sent to it. To use it again it has to confirm again.',
      confirmLabel: 'Remove address',
      pendingLabel: 'Removing…',
      action: () => remove.mutateAsync(item.id),
    }).then(ok => {
      if (ok) onRemoved?.(item.id);
    });
  const waiting = items.filter(i => !i.confirmed);
  const add1 = form.submit(v => add.mutate({label: v.label.trim(), email: v.email.trim()}));
  return (
    <div className="form-stack">
      {items.length > 0 ? (
        <ul className="list automation-addresses" aria-label="Addresses">
          {items.map(i => (
            <li key={i.id} className="list-row">
              <span className="list-row-text">
                <span className="list-row-title">{i.label}</span>
                <span className="list-row-sub">{i.email}</span>
              </span>
              <StatusBadge tone={i.confirmed ? 'success' : 'warning'}>{i.confirmed ? 'Confirmed' : 'Waiting for them'}</StatusBadge>
              {!i.confirmed && !readOnly && (
                <Button size="sm" variant="ghost" pending={again.isPending && again.variables === i.id} pendingLabel="Sending…" onClick={() => again.mutate(i.id)}>
                  Send again
                </Button>
              )}
              {!readOnly && <IconButton icon="trash" size="sm" label={`Remove ${i.label}`} onClick={() => askRemove(i)} />}
            </li>
          ))}
        </ul>
      ) : (
        readOnly && <p className="muted">None yet.</p>
      )}
      {waiting.length > 0 && !readOnly && <p className="field-hint">Nothing is sent to an address before it confirmed.</p>}
      {!readOnly &&
        (adding ? (
          // Not a form of its own: it may sit inside the email's.
          <div className="form-stack automation-condition">
            <Field id="f-label" label="Name" error={form.error('label')}>
              <input {...form.field('label')} placeholder="Front desk" autoComplete="off" />
            </Field>
            <Field id="f-email" label="Email address" error={form.error('email')} hint="They get one email with a link to confirm.">
              <input {...form.field('email')} type="email" autoComplete="off" />
            </Field>
            {add.error && !(add.error instanceof ApiError && Object.keys(add.error.fields).length) && <ErrorNote error={add.error} />}
            <div className="row-actions">
              <Button variant="secondary" size="sm" pending={add.isPending} pendingLabel="Sending…" onClick={() => add1()}>
                Send the link
              </Button>
              <Button variant="ghost" size="sm" disabled={add.isPending} onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          items.length < (list.data?.max ?? L.addresses) && (
            <div>
              <Button variant="secondary" size="sm" icon="plus" onClick={() => setAdding(true)}>
                Add an address
              </Button>
            </div>
          )
        ))}
    </div>
  );
}

/** Which of them an email goes to, and the list itself right below. */
export function AddressPicker({value, onChange, error, readOnly}: {value: number | null; onChange: (id: number | null) => void; error?: string; readOnly: boolean}) {
  const list = useQuery(noticeAddressesQuery);
  const items = list.data?.items ?? [];
  if (list.isPending) return <LoadingBlock rows={2} />;
  if (list.isLoadingError) return <ErrorNote error={list.error} title="The addresses could not load" />;
  return (
    <div className="form-stack">
      <Field id="f-addressId" label="Address" error={error} hint={items.some(i => i.confirmed) ? 'It gets what a host would read, not the client’s own number or address unless you may see them.' : 'Add one: it can be used once somebody there has confirmed.'}>
        <Select
          id="f-addressId"
          value={value === null ? '' : String(value)}
          onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}
          options={[{value: '', label: 'Choose an address'}, ...items.filter(i => i.confirmed || i.id === value).map(i => ({value: String(i.id), label: `${i.label} (${i.email})`}))]}
        />
      </Field>
      {!readOnly && <AddressList readOnly={false} onRemoved={id => id === value && onChange(null)} />}
    </div>
  );
}
