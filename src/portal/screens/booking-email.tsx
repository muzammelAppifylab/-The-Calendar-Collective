import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {type BookingAdminRow, BOOKING_LIMITS as L} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {Button, ErrorNote, Field, Modal, useToast} from '../ui';

/**
 * The client's address is wrong or missing: staff type the right one. The confirmation goes out again there with a
 * new link, and the link in the first email stops working (`PUT /site-api/bookings/admin/:id/email`).
 */
export function CorrectEmail({booking: b, onClose}: {booking: BookingAdminRow; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const save = useMutation({
    mutationFn: () => bookingApi.correctEmail(b.id, email.trim()),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      toast.success(`Saved. The ${b.payUntil ? 'link to pay' : 'confirmation'} is on its way to ${email.trim()}.`);
      onClose();
    },
    onError: failure => setError(failure instanceof ApiError ? failure.fields.email : undefined),
  });
  const wrong = (value: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim()) ? undefined : 'Enter an email address like name@example.com.');
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (wrong(email)) return setError(wrong(email));
    setError(undefined);
    save.mutate();
  };
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!save.isPending}
      size="sm"
      title={b.invitee.email ? 'Correct the email' : 'Add an email'}
      description={`${b.invitee.name}, ${b.appointment.title}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="correct-email-form" pending={save.isPending} pendingLabel="Saving…">
            Save and send
          </Button>
        </>
      }>
      <form id="correct-email-form" className="form-stack" onSubmit={onSubmit} noValidate>
        <Field
          id="correct-email"
          label="Client’s email"
          error={error}
          hint={b.payUntil ? `The link to pay is sent here.${b.invitee.email ? ' The link in the first email stops working.' : ''}` : b.invitee.email ? 'The confirmation is sent again here. The link in the first email stops working.' : 'The confirmation is sent here, with the link to change the booking.'}>
          <input
            id="correct-email"
            type="email"
            autoComplete="off"
            maxLength={L.email}
            value={email}
            onChange={event => {
              setEmail(event.target.value);
              if (error) setError(undefined);
            }}
            onBlur={() => email.trim() && wrong(email) && setError(wrong(email))}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'correct-email-error' : 'correct-email-hint'}
          />
        </Field>
        {save.error && !error && <ErrorNote error={save.error} />}
      </form>
    </Modal>
  );
}
