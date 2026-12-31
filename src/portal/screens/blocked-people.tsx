import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {BOOKING_LIMITS as L} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {blockedClientsQuery} from '../queries';
import {Button, Card, ErrorNote, Field, IconButton, LoadingBlock, useToast} from '../ui';

/** People (or whole domains) who can't book online: in Settings › Booking rules, for staff who manage every booking. */
export function BlockedPeople() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const list = useQuery(blockedClientsQuery);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string>();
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
    mutationFn: (id: number) => bookingApi.unblockClient(id),
    onSuccess: () => {
      toast.success('They can book again.');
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
    <Card title="Blocked people" description="They can’t book online: the page asks them to contact you instead. Bookings they have already stay as they are.">
      <div className="form-stack">
        {list.error ? (
          <ErrorNote error={list.error} />
        ) : !items ? (
          <LoadingBlock rows={1} />
        ) : (
          items.length > 0 && (
            <ul className="list" aria-label="Blocked people">
              {items.map(item => (
                <li key={item.id} className="list-row">
                  <span className="list-row-text">
                    <span className="list-row-title">{item.value}</span>
                    {!item.value.includes('@') && <span className="list-row-sub">Everyone at this domain</span>}
                    {item.note && <span className="list-row-sub">{item.note}</span>}
                  </span>
                  <IconButton icon="x" size="sm" label={`Let ${item.value} book again`} onClick={() => remove.mutate(item.id)} disabled={remove.isPending} pending={remove.isPending && remove.variables === item.id} />
                </li>
              ))}
            </ul>
          )
        )}
        {remove.error && <ErrorNote error={remove.error} />}
        <form className="form-stack" onSubmit={onSubmit} noValidate>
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
          <div>
            <Button type="submit" variant="secondary" pending={add.isPending} pendingLabel="Blocking…">
              Block
            </Button>
          </div>
        </form>
      </div>
    </Card>
  );
}
