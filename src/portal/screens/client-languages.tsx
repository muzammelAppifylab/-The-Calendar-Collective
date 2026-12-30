import {useMutation, useQueryClient} from '@tanstack/react-query';

import type {BookingSettings} from '../../lib/booking';
import {type Lang, languageOf, LANGS, offered, SOURCE} from '../../lib/i18n/languages';
import {bookingApi} from '../booking-api';
import {bookingSettingsQuery} from '../queries';
import {Card, ErrorNote, Field, Select, Switch, useToast} from '../ui';
import {CorrectText} from './correct-text';
import {TextsToWriteGroup} from './texts-to-write';

/** In English, for the dashboard: "Spanish (Español)". */
const nameOf = (lang: Lang) => {
  const own = languageOf(lang).name;
  const name = new Intl.DisplayNames('en', {type: 'language'}).of(lang) ?? own;
  return name === own ? name : `${name} (${own})`;
};

/**
 * Booking settings › Languages for clients: the default, and the others they may choose. Each change applies at once, like a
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
  const now = [main, ...others];
  return (
    <Card title="Languages for clients" description="Your booking pages and booking emails, in the language each client chooses. Your dashboard and the clients’ account pages stay in English.">
      <div className="form-stack">
        <Field id="client-language" label="Default language" hint="For a client whose browser asks for none of the languages you offer.">
          <Select
            id="client-language"
            aria-describedby="client-language-hint"
            value={shown[0]}
            disabled={locked}
            // The language that was the default stays on offer, unless it was the only one.
            onChange={event => save.mutate({clientLanguage: event.target.value as Lang, clientLanguages: others.length ? now.filter(l => l !== event.target.value) : []})}
            options={LANGS.map(lang => ({value: lang, label: nameOf(lang)}))}
          />
        </Field>
        <fieldset className="radio-cards">
          <legend>Also offer</legend>
          <div className="bs-rows">
            {LANGS.filter(lang => lang !== shown[0]).map(lang => (
              <div className="bs-row" key={lang}>
                <Switch
                  label={nameOf(lang)}
                  checked={shown.includes(lang)}
                  // Only the one that was pressed.
                  pending={save.isPending && shown.includes(lang) !== now.includes(lang)}
                  disabled={locked}
                  onChange={on => save.mutate({clientLanguage: main, clientLanguages: on ? [...others, lang] : others.filter(l => l !== lang)})}
                />
              </div>
            ))}
          </div>
        </fieldset>
        {save.error && <ErrorNote error={save.error} title="Not saved" />}
        {shown.some(lang => lang !== SOURCE) && (
          <p className="muted">Our translations are made by a computer: ask somebody who speaks the language to read your pages, and correct a text below.{shown.length > 1 && ' Your own texts are shown as you typed them until you write them in each language.'}</p>
        )}
        <div className="form-groups">
          <TextsToWriteGroup settings={settings} readOnly={readOnly} />
          <CorrectText settings={settings} readOnly={readOnly} />
        </div>
      </div>
    </Card>
  );
}
