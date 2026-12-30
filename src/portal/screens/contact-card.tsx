import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {CONTACT_LIMITS as L, type ContactCard, type ContactReminder, type TodoItem} from '../../lib/contacts';
import {ApiError} from '../api';
import {formatDay, formatWhen, localDateKey} from '../booking-shared';
import {contactApi, contactSetupQuery, todoQuery} from '../contact-api';
import {ItemForm} from './contact-setup';
import {Badge, Button, Card, Checkbox, EmptyState, ErrorNote, Field, IconButton, LoadingBlock, LoadMore, useConfirm, useForm, useToast} from '../ui';

/** The parts of a contact staff write themselves (the drawer of contacts.tsx), and "To do". */

const useSaved = () => {
  const queryClient = useQueryClient();
  return () => {
    // Older notes are only read when asked for, so nothing would read them again: start them over.
    queryClient.removeQueries({queryKey: ['contacts', 'notes']});
    return queryClient.invalidateQueries({queryKey: ['contacts']});
  };
};

/** A day (and its time) as Bookings writes it; with its year when it is over half a year away in another one. */
export function whenText(iso: string, time = true): string {
  const at = new Date(iso);
  const now = new Date();
  if (at.getFullYear() === now.getFullYear() || Math.abs(at.getTime() - now.getTime()) < 183 * 86_400_000) return time ? formatWhen(iso) : formatDay(iso);
  return at.toLocaleString(undefined, {day: 'numeric', month: 'short', year: 'numeric', ...(time ? {hour: 'numeric', minute: '2-digit'} : {})});
}

/** The lists they are on: a tick saves at once. */
export function ListsCard({id, card, canSetUp}: {id: string; card: ContactCard; canSetUp: boolean}) {
  const saved = useSaved();
  const toast = useToast();
  const setup = useQuery(contactSetupQuery);
  const put = useMutation({mutationFn: ({list, on}: {list: number; on: boolean}) => contactApi.onList(id, list, on), onSuccess: saved, onError: error => toast.danger(error.message)});
  const [adding, setAdding] = useState(false);
  const lists = setup.data?.lists ?? [];
  const canAdd = canSetUp && card.canEdit && Boolean(setup.data) && lists.length < L.lists;
  if (!lists.length && !canAdd) return null;
  const on = lists.filter(l => card.lists.includes(l.id));
  return (
    <Card
      title="Lists"
      description={lists.length ? undefined : 'Put people in groups of your own, like “VIP” or “Winter course”.'}
      actions={
        canAdd && (
          <Button variant="secondary" size="sm" icon="plus" onClick={() => setAdding(true)}>
            New list
          </Button>
        )
      }>
      {adding && <ItemForm part="lists" item={null} onAdded={list => put.mutate({list, on: true})} onClose={() => setAdding(false)} />}
      {!lists.length ? null : card.canEdit ? (
        <div className="contact-lists">
          {lists.map(l => (
            <Checkbox key={l.id} label={l.name} checked={card.lists.includes(l.id)} disabled={put.isPending} onChange={checked => put.mutate({list: l.id, on: checked})} />
          ))}
        </div>
      ) : on.length ? (
        <div className="contact-tags">
          {on.map(l => (
            <Badge key={l.id}>{l.name}</Badge>
          ))}
        </div>
      ) : (
        <p className="muted">Not on a list.</p>
      )}
    </Card>
  );
}

