import {useQuery} from '@tanstack/react-query';

import {CONTACT_LIMITS} from '../../lib/contacts';
import {ACTION_DAYS_MAX, CONTACT_ACTION_KINDS, CONTACT_ACTION_LABELS, type ContactAction, type ContactActionKind, describeContactAction, parseContactAction, whyNothing} from '../../lib/contact-actions';
import {contactSetupQuery} from '../contact-api';
import {useMe} from '../shared';
import {Button, Checkbox, ErrorNote, Field, LoadingBlock, Select} from '../ui';

/** What an automation changes about the client's contact, instead of an email (src/lib/contact-actions.ts). */

/** As it is typed: one box each, whatever the kind. */
export interface ActionDraft {
  kind: ContactActionKind;
  listId: string;
  stageId: string;
  days: string;
  text: string;
  byEmail: boolean;
}

export const draftOf = (a?: ContactAction): ActionDraft => ({
  kind: a?.kind ?? 'list_add',
  listId: a && 'listId' in a ? String(a.listId) : '',
  stageId: a?.kind === 'deal' ? String(a.stageId) : '',
  days: a?.kind === 'reminder' ? String(a.days) : '1',
  text: a?.kind === 'reminder' ? a.text : '',
  byEmail: a?.kind === 'reminder' && a.byEmail === true,
});

/** The draft as the server checks it. */
export const readDraft = (d: ActionDraft) =>
  parseContactAction({kind: d.kind, listId: Number(d.listId), stageId: Number(d.stageId), days: /^\d+$/.test(d.days.trim()) ? Number(d.days) : null, text: d.text, byEmail: d.byEmail});

/** The owner's lists and stages, for whoever may see contacts. */
function useContactSetup(enabled = true) {
  const abilities = useMe().data?.abilities;
  // Deals may be turned on in another tab meanwhile.
  return useQuery({...contactSetupQuery, refetchOnWindowFocus: 'always', enabled: enabled && Boolean(abilities?.seeBookings || abilities?.seeOwnBookings)});
}

/** For the list of automations: one line each, and why one does nothing now. `any`: one of them changes a contact, so names are needed. */
export function useActionWords(any: boolean): {words: (action: ContactAction) => string; nothing: (action: ContactAction) => string | null} {
  const setup = useContactSetup(any).data;
  // While deals are off their stages aren't told: not known, not gone.
  const names = {lists: setup?.lists ?? null, stages: setup?.deals.on ? setup.deals.stages : null};
  return {words: action => describeContactAction(action, names), nothing: action => whyNothing(action, setup)};
}

const HINTS: Record<ContactActionKind, string> = {
  list_add: 'Being on a list is not a yes to your news: those emails still go only to who agreed.',
  list_remove: 'Nothing happens for somebody who is not on it.',
  reminder: 'Under “To do” in the host’s contacts. Only the host sees it.',
  deal: 'Their newest deal that is still going on moves; one in a closed stage stays. Without one, a deal named after the appointment is made there.',
};

