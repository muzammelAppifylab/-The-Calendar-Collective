import {useState} from 'react';

import {AUTOMATION_LIMITS as L, type Condition, CONDITION_LABELS, type ConditionKind, type ConditionNames, describeConditions} from '../../lib/automations';
import {type InviteeQuestion, LOCATION_KINDS, LOCATION_LABELS} from '../../lib/booking';
import {Button, Checkbox, Field, FormGroup, IconButton, Select} from '../ui';

/** "Only if…" of one automation: up to 3 conditions, all true when the email is sent (src/lib/automations.ts). */

export interface Choices {
  services: {id: number; title: string}[];
  hosts: {id: number; name: string}[];
  questions: InviteeQuestion[];
  /** The rule belongs to one appointment: its answers can be asked, its name can't. */
  one: boolean;
}

export const namesFrom = (choices: Choices): ConditionNames => ({
  service: id => choices.services.find(s => s.id === id)?.title,
  host: id => choices.hosts.find(h => h.id === id)?.name,
  question: id => choices.questions.find(q => q.id === id)?.label,
});

/** A condition of this kind before anything is chosen in it. */
function fresh(kind: ConditionKind, choices: Choices): Condition {
  switch (kind) {
    case 'service':
    case 'host':
      return {kind, ids: []};
    case 'length':
      return {kind, minutes: []};
    case 'place':
      return {kind, places: []};
    case 'price':
      return {kind, is: 'paid'};
    case 'visit':
      return {kind, is: 'first'};
    case 'booked_by':
      return {kind, is: 'client'};
    case 'answer':
      return {kind, questionId: choices.questions[0]?.id ?? 0, is: true, value: ''};
    default:
      return {kind};
  }
}

function Ticks<T extends string | number>({legend, options, picked, onChange}: {legend: string; options: {value: T; label: string}[]; picked: readonly T[]; onChange: (picked: T[]) => void}) {
  if (!options.length) return <p className="field-hint">There is nothing to choose from yet.</p>;
  return (
    <fieldset className="automation-ticks">
      <legend className="visually-hidden">{legend}</legend>
      {options.map(o => (
        <Checkbox key={o.value} label={o.label} checked={picked.includes(o.value)} onChange={on => onChange(on ? [...picked, o.value] : picked.filter(v => v !== o.value))} />
      ))}
    </fieldset>
  );
}

function Lengths({id, minutes, onChange}: {id: string; minutes: number[]; onChange: (minutes: number[]) => void}) {
  const [text, setText] = useState(minutes.join(', '));
  return (
    <Field id={id} label="Minutes" hint="One or more, like 30, 60.">
      <input
        id={id}
        value={text}
        inputMode="numeric"
        autoComplete="off"
        onChange={event => {
          setText(event.target.value);
          onChange(event.target.value.split(/[\s,]+/).filter(Boolean).map(Number));
        }}
      />
    </Field>
  );
}

