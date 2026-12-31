import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {type BlockedClient, BOOKING_LIMITS as L} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {blockedClientsQuery} from '../queries';
import {Button, Card, ErrorNote, Field, IconButton, LoadingBlock, useToast} from '../ui';

/** So many are shown before "Show all". */
const SHOWN = 8;

/** People (or whole domains) who can't book online: in Booking settings, for staff who manage every booking. */
export function BlockedPeople({readOnly}: {readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const list = useQuery(blockedClientsQuery);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string>();
  const [all, setAll] = useState(false);
  const refresh = () => queryClient.invalidateQueries({queryKey: blockedClientsQuery.queryKey});
  const add = useMutation({
    mutationFn: () => bookingApi.blockClient({value: value.trim()}),
    onSuccess: answer => {
      toast.success(answer.added ? 'Blocked. They can no longer book online.' : 'They were blocked already.');
      setValue('');
      return refresh();
    },
    onError: failure => setError(failure instanceof ApiError ? failure.fields.value : undefined),
  });
  const remove = useMutation({
    mutationFn: (item: BlockedClient) => bookingApi.unblockClient(item.id),
    onSuccess: (_answer, item) => {
      toast.success(`${item.value} can book again.`);
      return refresh();
    },
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return setError('Enter an email address, or a domain like example.com.');
    setError(undefined);
    add.mutate();
  };
  const items = list.data?.items;
  return (
    <Card
      title="Blocked people"
      description="They can’t book online: the page asks them to contact you instead. Bookings they already have stay as they are."
      footer={
        readOnly ? undefined : (
          <Button type="submit" form="block-form" disabled={!value.trim()} pending={add.isPending} pendingLabel="Blocking…">
            Block
          </Button>
        )
      }>
      <div className="form-stack">
        {list.error ? (
          <ErrorNote error={list.error} />
        ) : !items ? (
          <LoadingBlock rows={1} />
        ) : items.length > 0 ? (
          <ul className="list" aria-label="Blocked people">
            {(all ? items : items.slice(0, SHOWN)).map(item => (
              <li key={item.id} className="list-row">
                <span className="list-row-text">
                  <span className="list-row-title">{item.value}</span>
                  {!item.value.includes('@') && <span className="list-row-sub">Everyone at this domain</span>}
                  <span className="list-row-sub">{[item.note, `Blocked on ${new Date(item.createdAt).toLocaleDateString(undefined, {dateStyle: 'medium'})}`].filter(Boolean).join(' · ')}</span>
                </span>
                {!readOnly && <IconButton icon="x" size="sm" label={`Let ${item.value} book again`} onClick={() => remove.mutate(item)} disabled={remove.isPending} pending={remove.isPending && remove.variables.id === item.id} />}
              </li>
            ))}
          </ul>
        ) : (
          readOnly && <p className="muted">Nobody is blocked.</p>
        )}
        {items && !all && items.length > SHOWN && (
          <div>
            <Button variant="secondary" size="sm" onClick={() => setAll(true)}>
              Show all {items.length}
            </Button>
          </div>
        )}
        {remove.error && <ErrorNote error={remove.error} />}
        {!readOnly && (
          <form id="block-form" className="form-stack" onSubmit={onSubmit} noValidate>
            <Field id="f-blocked" label="Block somebody" error={error} hint="An email address, or a domain like example.com for everyone there.">
              <input
                id="f-blocked"
                type="text"
                inputMode="email"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={L.email}
                value={value}
                onChange={event => {
                  setValue(event.target.value);
                  if (error) setError(undefined);
                }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'f-blocked-error' : 'f-blocked-hint'}
              />
            </Field>
            {add.error && !error && <ErrorNote error={add.error} title="Not saved" />}
          </form>
        )}
      </div>
    </Card>
  );
}
