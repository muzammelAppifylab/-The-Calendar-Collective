import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {useState} from 'react';

import {splitName} from '../../lib/contact-import';
import {type ContactFilter, CONTACT_LIMITS as L, type ContactRow} from '../../lib/contacts';
import {BookingStatusBadge, formatTimeRange} from '../booking-shared';
import {companiesQuery, contactApi, contactCardQuery, contactSetupQuery} from '../contact-api';
import {contactQuery, contactsQuery} from '../queries';
import {useMe} from '../shared';
import {ListsCard, NotesCard, RemindersCard, Todo, whenText} from './contact-card';
import {MembershipCard} from './contact-membership';
import {dayText, DealsBoard, DealsCard} from './contact-deals';
import {NewsYes} from './contact-emails';
import {AddContact, EditContact} from './contact-form';
import {ImportContacts} from './contact-import';
import {ContactSetupDrawer, ItemForm} from './contact-setup';
import {useEraseClient} from './erase-client';
import {ExportCsv} from './export-csv';
import {NewPayLink, PayLinkDrawer} from './pay-links';
import {type BookFor, NewBooking} from './staff-booking';
import {
  Badge,
  Blank,
  Button,
  Card,
  type Column,
  DataTable,
  DefinitionList,
  Drawer,
  EmptyState,
  ErrorNote,
  FilterSelect,
  Icon,
  IconButton,
  LoadingBlock,
  LoadMore,
  Menu,
  type MenuItem,
  PageHeader,
  Person,
  SearchBox,
  Select,
  Tabs,
  Toolbar,
  useToast,
} from '../ui';

const dateOf = (iso: string | null) => (iso ? <span className="num">{whenText(iso)}</span> : <Blank />);

/** What the viewer may do on this screen; the server checks each again. */
interface Rights {
  /** Book, and change people (of their own bookings, or everybody). */
  manage: boolean;
  /** Everybody: add, import, erase. */
  manageAll: boolean;
  /** Whole addresses and numbers. */
  emails: boolean;
  setup: boolean;
  /** The store preview's demo account: it changes nothing, its own reminders included. */
  demo: boolean;
}

/** The viewer's own favourite, on or off. */
function Favourite({contact, size}: {contact: ContactRow; size?: 'sm'}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const put = useMutation({
    mutationFn: () => contactApi.favourite(contact.id, !contact.favourite),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['contacts']}),
    onError: error => toast.danger(error.message),
  });
  return (
    <span className="contact-star" data-on={contact.favourite ? '' : undefined}>
      <IconButton
        icon="star"
        size={size}
        label={contact.favourite ? `Remove ${contact.name} from your favourites` : `Add ${contact.name} to your favourites`}
        aria-pressed={contact.favourite}
        pending={put.isPending}
        onClick={() => put.mutate()}
      />
    </span>
  );
}

