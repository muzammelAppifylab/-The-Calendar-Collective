import {useInfiniteQuery, useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useEffect, useState} from 'react';

import {codeText, type EventDetail, type EventPerson, type LostReason, type PeopleFilter, readCode, ticketsText} from '../../lib/events';
import {refundHow} from '../../lib/sales';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatTime} from '../booking-shared';
import {eventApi, eventPeopleQuery, eventQuery} from '../event-api';
import {useMe} from '../shared';
import {Badge, Button, Card, EmptyState, ErrorNote, Field, LoadingBlock, LoadMore, Menu, type MenuItem, Notice, SearchInput, SegmentedControl, useConfirm, useToast} from '../ui';
import {useEraseClient} from './erase-client';
import {ExportCsv} from './export-csv';
import {moneyText} from './pay-links';

/** Who comes to one event: letting them in by their code, the list, cancelling one, and what has to be paid back. */
const REASONS: Record<LostReason, string> = {expired: 'Not paid in time', left: 'Gave it back', full: 'Paid too late', refunded: 'Refunded', staff: 'Cancelled by your team', event: 'The event was cancelled'};

function useRefreshPeople(id: number) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({queryKey: ['events', 'people', id]});
    void queryClient.invalidateQueries({queryKey: ['events', 'list']});
    return queryClient.invalidateQueries({queryKey: eventQuery(id).queryKey});
  };
}

