import {afterPress} from './after-press';
import {siteFetch} from '../platform/browser';
import {postJson} from './form';
import {languageHeader, t as say} from './i18n/page';
import {attemptKey, forgetAttempt} from './idempotency';
import {pollDays, type PollPage, type PollTimeView, pollWhen} from './polls';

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
  const name = form?.querySelector<HTMLInputElement>('input[name="name"]') ?? null;
  const email = form?.querySelector<HTMLInputElement>('input[name="email"]') ?? null;
  const button = form?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;
  const error = root.querySelector<HTMLElement>('[data-poll-error]');
  const saved = root.querySelector<HTMLElement>('[data-poll-saved]');

  const box = root.querySelector<HTMLElement>('[data-poll-days]');
  const ticked = () => new Set(ticks().filter(t => t.checked).map(t => Number(t.value)));
  /** The times in this zone, with who can come. */
  const draw = (page: Pick<PollPage, 'oneEach'> & {times: PollTimeView[]}, ticked: ReadonlySet<number>) => {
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

  /** Their own link, to keep: without it, only this browser can bring their answer back. */
  const ownBox = root.querySelector<HTMLElement>('[data-poll-own]');
  const ownLink = ownBox?.querySelector('input') ?? null;
  const showOwn = () => {
    if (!ownBox || !ownLink || !vote) return;
    ownLink.value = `${window.location.origin}${window.location.pathname}#${vote}`;
    ownBox.hidden = false;
  };
  ownLink?.addEventListener('focus', () => ownLink.select());
  ownBox?.querySelector('[data-poll-copy]')?.addEventListener('click', async () => {
    const copied = await navigator.clipboard.writeText(ownLink!.value).then(
      () => true,
      () => false
    );
    ownBox.querySelector('[data-poll-copied]')!.textContent = say(copied ? 'copy.link' : 'copy.failedText');
    // Selected, to copy it by hand.
    if (!copied) ownLink!.select();
  });

  const show = (page: PollPage) => {
    const mine = page.mine;
    draw(page, new Set(mine?.timeIds ?? []));
    if (!mine) return;
    showOwn();
    if (form && button) {
      // Full for others, never for who answered.
      form.hidden = false;
      const full = root.querySelector<HTMLElement>('[data-poll-full]');
      if (full) full.hidden = true;
      if (name) name.value = mine.name;
      if (email) email.value = mine.email;
      if (none) none.checked = !mine.timeIds.length;
      button.textContent = say('poll.save');
    }
    const links = root.querySelector<HTMLElement>('[data-poll-links]');
    if (links && (mine.calendarUrl || mine.joinUrl || mine.joinHere)) {
      const enter = links.querySelector<HTMLButtonElement>('[data-poll-enter]');
      if (enter) enter.hidden = !mine.joinHere;
      for (const [name, url] of [['join', mine.joinUrl], ['calendar', mine.calendarUrl]] as const) {
        const link = links.querySelector<HTMLAnchorElement>(`[data-poll-${name}]`)!;
        if (!url) continue;
        link.href = url;
        link.hidden = false;
      }
      links.hidden = false;
    }
  };

  // The page as it is, at once in this zone (its name is said above the times), then with their own answer.
  if (box?.dataset.times) draw({oneEach: root.dataset.one !== undefined, times: JSON.parse(box.dataset.times) as PollTimeView[]}, ticked());
  if (vote)
    void (async () => {
      const {res, data} = await postJson(siteFetch, `${at}/mine`, {vote}, languageHeader());
      if (!res?.ok || !data) return;
      const page = data as unknown as PollPage;
      if (page.mine && vote) store(keep, vote);
      // Not overwritten: somebody may be answering already. What they send still replaces their first answer.
      if (form && (ticks().some(t => t.checked) || none?.checked || name?.value || email?.value)) return;
      show(page);
    })();

  /** Its label while it works: a spinner and what it does. */
  const busy = (what: HTMLButtonElement, label: string) => {
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    what.disabled = true;
    what.setAttribute('aria-busy', 'true');
    what.replaceChildren(spinner, document.createTextNode(label));
  };
  const idle = (what: HTMLButtonElement, label: string) => {
    what.disabled = false;
    what.removeAttribute('aria-busy');
    what.textContent = label;
  };

  // Booked: into the online meeting, for whoever has no link of their own in the booking.
  const enter = root.querySelector<HTMLButtonElement>('[data-poll-enter]');
  enter?.addEventListener('click', async () => {
    if (enter.disabled) return;
    const said = root.querySelector<HTMLElement>('[data-poll-join-error]');
    if (said) said.hidden = true;
    const label = enter.textContent!.trim();
    busy(enter, say('wait.joining'));
    const {data, result} = await postJson(siteFetch, `${at}/join`, {vote}, languageHeader());
    if (typeof data?.url === 'string' && /^https?:\/\//.test(data.url)) return window.location.assign(data.url);
    idle(enter, label);
    if (!said) return;
    said.textContent = (!result.ok && result.message) || say('form.failed');
    said.hidden = false;
  });
  // Back from the meeting with the browser's Back button: ready to be pressed again.
  window.addEventListener('pageshow', event => {
    if (event.persisted && enter?.isConnected) idle(enter, say('where.join'));
  });

  const group = form?.querySelector<HTMLElement>('#timeIds') ?? null;
  if (!form || !button || !error || !saved || !group || !name || !email) return;
  const fail = (message: string) => {
    error.textContent = message;
    error.hidden = false;
    error.focus();
  };
  /** What is wrong with one field, under it (the times: above them, where it is seen); null: nothing any more. */
  const wrong = (field: HTMLElement, message: string | null) => {
    const id = `${field.id}-error`;
    const hint = document.getElementById(`${field.id}-hint`);
    document.getElementById(id)?.remove();
    if (message) {
      const note = document.createElement('p');
      note.id = id;
      note.className = 'field-error';
      note.setAttribute('role', 'alert');
      note.textContent = message;
      if (hint) hint.after(note);
      else field.after(note);
    }
    if (message && field !== group) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
    const described = [message && id, hint?.id].filter(Boolean).join(' ');
    if (described) field.setAttribute('aria-describedby', described);
    else field.removeAttribute('aria-describedby');
  };
  const checks: [HTMLElement, () => string | null][] = [
    [group, () => (ticks().some(t => t.checked) || none?.checked ? null : say(root.dataset.one === undefined ? 'poll.tick' : 'poll.pick'))],
    [name, () => (name.value.trim() ? null : say('form.name'))],
    [email, () => (/^\S+@\S+\.\S+$/.test(email.value.trim()) ? null : say('form.anyEmail'))],
  ];
  /** Shows what is wrong with these, and goes to the first. */
  const point = (all: [HTMLElement, string | null][]) => {
    for (const [field, message] of all) wrong(field, message);
    const first = all.find(([, message]) => message)?.[0];
    (first === group ? (ticks().find(t => !t.disabled) ?? none) : first)?.focus();
    return Boolean(first);
  };
  form.addEventListener('change', event => {
    const input = event.target as HTMLInputElement;
    if (input.name === 'none' && input.checked) for (const t of ticks()) t.checked = false;
    if (input.name === 'timeIds' && input.checked && none) none.checked = false;
    if (input.name === 'none' || input.name === 'timeIds') wrong(group, null);
    error.hidden = true;
  });
  for (const [field, check] of checks.slice(1)) {
    // Said when the field is left with something wrong in it, then gone as soon as it is right.
    field.addEventListener('blur', () =>
      afterPress(() => {
        if ((field as HTMLInputElement).value.trim()) wrong(field, check());
      })
    );
    field.addEventListener('input', () => {
      if (document.getElementById(`${field.id}-error`)) wrong(field, check());
    });
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    error.hidden = true;
    saved.hidden = true;
    if (point(checks.map(([field, check]) => [field, check()]))) return;
    const words = button.textContent!.trim();
    busy(button, say('find.sending'));
    const body = {name: name.value.trim(), email: email.value.trim(), timezone: zone, timeIds: [...ticked()], vote};
    const attempt = ['poll', ref, body];
    const {res, data: answer, result} = await postJson(siteFetch, `${at}/votes`, body, {'idempotency-key': attemptKey(attempt), ...languageHeader()});
    if (res && res.status < 500) forgetAttempt(attempt);
    idle(button, words);
    if (!res?.ok || !answer) {
      const fields = (!result.ok && result.fields) || {};
      if (point([[group, fields.timeIds ?? null], [name, fields.name ?? null], [email, fields.email ?? null]])) return;
      return fail((!result.ok && result.message) || say('form.failed'));
    }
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