/** One contact: who they are, what staff keep about them, and their bookings, newest first (a page at a time). */
function ContactDrawer({id, rights, onBook, onClose}: {id: string; rights: Rights; onBook: (person: BookFor) => void; onClose: () => void}) {
  const detail = useInfiniteQuery(contactQuery(id));
  const saved = useQuery(contactCardQuery(id));
  const setup = useQuery(contactSetupQuery);
  const [editing, setEditing] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payLink, setPayLink] = useState<number | null>(null);
  const abilities = useMe().data?.abilities;
  const contact = detail.data?.pages[0]?.contact;
  const bookings = detail.data?.pages.flatMap(page => page.bookings);
  const card = saved.data;
  const erase = useEraseClient();
  // Their own bookings only: the count says so.
  const seen = abilities?.seeBookings ? '' : ' you can see';
  const askErase = () => contact && erase({id, name: contact.name, account: contact.kind === 'user', saved: contact.kind === 'saved', onErased: onClose});
  const book = () => contact && onBook({id: contact.id, ...splitName(contact.name === 'Unknown' ? '' : contact.name), email: contact.email, phone: contact.phone, hidden: !rights.emails});
  const more: MenuItem[] = [
    ...(abilities?.managePayments && contact?.email ? [{label: 'Send a payment link', icon: 'credit-card' as const, onSelect: () => setPaying(true)}] : []),
    ...(rights.manageAll && contact ? [...(abilities?.managePayments && contact.email ? ['separator' as const] : []), {label: 'Erase details', icon: 'trash' as const, danger: true, onSelect: askErase}] : []),
  ];
  return (
    <Drawer
      open
      onClose={onClose}
      title={contact?.name ?? 'Contact'}
      description={contact ? (contact.kind === 'saved' ? 'Hasn’t booked yet' : `${contact.bookings} booking${contact.bookings === 1 ? '' : 's'}${seen}`) : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {card?.canEdit && contact && (
            <Button icon="calendar" onClick={book}>
              Book
            </Button>
          )}
        </>
      }>
      {detail.error && !contact ? (
        <ErrorNote error={detail.error} />
      ) : !contact ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="booking-detail">
          <Card
            title="Details"
            actions={
              <>
                {!rights.demo && <Favourite contact={contact} size="sm" />}
                {card?.canEdit && (
                  <Button variant="secondary" size="sm" icon="pencil" disabled={!setup.data} onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                )}
                {more.length > 0 && <Menu label={`More for ${contact.name}`} items={more} />}
              </>
            }>
            <DefinitionList
              items={[
                // Whole only for holders of `site:booking:emails` (masked by the server otherwise).
                ...(contact.email ? [{label: 'Email', value: contact.email}] : []),
                ...(contact.phone ? [{label: 'Phone', value: <span className="num">{contact.phone}</span>}] : []),
                ...(contact.company ? [{label: 'Company', value: contact.company}] : []),
                ...(setup.data?.fields.flatMap(f => (card?.values[f.id] ? [{label: f.name, value: f.kind === 'date' ? dayText(card.values[f.id]!) : card.values[f.id]}] : [])) ?? []),
                ...(contact.kind === 'saved'
                  ? []
                  : [
                      {label: 'Last booking', value: dateOf(contact.lastAt)},
                      {label: 'Next booking', value: dateOf(contact.nextAt)},
                      {label: 'Account', value: contact.kind === 'user' ? 'Has an account here' : 'Books without an account'},
                    ]),
                {label: 'News emails', value: <NewsYes id={id} canStop={Boolean(card?.canEdit)} />},
              ]}
            />
          </Card>
          <MembershipCard id={id} />
          <Card title="Bookings" flush>
            {bookings?.length ? (
              <ul className="list" aria-label={`${contact.name}'s bookings`}>
                {bookings.map(b => (
                  <li key={b.id} className="list-row">
                    <span className="list-row-text">
                      <span className="list-row-title">
                        <Link className="link-button" to="/bookings" search={{booking: b.id}}>
                          {b.appointment.title}
                        </Link>
                      </span>
                      <span className="list-row-sub num">{`${whenText(b.startsAt, false)}, ${formatTimeRange(b.startsAt, b.endsAt)}`}</span>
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
              <p className="list-row muted">{`No bookings${seen || ' yet'}.`}</p>
            )}
          </Card>
          {detail.error && <ErrorNote error={detail.error} />}
          <LoadMore query={detail} />
          {saved.error && !card ? (
            <ErrorNote error={saved.error} />
          ) : !card ? (
            <LoadingBlock rows={3} />
          ) : (
            <>
              <NotesCard id={id} card={card} />
              <RemindersCard id={id} card={card} readOnly={rights.demo} />
              <ListsCard id={id} card={card} canSetUp={rights.setup} />
              <DealsCard id={id} card={card} />
            </>
          )}
          <NewPayLink
            open={paying}
            person={{id, name: contact.name}}
            onClose={() => setPaying(false)}
            onMade={made => {
              setPaying(false);
              setPayLink(made);
            }}
          />
          <PayLinkDrawer id={payLink} canManage onClose={() => setPayLink(null)} />
          {editing && card && <EditContact contact={contact} card={card} hidden={!rights.emails} canSetUp={rights.setup} onClose={() => setEditing(false)} />}
        </div>
      )}
    </Drawer>
  );
}

/** Everybody's companies; one opens its people. */
function Companies({onPick}: {onPick: (company: string) => void}) {
  const query = useInfiniteQuery(companiesQuery);
  const rows = query.data?.pages.flatMap(p => p.items);
  if (query.error && !rows) return <ErrorNote error={query.error} />;
  if (!rows) return <LoadingBlock rows={3} />;
  return (
    <>
      <Card flush>
        {rows.length ? (
          <ul className="list" aria-label="Companies">
            {rows.map(c => (
              <li key={c.name.toLowerCase()} className="list-row">
                <button type="button" className="link-button list-row-text" onClick={() => onPick(c.name)}>
                  <span className="list-row-title">{c.name}</span>
                </button>
                <span className="muted num">{c.people === 1 ? '1 person' : `${c.people.toLocaleString()} people`}</span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon="briefcase" title="No companies yet">
            Write a company in a person’s details, and everybody from it shows together here.
          </EmptyState>
        )}
      </Card>
      {query.error && <ErrorNote error={query.error} />}
      <LoadMore query={query} />
    </>
  );
}

/** What happens to the ticked people: they go on a list (a new one too), or off the one that is shown (`on`). */
function TickBar({ids, shown, on, canSetUp, onTick, onClose}: {ids: string[]; shown: string[]; on: number | null; canSetUp: boolean; onTick: (ids: string[]) => void; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const setup = useQuery(contactSetupQuery);
  const all = setup.data?.lists ?? [];
  // Everybody shown is on that one already.
  const lists = all.filter(l => l.id !== on);
  const [picked, setPicked] = useState('');
  const [adding, setAdding] = useState(false);
  const list = lists.find(l => String(l.id) === picked) ?? lists[0];
  const put = useMutation({
    mutationFn: (to: {list: number; on: boolean}) => contactApi.manyOnList(to.list, ids, to.on),
    onSuccess: ({changed}, to) => {
      const who = changed === 1 ? '1 person' : `${changed} people`;
      toast.success(to.on ? (changed ? `Added ${who} to the list.` : 'They were on this list already.') : changed ? `Took ${who} off the list.` : 'They were off this list already.');
      onTick([]);
      return queryClient.invalidateQueries({queryKey: ['contacts']});
    },
    onError: error => toast.danger(error.message),
  });
  return (
    <div className="bulk-bar" role="group" aria-label="Chosen people">
      <p role="status">
        <span className="num">{ids.length}</span> chosen{ids.length >= L.tick ? ', the most at once' : ''}
      </p>
      {ids.length < L.tick && shown.some(id => !ids.includes(id)) && (
        <Button size="sm" variant="ghost" onClick={() => onTick([...new Set([...ids, ...shown])].slice(0, L.tick))}>
          Select all shown
        </Button>
      )}
      {list && (
        <>
          {lists.length > 1 && <Select aria-label="List" value={String(list.id)} onChange={event => setPicked(event.target.value)} options={lists.map(l => ({value: String(l.id), label: l.name}))} />}
          <Button size="sm" disabled={!ids.length || put.isPending} pending={put.isPending && put.variables.on} pendingLabel="Adding…" onClick={() => put.mutate({list: list.id, on: true})}>
            {lists.length > 1 ? 'Add to list' : `Add to “${list.name}”`}
          </Button>
        </>
      )}
      {on !== null && (
        <Button size="sm" variant="secondary" disabled={!ids.length || put.isPending} pending={put.isPending && !put.variables.on} pendingLabel="Taking off…" onClick={() => put.mutate({list: on, on: false})}>
          Take off this list
        </Button>
      )}
      {canSetUp && setup.data && all.length < L.lists && (
        <Button size="sm" variant="secondary" icon="plus" disabled={put.isPending} onClick={() => setAdding(true)}>
          New list
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>
        Done
      </Button>
      {adding && <ItemForm part="lists" item={null} onAdded={id => (ids.length ? put.mutate({list: id, on: true}) : setPicked(String(id)))} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** Everybody the viewer may see, with a search and the filters there is something to filter by. */
function People({rights, company, onCompany, onOpen}: {rights: Rights; company: string; onCompany: (company: string) => void; onOpen: (id: string) => void}) {
  const {emails} = rights;
  const setup = useQuery(contactSetupQuery);
  const [search, setSearch] = useState('');
  const [picked, setShow] = useState('');
  // Ticking people for a list; null while that is off.
  const [ticked, setTicked] = useState<ReadonlySet<string> | null>(null);
  const tick = (id: string) =>
    setTicked(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const lists = setup.data?.lists ?? [];
  // A list that was removed meanwhile no longer narrows anything.
  const show = picked === 'favourites' || lists.some(l => String(l.id) === picked) ? picked : '';
  const listId = show && show !== 'favourites' ? Number(show) : null;
  const filter: ContactFilter = {...(search ? {search} : {}), ...(company ? {company} : {}), ...(show === 'favourites' ? {favourites: '1'} : show ? {list: show} : {})};
  const list = useInfiniteQuery(contactsQuery(filter));
  const rows = list.data?.pages.flatMap(page => page.items);
  const narrowed = Boolean(search || show || company);
  const everyone = () => {
    setSearch('');
    setShow('');
    onCompany('');
  };
  const shows = [...(rights.demo ? [] : [{value: 'favourites', label: 'Your favourites'}]), ...lists.map(l => ({value: String(l.id), label: l.name}))];
  const nobody = (): string => {
    if (search && !emails && search.includes('@')) return 'Your role can’t search by email address. Search by name or company.';
    if (search) return emails ? 'Search by the start of a first name, last name, company or email.' : 'Search by the start of a first name, last name or company.';
    if (show === 'favourites') return 'Choose the star beside a person to keep them here.';
    if (listId !== null) return rights.manage ? 'Open a person and tick this list to add them.' : 'Nobody you can see is on this list.';
    return 'Nobody is saved with this company any more.';
  };

  const columns: Column<ContactRow>[] = [
    ...(ticked
      ? [
          {
            key: 'tick',
            header: <span className="visually-hidden">Choose</span>,
            width: 'shrink' as const,
            cell: (c: ContactRow) => (
              <input type="checkbox" className="contact-tick" checked={ticked.has(c.id)} disabled={!ticked.has(c.id) && ticked.size >= L.tick} onChange={() => tick(c.id)} aria-label={`Choose ${c.name}`} />
            ),
          },
        ]
      : []),
    {
      key: 'name',
      header: 'Person',
      cell: c => (
        <button type="button" className="link-button" onClick={() => onOpen(c.id)}>
          <Person name={c.name} detail={[c.email ?? (c.kind === 'user' ? 'Has an account here' : null), c.company].filter(Boolean).join(' · ')} />
        </button>
      ),
    },
    {key: 'phone', header: 'Phone', hideOnMobile: true, width: 'shrink', cell: c => (c.phone ? <span className="num">{c.phone}</span> : <Blank />)},
    {
      key: 'bookings',
      header: 'Bookings',
      align: 'end',
      width: 'shrink',
      cell: c => <span className="num">{c.bookings}</span>,
    },
    {key: 'last', header: 'Last booking', width: 'shrink', hideOnMobile: true, cell: c => dateOf(c.lastAt)},
    {key: 'next', header: 'Next booking', width: 'shrink', cell: c => dateOf(c.nextAt)},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: c => (rights.demo ? null : <Favourite contact={c} size="sm" />),
    },
  ];

  return (
    <>
      {(narrowed || rows?.length !== 0) && (
        <Toolbar
          filtered={narrowed}
          onClear={everyone}
          end={
            <>
              {rights.manage && !rights.demo && !ticked && Boolean(rows?.length) && (lists.length > 0 || rights.setup) && (
                <Button variant="ghost" onClick={() => setTicked(new Set())}>
                  Select
                </Button>
              )}
              <ExportCsv kind="contacts" filter={{...filter}} />
            </>
          }>
          <SearchBox
            label={emails ? 'Search contacts by the start of a name, company or email' : 'Search contacts by the start of a name or company'}
            placeholder={emails ? 'Name, company or email' : 'Name or company'}
            value={search}
            maxLength={L.search}
            onSearch={words => setSearch(words.replace(/\s+/g, ' '))}
          />
          {shows.length > 0 && <FilterSelect label="List" icon="list" value={show} onChange={setShow} options={[{value: '', label: 'Everyone'}, ...shows]} />}
          {company && (
            <Badge tone="brand" icon="briefcase">
              {company}
              <button type="button" className="contact-chip-x" aria-label={`Show every company, not only ${company}`} onClick={() => onCompany('')}>
                <Icon name="x" size={14} />
              </button>
            </Badge>
          )}
        </Toolbar>
      )}
      {ticked && <TickBar ids={[...ticked]} shown={(rows ?? []).slice(0, L.tick).map(c => c.id)} on={listId} canSetUp={rights.setup} onTick={ids => setTicked(new Set(ids))} onClose={() => setTicked(null)} />}
      <Card flush>
        <DataTable
          caption="Contacts"
          columns={columns}
          rows={rows}
          rowKey={c => c.id}
          loading={list.isPending}
          error={list.error}
          empty={
            narrowed ? (
              <EmptyState
                icon="search"
                title="Nobody matches"
                action={
                  <Button variant="secondary" onClick={everyone}>
                    Clear filters
                  </Button>
                }>
                {nobody()}
              </EmptyState>
            ) : (
              <EmptyState icon="users" title="No contacts yet">
                People show here once they book one of your appointments{rights.manageAll ? ', or when you add them' : ''}.
              </EmptyState>
            )
          }
        />
      </Card>
      {list.error && rows?.length ? <ErrorNote error={list.error} /> : null}
      <LoadMore query={list} />
    </>
  );
}

type Tab = 'people' | 'companies' | 'todo' | 'deals';

/**
 * `/dashboard/contacts`: everyone who booked (an account, or a guest's address), and for staff who see every booking
 * the people they added or imported. Tabs: the people, their companies, the viewer's own reminders, and deals once
 * the owner turned them on. A row opens the person: their details, notes, reminders, lists, deals and bookings.
 */
export function Contacts() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const rights: Rights = {
    manage: Boolean(abilities?.manageBookings || abilities?.manageOwnBookings),
    manageAll: Boolean(abilities?.manageBookings),
    emails: Boolean(abilities?.seeBookingEmails),
    setup: Boolean(abilities?.manageBookingSettings),
    demo: Boolean(me.data?.roles.includes('demo-read-only')),
  };
  const navigate = useNavigate();
  const search = useSearch({from: '/contacts'});
  const setup = useQuery(contactSetupQuery);
  const dealsOn = Boolean(setup.data?.deals.on);
  const tab: Tab = (search.tab === 'deals' && !dealsOn) || search.tab === 'emails' ? 'people' : (search.tab ?? 'people');
  const pick = (next: Tab) => void navigate({to: '/contacts', search: next === 'people' ? {} : {tab: next}, replace: true});
  const [company, setCompany] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);
  const [open, setOpen] = useState<'add' | 'import' | 'setup' | null>(search.setup ? 'setup' : null);
  const [booking, setBooking] = useState<BookFor | null>(null);
  const more = [
    ...(rights.manageAll ? [{label: 'Import from a file', icon: 'file' as const, onSelect: () => setOpen('import')}] : []),
    ...(rights.setup || abilities?.seeSetup ? [{label: 'Set up fields, lists and deals', icon: 'settings' as const, onSelect: () => setOpen('setup')}] : []),
  ];

  return (
    <div className="app-page screen-contacts">
      <PageHeader
        title="Contacts"
        description={`Everyone who booked${rights.manageAll ? ' or was added' : ''}.${rights.emails ? '' : ' Your role sees only part of emails and phone numbers.'}`}
        actions={
          <>
            {more.length > 0 && <Menu label="More for contacts" items={more} />}
            {rights.manageAll && (
              <Button icon="user-plus" onClick={() => setOpen('add')}>
                Add contact
              </Button>
            )}
          </>
        }
      />
      <Tabs
        label="Contacts"
        value={tab}
        onChange={pick}
        items={[
          {value: 'people', label: 'People'},
          ...(setup.data?.has.companies || tab === 'companies' ? [{value: 'companies' as const, label: 'Companies'}] : []),
          ...(setup.data?.has.reminders || tab === 'todo' ? [{value: 'todo' as const, label: 'To do'}] : []),
          ...(dealsOn ? [{value: 'deals' as const, label: 'Deals'}] : []),
        ]}>
        <div className="contacts-tab">
          {tab === 'people' && <People rights={rights} company={company} onCompany={setCompany} onOpen={setViewing} />}
          {tab === 'companies' && (
            <Companies
              onPick={name => {
                setCompany(name);
                pick('people');
              }}
            />
          )}
          {tab === 'todo' && <Todo onOpen={setViewing} />}
          {tab === 'deals' && <DealsBoard onOpen={setViewing} />}
        </div>
      </Tabs>
      {viewing && (
        <ContactDrawer
          key={viewing}
          id={viewing}
          rights={rights}
          onClose={() => setViewing(null)}
          onBook={person => {
            setViewing(null);
            setBooking(person);
          }}
        />
      )}
      {open === 'add' && (
        <AddContact
          onClose={() => setOpen(null)}
          onAdded={id => {
            setOpen(null);
            setViewing(id);
          }}
        />
      )}
      {open === 'import' && <ImportContacts onClose={() => setOpen(null)} />}
      {open === 'setup' && <ContactSetupDrawer readOnly={!rights.setup} onClose={() => (setOpen(null), search.setup && pick(tab))} />}
      {booking && <NewBooking open person={booking} onClose={() => setBooking(null)} />}
    </div>
  );
}