/** `onNewList`: asks for a new list's name; the caller puts it in `value`. */
export function ContactActionFields({value: d, onChange, errors, onNewList}: {value: ActionDraft; onChange: (d: ActionDraft) => void; errors: Record<string, string>; onNewList: () => void}) {
  const maySetUp = Boolean(useMe().data?.abilities.manageBookingSettings);
  const setup = useContactSetup();
  if (setup.error && !setup.data) return <ErrorNote error={setup.error} title="Your lists could not load" />;
  if (setup.isLoading) return <LoadingBlock rows={2} />;
  const {lists = [], deals = {on: false, stages: []}} = setup.data ?? {};
  // Only once it is known: somebody who sees no contacts isn't told.
  const dealsOff = Boolean(setup.data && !deals.on);
  const pick = (id: 'listId' | 'stageId', label: string, items: {id: number; name: string}[], empty: string) => {
    // Deleted since: nothing is chosen, so it can't be saved again by mistake.
    const known = items.some(x => String(x.id) === d[id]);
    const error = errors[id];
    return (
      <Field id={`f-${id}`} label={label} error={error} hint={items.length ? undefined : setup.data ? empty : 'Only somebody who manages bookings sees these.'}>
        <Select
          id={`f-${id}`}
          value={known ? d[id] : ''}
          onChange={event => onChange({...d, [id]: event.target.value})}
          disabled={!items.length}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `f-${id}-error` : items.length ? undefined : `f-${id}-hint`}
          options={[{value: '', label: d[id] && !setup.data ? `Set, but you can’t see which ${label.toLowerCase()}` : d[id] && !known && setup.isFetching ? 'Loading…' : d[id] && !known ? `The ${label.toLowerCase()} is gone` : `Choose a ${label.toLowerCase()}`}, ...items.map(x => ({value: String(x.id), label: x.name}))]}
        />
      </Field>
    );
  };
  return (
    <>
      <Field id="f-action" label="Change" error={errors.action} hint={HINTS[d.kind]}>
        <Select
          id="f-action"
          value={d.kind}
          onChange={event => onChange({...d, kind: event.target.value as ContactActionKind})}
          aria-invalid={errors.action ? true : undefined}
          aria-describedby={errors.action ? 'f-action-error' : 'f-action-hint'}
          options={CONTACT_ACTION_KINDS.map(k => (k === 'deal' && dealsOff ? {value: k, label: `${CONTACT_ACTION_LABELS[k]} (deals are off)`, disabled: true} : {value: k, label: CONTACT_ACTION_LABELS[k]}))}
        />
      </Field>
      {dealsOff && (
        <p className="field-hint">
          Deals are off, so none can be moved.{' '}
          {maySetUp ? (
            <a href="/dashboard/contacts?setup=1" target="_blank" rel="noopener noreferrer">
              Turn on deals in Contacts (opens in a new tab)
            </a>
          ) : (
            'Ask somebody who may change booking settings to turn them on.'
          )}
        </p>
      )}
      {(d.kind === 'list_add' || d.kind === 'list_remove') && (
        <>
          {pick('listId', 'List', lists, maySetUp ? 'No lists yet. Make the first one here.' : 'No lists yet. Ask somebody who may change booking settings to make one.')}
          {maySetUp && setup.data && lists.length < CONTACT_LIMITS.lists && (
            <div>
              <Button variant="secondary" size="sm" icon="plus" onClick={onNewList}>
                New list
              </Button>
            </div>
          )}
        </>
      )}
      {d.kind === 'deal' && pick('stageId', 'Stage', deals.stages, 'There is nothing to choose while deals are off.')}
      {d.kind === 'reminder' && (
        <>
          <Field id="f-days" label="Due in days" error={errors.days} hint="Counted from when this runs. Write 0 for right away.">
            <input
              id="f-days"
              value={d.days}
              onChange={event => onChange({...d, days: event.target.value})}
              inputMode="numeric"
              maxLength={String(ACTION_DAYS_MAX).length}
              autoComplete="off"
              aria-invalid={errors.days ? true : undefined}
              aria-describedby={errors.days ? 'f-days-error' : 'f-days-hint'}
            />
          </Field>
          <Field id="f-text" label="What to remember" error={errors.text}>
            <input
              id="f-text"
              value={d.text}
              onChange={event => onChange({...d, text: event.target.value})}
              maxLength={CONTACT_LIMITS.reminder}
              placeholder="Call to ask how it went"
              autoComplete="off"
              aria-invalid={errors.text ? true : undefined}
              aria-describedby={errors.text ? 'f-text-error' : undefined}
            />
          </Field>
          <Checkbox label="By email too" description="To the host’s own address, when it is due." checked={d.byEmail} onChange={byEmail => onChange({...d, byEmail})} />
        </>
      )}
      <p className="field-hint">
        Once per booking.{d.kind === 'list_remove' ? '' : ' A client nothing is saved about yet is saved in Contacts.'} Somebody you erased since is left alone.
      </p>
    </>
  );
}
