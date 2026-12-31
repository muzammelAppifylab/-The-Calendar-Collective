import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {type BookingAdminRow, BOOKING_LIMITS as L} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {Button, ErrorNote, Field, Modal, useToast} from '../ui';

/** The client is asked to choose a new time; the booking stands until they do. */
export function AskMove({booking: b, onClose}: {booking: BookingAdminRow; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [message, setMessage] = useState('');
  const send = useMutation({
    mutationFn: () => bookingApi.askMove(b.id, message.trim()),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      toast.success(`${b.invitee.name} is asked to choose a new time.`);
      onClose();
    },
  });
  const error = send.error instanceof ApiError ? send.error.fields.message : undefined;
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!send.isPending}
      unsaved={message.trim() !== ''}
      title={`Ask ${b.invitee.name} for a new time`}
      description={`${b.appointment.title}, ${formatWhen(b.startsAt)}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="ask-move-form" pending={send.isPending} pendingLabel="Sending…">
            Send email
          </Button>
        </>
      }>
      <form
        id="ask-move-form"
        className="form-stack"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          send.mutate();
        }}
        noValidate>
        <p>They get an email with a link to choose from your free times. The booking stays as it is until they do.</p>
        <Field id="ask-move-message" label="Message" optional error={error} hint="They read it in the email.">
          <textarea id="ask-move-message" rows={4} maxLength={L.clientMessage} value={message} onChange={event => setMessage(event.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? 'ask-move-message-error' : 'ask-move-message-hint'} />
        </Field>
        {send.error && !error && <ErrorNote error={send.error} />}
      </form>
    </Modal>
  );
}