/** Notes about a person: everyone who can see them can read these. */
export function NotesCard({id, card}: {id: string; card: ContactCard}) {
  const saved = useSaved();
  const confirm = useConfirm();
  const form = useForm({note: ''}, {});
  const add = useMutation({
    mutationFn: (body: string) => contactApi.addNote(id, body),
    onSuccess: () => {
      form.reset({note: ''});
      return saved();
    },
    onError: error => error instanceof ApiError && form.setServerErrors({note: error.fields.body}),
  });
  // The first page comes with the card; older ones when asked for.
  const older = useInfiniteQuery({
    queryKey: ['contacts', 'notes', id, card.notes.nextCursor],
    initialPageParam: card.notes.nextCursor ?? '',
    queryFn: ({pageParam}) => contactApi.notes(id, pageParam),
    getNextPageParam: last => last.nextCursor ?? undefined,
    enabled: false,
  });
  const notes = [...card.notes.items, ...(older.data?.pages.flatMap(p => p.items) ?? [])];
  const more = older.data ? older : {hasNextPage: card.notes.nextCursor !== null, isFetchingNextPage: older.isFetching, fetchNextPage: () => older.refetch()};
  return (
    <Card title="Notes" description="For staff who can see this person. The client never sees them.">
      <div className="form-stack">
        {card.canEdit && (
          <form className="contact-write" noValidate onSubmit={form.submit(v => add.mutate(v.note))}>
            <Field id="f-note" label="New note" error={form.error('note')}>
              <textarea {...form.field('note')} rows={2} maxLength={L.note} />
            </Field>
            <Button type="submit" variant="secondary" size="sm" className="contact-write-add" disabled={!form.values.note.trim()} pending={add.isPending} pendingLabel="Adding…">
              Add note
            </Button>
            {add.error && !(add.error instanceof ApiError && Object.keys(add.error.fields).length) && <ErrorNote error={add.error} />}
          </form>
        )}
        {notes.length ? (
          <ul className="contact-notes" aria-label="Notes">
            {notes.map(n => (
              <li key={n.id}>
                <p className="contact-note-text">{n.body}</p>
                <div className="contact-note-foot">
                  <span className="muted num">
                    {n.author ?? 'Somebody who left'}, {whenText(n.createdAt)}
                  </span>
                  {n.canDelete && (
                    <IconButton
                      icon="trash"
                      size="sm"
                      label="Delete this note"
                      onClick={() => void confirm({title: 'Delete this note?', body: 'This can’t be undone.', confirmLabel: 'Delete note', pendingLabel: 'Deleting…', action: () => contactApi.deleteNote(id, n.id).then(saved)})}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No notes yet.</p>
        )}
        {older.error && <ErrorNote error={older.error} />}
        <LoadMore query={more} />
      </div>
    </Card>
  );
}

const tomorrow = () => {
  const day = new Date();
  day.setDate(day.getDate() + 1);
  return localDateKey(day);
};

/** One reminder. Done, it stays in its place with an Undo until the list is read again. */
function ReminderRow({reminder: r, onOpen, contact}: {reminder: ContactReminder; contact?: TodoItem['contact']; onOpen?: (id: string) => void}) {
  const saved = useSaved();
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [isDone, setIsDone] = useState(false);
  const done = useMutation({
    mutationFn: (on: boolean) => contactApi.reminderDone(r.id, on),
    onSuccess: (_, on) => {
      setIsDone(on);
      // Not read again at once: the row would go, and its Undo with it.
      return queryClient.invalidateQueries({queryKey: ['contacts'], refetchType: 'none'});
    },
    onError: error => toast.danger(error.message),
  });
  const late = new Date(r.dueAt).getTime() < Date.now();
  return (
    <li className="list-row contact-reminder" data-done={isDone ? '' : undefined}>
      <span className="list-row-text">
        <span className="list-row-title contact-reminder-text">{r.body}</span>
        <span className="list-row-sub num">
          {contact && onOpen ? (
            <button type="button" className="link-button" onClick={() => onOpen(contact.id)}>
              {contact.name}
            </button>
          ) : contact === null ? (
            'Somebody you can no longer see'
          ) : null}
          {contact !== undefined && ' · '}
          {whenText(r.dueAt)}
          {r.byEmail && ' · by email too'}
        </span>
      </span>
      {late && !isDone && <Badge tone="warning">Due</Badge>}
      {isDone && (
        <span className="muted" role="status">
          Done
        </span>
      )}
      <Button variant="secondary" size="sm" icon={isDone ? undefined : 'check'} pending={done.isPending} pendingLabel="Saving…" onClick={() => done.mutate(!isDone)}>
        {isDone ? 'Undo' : 'Done'}
      </Button>
      <IconButton
        icon="trash"
        size="sm"
        label={`Delete “${r.body}”`}
        disabled={done.isPending}
        onClick={() => void confirm({title: 'Delete this reminder?', body: r.body, confirmLabel: 'Delete reminder', pendingLabel: 'Deleting…', action: () => contactApi.deleteReminder(r.id).then(saved)})}
      />
    </li>
  );
}

/** The viewer's own reminders about this person. */
export function RemindersCard({id, card, readOnly}: {id: string; card: ContactCard; readOnly: boolean}) {
  const saved = useSaved();
  const [open, setOpen] = useState(false);
  const form = useForm({body: '', day: tomorrow(), time: '09:00', byEmail: false as boolean}, {body: [v => (v.trim() ? null : 'Write what to remember.')], day: [v => (v ? null : 'Choose a day.')], time: [v => (v ? null : 'Choose a time.')]});
  const close = () => {
    form.reset({body: '', day: tomorrow(), time: '09:00', byEmail: false});
    add.reset();
    setOpen(false);
  };
  const add = useMutation({
    // The day and time as this person reads them, in their own time zone.
    mutationFn: (v: {body: string; day: string; time: string; byEmail: boolean}) => contactApi.remind(id, {body: v.body, dueAt: new Date(`${v.day}T${v.time}`).toISOString(), byEmail: v.byEmail}),
    onSuccess: () => {
      form.reset({body: '', day: tomorrow(), time: '09:00', byEmail: false});
      setOpen(false);
      return saved();
    },
    onError: error => error instanceof ApiError && form.setServerErrors({body: error.fields.body, day: error.fields.dueAt}),
  });
  if (readOnly) return null;
  return (
    <Card
      title="Your reminders"
      description="Only you see them. They are also under To do."
      actions={
        !open && (
          <Button variant="secondary" size="sm" icon="plus" onClick={() => setOpen(true)}>
            Remind me
          </Button>
        )
      }
      flush>
      {open && (
        <form className="contact-remind" noValidate onSubmit={form.submit(v => add.mutate(v))}>
          <Field id="f-body" label="What to remember" error={form.error('body')}>
            <input {...form.field('body')} type="text" autoComplete="off" maxLength={L.reminder} placeholder="Call back about the offer" />
          </Field>
          <div className="contact-when">
            <Field id="f-day" label="Day" error={form.error('day')}>
              <input {...form.field('day')} type="date" min={localDateKey(new Date())} />
            </Field>
            <Field id="f-time" label="Time" error={form.error('time')}>
              <input {...form.field('time')} type="time" />
            </Field>
          </div>
          <Checkbox label="Email me too" description="To the address of your own account." checked={form.values.byEmail} onChange={on => form.set('byEmail', on)} />
          <div className="form-actions contact-form-end">
            <Button variant="secondary" size="sm" disabled={add.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" size="sm" pending={add.isPending} pendingLabel="Saving…">
              Save reminder
            </Button>
          </div>
          {add.error && !(add.error instanceof ApiError && Object.keys(add.error.fields).length) && <ErrorNote error={add.error} />}
        </form>
      )}
      {card.reminders.length ? (
        <ul className="list" aria-label="Your reminders">
          {card.reminders.map(r => (
            <ReminderRow key={r.id} reminder={r} />
          ))}
        </ul>
      ) : (
        !open && <p className="list-row muted">Nothing to remember.</p>
      )}
    </Card>
  );
}

/** "To do": the viewer's own reminders about everybody, the soonest first. */
export function Todo({onOpen}: {onOpen: (id: string) => void}) {
  const query = useInfiniteQuery(todoQuery);
  const items = query.data?.pages.flatMap(p => p.items);
  if (query.error && !items) return <ErrorNote error={query.error} />;
  if (!items) return <LoadingBlock rows={3} />;
  return (
    <>
      <Card flush>
        {items.length ? (
          <ul className="list" aria-label="To do">
            {items.map(r => (
              <ReminderRow key={r.id} reminder={r} contact={r.contact} onOpen={onOpen} />
            ))}
          </ul>
        ) : (
          <EmptyState icon="check-circle" title="Nothing to do">
            Open a person and choose “Remind me”, for example to call them back on Tuesday.
          </EmptyState>
        )}
      </Card>
      {query.error && <ErrorNote error={query.error} />}
      <LoadMore query={query} />
    </>
  );
}
