import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {MyBooking} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatWhen, localDateKey} from '../booking-shared';
import {browserTimeZone} from '../queries';
import {Button, Drawer, ErrorNote, useToast} from '../ui';
import {TimePicker, today} from './time-picker';

/** Somebody moves their own booking, signed in: the times the server says it can move to. */
export function MoveMyBooking({booking: b, onClose, onMoved}: {booking: MyBooking; onClose: () => void; onMoved?: (start: string) => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [date, setDate] = useState(() => (localDateKey(b.startsAt) > today() ? localDateKey(b.startsAt) : today()));
  const [start, setStart] = useState('');
  const [error, setError] = useState<string>();
  const move = useMutation({
    mutationFn: () => bookingApi.moveMyBooking(b.id, {start, timezone: browserTimeZone()}),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['my-bookings']});
      void queryClient.invalidateQueries({queryKey: ['my-packages']});
      void queryClient.invalidateQueries({queryKey: ['my-memberships']});
      void queryClient.invalidateQueries({queryKey: ['bookings', 'slots']});
      toast.success(`Moved ${b.appointment.title} to ${formatWhen(start)}.`);
      onMoved?.(start);
      onClose();
    },
    onError: failure => {
      if (!(failure instanceof ApiError) || failure.status !== 409) return;
      setStart('');
      void queryClient.invalidateQueries({queryKey: ['bookings', 'slots']});
      void queryClient.invalidateQueries({queryKey: ['my-bookings']});
    },
  });
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!move.isPending}
      title="Move your booking"
      description={`${b.appointment.title}, ${formatWhen(b.startsAt)}`}
      onSubmit={event => {
        event.preventDefault();
        if (!start) return setError('Choose a new time.');
        setError(undefined);
        move.mutate();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={move.isPending}>
            Keep my time
          </Button>
          <Button type="submit" pending={move.isPending} pendingLabel="Moving…">
            Move booking
          </Button>
        </>
      }>
      <div className="form-stack">
        <TimePicker
          source={{kind: 'mine', id: b.id}}
          now={b.startsAt}
          date={date}
          onDate={setDate}
          value={start}
          onPick={value => {
            setStart(value);
            setError(undefined);
          }}
          error={error}
        />
        {move.error && <ErrorNote error={move.error} />}
      </div>
    </Drawer>
  );
}
