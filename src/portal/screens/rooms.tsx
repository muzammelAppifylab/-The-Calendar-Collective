import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

import {durationText} from '../../lib/booking';
import {attemptKey, forgetAttempt} from '../../lib/idempotency';
import {type QuickRoom, ROOM_LIMITS as L} from '../../lib/rooms';
import {rules} from '../../lib/rules';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatTime} from '../booking-shared';
import {roomsQuery} from '../queries';
import {Button, Card, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useConfirm, useForm, useToast} from '../ui';

/** "Start a room" on the Bookings screen (`/site-api/rooms`): a meeting now, without a booking, and the link to let people in. */
export function RoomsDrawer({open, onClose}: {open: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const query = useQuery({...roomsQuery, enabled: open});
  const rooms = query.data?.rooms ?? [];
  const form = useForm({title: '', durationMin: '30'}, {title: [rules.required('Give the room a name.')]});
  const start = useMutation({
    mutationFn: (body: {title: string; durationMin: number}) => bookingApi.startRoom(body, attemptKey(['room', body])),
    onSuccess: (_answer, body) => {
      forgetAttempt(['room', body]);
      form.reset();
      return queryClient.invalidateQueries({queryKey: roomsQuery.queryKey});
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors({title: error.fields.title, durationMin: error.fields.durationMin});
    },
  });
  useEffect(() => {
    if (!open) return;
    form.reset();
    start.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const full = rooms.length >= L.open;
  /** No meetings package: said before a name is typed, not after. */
  const off = query.data?.ready === false;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!start.isPending}
      title="Start a room"
      description="An online meeting now, without a booking. Send the link to whoever should join."
      onSubmit={off ? undefined : form.submit(v => start.mutate({title: v.title.trim(), durationMin: Number(v.durationMin)}))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={start.isPending}>
            Close
          </Button>
          {!off && (
            <Button type="submit" icon="video" pending={start.isPending} pendingLabel="Starting…" disabled={full || query.isPending}>
              Start room
            </Button>
          )}
        </>
      }>
      <div className="form-stack">
        {query.error ? <ErrorNote error={query.error} /> : query.isPending ? <LoadingBlock rows={2} /> : rooms.map(r => <OpenRoom key={r.id} room={r} />)}
        {query.isPending ? null : off ? (
          <Notice tone="warning" title="Online meetings aren’t on">
            The site’s owner turns them on with a meetings package, on the dashboard’s Plugins → Meetings page.
          </Notice>
        ) : full ? (
          <p className="muted">You have {L.open} rooms open. End one to start another.</p>
        ) : (
          <>
            <Field id="f-title" label="Name" hint="Everybody who joins sees it." error={form.error('title')}>
              <input {...form.field('title')} type="text" autoComplete="off" maxLength={L.title} placeholder="Quick call" />
            </Field>
            <Field id="f-durationMin" label="Ends by itself after" hint="These minutes come out of your meetings package while the room is open." error={form.error('durationMin')}>
              <Select {...form.field('durationMin')} options={L.durations.map(d => ({value: String(d), label: durationText(d)}))} />
            </Field>
          </>
        )}
        {start.error && !(start.error instanceof ApiError && Object.keys(start.error.fields).length) && <ErrorNote error={start.error} title="No room started" />}
      </div>
    </Drawer>
  );
}

function OpenRoom({room}: {room: QuickRoom}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const enter = useMutation({mutationFn: () => bookingApi.openRoom(room.id), onSuccess: ({url}) => window.location.assign(url)});
  const end = useMutation({mutationFn: () => bookingApi.endRoom(room.id), onSuccess: () => queryClient.invalidateQueries({queryKey: roomsQuery.queryKey})});
  const link = room.path && `${window.location.origin}${room.path}`;
  return (
    <Card title={room.title} description={`Open until ${formatTime(room.endsAt)}`}>
      <div className="form-stack">
        {link && (
          <Field id={`f-room-${room.id}`} label="Link to send" hint="Anyone with it can join while the room is open.">
            <input id={`f-room-${room.id}`} value={link} readOnly onFocus={event => event.currentTarget.select()} aria-describedby={`f-room-${room.id}-hint`} />
          </Field>
        )}
        <div className="poll-actions">
          <Button size="sm" pending={enter.isPending} pendingLabel="Opening…" onClick={() => enter.mutate()}>
            Go in
          </Button>
          {link && (
            <Button size="sm" variant="secondary" icon="copy" onClick={() => void copyText(link).then(ok => (ok ? toast.success('Link copied.') : toast.danger('Copy did not work. Select the link and copy it.')))}>
              Copy link
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void confirm({title: `End “${room.title}”?`, body: 'The meeting stops for everybody in it.', confirmLabel: 'End room', pendingLabel: 'Ending…', action: () => end.mutateAsync()})}>
            End room
          </Button>
        </div>
        {enter.error && <ErrorNote error={enter.error} />}
      </div>
    </Card>
  );
}
