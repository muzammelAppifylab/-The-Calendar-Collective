import {keepPreviousData, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useDeferredValue, useState} from 'react';

import type {BookingSettings} from '../../lib/booking';
import {asRead, CORRECTION_LIMITS, correctionProblem, findTexts, type Translations, wordingsOf} from '../../lib/i18n/corrections';
import {type Lang, languageOf, offered, SOURCE} from '../../lib/i18n/languages';
import type {Entry} from '../../lib/i18n/translate';
import {englishName} from '../../lib/own-texts';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {translationsQuery} from '../queries';
import {Button, ErrorNote, Field, FormGroup, LoadingBlock, SearchInput, Select, useToast} from '../ui';

const SHOWN = 20;
/** What each plural form is for, in words (an ordinary text has none). */
const FORM_LABELS: Record<string, string> = {zero: 'For none', one: 'For one', two: 'For two', few: 'For a few', many: 'For many', other: 'For any other number'};

type Item = Translations['items'][number];

/**
 * Booking settings › Languages for clients › Correct a text: our wording of one text in one language, found by the words
 * somebody saw, changed or put back. Not there while clients read English only: English is what the others are made from.
 */
export function CorrectText({settings, readOnly}: {settings: BookingSettings; readOnly: boolean}) {
  const langs = offered(settings).filter(l => l !== SOURCE);
  const [chosen, setChosen] = useState<Lang | null>(null);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const lang = chosen && langs.includes(chosen) ? chosen : (langs[0] ?? SOURCE);
  const wanted = useDeferredValue(search.trim());
  const corrected = (l: Lang) => Object.keys(settings.corrections?.[l] ?? {}).length;
  const asked = wanted.length > 1;
  const query = useQuery({...translationsQuery(lang), enabled: langs.length > 0 && (asked || corrected(lang) > 0), placeholderData: keepPreviousData});
  if (!langs.length) return null;

  // The answer of the language before stays until the new one is there: never searched as if it were this one's.
  const data = query.data?.language === lang ? query.data : undefined;
  const found = data ? (asked ? findTexts(data, wanted) : data.items.filter(item => item.yours)) : [];
  const total = langs.reduce((sum, l) => sum + corrected(l), 0);
  return (
    <FormGroup title="Correct a text" summary={total ? `${total} ${total === 1 ? 'text' : 'texts'} in your own wording` : 'Every translation as we wrote it'}>
      <div className="form-stack">
        <p className="muted">Is one of our sentences wrong? Search for the words as you see them on a page or in an email, or for the English ones.</p>
        {langs.length > 1 && (
          <Field id="correct-language" label="Language">
            <Select
              id="correct-language"
              value={lang}
              onChange={event => {
                setChosen(event.target.value as Lang);
                setOpen(null);
              }}
              options={langs.map(l => ({value: l, label: `${englishName(l)} (${languageOf(l).name})`}))}
            />
          </Field>
        )}
        <SearchInput label={`Search the ${englishName(lang)} texts`} value={search} dir="auto" maxLength={200} autoComplete="off" placeholder="Words you saw" onChange={event => setSearch(event.target.value)} onKeyDown={event => event.key === 'Enter' && event.preventDefault()} />
        {query.isLoadingError ? (
          <ErrorNote
            error={query.error}
            title="The texts could not load"
          />
        ) : !asked && !corrected(lang) ? null : !data ? (
          <LoadingBlock rows={2} />
        ) : !found.length ? (
          asked && <p className="muted" role="status">No text of ours has these words. Search for fewer words, without names, dates and times. What you wrote yourself is changed where you wrote it.</p>
        ) : (
          <>
            <p className="field-hint" role="status">
              {!asked ? 'The texts you corrected:' : found.length > SHOWN ? `The first ${SHOWN} of ${found.length} texts. Add a word to find yours.` : `${found.length} ${found.length === 1 ? 'text' : 'texts'} found.`}
            </p>
            <ul className="list correct-list" aria-label="Texts">
              {found.slice(0, SHOWN).map(item => (
                <li key={`${lang}-${item.key}`} className="list-row">
                  {open === item.key ? (
                    <CorrectOne item={item} data={data} onDone={() => setOpen(null)} />
                  ) : (
                    <>
                      <span className="list-row-text">
                        <span className="list-row-title" lang={lang} dir="auto">
                          {asRead(lastOf(item.yours ?? item.ours), lang, data.roles)}
                        </span>
                        <span className="list-row-sub">
                          {item.key.startsWith('mail.') ? 'In emails' : 'On pages'}
                          {item.yours ? ', in your wording' : ''}. English: {lastOf(item.english)}
                        </span>
                      </span>
                      {!readOnly && (
                        <Button size="sm" variant="secondary" onClick={() => setOpen(item.key)} aria-label={`Correct “${lastOf(item.ours)}”`}>
                          Correct
                        </Button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {query.error && (
          <div>
            <Button variant="secondary" size="sm" icon="refresh" pending={query.isFetching} pendingLabel="Trying…" onClick={() => void query.refetch()}>
              Try again
            </Button>
          </div>
        )}
      </div>
    </FormGroup>
  );
}

/** A text with several forms is shown by its usual one. */
const lastOf = (text: Entry): string => wordingsOf(text).at(-1) ?? '';

/** One text, a box for each of its plural forms. It is no form of its own: Enter in a box saves nothing. */
function CorrectOne({item, data, onDone}: {item: Item; data: Translations; onDone: () => void}) {
  const {language, roles} = data;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState<Entry>(item.yours ?? item.ours);
  const [wrong, setWrong] = useState<{error: string; form?: string} | null>(null);
  const save = useMutation({
    mutationFn: (next: Entry | null) => bookingApi.correctText({language, key: item.key, text: next}),
    onSuccess: async (_data, next) => {
      await queryClient.invalidateQueries({queryKey: ['booking-settings']});
      toast.success(next === null ? 'Our wording is back.' : 'Saved. Clients read your wording from now on.');
      onDone();
    },
    onError: error => {
      const [key, message] = error instanceof ApiError ? (Object.entries(error.fields)[0] ?? []) : [];
      if (key && message) setWrong({error: message, ...(key.startsWith('text.') ? {form: key.slice(5)} : {})});
    },
  });
  const boxes = typeof text === 'string' ? [{form: undefined, value: text}] : Object.entries(text).map(([form, value]) => ({form, value}));
  const kept = [...new Set(wordingsOf(item.ours).flatMap(x => x.match(/\{[A-Za-z]+\}/g) ?? []))];
  const words = [...new Set(wordingsOf(item.ours).flatMap(x => x.match(/\{@[A-Za-z]+\}/g) ?? []))];
  const submit = () => {
    const problem = correctionProblem(item.ours, text);
    setWrong(problem);
    if (!problem) save.mutate(text);
  };
  return (
    <div className="list-row-text form-stack">
      {boxes.map(({form, value}, i) => {
        const id = `correct-${form ?? 'text'}`;
        const error = wrong && (wrong.form === form || (!wrong.form && i === 0)) ? wrong.error : undefined;
        const ours = typeof item.ours === 'string' ? item.ours : item.ours[form as keyof typeof item.ours];
        return (
          <Field key={id} id={id} label={form ? (FORM_LABELS[form] ?? form) : 'Your wording'} error={error} hint={<>Ours: <bdi lang={language}>{ours}</bdi></>}>
            <textarea
              id={id}
              rows={2}
              lang={language}
              dir="auto"
              value={value}
              maxLength={CORRECTION_LIMITS.text}
              disabled={save.isPending}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : `${id}-hint`}
              onChange={event => {
                setText(form && typeof text !== 'string' ? {...text, [form]: event.target.value} : event.target.value);
                setWrong(null);
              }}
            />
          </Field>
        );
      })}
      <p className="field-hint">
        English: {wordingsOf(item.english).at(-1)}
        {kept.length > 0 && ` Keep ${kept.join(', ')}: a name, a time or a number goes there.`}
        {words.length > 0 && ` ${words.map(w => `${w} is “${asRead(w, language, roles)}”`).join(', ')}.`}
      </p>
      {save.error && !wrong && <ErrorNote error={save.error} title="Not saved" />}
      <div className="row-actions">
        <Button size="sm" pending={save.isPending && save.variables !== null} pendingLabel="Saving…" disabled={save.isPending} onClick={submit}>
          Save
        </Button>
        {item.yours && (
          <Button size="sm" variant="secondary" pending={save.isPending && save.variables === null} pendingLabel="Putting it back…" disabled={save.isPending} onClick={() => save.mutate(null)}>
            Put ours back
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={save.isPending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
