import {useMutation, useQueryClient} from '@tanstack/react-query';

import type {BookingSettings} from '../../lib/booking';
import {type Lang, languageOf, LANGS, offered} from '../../lib/i18n/languages';
import {bookingApi} from '../booking-api';
import {bookingSettingsQuery} from '../queries';
import {ErrorNote, Field, FormGroup, Select, Switch, useToast} from '../ui';
import {CorrectText} from './correct-text';
import {TextsToWriteGroup} from './texts-to-write';

/** In English, for the dashboard: "Spanish (Español)". */
const nameOf = (lang: Lang) => {
  const own = languageOf(lang).name;
  const name = new Intl.DisplayNames('en', {type: 'language'}).of(lang) ?? own;
  return name === own ? name : `${name} (${own})`;
};

/**
 * Settings › Look and words › Languages for clients: the default, and the others they may choose. Each change applies at once, like a
 * switch. Off to begin with: English alone, and nothing on the booking pages about it.
 */
export function ClientLanguages({settings, readOnly}: {settings: BookingSettings; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [main = 'en', ...others] = offered(settings);
  const save = useMutation({
    mutationFn: (next: {clientLanguage: Lang; clientLanguages: Lang[]}) => bookingApi.saveSettings(next),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      const now = offered(data.settings);
      toast.success(now.length > 1 ? `Saved. Clients can choose between ${new Intl.ListFormat('en').format(now.map(nameOf))}.` : `Saved. Clients read ${nameOf(now[0]!)}.`);
    },
  });
  const shown = save.isPending ? [save.variables.clientLanguage, ...save.variables.clientLanguages] : [main, ...others];
  const locked = readOnly || save.isPending;
  return (
    <div className="form-groups">
      <FormGroup title="Languages for clients" summary={shown.map(nameOf).join(', ')}>
        <div className="form-stack">
          <p className="muted">
            Your booking pages and booking emails, in the language each client chooses. What you write yourself (services, questions, emails) you
            write in each language too, below; until then clients read it as you typed it. These pages stay in English: your dashboard, and a client’s “Your bookings” and account pages. These translations are made by a computer: ask somebody who speaks the
            language to read them, and correct a text below.
          </p>
          <Field id="client-language" label="Default language" hint="For a client whose browser asks for none of the languages you offer.">
            <Select
              id="client-language"
              aria-describedby="client-language-hint"
              value={shown[0]}
              disabled={locked}
              // The language that was the default stays on offer, unless it was the only one.
              onChange={event => save.mutate({clientLanguage: event.target.value as Lang, clientLanguages: others.length ? [main, ...others].filter(l => l !== event.target.value) : []})}
              options={LANGS.map(lang => ({value: lang, label: nameOf(lang)}))}
            />
          </Field>
          {LANGS.filter(lang => lang !== shown[0]).map(lang => (
            <Switch
              key={lang}
              label={`Also offer ${nameOf(lang)}`}
              checked={shown.includes(lang)}
              pending={save.isPending}
              disabled={locked}
              onChange={on => save.mutate({clientLanguage: main, clientLanguages: on ? [...others, lang] : others.filter(l => l !== lang)})}
            />
          ))}
          {save.error && <ErrorNote error={save.error} title="Not saved" />}
        </div>
      </FormGroup>
      <TextsToWriteGroup settings={settings} readOnly={readOnly} />
      <CorrectText settings={settings} readOnly={readOnly} />
    </div>
  );
}
