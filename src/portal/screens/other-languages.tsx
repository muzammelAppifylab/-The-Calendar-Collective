import {useQuery} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {type Lang, languageOf} from '../../lib/i18n/languages';
import {englishName, otherLanguages, type OwnTexts, ownText} from '../../lib/own-texts';
import {plainText} from '../../lib/rich-text';
import {bookingSettingsQuery} from '../queries';
import {Field, FormattedTextarea, FormGroup, ReadOnlyFields, Select} from '../ui';

/** One text of a form that clients read. */
export interface OwnField {
  /** As it is saved: `title`, a question's choice `=Morning`. */
  field: string;
  label: string;
  /** What is typed in the form now, in the default language. */
  typed: string;
  max: number;
  long?: boolean;
  /** With bold, lists and links, as a service's description. */
  formatted?: boolean;
  /** Set by an admin's template. */
  locked?: boolean;
  /** Shown while nothing is typed: what clients read then. Without it an empty text isn't there to be written. */
  empty?: string;
  hint?: string;
}

/** A thing with texts of its own: the service, one of its questions, an automation. */
export interface OwnPart {
  texts: OwnTexts | undefined;
  onChange: (texts: OwnTexts) => void;
  fields: OwnField[];
}

/**
 * "In other languages": the client's texts of a form, in the other languages the owner offers. Nothing at all with one
 * language, or while the settings are not there. It has no Save of its own: `texts` go with the form's. `errors`: the
 * server's, by `texts.<field>.<language>` (of the first part) or `texts`. `alone`: not between other groups.
 */
export function OtherLanguages({parts, errors, readOnly = false, alone = false}: {parts: OwnPart[]; errors?: Record<string, string>; readOnly?: boolean; alone?: boolean}) {
  const settings = useQuery(bookingSettingsQuery).data?.settings;
  const [chosen, setChosen] = useState<Lang | null>(null);
  /** Wrong ones that were changed since. */
  const [changed, setChanged] = useState<readonly string[]>([]);
  const langs = otherLanguages(settings, parts.map(p => p.texts));
  const wrong = Object.entries(errors ?? {}).filter(([key]) => (key === 'texts' || key.startsWith('texts.')) && !changed.includes(key));
  const wrongLang = langs.find(l => wrong.some(([key]) => key.endsWith(`.${l}`)));
  useEffect(() => {
    setChanged([]);
  }, [errors]);
  useEffect(() => {
    if (wrongLang) setChosen(wrongLang);
  }, [wrongLang]);

  const written = (part: OwnPart, field: OwnField, l: Lang) => Boolean(ownText(part.texts, field.field, l).trim());
  const shown = parts.flatMap((part, p) =>
    part.fields.flatMap((field, i) => (field.typed.trim() || field.empty !== undefined || langs.some(l => written(part, field, l)) ? [{part, field, id: `own-${p}-${i}`, first: p === 0}] : []))
  );
  if (!langs.length || !shown.length) return null;
  const lang = chosen && langs.includes(chosen) ? chosen : langs[0]!;
  const counts = langs.map(l => `${englishName(l)}: ${shown.filter(x => written(x.part, x.field, l)).length} of ${shown.length} written`);
  const summary = counts.length > 3 ? `${counts.slice(0, 2).join(', ')} and ${counts.length - 2} more languages` : counts.join(', ');

  const group = (
    <FormGroup title="In other languages" summary={summary} invalid={wrong.length > 0}>
      <div className="form-stack">
        <p className="muted">Write what clients read in {langs.length > 1 ? 'each language' : englishName(lang)}. Leave a text empty and they read what you typed above.</p>
        {langs.length > 1 && (
          <Field id="own-language" label="Language">
            <Select id="own-language" data-view-only value={lang} onChange={event => setChosen(event.target.value as Lang)} options={langs.map(l => ({value: l, label: `${englishName(l)} (${languageOf(l).name})`}))} />
          </Field>
        )}
        <ReadOnlyFields readOnly={readOnly}>
          <div className="form-stack">
            {shown.map(({part, field, id, first}) => {
              const key = `texts.${field.field}.${lang}`;
              const error = first ? wrong.find(([k]) => k === key)?.[1] : undefined;
              const control = {
                id,
                lang,
                dir: 'auto',
                value: ownText(part.texts, field.field, lang),
                placeholder: (field.formatted ? plainText(field.typed.trim()) : field.typed.trim()) || field.empty,
                maxLength: field.max,
                disabled: field.locked,
                'aria-invalid': error ? true : undefined,
                'aria-describedby': error ? `${id}-error` : `${id}-hint`,
                onChange: (event: {target: {value: string}}) => {
                  if (wrong.length) setChanged(current => [...current, key, 'texts']);
                  part.onChange({...part.texts, [field.field]: {...part.texts?.[field.field], [lang]: event.target.value}});
                },
              };
              return (
                <Field key={`${id}-${lang}`} id={id} label={field.label} error={error} hint={field.locked ? 'Set by your admin.' : field.hint}>
                  {field.formatted ? <FormattedTextarea {...control} rows={4} /> : field.long ? <textarea {...control} rows={4} /> : <input {...control} autoComplete="off" />}
                </Field>
              );
            })}
          </div>
        </ReadOnlyFields>
        {wrong
          .filter(([key]) => key === 'texts' || !shown.some(x => x.first && key === `texts.${x.field.field}.${lang}`))
          .map(([key, message]) => (
            <p key={key} className="field-error" role="alert">
              {message}
            </p>
          ))}
      </div>
    </FormGroup>
  );
  return alone ? <div className="form-groups">{group}</div> : group;
}
