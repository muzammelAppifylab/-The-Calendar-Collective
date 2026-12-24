import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import type {AppointmentSummary} from '../../lib/booking';
import {byKind, type MatchSettings, type Nobody, sameTag, TAG_LIMITS as L} from '../../lib/host-tags';
import {ApiError} from '../api';
import {matchQuery, tagApi} from '../tag-api';
import {Button, Checkbox, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useToast} from '../ui';

/**
 * A round-robin service: match each client to the hosts who speak or know what they answer (`/site-api/host-tags/match`).
 * The client is asked before the times, so the calendar shows only the right hosts' times; the server checks it again.
 */
export function MatchHostsDrawer({service, onClose, readOnly}: {service: AppointmentSummary | null; onClose: () => void; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const detail = useQuery({...matchQuery(service?.id ?? 0), enabled: service !== null});
  const [on, setOn] = useState(false);
  const [questionId, setQuestionId] = useState('');
  const [kind, setKind] = useState('');
  const [nobody, setNobody] = useState<Nobody>('ANYONE');
  const [text, setText] = useState('');
  const saved = detail.data;
  const save = useMutation({
    mutationFn: (match: MatchSettings | null) => tagApi.saveMatch(service!.id, match),
    onSuccess: (answer, match) => {
      queryClient.setQueryData(matchQuery(service!.id).queryKey, answer);
      toast.success(match ? 'Clients are matched to their hosts now.' : 'Clients are not matched any more.');
      onClose();
    },
  });
  useEffect(() => {
    if (!service || !saved) return;
    const m = saved.match;
    setOn(m !== null);
    setQuestionId(String(m?.questionId ?? saved.questions[0]?.id ?? ''));
    setKind(m?.kind ?? saved.tags[0]?.kind ?? '');
    setNobody(m?.nobody ?? 'ANYONE');
    setText(m?.text ?? '');
    save.reset();
    // Filled when it opens and when the saved settings arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [service, saved]);

  const kinds = byKind(saved?.tags ?? []);
  const question = saved?.questions.find(q => String(q.id) === questionId);
  const tags = kinds.find(k => sameTag(k.kind, kind))?.tags ?? [];
  const errors = save.error instanceof ApiError ? save.error.fields : {};
  const possible = Boolean(saved && saved.questions.length && saved.tags.length);
  return (
    <Drawer
      open={service !== null}
      onClose={onClose}
      dismissible={!save.isPending}
      title="Match clients to hosts"
      description={service ? `“${service.title}” gives each client a host who fits their answer.` : undefined}
      onSubmit={
        readOnly
          ? undefined
          : event => {
              event.preventDefault();
              save.mutate(on && possible ? {questionId: Number(questionId), kind, nobody, text: text.trim()} : null);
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
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={!saved || (!possible && !saved.match)}>
              Save
            </Button>
          </>
        )
      }>
      {detail.error ? (
        <ErrorNote error={detail.error} title="This could not load" />
      ) : !saved ? (
        <LoadingBlock rows={4} />
      ) : !possible ? (
        <Notice tone="info" title={saved.tags.length ? 'Add a question first' : 'Say what your hosts speak or know first'}>
          {saved.tags.length
            ? 'This service needs a question where the client picks one answer out of a list, like “Which language?”, asked of everybody.'
            : 'Add skills or languages in Users, under Teams, and tick the hosts who have them.'}
        </Notice>
      ) : (
        <fieldset className="form-stack match-form" disabled={readOnly || save.isPending}>
          <Checkbox label="Match by an answer" description="The client answers before they see the times. The waiting list and “talk now” are not used then." checked={on} onChange={setOn} />
          {on && (
            <>
              <Field id="f-match-question" label="Question" error={errors.questionId}>
                <Select id="f-match-question" value={questionId} onChange={event => setQuestionId(event.target.value)} options={saved.questions.map(q => ({value: String(q.id), label: q.label}))} />
              </Field>
              <Field id="f-match-kind" label="Match it with" error={errors.kind}>
                <Select id="f-match-kind" value={kind} onChange={event => setKind(event.target.value)} options={kinds.map(k => ({value: k.kind, label: k.kind}))} />
              </Field>
              {question && (
                <table className="match-table">
                  <caption className="visually-hidden">What each answer does</caption>
                  <thead>
                    <tr>
                      <th scope="col">Answer</th>
                      <th scope="col">Hosts of this service</th>
                    </tr>
                  </thead>
                  <tbody>
                    {question.options.map(option => {
                      const tag = tags.find(t => sameTag(t.name, option));
                      return (
                        <tr key={option}>
                          <th scope="row">{option}</th>
                          <td>{!tag ? <span className="muted">Anyone: nothing on your list has this name</span> : tag.hosts ? `${tag.hosts} with ${tag.name}` : <span className="muted">Nobody has {tag.name}</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <Field id="f-match-nobody" label="When nobody matches" error={errors.nobody}>
                <Select
                  id="f-match-nobody"
                  value={nobody}
                  onChange={event => setNobody(event.target.value as Nobody)}
                  options={[
                    {value: 'ANYONE', label: 'Offer any host'},
                    {value: 'MESSAGE', label: 'Show a message, no times'},
                  ]}
                />
              </Field>
              {nobody === 'MESSAGE' && (
                <Field id="f-match-text" label="Message" error={errors.text}>
                  <textarea id="f-match-text" rows={3} value={text} maxLength={L.nobodyText} onChange={event => setText(event.target.value)} aria-invalid={errors.text ? true : undefined} aria-describedby={errors.text ? 'f-match-text-error' : undefined} />
                </Field>
              )}
            </>
          )}
          {save.error && !Object.keys(errors).length && <ErrorNote error={save.error} title="Not saved" />}
        </fieldset>
      )}
    </Drawer>
  );
}
