import {useMutation, useQueryClient} from '@tanstack/react-query';

import {bookingApi} from '../booking-api';
import {useConfirm, useToast} from '../ui';

/** Ask, then erase a client's details everywhere (`POST /contacts/:id/erase`): from their contact, or from a booking when they gave no address (they aren't in Contacts). */
export function useEraseClient() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const erase = useMutation({mutationFn: (id: string) => bookingApi.eraseContact(id)});
  /** `only`: this one booking (nothing ties a client without an address to their others). */
  return ({id, name, account = false, only = false, onErased}: {id: string; name: string; account?: boolean; only?: boolean; onErased?: () => void}) =>
    void confirm({
      title: `Erase ${name}'s details?`,
      body: (
        <>
          For a client who asks to be forgotten. Their name, email, phone, answers, notes and guests leave {only ? 'this booking' : 'every booking, for every host'}.{' '}
          {only ? 'The booking stays' : 'The bookings stay'}, without a name. This can’t be undone.
          {' A calendar a host has since disconnected keeps their first name until the host deletes it there.'}
          {account && ' Their account here stays: they can delete it themselves on their account page.'}
          {only && ' They gave no email address, so any other booking of theirs has to be erased on its own.'}
        </>
      ),
      confirmLabel: 'Erase details',
      pendingLabel: 'Erasing…',
      action: () => erase.mutateAsync(id),
    }).then(ok => {
      if (!ok) return;
      toast.success('Their details are erased.');
      onErased?.();
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      void queryClient.invalidateQueries({queryKey: ['bookings']});
    });
}
