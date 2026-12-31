import {useMutation, useQueryClient} from '@tanstack/react-query';

import {bookingApi} from '../booking-api';
import {useConfirm, useToast} from '../ui';

/** Ask, then erase a client's details everywhere (`POST /contacts/:id/erase`): from their contact, or from a booking when they gave no address (they aren't in Contacts). */
export function useEraseClient() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const erase = useMutation({mutationFn: (id: string) => bookingApi.eraseContact(id)});
  /** `ticket`: from their event ticket. `saved`: they never booked. `only`: this one booking (nothing ties a client without an address to their others). */
  return ({id, name, account = false, saved = false, only = false, ticket = false, onErased}: {id: string; name: string; account?: boolean; saved?: boolean; only?: boolean; ticket?: boolean; onErased?: () => void}) =>
    void confirm({
      title: `Erase ${name}’s details?`,
      body: saved ? (
        'For a person who asks to be forgotten. Their details, notes, reminders, lists and deals go, for every staff member. This can’t be undone.'
      ) : ticket ? (
        'For a person who asks to be forgotten. Their name and email leave this ticket and every other ticket, booking and payment of theirs, and what staff saved about them goes. Seats and amounts stay. This can’t be undone.'
      ) : (
        <>
          For a client who asks to be forgotten. Their name, email, phone, answers, notes and guests leave {only ? 'this booking' : 'every booking, for every host'}.{' '}
          {only ? 'The booking stays' : 'What staff saved about them (notes, reminders, lists, deals) goes too. The bookings stay'}, without a name.
          {!account && !only && ' If they also have an account here, the bookings made with it are cleared too.'}
          {account && ' Their account here stays: they can delete it themselves on their account page.'}
          {only && ' They gave no email address, so any other booking of theirs has to be erased on its own.'}
          {' Not erased from here: emails already sent and saved recordings (both in EzyStudio), entries in a calendar a host has since disconnected, and an address you blocked. This can’t be undone.'}
        </>
      ),
      confirmLabel: 'Erase details',
      pendingLabel: 'Erasing…',
      action: () => erase.mutateAsync(id),
    }).then(ok => {
      if (!ok) return;
      toast.success('Their details are erased.');
      onErased?.();
      // Nothing of theirs is asked for again: it would answer 404.
      queryClient.removeQueries({predicate: q => q.queryKey[0] === 'contacts' && q.queryKey.includes(id)});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      void queryClient.invalidateQueries({queryKey: ['bookings']});
    });
}
