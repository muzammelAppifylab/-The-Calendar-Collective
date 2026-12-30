import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

import {useChannel} from '../platform/realtime-client';

import {durationText} from '../lib/booking';
import {CONNECT_LIMITS as L} from '../lib/instant';
import {bookingApi} from './booking-api';
import {formatTime} from './booking-shared';
import {connectQuery, liveUpdatesQuery} from './queries';
import {useMe} from './shared';
import {Button, Card, ErrorNote, Notice} from './ui';

/** "I'm available now" (`/site-api/connect`, src/server/connect.ts): the card that turns it on, and the bar while it is on. */
function useConnect() {
  const abilities = useMe().data?.abilities;
  return useQuery({...connectQuery, enabled: Boolean(abilities?.manageBookings || abilities?.manageOwnBookings)});
}

function useSetConnect() {
  const queryClient = useQueryClient();
  return useMutation({mutationFn: (on: boolean) => bookingApi.setConnect(on), onSuccess: data => queryClient.setQueryData(connectQuery.queryKey, data)});
}

/** On the Overview, only for somebody who hosts a service clients may ask for. */
export function ConnectCard() {
  const {data} = useConnect();
  const set = useSetConnect();
  if (!data?.services || data.until) return null;
  return (
    <Card
      title="Free to talk now?"
      description={`Clients on your booking page can ask to talk to you at once. It lasts ${L.hostMin / 60} hours, while this dashboard is open.`}
      actions={
        <Button icon="video" pending={set.isPending} pendingLabel="Turning on…" onClick={() => set.mutate(true)}>
          I’m available now
        </Button>
      }>
      {set.error && <ErrorNote error={set.error} />}
    </Card>
  );
}

/** On every screen while they are available: who asks, first come first served. */
export function ConnectBar() {
  const queryClient = useQueryClient();
  const {data} = useConnect();
  const set = useSetConnect();
  const take = useMutation({
    mutationFn: async (id: number) => {
      const {bookingId} = await bookingApi.acceptConnect(id);
      return bookingApi.startMeeting(bookingId);
    },
    onSuccess: ({url}) => window.location.assign(url),
    onSettled: () => Promise.all([queryClient.invalidateQueries({queryKey: connectQuery.queryKey}), queryClient.invalidateQueries({queryKey: ['bookings']})]),
  });
  const requests = data?.requests ?? [];
  // Only while they are available: nobody else opens a connection.
  const myId = useMe().data?.viewer.id;
  const live = useQuery({...liveUpdatesQuery, enabled: Boolean(data?.until)}).data === true;
  useChannel(live && data?.until && myId ? `private-connect-host.${myId}` : null, 'connect.changed', () => void queryClient.invalidateQueries({queryKey: connectQuery.queryKey}));
  // Seen from another tab too.
  useEffect(() => {
    if (!requests.length) return;
    const before = document.title;
    const asking = `(${requests.length}) Somebody wants to talk now`;
    document.title = asking;
    return () => {
      // Another screen's title by now: leave it.
      if (document.title === asking) document.title = before;
    };
  }, [requests.length]);
  if (!data?.until && !take.isPending && !take.error) return null;
  return (
    <div className="connect-bar">
      {take.error && <ErrorNote error={take.error} title="The meeting did not start" />}
      {requests.map(r => (
        <Notice
          key={r.id}
          tone="success"
          title={`${r.name} wants to talk now`}
          action={
            <Button icon="video" pending={take.isPending && take.variables === r.id} pendingLabel="Starting…" disabled={take.isPending} onClick={() => take.mutate(r.id)}>
              Answer
            </Button>
          }>
          {r.title}, {durationText(r.durationMin)}. Asked at {formatTime(r.since)}.
        </Notice>
      ))}
      {data?.until && !requests.length && (
        <Notice
          title={`You’re available until ${formatTime(data.until)}`}
          action={
            <Button variant="secondary" size="sm" pending={set.isPending} pendingLabel="Stopping…" onClick={() => set.mutate(false)}>
              Stop
            </Button>
          }>
          Keep this dashboard open. Whoever wants to talk now shows up here.
        </Notice>
      )}
      {set.error && <ErrorNote error={set.error} />}
    </div>
  );
}
