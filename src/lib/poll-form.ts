import {siteFetch} from '../platform/browser';
import {postJson} from './form';
import {languageHeader, t as say} from './i18n/page';
import {attemptKey, forgetAttempt} from './idempotency';
import {pollDays, type PollPage, pollWhen} from './polls';

/**
 * BROWSER: `/poll/<ref>/`. Shows the times in the visitor's own zone, brings back their own answer (their link after `#`,
 * else what this browser kept) and sends it. The server decides everything; nothing here is trusted.
 */
const REF = /^\d{1,10}\.[A-Za-z0-9_-]{43}$/;

const stored = (name: string) => {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
};
const store = (name: string, value: string) => {
  try {
    localStorage.setItem(name, value);
  } catch {
    // Private window: the answer is sent all the same, it just can't be changed from here later.
  }
};

export function bindPoll(root: HTMLElement): void {
  if (root.dataset.bound) return;
  root.dataset.bound = 'true';
  const ref = root.dataset.poll!;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const at = `/site-api/polls/by-link/${ref}`;
  const keep = `poll:${ref.split('.')[0]}`;
  const own = window.location.hash.slice(1);
  let vote = REF.test(own) ? own : stored(keep);
  if (vote && !REF.test(vote)) vote = null;

  for (const time of root.querySelectorAll<HTMLTimeElement>('[data-poll-when]')) time.textContent = pollWhen(time.dateTime, zone, say);
  const form = root.querySelector<HTMLFormElement>('[data-poll-form]');
  const zoneName = root.querySelector('[data-poll-zone]');
  if (zoneName) zoneName.textContent = zone.replaceAll('_', ' ');

  const ticks = () => [...(form?.querySelectorAll<HTMLInputElement>('input[name="timeIds"]') ?? [])];
  const none = form?.querySelector<HTMLInputElement>('input[name="none"]') ?? null;
  const button = form?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;
  const error = root.querySelector<HTMLElement>('[data-poll-error]');
  const saved = root.querySelector<HTMLElement>('[data-poll-saved]');

  /** The times again, in this zone, with who can come now; what is ticked stays ticked. */
  const draw = (page: PollPage, ticked: ReadonlySet<number>) => {
    const box = root.querySelector('[data-poll-days]');
    if (!box) return;
    box.replaceChildren(
      ...pollDays(page.times, zone, say).map(day => {
        const part = document.createElement('div');
        part.className = 'poll-day';
        const date = document.createElement('h2');
        date.className = 'poll-date';
        date.textContent = day.date;
        const list = document.createElement('div');
        list.className = 'bk-choices';
        list.append(
          ...day.times.map(t => {
            const label = document.createElement('label');
            label.className = 'bk-choice poll-time';
            const input = document.createElement('input');
            Object.assign(input, {type: page.oneEach ? 'radio' : 'checkbox', name: 'timeIds', value: String(t.id), checked: ticked.has(t.id), disabled: Date.parse(t.startsAt) <= Date.now()});
            const when = document.createElement('span');
            when.className = 'num';
            when.textContent = t.label;
            const count = document.createElement('span');
            count.className = 'muted poll-count';
            count.textContent = t.count;
            label.append(input, when, count);
            return label;
          })
        );
        part.append(date, list);
        return part;
      })
    );
  };

  const show = (page: PollPage) => {
    const mine = page.mine;
    draw(page, new Set(mine?.timeIds ?? []));
    if (!mine) return;
    if (form && button) {
      // Full for others, never for who answered.
      form.hidden = false;
      const full = root.querySelector<HTMLElement>('[data-poll-full]');
      if (full) full.hidden = true;
      (form.elements.namedItem('name') as HTMLInputElement).value = mine.name;
      (form.elements.namedItem('email') as HTMLInputElement).value = mine.email;
      if (none) none.checked = !mine.timeIds.length;
      button.textContent = say('poll.save');
    }
    const links = root.querySelector<HTMLElement>('[data-poll-links]');
    if (links && (mine.calendarUrl || mine.joinUrl)) {
      for (const [name, url] of [['join', mine.joinUrl], ['calendar', mine.calendarUrl]] as const) {
        const link = links.querySelector<HTMLAnchorElement>(`[data-poll-${name}]`)!;
        if (!url) continue;
        link.href = url;
        link.hidden = false;
      }
      links.hidden = false;
    }
  };

  // The page as it is, in this zone; then with their own answer.
  void (async () => {
    const {res, data} = await postJson(siteFetch, `${at}/mine`, {vote}, languageHeader());
    if (!res?.ok || !data) return;
    const page = data as unknown as PollPage;
    if (page.mine && vote) store(keep, vote);
    // Not overwritten: somebody may be ticking already.
    if (form && (ticks().some(t => t.checked) || none?.checked)) return;
    show(page);
  })();

  if (!form || !button || !error || !saved) return;
  const fail = (message: string, focus?: HTMLElement | null) => {
    error.textContent = message;
    error.hidden = false;
    (focus ?? error).focus();
  };
  form.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    if (input.name === 'none' && input.checked) for (const t of ticks()) t.checked = false;
    if (input.name === 'timeIds' && input.checked && none) none.checked = false;
    error.hidden = true;
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    error.hidden = true;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const email = String(data.get('email') ?? '').trim();
    const timeIds = ticks().filter(t => t.checked).map(t => Number(t.value));
    if (!timeIds.length && !none?.checked) return fail(say(root.dataset.one === undefined ? 'poll.tick' : 'poll.pick'), ticks().find(t => !t.disabled));
    if (!name) return fail(say('form.name'), form.querySelector<HTMLElement>('[name="name"]'));
    if (!/^\S+@\S+\.\S+$/.test(email)) return fail(say('form.anyEmail'), form.querySelector<HTMLElement>('[name="email"]'));
    const words = button.textContent;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = say('find.sending');
    const body = {name, email, timezone: zone, timeIds, vote};
    const attempt = ['poll', ref, body];
    const {res, data: answer, result} = await postJson(siteFetch, `${at}/votes`, body, {'idempotency-key': attemptKey(attempt), ...languageHeader()});
    if (res && res.status < 500) forgetAttempt(attempt);
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = words;
    if (!res?.ok || !answer) return fail((!result.ok && result.message) || say('form.failed'));
    if (typeof answer.vote === 'string') {
      vote = answer.vote;
      store(keep, vote);
    }
    show(answer.page as PollPage);
    saved.textContent = say('poll.saved');
    saved.hidden = false;
    saved.focus();
  });
}
