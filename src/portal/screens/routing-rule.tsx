import {answersOf} from '../../lib/booking-page';
import type {Nobody} from '../../lib/host-tags';
import {type Condition, type ConditionOp, opLabel, opsFor, ROUTING_LIMITS as L, type RoutingChoices, type RoutingRule, type ToKind} from '../../lib/routing';
import {Button, Checkbox, Field, IconButton, Select} from '../ui';
import {optionsOf, type Question} from './appointment-form';

/** One rule of a form, being edited: "if … then go to …". "Otherwise" has no conditions. */

/** `question`: a question's `key`, so moving or removing one keeps the rest right. `text`: typed answers; `picks`: chosen ones. */
export type EditCondition = {key: number; question: number; op: ConditionOp; text: string; picks: string[]};
export type EditRule = Omit<RoutingRule, 'conditions'> & {key: number; conditions: EditCondition[]};

export const emptyRule = (key: number): EditRule => ({key, name: '', matchAll: true, conditions: [], to: 'MESSAGE', toId: null, toText: '', tags: [], nobody: 'ANYONE', nobodyText: ''});

const answers = (q: Question | undefined) => (q ? answersOf({kind: q.kind, options: optionsOf(q)}) : []);

/** The conditions as they are sent; a question that is gone gets a place no question has, so the server says so. */
export const conditionsOf = (rule: EditRule, questions: readonly Question[]): Condition[] =>
  rule.conditions.map(c => {
    const at = questions.findIndex(q => q.key === c.question);
    const offered = answers(questions[at]).length > 0;
    // The question's kind was changed since: the first way that suits it, as the form shows.
    const ops = questions[at] ? opsFor(questions[at].kind) : [c.op];
    const op = ops.includes(c.op) ? c.op : ops[0]!;
    const typed = op === 'one_of' ? c.text.split(',').map(x => x.trim()).filter(Boolean) : c.text.trim() ? [c.text.trim()] : [];
    return {question: at, op, values: offered ? (op === 'one_of' ? c.picks : c.picks.slice(0, 1)) : typed};
  });

export const newCondition = (key: number, q: Question): EditCondition => ({key, question: q.key, op: opsFor(q.kind)[0]!, text: '', picks: answers(q).slice(0, 1)});

function ConditionRow({c, n, id, questions, onChange, onRemove}: {c: EditCondition; n: number; id: string; questions: Question[]; onChange: (patch: Partial<EditCondition>) => void; /** None: a rule needs one condition at least. */ onRemove?: () => void}) {
  const q = questions.find(x => x.key === c.question);
  const ops = q ? opsFor(q.kind) : [];
  const op = ops.includes(c.op) ? c.op : ops[0];
  const offered = answers(q);
  const name = (x: Question) => `${questions.indexOf(x) + 1}. ${x.label.trim() || 'No words yet'}`;
  return (
    <li className="routing-condition" aria-label={`Condition ${n}`}>
      <div className="form-grid">
        <Field id={`${id}-q`} label="If the answer to">
          <Select
            id={`${id}-q`}
            value={String(c.question)}
            onChange={event => {
              const next = questions.find(x => String(x.key) === event.target.value);
              if (next) onChange({question: next.key, op: opsFor(next.kind)[0]!, text: '', picks: answers(next).slice(0, 1)});
            }}
            options={[...questions.map(x => ({value: String(x.key), label: name(x)})), ...(q ? [] : [{value: String(c.question), label: 'A question that is gone'}])]}
          />
        </Field>
        <Field id={`${id}-op`} label="Compare">
          <Select id={`${id}-op`} value={op} onChange={event => onChange({op: event.target.value as ConditionOp})} options={ops.map(o => ({value: o, label: opLabel(o, q!.kind)}))} />
        </Field>
      </div>
      {offered.length > 0 && op === 'one_of' ? (
        <div className="limit-services" role="group" aria-label="These answers">
          {offered.map(o => (
            <Checkbox key={o} label={o} checked={c.picks.includes(o)} onChange={on => onChange({picks: on ? [...c.picks, o] : c.picks.filter(x => x !== o)})} />
          ))}
        </div>
      ) : (
        <Field id={`${id}-v`} label={op === 'one_of' ? 'These answers' : 'This answer'} hint={op === 'one_of' ? `Separated by commas, at most ${L.oneOf}.` : undefined}>
          {offered.length > 0 ? (
            <Select
              id={`${id}-v`}
              value={c.picks[0] ?? ''}
              onChange={event => onChange({picks: [event.target.value]})}
              options={[...offered.map(o => ({value: o, label: o})), ...(c.picks[0] && offered.includes(c.picks[0]) ? [] : [{value: c.picks[0] ?? '', label: c.picks[0] ? `${c.picks[0]} (no longer there)` : 'Choose…'}])]}
            />
          ) : (
            <input id={`${id}-v`} type={q?.kind === 'date' ? 'date' : 'text'} inputMode={q?.kind === 'number' ? 'decimal' : undefined} value={c.text} maxLength={op === 'one_of' ? 2000 : L.value} aria-describedby={op === 'one_of' ? `${id}-v-hint` : undefined} onChange={event => onChange({text: event.target.value})} />
          )}
        </Field>
      )}
      {onRemove && (
        <div>
          <Button variant="ghost" size="sm" icon="trash" onClick={onRemove} aria-label={`Remove condition ${n}`}>
            Remove
          </Button>
        </div>
      )}
    </li>
  );
}

