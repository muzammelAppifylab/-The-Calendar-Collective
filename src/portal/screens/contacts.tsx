import {useInfiniteQuery} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {CONTACT_LIMITS as L, type ContactRow} from '../../lib/contacts';
import {BookingStatusBadge, formatDay, formatTimeRange, formatWhen} from '../booking-shared';
import {contactQuery, contactsQuery} from '../queries';
import {useMe} from '../shared';
import {useEraseClient} from './erase-client';
import {ExportCsv} from './export-csv';
import {
  Button,
  Card,
  type Column,
  DataTable,
  DefinitionList,
  Drawer,
  EmptyState,
  ErrorNote,
  Icon,
  IconButton,
  LoadingBlock,
  LoadMore,
  PageHeader,
  Person,
  SearchInput,
} from '../ui';

const dateOf = (iso: string | null) => (iso ? <span className="num">{formatWhen(iso)}</span> : <span className="muted">None</span>);

/** One contact: who they are and their bookings, newest first (a page at a time). */
function ContactDrawer({id, canErase, onClose}: {id: string; canErase: boolean; onClose: () => void}) {
  const detail = useInfiniteQuery(contactQuery(id));
  const contact = detail.data?.pages[0]?.contact;
  const bookings = detail.data?.pages.flatMap(page => page.bookings);
  const erase = useEraseClient();
  const askErase = () => contact && erase({id, name: contact.name, account: contact.kind === 'user', onErased: onClose});
  return (
    <Drawer
      open
      onClose={onClose}
      title={contact?.name ?? 'Contact'}
      description={contact ? `${contact.bookings} booking${contact.bookings === 1 ? '' : 's'} you can see` : undefined}
      footer={
        <>
          {canErase && contact && (
            <Button variant="danger" icon="trash" onClick={askErase}>
              Erase details
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </>
      }>
      {detail.error && !contact ? (
        <ErrorNote error={detail.error} />
      ) : !contact ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="form-stack">
          <DefinitionList
            items={[
              {label: 'Name', value: contact.name},
              // Whole only for holders of `site:booking:emails` (masked by the server otherwise).
              ...(contact.email ? [{label: 'Email', value: contact.email}] : []),
              ...(contact.phone ? [{label: 'Phone', value: <span className="num">{contact.phone}</span>}] : []),
              {label: 'Booked as', value: contact.kind === 'guest' ? 'Guest (no account)' : 'Signed-in account'},
              {label: 'Last booking', value: dateOf(contact.lastAt)},
              {label: 'Next booking', value: dateOf(contact.nextAt)},
            ]}
          />
          <Card title="Bookings" flush>
            {bookings?.length ? (
              <ul className="list" aria-label={`${contact.name}'s bookings`}>
                {bookings.map(b => (
                  <li key={b.id} className="list-row">
                    <span className="list-row-text">
                      <span className="list-row-title">{b.appointment.title}</span>
                      <span className="list-row-sub num">{`${formatDay(b.startsAt)}, ${formatTimeRange(b.startsAt, b.endsAt)}`}</span>
                    </span>
                    {b.hasNote && (
                      <span className="list-row-end" title="This booking has a host note">
                        <Icon name="pencil" size={14} />
                        <span className="visually-hidden">Has a host note</span>
                      </span>
                    )}
                    <BookingStatusBadge status={b.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="list-row muted">No bookings you can see.</p>
            )}
          </Card>
          {detail.error && <ErrorNote error={detail.error} />}
          <LoadMore query={detail} />
        </div>
      )}
    </Drawer>
  );
}

/**
 * `/dashboard/contacts`: everyone who booked, one row each (an account, or a guest's address), with how many
 * bookings, the last and the next. Search by the start of a name (and of an address with
 * `seeBookingEmails`). Keyset pages ("Load more"); a row opens the person and their bookings.
 */
export function Contacts() {
  const me = useMe();
  const emails = Boolean(me.data?.abilities.seeBookingEmails);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);
  const list = useInfiniteQuery(contactsQuery(search));
  const rows = list.data?.pages.flatMap(page => page.items);

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setSearch(typed.trim().replace(/\s+/g, ' '));
  };

  const columns: Column<ContactRow>[] = [
    {
      key: 'name',
      header: 'Person',
      cell: c => (
        <button type="button" className="link-button" onClick={() => setViewing(c.id)}>
          <Person name={c.name} detail={c.email ?? (c.kind === 'user' ? 'Signed-in account' : undefined)} />
        </button>
      ),
    },
    {key: 'phone', header: 'Phone', hideOnMobile: true, width: 'shrink', cell: c => (c.phone ? <span className="num">{c.phone}</span> : <span className="muted">None</span>)},
    {key: 'bookings', header: 'Bookings', align: 'end', width: 'shrink', cell: c => <span className="num">{c.bookings}</span>},
    {key: 'last', header: 'Last booking', width: 'shrink', hideOnMobile: true, cell: c => dateOf(c.lastAt)},
    {key: 'next', header: 'Next booking', width: 'shrink', cell: c => dateOf(c.nextAt)},
    {key: 'actions', header: '', actions: true, cell: c => <IconButton icon="eye" size="sm" label={`View ${c.name}`} onClick={() => setViewing(c.id)} />},
  ];

  return (
    <div className="app-page screen-contacts">
      <PageHeader
        title="Contacts"
        description={`Everyone who booked, with their bookings.${emails ? '' : ' Email addresses and phone numbers are partly hidden for your role.'}`}
        actions={<ExportCsv kind="contacts" filter={{search}} />}
      />
      <div className="toolbar">
        <form className="contacts-search" role="search" onSubmit={onSearch} noValidate>
          <SearchInput
            label={emails ? 'Search contacts by the start of a name or email' : 'Search contacts by the start of a name'}
            placeholder={emails ? 'Name or email' : 'Name'}
            value={typed}
            maxLength={L.search}
            autoComplete="off"
            onChange={event => {
              setTyped(event.target.value);
              // The box's clear button: everyone again.
              if (!event.target.value && search) setSearch('');
            }}
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
      </div>
      <Card flush>
        <DataTable
          caption="Contacts"
          columns={columns}
          rows={rows}
          rowKey={c => c.id}
          loading={list.isPending}
          error={list.error}
          empty={
            search ? (
              <EmptyState
                icon="search"
                title="Nobody matches"
                action={
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setTyped('');
                      setSearch('');
                    }}>
                    Show everyone
                  </Button>
                }>
                {emails ? 'Search by the start of a first name, last name or email.' : 'Search by the start of a first or last name.'}
              </EmptyState>
            ) : (
              <EmptyState icon="users" title="No contacts yet">
                People show here once they book one of your appointments.
              </EmptyState>
            )
          }
        />
      </Card>
      {list.error && rows?.length ? <ErrorNote error={list.error} /> : null}
      <LoadMore query={list} />
      {viewing && <ContactDrawer key={viewing} id={viewing} canErase={Boolean(me.data?.abilities.manageBookings)} onClose={() => setViewing(null)} />}
    </div>
  );
}
