import type {RoutingChoices} from '../../lib/routing';
import {Button, Field, IconButton, Select} from '../ui';
import {optionsOf, type Question} from './appointment-form';
import {type EditRule, emptyRule, serviceLabel} from './routing-rule';

/**
 * A form as most people need it: one question, and for each answer the service it leads to. It is saved as any other form
 * (`routing-form.tsx`): one question and a rule per answer. A form that says more than this opens in the whole editor.
 */
export interface SimpleRow {
  key: number;
  answer: string;
  /** A service's id; '' = "otherwise". */
  service: string;
  /** The rule it was, so its numbers stay with it. */
  rule: EditRule | null;
}

export interface Simple {
  label: string;
  rows: SimpleRow[];
}

/** The form as a table of answers, or null when it says more than that. Pure. */
export function simpleOf(questions: readonly Question[], rules: readonly EditRule[], nextKey: () => number): Simple | null {
  const [q] = questions;
  if (!q || questions.length > 1 || (q.kind !== 'select' && q.kind !== 'radio') || !q.required) return null;
  const by = new Map<string, EditRule>();
  for (const r of rules) {
    const [c] = r.conditions;
    if (!c || r.conditions.length > 1 || c.op !== 'is' || c.picks.length !== 1 || by.has(c.picks[0]!) || r.to !== 'SERVICE' || !r.toId || r.tags.length) return null;
    by.set(c.picks[0]!, r);
  }
  const answers = optionsOf(q);
  if ([...by.keys()].some(answer => !answers.includes(answer))) return null;
  return {
    label: q.label,
    rows: answers.map(answer => {
      const rule = by.get(answer) ?? null;
      return {key: nextKey(), answer, service: rule?.toId ? String(rule.toId) : '', rule};
    }),
  };
}

/** The table as a question and its rules. `was`: the question it was. Pure. */
export function fromSimple({label, rows}: Simple, was: Question | undefined, nextKey: () => number): {questions: Question[]; rules: EditRule[]} {
  const filled = rows.map(r => ({...r, answer: r.answer.trim()})).filter(r => r.answer);
  const question: Question = {...(was ?? {key: nextKey(), kind: 'select', required: true, showIf: null}), label, options: filled.map(r => r.answer).join('\n')};
  return {
    questions: [question],
    rules: filled
      .filter(r => r.service)
      .map(r => {
        const old = r.rule ?? emptyRule(nextKey());
        // The name is the answer, until somebody gave it another.
        const named = old.name && old.name !== old.conditions[0]?.picks[0];
        return {...old, name: named ? old.name : r.answer.slice(0, 60), to: 'SERVICE' as const, toId: Number(r.service), conditions: [{key: nextKey(), question: question.key, op: 'is' as const, text: '', picks: [r.answer]}]};
      }),
  };
}

export function SimpleForm({value, choices, error, max, nextKey, onChange}: {value: Simple; choices: RoutingChoices; error?: string; max: number; nextKey: () => number; onChange: (next: Simple) => void}) {
  const {rows} = value;
  const set = (key: number, patch: Partial<SimpleRow>) => onChange({...value, rows: rows.map(r => (r.key === key ? {...r, ...patch} : r))});
  const services = [{value: '', label: 'Otherwise (see below)'}, ...choices.services.map(s => ({value: String(s.id), label: serviceLabel(s)}))];
  return (
    <fieldset className="form-section">
      <legend>Your question</legend>
      <div className="form-stack">
        <Field id="f-simple-question" label="What do you ask?">
          <input id="f-simple-question" value={value.label} maxLength={200} placeholder="What do you need help with?" onChange={event => onChange({...value, label: event.target.value})} />
        </Field>
        <table className="routing-simple">
          <caption className="visually-hidden">Each answer and the appointment it leads to</caption>
          <thead>
            <tr>
              <th scope="col">Answer</th>
              <th scope="col">Appointment</th>
              <th scope="col">
                <span className="visually-hidden">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key}>
                <td>
                  <input aria-label={`Answer ${i + 1}`} value={r.answer} maxLength={100} onChange={event => set(r.key, {answer: event.target.value})} />
                </td>
                <td>
                  <Select aria-label={`Appointment for answer ${i + 1}`} value={r.service} onChange={event => set(r.key, {service: event.target.value})} options={services} />
                </td>
                <td>
                  <IconButton icon="trash" size="sm" label={`Remove answer ${i + 1}`} disabled={rows.length <= 2} onClick={() => onChange({...value, rows: rows.filter(x => x.key !== r.key)})} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {error && (
          <p className="field-error editor-error" role="alert">
            {error}
          </p>
        )}
        <div>
          <Button variant="secondary" size="sm" icon="plus" disabled={rows.length >= max} onClick={() => onChange({...value, rows: [...rows, {key: nextKey(), answer: '', service: '', rule: null}]})}>
            Add an answer
          </Button>
        </div>
      </div>
    </fieldset>
  );
}
