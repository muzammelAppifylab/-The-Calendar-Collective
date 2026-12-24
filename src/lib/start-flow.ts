import {siteFetch} from '../platform/browser';
import {ANSWER_EMAIL_RE, ANSWER_LINE_MAX, ANSWER_NUMBER_RE, ANSWER_URL_RE, BOOKING_LIMITS as L, DATE_RE} from './booking';
import {keepStart} from './booking-ask';
import {isAsked} from './booking-page';
import {bindForm, postJson, type SubmitResult} from './form';
import {LANG_PARAM} from './i18n/languages';
import {languageHeader, t} from './i18n/page';
import type {StartAnswer} from './routing';
import {type Rule, rules} from './rules';

/**
 * BROWSER: a form that sends people to the right place (StartForm.astro). The server reads the answers and says where to.
 * The next page gets a token, never the answers: kept for this tab, or in the fragment, which no server sees.
 */

const PHONE_RE = /^[+()0-9\s.-]{5,32}$/;

type Answer = string | boolean | string[];

/** What a question's field holds now. */
function answerOf(field: HTMLElement): Answer {
  const kind = field.dataset.kind;
  const ticked = [...field.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value);
  if (kind === 'checkbox') return ticked.length > 0;
  if (kind === 'checkboxes') return ticked;
  if (kind === 'radio') return ticked[0] ?? '';
  return field.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')?.value.trim() ?? '';
}

function rulesOf(field: HTMLElement): Rule[] {
  const kind = field.dataset.kind;
  const required = field.dataset.required === '1';
  const list: Rule[] = [];
  if (kind === 'checkbox') {
    if (required) list.push(() => (field.querySelector<HTMLInputElement>('input')?.checked ? null : t('start.tick')));
  } else if (required) list.push(rules.required(kind === 'checkboxes' ? t('form.chooseSome') : kind === 'select' || kind === 'radio' ? t('form.chooseOne') : t('form.answer')));
  if (kind === 'long_text') list.push(rules.maxLength(L.answer, t('form.max', {max: L.answer})));
  if (kind === 'text') list.push(rules.maxLength(ANSWER_LINE_MAX, t('form.max', {max: ANSWER_LINE_MAX})));
  if (kind === 'phone') list.push(rules.pattern(PHONE_RE, t('form.anyPhone')));
  if (kind === 'email') list.push(rules.pattern(ANSWER_EMAIL_RE, t('form.anyEmail')));
  if (kind === 'number') list.push(rules.pattern(ANSWER_NUMBER_RE, t('form.number')));
  if (kind === 'date') list.push(rules.pattern(DATE_RE, t('form.date')));
  if (kind === 'url') list.push(rules.pattern(ANSWER_URL_RE, t('form.link')));
  // Only while it is asked.
  return list.map(rule => value => (field.hidden ? null : rule(value)));
}

/** What goes along in the next page's address: the campaign, the language in the link, and in a frame how it looks. */
function carriedQuery(framed: boolean): string {
  const out = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(window.location.search)) {
    if (/^utm_(source|medium|campaign|term|content)$/.test(key) || key === LANG_PARAM || (framed && (key === 'accent' || key === 'theme'))) out.set(key, value.slice(0, 100));
  }
  const query = out.toString();
  return query ? `?${query}` : '';
}

export function startForm(root: HTMLElement): void {
  const form = root.querySelector('form');
  if (!form || root.dataset.bound) return;
  root.dataset.bound = '1';
  const framed = window.self !== window.top;
  const ask = root.querySelector<HTMLElement>('[data-start-ask]')!;
  const end = root.querySelector<HTMLElement>('[data-start-end]')!;
  const questions = [...form.querySelectorAll<HTMLElement>('[data-question]')];

  // Follow-on questions: each shown once the one it follows has its answer, chains included; a hidden one isn't sent.
  const showQuestions = () => {
    const given: (string[] | null)[] = [];
    for (const [place, field] of questions.entries()) {
      const showIf = field.dataset.if === undefined ? null : {position: Number(field.dataset.if), answer: field.dataset.ifAnswer ?? ''};
      field.hidden = !isAsked({showIf}, given);
      const answer = answerOf(field);
      given[place] = field.hidden ? null : typeof answer === 'boolean' ? [answer ? 'Yes' : 'No'] : Array.isArray(answer) ? answer : [answer];
    }
  };
  showQuestions();
  form.addEventListener('change', showQuestions);

  const finish = (text: string, href: string | null) => {
    end.querySelector('[data-start-text]')!.textContent = text;
    const go = end.querySelector<HTMLElement>('[data-start-go]')!;
    go.hidden = !href;
    if (href) go.querySelector('a')!.href = href;
    ask.hidden = true;
    end.hidden = false;
    end.querySelector<HTMLElement>('[data-start-end-title]')!.focus();
  };
  end.querySelector('[data-start-again]')?.addEventListener('click', () => {
    end.hidden = true;
    ask.hidden = false;
    form.querySelector<HTMLElement>('input, select, textarea')?.focus();
  });

  bindForm(form, {
    rules: Object.fromEntries(questions.map(field => [`answers.${field.dataset.question}`, rulesOf(field)])),
    pendingLabel: t('start.sending'),
    async submit(): Promise<SubmitResult> {
      showQuestions();
      const answers: Record<string, Answer> = {};
      for (const field of questions) if (!field.hidden) answers[field.dataset.question!] = answerOf(field);
      const body = {form: root.dataset.start, answers};
      const {data, result} = framed ? await postJson((url, init) => fetch(url, {...init, credentials: 'omit'}), '/site-api/embed-bookings/start', body, languageHeader()) : await postJson(siteFetch, '/site-api/start', body, languageHeader());
      const to = result.ok ? (data?.answer as StartAnswer | undefined) : undefined;
      if (!to) return result.ok ? {ok: false, message: t('start.failed')} : result;
      if (to.to === 'MESSAGE') {
        finish(to.text, null);
        return {ok: true};
      }
      if (to.to === 'SERVICE') {
        const slug = encodeURIComponent(to.slug);
        // In a frame storage may be shut: the token goes in the fragment, and leaves the address there at once.
        if (framed) return {ok: true, redirect: `/embed/${slug}/${carriedQuery(true)}#start=${to.token}`};
        keepStart(to.slug, to.token);
        return {ok: true, redirect: `/book/${slug}/${carriedQuery(false)}`};
      }
      const href = to.to === 'PAGE' ? `${to.path}${carriedQuery(false)}` : to.url;
      // No other page can be shown inside another website: a tab of its own, which only a press may open.
      if (framed) {
        finish(t('start.found'), href);
        return {ok: true};
      }
      return {ok: true, redirect: href};
    },
  });
}