const TO_LABELS: Record<ToKind, string> = {SERVICE: 'An appointment', HOST: 'A host’s page', GROUP: 'A team’s page', LINK: 'Another website', MESSAGE: 'A message'};

/** A service to choose, with why nobody is sent there now. */
export const serviceLabel = (s: RoutingChoices['services'][number]): string => (!s.live ? `${s.title} (draft)` : s.paused ? `${s.title} (paused)` : s.title);

/** Where a rule leads, with the hosts it asks for. `last`: "otherwise". */
function Destination({rule, id, choices, last, onChange}: {rule: EditRule; id: string; choices: RoutingChoices; last: boolean; onChange: (patch: Partial<EditRule>) => void}) {
  const list =
    rule.to === 'SERVICE'
      ? choices.services.map(s => ({id: s.id, label: serviceLabel(s)}))
      : rule.to === 'HOST'
        ? choices.hosts.map(h => ({id: h.id, label: h.pageOn ? h.name : `${h.name} (page is off)`}))
        : rule.to === 'GROUP'
          ? choices.teams.map(t => ({id: t.id, label: t.pageOn ? t.name : `${t.name} (page is off)`}))
          : null;
  const service = rule.to === 'SERVICE' ? choices.services.find(s => s.id === rule.toId) : undefined;
  const off = rule.toId !== null && (rule.to === 'GROUP' ? choices.teams.find(t => t.id === rule.toId)?.pageOn === false : rule.to === 'HOST' ? choices.hosts.find(h => h.id === rule.toId)?.pageOn === false : service && (!service.live || service.paused));
  const instead = last ? 'a message to contact you' : '“Otherwise”';
  return (
    <>
      <div className="form-grid">
        <Field id={`${id}-to`} label="Send them to">
          <Select id={`${id}-to`} value={rule.to} onChange={event => onChange({to: event.target.value as ToKind, toId: null, toText: '', tags: []})} options={(Object.keys(TO_LABELS) as ToKind[]).map(k => ({value: k, label: TO_LABELS[k]}))} />
        </Field>
        {list ? (
          <Field id={`${id}-id`} label="Which one" hint={off ? (service?.live ? `Its bookings are paused: people get ${instead} until they resume.` : `It is off now: people get ${instead} until it is on.`) : undefined}>
            <Select
              id={`${id}-id`}
              value={rule.toId === null ? '' : String(rule.toId)}
              onChange={event => onChange({toId: Number(event.target.value) || null, tags: []})}
              options={[{value: '', label: list.length ? 'Choose…' : 'There is none yet'}, ...list.map(x => ({value: String(x.id), label: x.label}))]}
            />
          </Field>
        ) : rule.to === 'LINK' ? (
          <Field id={`${id}-text`} label="Address">
            <input id={`${id}-text`} type="url" inputMode="url" value={rule.toText} maxLength={L.url} placeholder="https://example.com" onChange={event => onChange({toText: event.target.value})} />
          </Field>
        ) : (
          <Field id={`${id}-text`} label="Message">
            <textarea id={`${id}-text`} rows={3} value={rule.toText} maxLength={L.text} placeholder="Thank you. We will write to you soon." onChange={event => onChange({toText: event.target.value})} />
          </Field>
        )}
      </div>
      {service?.roundRobin && (choices.tags.length > 0 || rule.tags.length > 0) && (
        <>
          <div className="limit-services" role="group" aria-label="Only hosts with">
            <p className="muted">Only hosts with all of these. Nothing ticked: any host of the appointment.</p>
            {choices.tags.map(t => (
              <Checkbox key={t.id} label={`${t.kind}: ${t.name}`} checked={rule.tags.includes(t.id)} disabled={!rule.tags.includes(t.id) && rule.tags.length >= L.tags} onChange={on => onChange({tags: on ? [...rule.tags, t.id] : rule.tags.filter(x => x !== t.id)})} />
            ))}
          </div>
          {rule.tags.length > 0 && (
            <Field id={`${id}-nobody`} label="When nobody has them">
              <Select
                id={`${id}-nobody`}
                value={rule.nobody}
                onChange={event => onChange({nobody: event.target.value as Nobody})}
                options={[
                  {value: 'ANYONE', label: 'Offer any host'},
                  {value: 'MESSAGE', label: 'Show a message, no times'},
                ]}
              />
            </Field>
          )}
          {rule.tags.length > 0 && rule.nobody === 'MESSAGE' && (
            <Field id={`${id}-nobody-text`} label="Message">
              <textarea id={`${id}-nobody-text`} rows={2} value={rule.nobodyText} maxLength={L.nobodyText} onChange={event => onChange({nobodyText: event.target.value})} />
            </Field>
          )}
        </>
      )}
    </>
  );
}

