import {useInfiniteQuery} from '@tanstack/react-query';
import {useState} from 'react';

import {splitName} from '../../lib/contact-import';
import {CONTACT_LIMITS} from '../../lib/contacts';
import {contactsQuery} from '../queries';
import {useMe, usePaused} from '../shared';
import {ErrorNote, Person, SearchInput} from '../ui';
import type {BookFor} from './staff-booking';

const SHOWN = 5;
const MIN_LETTERS = 2;

/** "New booking": find somebody who is a client already, instead of typing them in again. */
export function ClientPicker({onPick}: {onPick: (person: BookFor) => void}) {
  const emails = Boolean(useMe().data?.abilities.seeBookingEmails);
  const [text, setText] = useState('');
  const search = usePaused(text.trim().replace(/\s+/g, ' '));
  const asked = search.length >= MIN_LETTERS;
  const found = useInfiniteQuery({...contactsQuery({search}), enabled: asked});
  const people = asked ? found.data?.pages[0]?.items : undefined;
  return (
    <div className="client-picker">
      <SearchInput label="Find a client you already have" placeholder="Been here before? Search their name" value={text} maxLength={CONTACT_LIMITS.search} autoComplete="off" onChange={event => setText(event.target.value)} onKeyDown={event => event.key === 'Enter' && event.preventDefault()} />
      {asked && found.error && <ErrorNote error={found.error} />}
      {people && people.length > 0 && (
        <ul className="client-picker-list" aria-label="Clients found">
          {people.slice(0, SHOWN).map(c => (
            <li key={c.id}>
              <button type="button" onClick={() => onPick({id: c.id, ...splitName(c.name === 'Unknown' ? '' : c.name), email: c.email, phone: c.phone, hidden: !emails})}>
                <Person name={c.name} detail={[c.email, c.company].filter(Boolean).join(' · ')} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted" role="status">
        {people?.length === 0 ? 'No client by that name yet: type their details below.' : ''}
      </p>
    </div>
  );
}
