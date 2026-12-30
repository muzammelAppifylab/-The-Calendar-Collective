import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import {BOOKING_LIMITS as B, isChoiceKind, QUESTION_KINDS, type QuestionKind} from '../../lib/booking';
import {answersOf} from '../../lib/booking-page';
import {ROUTING_LIMITS as L, type RoutingDetail, type RoutingInput} from '../../lib/routing';
import {ApiError} from '../api';
import {routingApi, routingChoicesQuery, routingFormQuery} from '../routing-api';
import {Button, Checkbox, Drawer, ErrorNote, Field, IconButton, LoadingBlock, ReadOnlyFields, Select, useToast} from '../ui';
import {checkQuestions, FollowOn, optionsOf, type Question, QUESTION_KIND_LABELS} from './appointment-form';
import {conditionsOf, type EditRule, emptyRule, newCondition, RuleEditor} from './routing-rule';
import {fromSimple, type Simple, SimpleForm, simpleOf} from './routing-simple';

/**
 * One form that sends people to the right place, being made or changed: its questions, its rules top to bottom, and
 * "otherwise". The server checks it all again (src/server/routes/routing.ts).
 */
export function RoutingDrawer({id, readOnly, onClose}: {id: number | 'new' | null; readOnly: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const editing = typeof id === 'number' ? id : null;
  const detail = useQuery({...routingFormQuery(editing ?? 0), enabled: editing !== null});
  const choices = useQuery({...routingChoicesQuery, enabled: id !== null});
  const saved = id === 'new' ? null : detail.data?.form;
  const keys = useRef(0);
  const nextKey = () => ++keys.current;
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [intro, setIntro] = useState('');
  const [live, setLive] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [rules, setRules] = useState<EditRule[]>([]);
  const [last, setLast] = useState<EditRule>(() => emptyRule(0));
  // One question and a service per answer: how a form starts, and how one that says no more than that opens. Null: the whole editor.
  const [simple, setSimple] = useState<Simple | null>(null);
  const [problem, setProblem] = useState('');

  const save = useMutation({
    mutationFn: (body: RoutingInput) => routingApi.save(editing, saved?.version ?? 0, body),
    onSuccess: ({form}) => {
      queryClient.setQueryData(routingFormQuery(form.id).queryKey, {form});
      void queryClient.invalidateQueries({queryKey: ['routing', 'list']});
      toast.success(form.live ? 'Saved. The form is live.' : 'Saved as a draft: nobody else sees it yet.');
      onClose();
    },
  });

  const fill = (form: RoutingDetail | null) => {
    const asked = (form?.questions ?? []).map(q => ({q, key: nextKey()}));
    setTitle(form?.title ?? '');
    setSlug(form?.slug ?? '');
    setIntro(form?.intro ?? '');
    setLive(form?.live ?? true);
    const nextQuestions: Question[] = asked.map(({q, key}) => ({key, label: q.label, kind: q.kind, required: q.required, options: q.options.join('\n'), showIf: q.showIf && asked[q.showIf.position] ? {key: asked[q.showIf.position]!.key, answer: q.showIf.answer} : null}));
    const edit = (r: RoutingDetail['last']): EditRule => ({
      ...r,
      key: nextKey(),
      conditions: r.conditions.map(c => {
        const q = asked[c.question];
        const offered = Boolean(q && answersOf(q.q).length);
        return {key: nextKey(), question: q?.key ?? 0, op: c.op, text: offered ? '' : c.values.join(', '), picks: offered ? c.values : []};
      }),
    });
    const nextRules = (form?.rules ?? []).map(edit);
    setQuestions(nextQuestions);
    setRules(nextRules);
    setLast(form ? edit(form.last) : {...emptyRule(nextKey()), toText: 'Please write to us, and we will help you choose.'});
    const row = () => ({key: nextKey(), answer: '', service: '', rule: null});
    setSimple(form ? simpleOf(nextQuestions, nextRules, nextKey) : {label: '', rows: [row(), row()]});
  };
  useEffect(() => {
    if (id === null || saved === undefined) return;
    fill(saved);
    setProblem('');
    save.reset();
    // Filled when it opens and when the saved form arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, saved]);

  const setQuestion = (key: number, patch: Partial<Question>) => setQuestions(current => current.map(q => (q.key === key ? {...q, ...patch} : q)));
  const setRule = (key: number, patch: Partial<EditRule>) => setRules(current => current.map(r => (r.key === key ? {...r, ...patch} : r)));
  const swap = <T,>(list: T[], at: number, by: -1 | 1): T[] => {
    const to = at + by;
    if (to < 0 || to >= list.length) return list;
    const next = [...list];
    [next[at], next[to]] = [next[to]!, next[at]!];
    return next;
  };
  const removeQuestion = (key: number) => {
    setQuestions(current => current.filter(q => q.key !== key).map(q => (q.showIf?.key === key ? {...q, showIf: null} : q)));
    // What asked about it can't hold any more: gone from the rules too.
    setRules(current => current.map(r => ({...r, conditions: r.conditions.filter(c => c.question !== key)})));
  };

  const showAll = () => {
    if (!simple) return;
    const all = fromSimple(simple, questions[0], nextKey);
    setQuestions(all.questions);
    setRules(all.rules);
    setSimple(null);
  };

  const submit = () => {
    const form = simple ? fromSimple(simple, questions[0], nextKey) : {questions, rules};
    const wrong = checkQuestions(form.questions);
    setProblem(wrong ?? '');
    if (wrong) return;
    const out = ({key: _key, conditions: _conditions, ...r}: EditRule, conditions: RoutingInput['last']['conditions']) => ({...r, name: r.name.trim(), toText: r.toText.trim(), conditions});
    save.mutate({
      title: title.trim(),
      slug: slug.trim(),
      intro: intro.trim(),
      live,
      questions: form.questions.map(q => {
        const at = q.showIf ? form.questions.findIndex(x => x.key === q.showIf!.key) : -1;
        return {label: q.label.trim(), kind: q.kind, required: q.required, options: isChoiceKind(q.kind) ? optionsOf(q) : [], showIf: at >= 0 ? {position: at, answer: q.showIf!.answer} : null};
      }),
      rules: form.rules.map(r => out(r, conditionsOf(r, form.questions))),
      last: out(last, []),
    });
  };
  const errors = save.error instanceof ApiError ? save.error.fields : {};
  const questionError = problem || errors.questions;
  const ready = id === 'new' ? choices.data : saved && choices.data;
  const failed = detail.error ?? choices.error;

  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      dismissible={!save.isPending}
      title={id === 'new' ? 'New form' : (saved?.title ?? 'Form')}
      description={simple ? 'One question, and each answer leads to an appointment.' : 'A few questions, then the right appointment, host or page.'}
      onSubmit={
        readOnly
          ? undefined
          : event => {
              event.preventDefault();
              submit();
            }
      }
      footer={
        readOnly ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={!ready}>
              Save
            </Button>
          </>
        )
      }>
      {failed ? (
        <ErrorNote error={failed} title="This form could not load" />
      ) : !ready || !choices.data ? (
        <LoadingBlock rows={6} />
      ) : (
        <ReadOnlyFields readOnly={readOnly}>
          <div className="form-stack appt-form routing-form">
            <Field id="f-routing-title" label="Title" error={errors.title}>
              <input id="f-routing-title" value={title} maxLength={L.title} placeholder="Find the right person" aria-invalid={errors.title ? true : undefined} aria-describedby={errors.title ? 'f-routing-title-error' : undefined} onChange={event => setTitle(event.target.value)} />
            </Field>
            {simple && (
              <>
                <SimpleForm value={simple} choices={choices.data} error={questionError || Object.entries(errors).find(([at]) => at.startsWith('rules'))?.[1]} max={L.rules} nextKey={nextKey} onChange={setSimple} />
                <RuleEditor rule={last} index={null} count={0} questions={questions} choices={choices.data} error={errors.last} nextKey={nextKey} onChange={patch => setLast(current => ({...current, ...patch}))} />
                <div>
                  <Button variant="secondary" size="sm" onClick={showAll}>
                    More questions and rules
                  </Button>
                  <p className="muted">Also for hosts’ pages, other websites, a text at the top and the form’s own address.</p>
                </div>
              </>
            )}
            {!simple && (
            <>
            <Field id="f-routing-intro" label="A few words" optional error={errors.intro}>
              <textarea id="f-routing-intro" rows={2} value={intro} maxLength={L.intro} onChange={event => setIntro(event.target.value)} />
            </Field>
            <Field id="f-routing-slug" label="Address" optional hint={`/start/${slug.trim() || saved?.slug || 'made-from-the-title'}/${saved?.live && slug.trim() && slug.trim() !== saved.slug ? ' The link you shared before stops working.' : ''}`} error={errors.slug}>
              <input id="f-routing-slug" value={slug} maxLength={L.slug.max} autoCapitalize="none" spellCheck={false} aria-invalid={errors.slug ? true : undefined} aria-describedby={errors.slug ? 'f-routing-slug-error' : 'f-routing-slug-hint'} onChange={event => setSlug(event.target.value)} />
            </Field>

            <fieldset className="form-section">
              <legend>Questions</legend>
              <ol className="questions-list">
                {questions.map((q, i) => (
                  <li key={q.key} className="question-row">
                    <div className="question-head">
                      <span className="question-number num">{i + 1}</span>
                      <div className="question-actions">
                        <IconButton icon="arrow-up" size="sm" label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => setQuestions(current => swap(current, i, -1))} />
                        <IconButton icon="arrow-down" size="sm" label={`Move question ${i + 1} down`} disabled={i === questions.length - 1} onClick={() => setQuestions(current => swap(current, i, 1))} />
                        <IconButton icon="trash" size="sm" label={`Remove question ${i + 1}`} onClick={() => removeQuestion(q.key)} />
                      </div>
                    </div>
                    <div className="form-grid">
                      <Field id={`rq-${q.key}-label`} label="Question">
                        <input id={`rq-${q.key}-label`} value={q.label} maxLength={B.questionLabel} placeholder="What do you need help with?" onChange={event => setQuestion(q.key, {label: event.target.value})} />
                      </Field>
                      <Field id={`rq-${q.key}-kind`} label="Answer">
                        <Select id={`rq-${q.key}-kind`} value={q.kind} onChange={event => setQuestion(q.key, {kind: event.target.value as QuestionKind})} options={QUESTION_KINDS.map(kind => ({value: kind, label: QUESTION_KIND_LABELS[kind]}))} />
                      </Field>
                    </div>
                    {isChoiceKind(q.kind) && (
                      <Field id={`rq-${q.key}-options`} label="Choices" hint={`One per line, 2 to ${B.questionOptions}.`}>
                        <textarea id={`rq-${q.key}-options`} rows={3} value={q.options} aria-describedby={`rq-${q.key}-options-hint`} onChange={event => setQuestion(q.key, {options: event.target.value})} />
                      </Field>
                    )}
                    <FollowOn questions={questions} index={i} onChange={showIf => setQuestion(q.key, {showIf})} />
                    <Checkbox label="Required" checked={q.required} onChange={required => setQuestion(q.key, {required})} />
                  </li>
                ))}
              </ol>
              {questionError && (
                <p className="field-error editor-error" role="alert">
                  {questionError}
                </p>
              )}
              <div>
                <Button variant="secondary" size="sm" icon="plus" disabled={questions.length >= L.questions} onClick={() => setQuestions(current => [...current, {key: nextKey(), label: '', kind: 'select', required: true, options: '', showIf: null}])}>
                  Add a question
                </Button>
              </div>
              <p className="muted">Ask for a name or an email, and the booking form opens with it filled in.</p>
            </fieldset>

            <fieldset className="form-section">
              <legend>Rules</legend>
              <p className="muted">Read from top to bottom: the first one that fits decides.</p>
              {rules.map((r, i) => (
                <RuleEditor
                  key={r.key}
                  rule={r}
                  index={i}
                  count={rules.length}
                  questions={questions}
                  choices={choices.data}
                  error={errors[`rules.${i}`]}
                  nextKey={nextKey}
                  onChange={patch => setRule(r.key, patch)}
                  onMove={by => setRules(current => swap(current, i, by))}
                  onRemove={() => setRules(current => current.filter(x => x.key !== r.key))}
                />
              ))}
              {errors.rules && (
                <p className="field-error" role="alert">
                  {errors.rules}
                </p>
              )}
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  icon="plus"
                  disabled={!questions.length || rules.length >= L.rules}
                  onClick={() => setRules(current => [...current, {...emptyRule(nextKey()), to: 'SERVICE', conditions: [newCondition(nextKey(), questions[0]!)]}])}>
                  Add a rule
                </Button>
              </div>
              <RuleEditor rule={last} index={null} count={0} questions={questions} choices={choices.data} error={errors.last} nextKey={nextKey} onChange={patch => setLast(current => ({...current, ...patch}))} />
            </fieldset>
            </>
            )}
            <Checkbox label="Live" description="Anybody with the link can answer it. Off: a draft, only your team sees it." checked={live} onChange={setLive} />
            {save.error && !questionError && <ErrorNote error={save.error} title="Not saved" />}
          </div>
        </ReadOnlyFields>
      )}
    </Drawer>
  );
}
