import type {Lang} from './i18n/languages';
import type {OwnTexts} from './own-texts';

/** One of the owner's texts nobody wrote in a language yet (`GET /site-api/own-texts/:language`). Browser-safe and pure. */
export interface TextToWrite {
  /** Saved where it is written: the service, one of its questions, or an email. */
  kind: 'service' | 'question' | 'email';
  id: number;
  /** The service it belongs to; null = an email for every service. */
  service: string | null;
  /** As it is stored: `title`, `=Morning`, `subject`. */
  field: string;
  label: string;
  /** What clients read until it is written. */
  text: string;
  max: number;
  long: boolean;
  /** The languages it is written in already: a save sends them along. */
  written: OwnTexts[string];
}

export interface TextsToWrite {
  language: Lang;
  items: TextToWrite[];
  /** More than one answer holds: write these, and the next ones come. */
  more: boolean;
}