/** At the door: a code typed, or brought by the link in the ticket's QR (`first`). */
export function CheckIn({event, first}: {event: EventDetail; first: string}) {
  const refresh = useRefreshPeople(event.id);
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState<string>();
  useEffect(() => {
    if (first) setTyped(first);
  }, [first]);
  const check = useMutation({
    mutationFn: (code: string) => eventApi.checkIn(event.id, code),
    onSuccess: () => {
      setTyped('');
      return refresh();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (check.isPending) return;
    const code = readCode(typed);
    setWrong(code ? undefined : 'A code has 8 letters and digits, like K7QM-2XRA.');
    check.reset();
    if (code) check.mutate(code);
  };
  const done = check.data;
  const who = done && `${done.person.name}, ${done.person.quantity} × ${done.person.ticket}`;
  return (
    <Card title="At the door" description="Type the code on the ticket, or scan its QR with your phone’s camera: it opens this page.">
      <form className="ev-check" onSubmit={submit} noValidate>
        <Field id="f-ticket-code" label="Ticket code" error={wrong}>
          <input
            id="f-ticket-code"
            type="text"
            className="ev-code-input"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={500}
            placeholder="K7QM-2XRA"
            value={typed}
            onChange={e => {
              setTyped(e.target.value);
              setWrong(undefined);
            }}
            aria-invalid={wrong ? true : undefined}
            aria-describedby={wrong ? 'f-ticket-code-error' : undefined}
          />
        </Field>
        <Button type="submit" pending={check.isPending} pendingLabel="Checking…">
          Let in
        </Button>
      </form>
      {done && !done.again && <Notice tone="success" title="Let in">{who}</Notice>}
      {done?.again && (
        <Notice tone="warning" title="In already">
          {who}
          {done.person.quantity > 1 && `, ${done.person.arrived} of ${done.person.quantity} here`}
          {done.person.arrivedAt && `, since ${formatTime(done.person.arrivedAt)}`}
        </Notice>
      )}
      {check.error && <ErrorNote error={check.error} title="Don’t let in yet" />}
    </Card>
  );
}

export function EventPeople({event}: {event: EventDetail}) {
  const me = useMe();
  const isOwner = Boolean(me.data?.viewer.platformOwner);
  const abilities = me.data?.abilities;
  const canManage = Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  const confirm = useConfirm();
  const toast = useToast();
  const refresh = useRefreshPeople(event.id);
  const erase = useEraseClient();
  const [show, setShow] = useState<PeopleFilter>(event.status === 'CANCELLED' ? 'cancelled' : 'coming');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const query = useInfiniteQuery(eventPeopleQuery(event.id, show, search));
  const rows = query.data?.pages.flatMap(p => p.items);
  const arrived = useMutation({mutationFn: ({person, count}: {person: number; count: number}) => eventApi.arrived(event.id, person, count), onSuccess: refresh});
  const cancel = useMutation({mutationFn: (person: number) => eventApi.cancelTicket(event.id, person), onSuccess: refresh});
  const again = useMutation({mutationFn: (p: EventPerson) => eventApi.sendTicket(event.id, p.id), onSuccess: (_answer, p) => toast.success(`Sent ${p.name} their ticket.`)});
  const refunded = useMutation({
    mutationFn: async (sales: number[]) => {
      for (const id of sales) await bookingApi.saleRefunded(id);
    },
    onSettled: refresh,
  });
  const rowError = arrived.error ?? again.error;
  const over = Date.parse(event.endsAt) <= Date.now();

  // Somebody else's event: this person sees the event, not who comes.
  if (query.error instanceof ApiError && query.error.status === 404) return null;

  const items = (p: EventPerson): MenuItem[] => {
    if (!canManage) return [];
    // Theirs to erase once nothing of it is still to come: everywhere, so only for who manages every booking.
    const gone: MenuItem[] =
      abilities?.manageBookings && !p.erased && (over || p.status === 'CANCELLED')
        ? [{label: 'Erase details', icon: 'trash', danger: true, onSelect: () => erase({id: `t${p.id}`, name: p.name, ticket: true, onErased: () => void refresh()})}]
        : [];
    if (p.status !== 'CONFIRMED') return gone;
    const set = (count: number) => arrived.mutate({person: p.id, count});
    return [
      ...(p.arrived < p.quantity ? [{label: p.quantity === 1 ? 'Is here' : 'All are here', icon: 'check', onSelect: () => set(p.quantity)} as MenuItem] : []),
      ...Array.from({length: p.quantity - 1}, (_, i): MenuItem => ({label: `${i + 1} of ${p.quantity} here`, checked: p.arrived === i + 1, onSelect: () => set(i + 1)})),
      ...(p.arrived ? [{label: 'Not here after all', icon: 'x', onSelect: () => set(0)} as MenuItem] : []),
      ...(over
        ? gone
        : ([
            ...(p.email ? [{label: 'Send the ticket again', icon: 'mail', onSelect: () => again.mutate(p), disabled: again.isPending} as MenuItem] : []),
            'separator',
            {
              label: 'Cancel this ticket',
              icon: 'user-x',
              danger: true,
              onSelect: () =>
                void confirm({
                  title: `Cancel the ticket of ${p.name}?`,
                  body: `They are told by email, and ${p.quantity === 1 ? 'the seat is' : 'the seats are'} free again.${p.paid ? ` They paid ${moneyText(p.paid)}. ${refundHow(isOwner)} Still owed here after that? Mark it.` : ''}`,
                  confirmLabel: 'Cancel ticket',
                  cancelLabel: 'Keep it',
                  pendingLabel: 'Cancelling…',
                  action: () => cancel.mutateAsync(p.id),
                }).then(ok => ok && toast.success('Ticket cancelled.')),
            },
          ] satisfies MenuItem[])),
    ];
  };

  return (
    <Card
      title="People"
      description={`${ticketsText(event.confirmed)} taken${event.held ? `, ${event.held} being paid now` : ''}${event.arrived ? `, ${event.arrived} here` : ''}`}
      flush>
      <div className="ev-people-tools">
        <SegmentedControl
          label="Who to show"
          value={show}
          onChange={setShow}
          options={[
            {value: 'coming', label: 'Coming'},
            {value: 'here', label: 'Here'},
            {value: 'cancelled', label: 'Cancelled'},
          ]}
        />
        <form
          role="search"
          noValidate
          onSubmit={e => {
            e.preventDefault();
            setSearch(typed.trim());
          }}>
          <SearchInput label="Search by name or code" placeholder="Name or code" value={typed} maxLength={100} onChange={e => setTyped(e.target.value)} />
          <Button type="submit" size="sm" variant="secondary">
            Search
          </Button>
        </form>
      </div>
      {query.error && !rows ? (
        <div className="card-body">
          <ErrorNote error={query.error} />
        </div>
      ) : !rows ? (
        <div className="card-body">
          <LoadingBlock rows={3} />
        </div>
      ) : !rows.length ? (
        <EmptyState icon="users" title={search ? 'Nobody found' : show === 'cancelled' ? 'No cancelled tickets' : show === 'here' ? 'Nobody is here yet' : 'Nobody has a ticket yet'}>
          {search ? 'Try another name, or the whole code.' : show === 'coming' && event.path ? 'Share the link of the event.' : undefined}
        </EmptyState>
      ) : (
        <ul className="list" aria-label="People with a ticket">
          {rows.map(p => {
            const menu = items(p);
            return (
              <li key={p.id} className="list-row ev-person" aria-busy={(arrived.isPending && arrived.variables.person === p.id) || (again.isPending && again.variables.id === p.id) || undefined}>
                <span className="list-row-text">
                  <span className="list-row-title">{p.name}</span>
                  <span className="list-row-sub">{[`${p.quantity} × ${p.ticket}`, p.paid && moneyText(p.paid), p.email].filter(Boolean).join(' · ')}</span>
                  <span className="list-row-sub num">{p.status === 'CANCELLED' ? (p.reason ? REASONS[p.reason] : 'Cancelled') : codeText(p.code)}</span>
                </span>
                {p.arrived > 0 && <Badge tone="success">{p.arrived === p.quantity ? 'Here' : `${p.arrived} of ${p.quantity} here`}</Badge>}
                {p.refund === 'sent' && <Badge>Refunded</Badge>}
                {p.refund === 'owed' &&
                  (abilities?.managePayments ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void confirm({
                          title: 'Mark this payment as refunded?',
                          body: `This only writes it down. ${refundHow(isOwner)}`,
                          confirmLabel: 'Mark refunded',
                          pendingLabel: 'Saving…',
                          tone: 'primary',
                          action: () => refunded.mutateAsync(p.owed),
                        })
                      }>
                      Refund owed
                    </Button>
                  ) : (
                    <Badge tone="warning">Refund owed</Badge>
                  ))}
                {menu.length > 0 && <Menu label={`More actions for ${p.name}`} items={menu} />}
              </li>
            );
          })}
        </ul>
      )}
      <LoadMore query={query} />
      {rowError && (
        <div className="card-body">
          <ErrorNote error={rowError} />
        </div>
      )}
      <div className="ev-export">
        <ExportCsv kind="event" filter={{eventId: String(event.id)}} fileStart={`event ${event.slug.slice(0, 60)} `} />
      </div>
    </Card>
  );
}
