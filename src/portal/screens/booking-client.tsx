import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useState} from 'react';

import {type BookingAdminRow, BOOKING_LIMITS as L} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {bookingSettingsQuery} from '../queries';
import {Button, ErrorNote, Field, Modal, useToast} from '../ui';

/** Two small windows of the Bookings screen: write to the client of a booking, and change where it meets. */

/** An email to the client. Whoever writes it never sees the address; a reply goes to the business's contact address. */
export function MessageClient({booking: b, onClose}: {booking: BookingAdminRow; onClose: () => void}) {
  const toast = useToast();
  const settings = useQuery(bookingSettingsQuery);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string>();
  const send = useMutation({
    mutationFn: () => bookingApi.messageClient(b.id, message.trim()),
    onSuccess: () => {
      toast.success(`Sent to ${b.invitee.name}.`);
      onClose();
    },
    onError: failure => setError(failure instanceof ApiError ? failure.fields.message : undefined),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!message.trim()) return setError('Write your message.');
    setError(undefined);
    send.mutate();
  };
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!send.isPending}
      title={`Email ${b.invitee.name}`}
      description={b.appointment.title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="message-client-form" pending={send.isPending} pendingLabel="Sending…">
            Send email
          </Button>
        </>
      }>
      <form id="message-client-form" className="form-stack" onSubmit={onSubmit} noValidate>
        <Field id="client-message" label="Message" error={error} hint={`It says which booking it is about. ${settings.data && !settings.data.settings.contactEmail ? 'They can’t reply: no contact email is set in Booking settings.' : 'Replies go to the contact email in Booking settings.'}`}>
          <textarea
            id="client-message"
            rows={6}
            maxLength={L.clientMessage}
            value={message}
            onChange={event => {
              setMessage(event.target.value);
              if (error) setError(undefined);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'client-message-error' : 'client-message-hint'}
          />
        </Field>
        {send.error && !error && <ErrorNote error={send.error} />}
      </form>
    </Modal>
  );
}

/** The words for a place whose value is the host's own; the others have nothing to change. */
export const PLACE_WORDS: Partial<Record<BookingAdminRow['location']['kind'], {label: string; type: 'text' | 'tel' | 'url'; hint: string}>> = {
  IN_PERSON: {label: 'address', type: 'text', hint: 'Only this booking changes. If the old address had a map, it goes away: “Open in maps” then searches for the new one.'},
  PHONE_HOST: {label: 'number', type: 'tel', hint: 'With its country code. Only this booking changes.'},
  LINK: {label: 'link', type: 'url', hint: 'An https:// link. Only this booking changes.'},
};

/** Another address, number or link for this one booking. */
export function ChangePlace({booking: b, onClose}: {booking: BookingAdminRow; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState(b.location.value ?? '');
  const [error, setError] = useState<string>();
  const words = PLACE_WORDS[b.location.kind]!;
  // Booked by staff without an address: nobody can be emailed.
  const reachable = Boolean(b.invitee.email);
  const save = useMutation({
    mutationFn: () => bookingApi.changePlace(b.id, value.trim()),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      toast.success(reachable ? `Saved. ${b.invitee.name} is emailed the new ${words.label}.` : `Saved. Tell ${b.invitee.name} the new ${words.label} yourself.`);
      onClose();
    },
    onError: failure => setError(failure instanceof ApiError ? failure.fields.value : undefined),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return setError(`Enter the new ${words.label}.`);
    if (value.trim() === b.location.value) return setError(`That is the ${words.label} it has now.`);
    setError(undefined);
    save.mutate();
  };
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!save.isPending}
      size="sm"
      title={`Change the ${words.label}`}
      description={`${b.invitee.name}, ${b.appointment.title}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="change-place-form" pending={save.isPending} pendingLabel="Saving…">
            {reachable ? 'Save and tell them' : 'Save'}
          </Button>
        </>
      }>
      <form id="change-place-form" className="form-stack" onSubmit={onSubmit} noValidate>
        <Field id="new-place" label={`New ${words.label}`} error={error} hint={`${words.hint} ${reachable ? `The client is emailed the new ${words.label}.` : 'There is no email for this client: tell them yourself.'}`}>
          <input
            id="new-place"
            type={words.type}
            autoComplete="off"
            maxLength={L.url}
            value={value}
            onChange={event => {
              setValue(event.target.value);
              if (error) setError(undefined);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'new-place-error' : 'new-place-hint'}
          />
        </Field>
        {save.error && !error && <ErrorNote error={save.error} />}
      </form>
    </Modal>
  );
}
