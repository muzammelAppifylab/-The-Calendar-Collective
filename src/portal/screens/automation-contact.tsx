import {useQuery} from '@tanstack/react-query';

import {CONTACT_LIMITS} from '../../lib/contacts';
import {ACTION_DAYS_MAX, CONTACT_ACTION_KINDS, CONTACT_ACTION_LABELS, type ContactAction, type ContactActionKind, describeContactAction, parseContactAction} from '../../lib/contact-actions';
import {contactSetupQuery} from '../contact-api';
import {useMe} from '../shared';
import {ErrorNote, Field, LoadingBlock, Select} from '../ui';

/** What an automation changes about the client's contact, instead of an email (src/lib/contact-actions.ts). */

/** As it is typed: one box each, whatever the kind. */
export interface ActionDraft {
  kind: ContactActionKind;
  listId: string;
  stageId: string;
  days: string;
  text: string;
}

export const draftOf = (a?: ContactAction): ActionDraft => ({
  kind: a?.kind ?? 'list_add',
  listId: a && 'listId' in a ? String(a.listId) : '',
  stageId: a?.kind === 'deal' ? String(a.stageId) : '',
  days: a?.kind === 'reminder' ? String(a.days) : '1',
  text: a?.kind === 'reminder' ? a.text : '',
});

/** The draft as the server checks it. */
export const readDraft = (d: ActionDraft) =>
  parseContactAction({kind: d.kind, listId: Number(d.listId), stageId: Number(d.stageId), days: /^\d+$/.test(d.days.trim()) ? Number(d.days) : null, text: d.text});

/** The owner's lists and stages, for whoever may see contacts. */
function useContactSetup(enabled = true) {
  const abilities = useMe().data?.abilities;
  return useQuery({...contactSetupQuery, enabled: enabled && Boolean(abilities?.seeBookings || abilities?.seeOwnBookings)});
}

/** One line for the list of automations. `any`: one of them changes a contact, so names are needed. */
export function useActionWords(any: boolean): (action: ContactAction) => string {
  const setup = useContactSetup(any).data;
  // While deals are off their stages aren't told: not known, not gone.
  const names = {lists: setup?.lists ?? null, stages: setup?.deals.on ? setup.deals.stages : null};
  return action => describeContactAction(action, names);
}

const HINTS: Record<ContactActionKind, string> = {
  list_add: 'Being on a list is not a yes to your news: those emails still go only to who agreed.',
  list_remove: 'Nothing happens for somebody who is not on it.',
  reminder: 'Under “To do” in the host’s contacts. Only the host sees it.',
  deal: 'Their newest deal that isn’t Won or Lost moves. Without one, a deal named after the service is made there.',
};

export function ContactActionFields({value: d, onChange, errors}: {value: ActionDraft; onChange: (d: ActionDraft) => void; errors: Record<string, string>}) {
  const setup = useContactSetup();
  if (setup.error && !setup.data) return <ErrorNote error={setup.error} title="Your lists could not load" />;
  if (setup.isLoading) return <LoadingBlock rows={2} />;
  const {lists = [], deals = {on: false, stages: []}} = setup.data ?? {};
  const kinds = CONTACT_ACTION_KINDS.filter(k => k === d.kind || k !== 'deal' || deals.on);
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
          options={[{value: '', label: d[id] && !setup.data ? `Set, but you can’t see which ${label.toLowerCase()}` : d[id] && !known ? `The ${label.toLowerCase()} is gone` : `Choose a ${label.toLowerCase()}`}, ...items.map(x => ({value: String(x.id), label: x.name}))]}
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
          options={kinds.map(k => ({value: k, label: CONTACT_ACTION_LABELS[k]}))}
        />
      </Field>
      {(d.kind === 'list_add' || d.kind === 'list_remove') && pick('listId', 'List', lists, 'No lists yet. Make one in Contacts first.')}
      {d.kind === 'deal' && pick('stageId', 'Stage', deals.stages, 'Deals are off. Turn them on in Contacts first.')}
      {d.kind === 'reminder' && (
        <>
          <Field id="f-days" label="Due in days" error={errors.days} hint="Counted from when this runs. 0: right away.">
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
        </>
      )}
      <p className="field-hint">Once per booking. A guest without an account whom nothing is saved about in Contacts is left alone.</p>
    </>
  );
}