export function RuleEditor({rule, index, count, questions, choices, error, nextKey, onChange, onMove, onRemove}: {
  rule: EditRule;
  /** Its place; null = "otherwise". */
  index: number | null;
  count: number;
  questions: Question[];
  choices: RoutingChoices;
  error?: string;
  nextKey: () => number;
  onChange: (patch: Partial<EditRule>) => void;
  onMove?: (by: -1 | 1) => void;
  onRemove?: () => void;
}) {
  const id = `rule-${rule.key}`;
  const set = (key: number, patch: Partial<EditCondition>) => onChange({conditions: rule.conditions.map(c => (c.key === key ? {...c, ...patch} : c))});
  const what = index === null ? 'Otherwise' : `Rule ${index + 1}`;
  return (
    <div className="question-row" role="group" aria-label={what}>
      <div className="question-head">
        <strong>{what}</strong>
        {index !== null && (
          <div className="question-actions">
            <IconButton icon="arrow-up" size="sm" label={`Move ${what.toLowerCase()} up`} disabled={index === 0} onClick={() => onMove?.(-1)} />
            <IconButton icon="arrow-down" size="sm" label={`Move ${what.toLowerCase()} down`} disabled={index === count - 1} onClick={() => onMove?.(1)} />
            <IconButton icon="trash" size="sm" label={`Remove ${what.toLowerCase()}`} onClick={() => onRemove?.()} />
          </div>
        )}
      </div>
      {index === null ? (
        <p className="muted">Everybody no rule fits.</p>
      ) : (
        <>
          <Field id={`${id}-name`} label="Name" optional hint="Only your team sees it, under Answers.">
            <input id={`${id}-name`} value={rule.name} maxLength={L.ruleName} aria-describedby={`${id}-name-hint`} onChange={event => onChange({name: event.target.value})} />
          </Field>
          <ol className="routing-conditions">
            {rule.conditions.map((c, i) => (
              <ConditionRow key={c.key} c={c} n={i + 1} id={`${id}-c${c.key}`} questions={questions} onChange={patch => set(c.key, patch)} onRemove={rule.conditions.length > 1 ? () => onChange({conditions: rule.conditions.filter(x => x.key !== c.key)}) : undefined} />
            ))}
          </ol>
          {rule.conditions.length > 1 && (
            <Field id={`${id}-all`} label="It fits when">
              <Select
                id={`${id}-all`}
                value={rule.matchAll ? 'all' : 'any'}
                onChange={event => onChange({matchAll: event.target.value === 'all'})}
                options={[
                  {value: 'all', label: 'All of these are true'},
                  {value: 'any', label: 'Any one of these is true'},
                ]}
              />
            </Field>
          )}
          <div>
            <Button variant="secondary" size="sm" icon="plus" disabled={!questions.length || rule.conditions.length >= L.conditions} onClick={() => onChange({conditions: [...rule.conditions, newCondition(nextKey(), questions[0]!)]})}>
              Add a condition
            </Button>
          </div>
        </>
      )}
      <Destination rule={rule} id={id} choices={choices} last={index === null} onChange={onChange} />
      {error && (
        <p className="field-error editor-error" role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
    </div>
  );
}
