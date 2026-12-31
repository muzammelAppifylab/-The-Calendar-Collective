import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {CONTACT_LIMITS as L, type ContactCard} from '../../lib/contacts';
import {ApiError} from '../api';
import {formatWhen} from '../booking-shared';
import {contactApi, contactSetupQuery} from '../contact-api';
import {ItemForm} from './contact-setup';
import {Badge, Button, Card, Checkbox, ErrorNote, Field, IconButton, LoadMore, useConfirm, useForm, useToast, useUnsaved} from '../ui';

/** The parts of a contact staff write themselves (the drawer of contacts.tsx). */

const useSaved = () => {
  const queryClient = useQueryClient();
  return () => {
    // Older notes are only read when asked for, so nothing would read them again: start them over.
    queryClient.removeQueries({queryKey: ['contacts', 'notes']});
    return queryClient.invalidateQueries({queryKey: ['contacts']});
  };
};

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
  const form = useForm({note: ''}, {note: [v => (v.trim() ? null : 'Write a note first.')]});
  useUnsaved(form.values.note.trim() !== '');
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
    <Card title="Notes" description="Staff who can see this person can read them. They never can.">
      <div className="form-stack">
        {card.canEdit && (
          <form className="contact-write" noValidate onSubmit={form.submit(v => add.mutate(v.note))}>
            <Field id="f-note" label="New note" error={form.error('note')}>
              <textarea {...form.field('note')} rows={2} maxLength={L.note} />
            </Field>
            <Button type="submit" variant="secondary" size="sm" className="contact-write-add" pending={add.isPending} pendingLabel="Adding…">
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
                    {n.author ?? 'Somebody who left'}, {formatWhen(n.createdAt)}
                  </span>
                  {n.canDelete && (
                    <IconButton
                      icon="trash"
                      size="sm"
                      label="Delete this note"
                      onClick={() => void confirm({title: 'Delete this note?', confirmLabel: 'Delete note', pendingLabel: 'Deleting…', action: () => contactApi.deleteNote(id, n.id).then(saved)})}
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