function ConditionValue({id, value: c, choices, onChange}: {id: string; value: Condition; choices: Choices; onChange: (c: Condition) => void}) {
  switch (c.kind) {
    case 'service':
      return <Ticks legend="Appointments" options={choices.services.map(s => ({value: s.id, label: s.title}))} picked={c.ids} onChange={ids => onChange({...c, ids})} />;
    case 'host':
      return <Ticks legend="Hosts" options={choices.hosts.map(h => ({value: h.id, label: h.name}))} picked={c.ids} onChange={ids => onChange({...c, ids})} />;
    case 'length':
      return <Lengths id={`${id}-minutes`} minutes={c.minutes} onChange={minutes => onChange({...c, minutes})} />;
    case 'place':
      return <Ticks legend="Places" options={LOCATION_KINDS.map(k => ({value: k, label: LOCATION_LABELS[k]}))} picked={c.places} onChange={places => onChange({...c, places})} />;
    case 'price':
      return <div className="field"><Select aria-label="Paid or free" value={c.is} onChange={e => onChange({...c, is: e.target.value as 'paid' | 'free'})} options={[{value: 'paid', label: 'It has a price'}, {value: 'free', label: 'It is free'}]} /></div>;
    case 'visit':
      return <div className="field"><Select aria-label="First appointment or not" value={c.is} onChange={e => onChange({...c, is: e.target.value as 'first' | 'again'})} options={[{value: 'first', label: 'It is their first appointment'}, {value: 'again', label: 'They came before'}]} /></div>;
    case 'booked_by':
      return <div className="field"><Select aria-label="Who booked it" value={c.is} onChange={e => onChange({...c, is: e.target.value as 'client' | 'staff'})} options={[{value: 'client', label: 'The client booked it'}, {value: 'staff', label: 'Staff booked it'}]} /></div>;
    case 'answer': {
      const question = choices.questions.find(q => q.id === c.questionId);
      const options = question?.kind === 'checkbox' ? ['Yes', 'No'] : (question?.options ?? []);
      return (
        <div className="field">
          <Select aria-label="Question" value={String(c.questionId)} onChange={e => onChange({...c, questionId: Number(e.target.value), value: '', was: undefined})} options={choices.questions.map(q => ({value: String(q.id), label: q.label}))} />
          <Select aria-label="Is or is not" value={c.is ? 'is' : 'not'} onChange={e => onChange({...c, is: e.target.value === 'is'})} options={[{value: 'is', label: 'is'}, {value: 'not', label: 'is not'}]} />
          {options.length ? (
            <Select aria-label="Answer" value={c.value} onChange={e => onChange({...c, value: e.target.value, was: undefined})} options={[{value: '', label: 'Choose an answer'}, ...options.map(o => ({value: o, label: o}))]} />
          ) : (
            <input aria-label="Answer" value={c.value} maxLength={L.conditionText} placeholder="The answer to look for" autoComplete="off" onChange={e => onChange({...c, value: e.target.value, was: undefined})} />
          )}
        </div>
      );
    }
    default:
      return null;
  }
}

/** `acts`: for a rule that changes the contact, which sends nothing. */
export function OnlyIf({value, onChange, choices, error, acts = false}: {value: Condition[]; onChange: (value: Condition[]) => void; choices: Choices; error?: string; acts?: boolean}) {
  const kinds = (Object.keys(CONDITION_LABELS) as ConditionKind[]).filter(k => (k === 'service' ? !choices.one : k === 'answer' ? choices.one && choices.questions.length > 0 : true));
  const left = kinds.filter(k => k === 'answer' || !value.some(c => c.kind === k));
  const put = (at: number, c: Condition) => onChange(value.map((old, i) => (i === at ? c : old)));
  return (
    <FormGroup title="Only if…" summary={value.length ? describeConditions(value, namesFrom(choices)) : acts ? 'For every booking' : 'Sent for every booking'} invalid={Boolean(error)}>
      <div className="form-stack">
        {value.map((c, i) => (
          <div key={`${i}-${c.kind}`} className="automation-condition">
            <div className="field automation-condition-head">
              <Select
                aria-label={`Condition ${i + 1}`}
                value={c.kind}
                onChange={e => put(i, fresh(e.target.value as ConditionKind, choices))}
                options={kinds.filter(k => k === c.kind || left.includes(k)).map(k => ({value: k, label: CONDITION_LABELS[k]}))}
              />
              <IconButton icon="trash" label={`Remove condition ${i + 1}`} onClick={() => onChange(value.filter((_, at) => at !== i))} />
            </div>
            <ConditionValue id={`f-condition-${i}`} value={c} choices={choices} onChange={next => put(i, next)} />
          </div>
        ))}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {value.length < L.conditions && left.length > 0 && (
          <div>
            <Button variant="secondary" size="sm" icon="plus" onClick={() => onChange([...value, fresh(left.includes('visit') ? 'visit' : left[0]!, choices)])}>
              Add a condition
            </Button>
          </div>
        )}
        <p className="field-hint">{value.length > 1 ? `All of them must be true when it ${acts ? 'runs' : 'is sent'}.` : `Checked at the moment it ${acts ? 'runs' : 'is sent'}.`}</p>
      </div>
    </FormGroup>
  );
}
