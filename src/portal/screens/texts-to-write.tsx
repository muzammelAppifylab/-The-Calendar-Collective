import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import type {BookingSettings} from '../../lib/booking';
import {type Lang, languageOf, offered} from '../../lib/i18n/languages';
import {englishName} from '../../lib/own-texts';
import {plainText} from '../../lib/rich-text';
import type {TextToWrite} from '../../lib/untranslated';
import {bookingApi} from '../booking-api';
import {textsToWriteQuery} from '../queries';
import {useMe} from '../shared';
import {Button, EmptyState, ErrorNote, Field, FormattedTextarea, FormGroup, LoadingBlock, Select, useToast} from '../ui';

const keyOf = (item: TextToWrite, language: Lang) => `${language}-${item.kind}-${item.id}-${item.field}`;
const saveText = (item: TextToWrite, language: Lang, text: string): Promise<unknown> => {
  const texts = {[item.field]: {...item.written, [language]: text}};
  if (item.kind === 'question') return bookingApi.saveQuestionTexts(item.id, texts);
  return item.kind === 'service' ? bookingApi.updateAppointment(item.id, {texts}) : bookingApi.updateAutomation(item.id, {texts});
};

/**
 * Booking settings › Languages for clients › Texts not translated yet: everything the owner wrote for clients that nobody
 * wrote in a language yet, each with a box. Each one is saved by itself and leaves the list. Not there with one language.
 */
export function TextsToWriteGroup({settings, readOnly}: {settings: BookingSettings; readOnly: boolean}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const langs = offered(settings).slice(1);
  const [chosen, setChosen] = useState<Lang | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const lang = chosen && langs.includes(chosen) ? chosen : langs[0];
  const abilities = me.data?.abilities;
  const query = useQuery({...textsToWriteQuery(lang ?? 'en'), enabled: Boolean(lang && (abilities?.manageAppointments || abilities?.seeSetup))});
  const save = useMutation({
    mutationFn: ({item, language, text}: {item: TextToWrite; language: Lang; text: string}) => saveText(item, language, text),
    onSuccess: (_answer, {item, language}) => {
      toast.success('Saved.');
      setDrafts(current => ({...current, [keyOf(item, language)]: ''}));
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      void queryClient.invalidateQueries({queryKey: ['automations']});
      return queryClient.invalidateQueries({queryKey: ['own-texts']});
    },
  });
  if (!lang || !(abilities?.manageAppointments || abilities?.seeSetup)) return null;
  const items = query.data?.items ?? [];

  return (
    <FormGroup title="Texts not translated yet" summary={query.data ? (items.length ? `${englishName(lang)}: ${items.length}${query.data.more ? '+' : ''} to write` : `${englishName(lang)}: everything is written`) : englishName(lang)}>
      <div className="form-stack">
        {langs.length > 1 && (
          <Field id="write-language" label="Language">
            <Select
              id="write-language"
              value={lang}
              onChange={event => setChosen(event.target.value as Lang)}
              options={langs.map(l => ({value: l, label: `${englishName(l)} (${languageOf(l).name})`}))}
            />
          </Field>
        )}
        {query.isLoadingError ? (
          <ErrorNote error={query.error} title="The texts could not load" />
        ) : query.isPending ? (
          <LoadingBlock rows={3} />
        ) : !items.length ? (
          <EmptyState icon="check" title="Everything is written">
            Clients who read {englishName(lang)} see your own texts in it.
          </EmptyState>
        ) : (
          <ul className="texts-to-write">
            {items.map(item => {
              const key = keyOf(item, lang);
              const id = `write-${key}`;
              const text = drafts[key] ?? '';
              // A service's description may have bold, lists and links.
              const formatted = item.kind === 'service' && item.field === 'description';
              const busy = save.isPending && keyOf(save.variables.item, save.variables.language) === key;
              const control = {
                id,
                lang,
                dir: 'auto',
                value: text,
                maxLength: item.max,
                disabled: readOnly || save.isPending,
                'aria-describedby': `${id}-hint`,
                onChange: (event: {target: {value: string}}) => setDrafts(current => ({...current, [key]: event.target.value})),
              };
              return (
                <li key={key}>
                  <Field id={id} label={`${item.service ?? 'Every service'}: ${item.label}`} hint={formatted ? plainText(item.text) : item.text}>
                    {formatted ? <FormattedTextarea {...control} rows={4} /> : item.long ? <textarea {...control} rows={4} /> : <input {...control} autoComplete="off" />}
                  </Field>
                  {!readOnly && text.trim() && (
                    <Button size="sm" pending={busy} pendingLabel="Saving…" disabled={save.isPending && !busy} onClick={() => save.mutate({item, language: lang, text})}>
                      Save
                    </Button>
                  )}
                  {save.error && keyOf(save.variables.item, save.variables.language) === key && <ErrorNote error={save.error} title="Not saved" />}
                </li>
              );
            })}
          </ul>
        )}
        {query.data?.more && <p className="muted">These are the first {items.length}. The next ones show as you write them.</p>}
      </div>
    </FormGroup>
  );
}
