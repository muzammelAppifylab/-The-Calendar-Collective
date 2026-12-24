import {
  ANSWER_EMAIL_RE,
  ANSWER_LINE_MAX,
  ANSWER_NUMBER_RE,
  ANSWER_URL_RE,
  BOOKING_LIMITS as L,
  type BookingLocation,
  type BookingStatus,
  type CalendarWords,
  DATE_RE,
  durationText,
  normalizePhone,
  type Slot,
} from './booking';
import {startRedirect} from './after-booking';
import {startChoices} from './booking-choices';
import {startRepeat} from './booking-repeat';
import type {BookedSet} from './series';
import {type ApprovalRule, needsApproval} from './approval';
import {calendarLinks} from './booking-calendar';
import {isAsked, type OwnWords, sayWith} from './booking-page';
import {forgetLinkValues, prefillForm, takeLinkValues, utmOfValues} from './booking-prefill';
import {type CheckoutResult, openCheckout} from './checkout-session';
import {ticketParts, timeOf, whenText} from './booking-picker';
import {openPicker} from './booking-picker-views';
import {bindMatch, carriedBy, forgetStart, takeStart} from './booking-ask';
import {offerReminder, openAgain} from './booking-unfinished';
import {bindForm, postJson, type SubmitResult} from './form';
import {attemptKey, forgetAttempt} from './idempotency';
import {type HeldTime, forgetHeld, takeHeld} from './held-time';
import {forgetLinkToken, LINK_CODES, takeLinkToken} from './one-off-link';
import {type LengthCost, payLabel} from './prices';
import {rules, type Rule} from './rules';
import {siteFetch} from '../platform/browser';

const post = (framed: boolean, path: '' | '/hold', body: unknown, headers?: Record<string, string>) =>
  framed
    ? postJson((url, init) => fetch(url, {...init, credentials: 'omit'}), `/site-api/embed-bookings${path}`, body, headers)
    : postJson(siteFetch, `/site-api/bookings${path}`, body, headers);

/** A time in the address, as the times are listed (`2026-12-29T14:00:00.000Z`); null = none, or not one. */
const isoTime = (text: string | null): string | null => {
  const at = text ? new Date(text) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
};

const PHONE_RE = /^[+()0-9\s.-]{5,32}$/;

/** The visitor as the server sees them (the editor Preview fills it in in the browser). */
export async function me(): Promise<{name: string | null; email: string | null} | null> {
  try {
    const res = await siteFetch('/site-api/me', {headers: {accept: 'application/json'}});
    const body = (await res.json()) as {viewer?: {state?: string; name?: string | null; email?: string | null}};
    return body.viewer?.state === 'user' ? {name: body.viewer.name ?? null, email: body.viewer.email ?? null} : null;
  } catch {
    return null;
  }
}

/**
 * BROWSER: booking a service, start to finish: choose a time, fill in the details (or sign in), done. The booking page and
 * the embed share it; the markup is `src/components/booking/{PickNotes,BookingForm,BookingDone}.astro` in `root` (or beside
 * it) and `root`'s `data-…` (`bookingData`).
 *
 * `framed`: inside another website. No cookie reaches this site there, so it books as a guest through
 * `/site-api/embed-bookings`, and the owner's thank-you page opens in the whole window.
 */
export function startBooking(root: HTMLElement, {framed = false}: {framed?: boolean} = {}): void {
  const $ = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) => scope.querySelector<T>(selector)!;
  const slug = root.dataset.slug ?? '';
  const say = sayWith(root.dataset.words ? (JSON.parse(root.dataset.words) as OwnWords) : null);
  // A banner that is gone from the storage leaves no broken picture.
  const banner = document.querySelector<HTMLImageElement>('[data-banner]');
  const noBanner = () => banner?.remove();
  if (banner?.complete && !banner.naturalWidth) noBanner();
  else banner?.addEventListener('error', noBanner);
  const paid = root.dataset.paid === '1';
  const guestAllowed = root.dataset.guest === '1';
  const pick = $('[data-step="pick"]', root);
  const details = $('[data-step="details"]', root);
  const done = $<HTMLElement>('[data-step="done"]');
  const form = $<HTMLFormElement>('[data-book-form]', root);
  /** None in a frame: nobody signs in there. */
  const signin = root.querySelector<HTMLElement>('[data-signin]');
  const submit = $<HTMLButtonElement>('button[type="submit"]', form);
  const pickStatus = $('[data-pick-status]', pick);
  const when = $('[data-when]', root);
  let chosen: Slot | null = null;
  let zone = 'UTC';
  let mode: 'guest' | 'user' | null = null;
  let account: {name: string | null; email: string | null} | null = null;
  let bound = false;
  const approval = (root.dataset.approval ?? 'OFF') as ApprovalRule;
  const approvalNoticeMin = Number(root.dataset.approvalNotice) || 0;
  // Several times offered at once: the ones besides `chosen`, and whether the calendar is open for one more.
  const offerTimes = Number(root.dataset.offerTimes) || 0;
  const offerNote = root.querySelector<HTMLElement>('[data-offer-note]');
  let others: Slot[] = [];
  let adding = false;
  // The time kept for this browser: its token, and the line that says until when.
  const holdMin = Number(root.dataset.hold) || 0;
  const holdNote = $('[data-hold-note]', root);
  // From the waiting list: a time kept for this person already (its email's link). It outlives this page.
  const held: HeldTime | null = framed ? null : takeHeld(slug);
  let hold: string | null = held?.token ?? null;
  let holdTimer = 0;
  let holding: Promise<void> = Promise.resolve();
  let gatewaysShown = false;
  // A booking paid at the owner's own provider (Payments screen): its started checkout, kept so pressing
  // the button again re-opens the SAME checkout (the time is held for it) instead of booking again.
  let providerCheckout: {start: string; ref: string; thanks: string; result: CheckoutResult} | null = null;

  // A single-use link: its token BEFORE anything rewrites the address (below drops the fragment).
  const viaLink = root.dataset.link === '1';
  let linkToken = viaLink ? takeLinkToken(slug) : null;
  const linkNote = root.querySelector<HTMLElement>('[data-link-note]');
  /** The link can't book: say why, in place of the picker and the form. */
  const linkFailed = (message: string) => {
    linkToken = null;
    forgetLinkToken(slug);
    if (linkNote) {
      linkNote.textContent = message;
      linkNote.classList.add('notice-error');
    }
    for (const step of root.querySelectorAll<HTMLElement>('.booking-step')) step.hidden = true;
    linkNote?.focus();
  };
  if (viaLink && !linkToken) linkFailed('Open the single-use link you were sent again: this page no longer has it.');
  else if (linkToken) {
    void postJson(siteFetch, '/site-api/one-off-links/status', {appointment: slug, token: linkToken}).then(({data}) => {
      const code = typeof data?.error === 'string' ? data.error : '';
      if (LINK_CODES.has(code)) linkFailed(typeof data?.message === 'string' ? say(data.message) : 'This single-use link does not work.');
    });
  }

  // The email about a booking they didn't finish: its names and address again.
  if (!framed) void openAgain(form);

  // What the link fills in, and its campaign: read (and taken out of the address) before anything rewrites it.
  const linked = takeLinkValues(slug);

  // `?start=` (and `?duration=`) after signing in: bring the chosen time back, then drop them from the address.
  const params = new URLSearchParams(window.location.search);
  // `?time=`: a time copied into an email. Free, it goes straight to the details; gone, the calendar says so.
  const emailed = params.get('time');
  const initialStart = isoTime(params.get('start') ?? emailed);
  const initialDuration = params.get('duration');
  // What else is ticked above the calendar: other times (a chosen time is let go: it may not fit).
  const choices = startChoices(root, new URLSearchParams(params), () => otherTimes());
  if (params.has('start') || emailed !== null || initialDuration) {
    for (const key of Object.keys(choices.query())) params.delete(key);
    params.delete('start');
    params.delete('time');
    params.delete('duration');
    const rest = params.toString().replace(/^link=(&|$)/, 'link$1');
    history.replaceState(history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
  }

  // Several durations: the one chosen (the times are read for it); none = the appointment's only one.
  const durationInputs = [...root.querySelectorAll<HTMLInputElement>('[data-durations] input[name="duration"]')];
  const initialChoice = durationInputs.find(input => input.value === initialDuration);
  if (initialChoice) initialChoice.checked = true;
  const chosenDuration = (): number | null => {
    const value = Number(durationInputs.find(input => input.checked)?.value);
    return Number.isInteger(value) && value > 0 ? value : null;
  };
  // What the chosen length costs (nothing here for a free service): the page's price, the prices to pick from, the button.
  const costs = JSON.parse(form.dataset.costs ?? '[]') as LengthCost[];
  const cost = () => costs.find(c => c.minutes === chosenDuration()) ?? costs[0];
  const priceChoice = form.querySelector<HTMLElement>('[data-price-choice]');
  // Paid at the visit: always, or as the client ticks. Null: nothing to pay for this length.
  const payChoice = form.querySelector<HTMLElement>('[data-pay-choice]');
  const payNote = form.querySelector<HTMLElement>('[data-pay-note]');
  // Prepaid visits of the signed-in client that can pay for this (`GET /site-api/packages/mine`); one is ticked to start with.
  const packageBox = form.querySelector<HTMLElement>('[data-packages]');
  let packages: {id: number; name: string; left: number; expiresAt: string}[] = [];
  const usable = () => (cost()?.keys.length ? packages.filter(p => !chosen || p.expiresAt > chosen.start) : []);
  const usedPackage = (): number | null => {
    const id = Number(packageBox?.querySelector<HTMLInputElement>('input:checked')?.value);
    return usable().some(p => p.id === id) ? id : null;
  };
  const payAt = (): 'ONLINE' | 'LOCATION' | null => {
    if (!cost()?.keys.length || usedPackage()) return null;
    if (form.dataset.pay === 'CHOICE') return payChoice?.querySelector<HTMLInputElement>('input:checked')?.value === 'LOCATION' ? 'LOCATION' : 'ONLINE';
    return form.dataset.pay === 'LOCATION' ? 'LOCATION' : 'ONLINE';
  };
  const showCost = () => {
    const now = cost();
    if (!now) return;
    // Until a length is chosen by hand the page keeps "From …".
    if (durationInputs.length) for (const el of document.querySelectorAll('[data-price-text]')) el.textContent = now.text;
    showPay();
  };
  /** The button, and the ways to pay online, follow where they pay. */
  const showPay = () => {
    const now = cost();
    const visit = usedPackage() !== null;
    if (priceChoice) priceChoice.hidden = visit || (now?.keys.length ?? 0) < 2;
    for (const el of [payChoice, payNote]) if (el) el.hidden = visit || !now?.keys.length;
    if (now && !submit.disabled) submit.textContent = payLabel(now, payAt() !== 'ONLINE');
    $('[data-gateways]', form).hidden = !gatewaysShown || payAt() !== 'ONLINE';
  };
  payChoice?.addEventListener('change', showPay);
  packageBox?.addEventListener('change', showPay);
  /** The packages good for the chosen time, the first one ticked, and paying as usual after them. */
  const showPackages = () => {
    if (!packageBox) return;
    const before = packageBox.querySelector<HTMLInputElement>('input:checked')?.value;
    const list = usable();
    packageBox.hidden = !list.length;
    const options = list.map(p => ({value: String(p.id), text: `Use my package “${p.name}” (${p.left} left)`}));
    packageBox.querySelector('[data-package-list]')!.replaceChildren(
      ...(options.length ? [...options, {value: '', text: 'Pay for this visit'}] : []).map((o, i, all) => {
        const label = document.createElement('label');
        label.className = 'bk-choice';
        const input = document.createElement('input');
        Object.assign(input, {type: 'radio', name: 'package', value: o.value, checked: all.some(x => x.value === before) ? o.value === before : i === 0});
        const text = document.createElement('span');
        text.textContent = o.text;
        label.append(input, text);
        return label;
      })
    );
    showPay();
  };
  let packagesAsked = false;
  const askPackages = async () => {
    if (!packageBox || packagesAsked) return showPackages();
    packagesAsked = true;
    const res = await siteFetch(`/site-api/packages/mine?appointment=${encodeURIComponent(slug)}`, {headers: {accept: 'application/json'}}).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as {usable?: typeof packages} | null) : null;
    packages = Array.isArray(body?.usable) ? body.usable : [];
    showPackages();
  };
  // Several locations: the one ticked; the only one otherwise. "The host calls you" shows the number field.
  const placeCount = Number(root.dataset.places) || 1;
  const phoneField = root.querySelector<HTMLElement>('[data-phone-field]');
  const chosenPlace = (): HTMLInputElement | null => form.querySelector<HTMLInputElement>('input[name="location"]:checked');
  const phoneNeeded = () => Boolean(phoneField && (placeCount === 1 || chosenPlace()?.dataset.kind === 'PHONE_INVITEE'));
  for (const input of form.querySelectorAll<HTMLInputElement>('input[name="location"]')) {
    input.addEventListener('change', () => {
      if (phoneField) phoneField.hidden = !phoneNeeded();
    });
  }

  // "Add guests" opens the guests field (an appointment that allows them): addresses split on commas,
  // semicolons, spaces or new lines, each once (the server checks again and lower-cases them).
  const guestsField = root.querySelector<HTMLElement>('[data-guests-field]');
  const guestList = (text: string) => [...new Set(text.split(/[\s,;]+/).map(g => g.trim().toLowerCase()).filter(Boolean))];
  root.querySelector<HTMLButtonElement>('[data-add-guests]')?.addEventListener('click', event => {
    const button = event.currentTarget as HTMLButtonElement;
    if (!guestsField) return;
    guestsField.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.hidden = true;
    guestsField.querySelector('textarea')?.focus();
  });

  // Follow-on questions: each shown once the one it follows has its answer, chains included; a hidden one isn't sent.
  const questions = [...form.querySelectorAll<HTMLElement>('[data-question]')];
  const answerOf = (field: HTMLElement): string | boolean | string[] => {
    const kind = field.dataset.kind;
    const ticked = [...field.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value);
    if (kind === 'checkbox') return ticked.length > 0;
    if (kind === 'checkboxes') return ticked;
    if (kind === 'radio') return ticked[0] ?? '';
    return field.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')?.value.trim() ?? '';
  };
  const showQuestions = () => {
    const given: (string[] | null)[] = [];
    for (const [place, field] of questions.entries()) {
      const showIf = field.dataset.if === undefined ? null : {position: Number(field.dataset.if), answer: field.dataset.ifAnswer ?? ''};
      field.hidden = !isAsked({showIf}, given);
      const answer = answerOf(field);
      given[place] = field.hidden ? null : typeof answer === 'boolean' ? [answer ? 'Yes' : 'No'] : Array.isArray(answer) ? answer : [answer];
    }
  };
  prefillForm(form, linked);
  if (initialChoice) showCost();
  offerReminder(form, slug);
  showQuestions();
  form.addEventListener('change', showQuestions);

  // The question that picks who they can meet, above the calendar; and the form they came from, whose answers fill this one in.
  const picking = bindMatch(root, inForm => {
    others = [];
    if (inForm && !details.hidden) return timeGone('Your answer changes who you can meet. Choose a time again.');
    letGo();
    picker?.reload();
  });
  picking.sync(true);
  const startToken = takeStart(slug);
  if (startToken) {
    void carriedBy(startToken, slug, framed).then(values => {
      prefillForm(form, values);
      showQuestions();
      picking.sync();
    });
  }

  const returnPath = () => {
    const back = new URLSearchParams();
    if (viaLink) back.set('link', '');
    if (chosen) back.set('start', chosen.start);
    const duration = durationInputs.length ? chosenDuration() : null;
    if (duration) back.set('duration', String(duration));
    if (chosen) for (const [key, value] of Object.entries(choices.query())) back.set(key, value);
    const query = back.toString().replace(/^link=(&|$)/, 'link$1');
    return `/book/${encodeURIComponent(slug)}/${query ? `?${query}` : ''}`;
  };
  const setLinks = () => {
    for (const a of root.querySelectorAll<HTMLAnchorElement>('[data-signin-link]')) a.href = `/account/login/?next=${encodeURIComponent(returnPath())}`;
    for (const a of root.querySelectorAll<HTMLAnchorElement>('[data-register-link]')) a.href = `/account/register/?next=${encodeURIComponent(returnPath())}`;
  };

  const showStep = (step: HTMLElement) => {
    for (const s of [pick, details]) s.hidden = s !== step;
    if (step === details) pickStatus.hidden = true;
  };

  function onSelect(slot: Slot | null, tz: string) {
    zone = tz;
    if (slot) pickStatus.hidden = true;
    // Another time to offer: the one chosen first stays.
    if (adding) return;
    chosen = slot;
    when.hidden = !slot;
    if (slot) {
      $('[data-when-text]', when).textContent = whenText(slot.start, slot.end, tz);
      $('[data-when-tz]', when).textContent = tz.replaceAll('_', ' ');
    }
    setLinks();
  }

  const picker = openPicker({
    root,
    slug,
    capacity: Number(root.dataset.capacity) || 1,
    layout: root.dataset.layout,
    weekStartsOn: Number(root.dataset.weekStart ?? 1),
    windowDays: Number(root.dataset.window) || 60,
    firstDay: root.dataset.from,
    lastDay: root.dataset.until,
    fixedZone: root.dataset.zone,
    initialStart: held ? null : initialStart,
    linkToken: () => linkToken,
    match: picking.place,
    startToken: () => startToken,
    onInitial(slot) {
      if (emailed === null) {
        if (!slot) timeNote('That time is no longer available. Choose another.');
      } else if (slot) void openDetails();
      else timeNote('That time is gone. Choose another.');
    },
    duration: () => (durationInputs.length ? chosenDuration() : null),
    extra: choices.query,
    tzHost: root.querySelector<HTMLElement>('[data-tz-host]'),
    twoColumns: framed,
    onSelect,
    async onNext(slot, tz) {
      zone = tz;
      if (picking.missing()) return;
      if (adding) {
        if (slot.start !== chosen?.start && !others.some(o => o.start === slot.start)) others.push(slot);
        setAdding(false);
      } else {
        chosen = slot;
        others = others.filter(o => o.start !== slot.start);
      }
      setLinks();
      await openDetails();
    },
  });
  if (picker) zone = picker.timezone();
  // Their kept time isn't in the calendar (it is taken, by them): straight to the details.
  if (held && initialStart) {
    onSelect({start: initialStart, end: new Date(Date.parse(initialStart) + (Number(initialDuration) || Number(root.dataset.minutes)) * 60_000).toISOString()} as Slot, zone);
    void openDetails();
  }
  // Another duration: other times (a chosen time is let go: it may not fit).
  for (const input of durationInputs) {
    input.addEventListener('change', () => {
      $('[data-confirm-duration]', done).textContent = durationText(chosenDuration() ?? 0);
      showCost();
      otherTimes();
    });
  }
  function otherTimes() {
    // The times offered were for the other choice.
    others = [];
    setAdding(false);
    picker?.reload();
    setLinks();
  }

  /** "Repeat": several visits booked in one go. */
  const repeat = startRepeat(root, slug, () => showLabel(), {match: picking.place, startToken});

  /* ---- offering several times ---- */
  function setAdding(on: boolean) {
    adding = on;
    if (offerNote) offerNote.hidden = !on;
  }

  function showOffers() {
    const list = root.querySelector<HTMLElement>('[data-offer-list]');
    if (!list) return;
    list.hidden = !others.length;
    list.replaceChildren(
      ...others.map(slot => {
        const item = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = whenText(slot.start, slot.end, zone);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'button link';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${text.textContent}`);
        remove.addEventListener('click', () => {
          others = others.filter(o => o !== slot);
          showOffers();
          root.querySelector<HTMLElement>('[data-offer-add]')?.focus();
        });
        item.append(text, remove);
        return item;
      })
    );
    $('[data-offer-add]', root).hidden = others.length + 1 >= offerTimes;
    showLabel();
  }
  root.querySelector('[data-offer-add]')?.addEventListener('click', () => {
    setAdding(true);
    showStep(pick);
    picker?.focusSelected();
  });
  root.querySelector('[data-offer-back]')?.addEventListener('click', () => {
    setAdding(false);
    showStep(details);
    $('#details-title', root).focus();
  });

  /** "Send request" when the host answers first (the server decides; this only says so in time). */
  function showLabel() {
    if (paid || !chosen || submit.disabled) return;
    const email = mode === 'user' ? (account?.email ?? null) : $<HTMLInputElement>('#bk-email', form).value.trim().toLowerCase();
    // Until an address is typed, nothing says it is a free one.
    const visits = (repeat.body().repeat as {starts: string[]} | undefined)?.starts.length;
    const asks = needsApproval({approval, approvalNoticeMin, paid}, {start: new Date(chosen.start), now: new Date(), email: email || 'someone@work.example', offers: others.length + 1});
    submit.textContent = asks ? 'Send request' : visits ? `Book ${visits} visits` : choices.services() > 1 ? `Book ${choices.services()} services` : 'Confirm booking';
    $('[data-request-note]', form).hidden = !asks;
  }
  $('#bk-email', form).addEventListener('input', showLabel);

  /** Repeats and guests are for one service: with others ticked, neither is asked about. */
  function showAlone(several: boolean) {
    if (!root.querySelector('[data-combine]')) return;
    repeat.away(several);
    const guests = root.querySelector<HTMLElement>('[data-guests]');
    if (guests) guests.hidden = several || Boolean(repeat.body().repeat);
  }

  /* ---- keeping the time while the form is filled in ---- */
  /** One after the other: letting go never overtakes keeping. */
  const queueHold = (step: () => Promise<void>) => (holding = holding.then(step, step));
  function keepTime(slot: Slot) {
    if (held && slot.start === held.start && Date.now() < held.until) {
      hold = held.token;
      window.clearTimeout(holdTimer);
      holdNote.textContent = `We’re keeping this time for you until ${timeOf(new Date(held.until).toISOString(), zone)}.`;
      holdNote.hidden = false;
      return;
    }
    // Another time than the one kept from the waiting list: that one stays theirs meanwhile.
    if (hold === held?.token) hold = null;
    if (!holdMin || !mode) return;
    void queueHold(async () => {
      const {data} = await post(framed, '/hold', {appointment: slug, start: slot.start, duration: durationInputs.length ? chosenDuration() : null, match: picking.place(), ...choices.body(), hold, ...(linkToken ? {link: linkToken} : {}), ...(startToken ? {started: startToken} : {})});
      if (data?.error === 'slot_unavailable' || data?.error === 'no_match') {
        hold = null;
        // Chosen another meanwhile, or booked already: nothing to say.
        if (chosen === slot && !details.hidden) timeGone(data.error === 'no_match' ? String(data.message) : 'That time was just taken. Choose another.');
        return;
      }
      if (typeof data?.hold !== 'string' || typeof data.until !== 'string') return;
      hold = data.hold;
      const until = data.until;
      window.clearTimeout(holdTimer);
      holdNote.textContent = `We’re keeping this time for you until ${timeOf(until, zone)}.`;
      holdNote.hidden = false;
      // `hold` stays: this clock may be ahead of the server's, which ignores a hold that ran out.
      holdTimer = window.setTimeout(() => {
        holdNote.textContent = 'We no longer keep this time for you, but you can still book it if it is free.';
      }, Math.max(0, new Date(until).getTime() - Date.now()));
    });
  }
  function letGo() {
    window.clearTimeout(holdTimer);
    holdNote.hidden = true;
    if (!holdMin) return;
    void queueHold(async () => {
      if (!hold || hold === held?.token) return;
      const token = hold;
      hold = null;
      await post(framed, '/hold', {appointment: slug, start: null, hold: token});
    });
  }

  /** Leaving the page (to sign in, say): their own time must not look taken when they come back. */
  const leave = () => {
    if (!hold || hold === held?.token) return;
    const token = hold;
    hold = null;
    const url = framed ? '/site-api/embed-bookings/hold' : '/site-api/bookings/hold';
    const init: RequestInit = {method: 'POST', keepalive: true, headers: {'content-type': 'application/json'}, body: JSON.stringify({appointment: slug, start: null, hold: token})};
    void (framed ? fetch(url, {...init, credentials: 'omit'}) : siteFetch(url, init)).catch(() => {});
  };
  if (holdMin) {
    window.addEventListener('pagehide', leave);
    // The public pages change without leaving the document.
    document.addEventListener('astro:before-swap', () => (leave(), window.removeEventListener('pagehide', leave)), {once: true});
  }

  /** Back to the calendar, read again, saying why. */
  function timeGone(message: string) {
    others = [];
    setAdding(false);
    letGo();
    showStep(pick);
    picker?.refresh();
    timeNote(message);
  }
  function timeNote(message: string) {
    pickStatus.textContent = message;
    pickStatus.hidden = false;
  }

  async function openDetails() {
    if (!mode) {
      const viewer = framed ? null : ((await me()) ?? (root.dataset.signedIn === '1' ? {name: null, email: null} : null));
      if (viewer) {
        account = viewer;
        mode = 'user';
        $('[data-user-name]', root).textContent = viewer.name || 'your account';
      } else if (guestAllowed) mode = 'guest';
    }
    showStep(details);
    form.hidden = !mode;
    if (signin) signin.hidden = Boolean(mode);
    if (mode && !bound) bind(mode);
    showOffers();
    showLabel();
    if (mode === 'user') void askPackages();
    if (chosen) {
      keepTime(chosen);
      showAlone(choices.services() > 1);
      repeat.show(chosen.start, zone, durationInputs.length ? chosenDuration() : null);
    }
    $('#details-title', root).focus();
  }

  $('[data-back]', root).addEventListener('click', () => {
    letGo();
    showStep(pick);
    picker?.focusSelected();
  });

  function checkboxRule(input: HTMLInputElement, required: boolean): Rule {
    return () => (required && !input.checked ? 'Tick this box to continue.' : null);
  }

  function bind(as: 'guest' | 'user') {
    bound = true;
    for (const el of root.querySelectorAll<HTMLElement>('[data-bk-guest]')) el.hidden = as !== 'guest';
    $('[data-bk-user]', root).hidden = as !== 'user';
    const fieldRules: Record<string, Rule[]> = {};
    if (as === 'guest') {
      fieldRules.firstName = [rules.required('Enter your first name.'), rules.maxLength(80)];
      fieldRules.lastName = [rules.required('Enter your last name.'), rules.maxLength(80)];
      fieldRules.email = [rules.required('Enter your email address.'), rules.email(), rules.maxLength(254)];
    }
    if (placeCount > 1) fieldRules.location = [rules.required('Choose where to meet.')];
    if (guestsField) {
      fieldRules.guests = [
        value => {
          const list = guestList(value);
          if (list.length > L.guests) return say(`Add at most ${L.guests} guests.`);
          const bad = list.find(g => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(g) || g.length > L.email);
          return bad ? `“${bad.slice(0, 60)}” is not an email address.` : null;
        },
      ];
    }
    if (phoneField) {
      fieldRules.phone = [
        value =>
          !phoneNeeded()
            ? null
            : !value.trim()
              ? 'Enter your phone number.'
              : normalizePhone(value)
                ? null
                : 'Enter your phone number with its country code, like +44 20 7946 0000.',
      ];
    }
    for (const field of questions) {
      /** Only while it is asked. */
      const asked = (rule: Rule): Rule => value => (field.hidden ? null : rule(value));
      const id = field.dataset.question!;
      const name = `answers.${id}`;
      const required = field.dataset.required === '1';
      const kind = field.dataset.kind;
      if (kind === 'checkbox') {
        fieldRules[name] = [asked(checkboxRule($<HTMLInputElement>('input', field), required))];
        continue;
      }
      const list: Rule[] = [];
      if (required) {
        list.push(
          rules.required(
            kind === 'checkboxes' ? 'Choose at least one option.' : kind === 'select' || kind === 'radio' ? 'Choose one of the options.' : 'Answer this question.',
          ),
        );
      }
      if (kind === 'checkboxes' || kind === 'radio' || kind === 'select') {
        fieldRules[name] = list.map(asked);
        continue;
      }
      list.push(rules.maxLength(kind === 'long_text' ? L.answer : kind === 'url' ? L.url : kind === 'email' ? L.email : ANSWER_LINE_MAX));
      if (kind === 'phone') list.push(rules.pattern(PHONE_RE, 'Enter a phone number, like +44 20 7946 0000.'));
      if (kind === 'email') list.push(rules.pattern(ANSWER_EMAIL_RE, 'Enter an email address like name@example.com.'));
      if (kind === 'number') list.push(rules.pattern(ANSWER_NUMBER_RE, 'Enter a number, like 12 or 3.5.'));
      if (kind === 'date') list.push(rules.pattern(DATE_RE, 'Enter a date like 2026-03-14.'));
      if (kind === 'url') list.push(rules.pattern(ANSWER_URL_RE, 'Enter a link that starts with https://.'));
      fieldRules[name] = list.map(asked);
    }

    bindForm(form, {
      rules: fieldRules,
      pendingLabel: () => (payAt() === 'ONLINE' ? 'Opening checkout…' : 'Booking…'),
      submit: () => book(as),
    });
  }

  async function book(as: 'guest' | 'user'): Promise<SubmitResult> {
    // Its own kept time must be known before it books, or it would stand in its own way.
    await holding;
    if (!chosen) {
      showStep(pick);
      return {ok: false, message: 'Choose a time first.'};
    }
    if (providerCheckout && providerCheckout.start === chosen.start && !usedPackage()) return payAtProvider(providerCheckout);
    providerCheckout = null;
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value.trim() ?? '';
    const answers: Record<string, string | boolean | string[]> = {};
    for (const field of questions) if (!field.hidden) answers[field.dataset.question!] = answerOf(field);
    const utm = utmOfValues(linked);
    const duration = durationInputs.length ? chosenDuration() : null;
    const guests = guestsField && !guestsField.hidden ? guestList(value('guests')) : [];
    const place = placeCount > 1 ? Number(chosenPlace()?.value ?? NaN) : 0;
    const phone = phoneNeeded() ? value('phone') : '';
    const priceKey = priceChoice && !priceChoice.hidden ? form.querySelector<HTMLInputElement>('input[name="priceKey"]:checked')?.value : undefined;
    const pay = payAt();
    const visit = usedPackage();
    const gateway = pay === 'ONLINE' ? form.querySelector<HTMLInputElement>('input[name="gateway"]:checked')?.value : undefined;
    if (gatewaysShown && pay === 'ONLINE' && !gateway) return {ok: false, message: 'Choose how you would like to pay.'};
    const notYet = repeat.problem();
    if (notYet) return {ok: false, message: notYet};
    const visits = repeat.body();
    const body = {
      appointment: slug,
      start: chosen.start,
      timezone: zone,
      ...(as === 'guest' ? {firstName: value('firstName'), lastName: value('lastName'), email: value('email')} : {}),
      answers,
      ...(Number.isInteger(place) ? {location: place} : {}),
      ...(phone ? {phone} : {}),
      ...(duration ? {duration} : {}),
      ...choices.body(),
      ...(priceKey ? {priceKey} : {}),
      ...(pay && payChoice ? {payAt: pay} : {}),
      ...(visit ? {package: visit} : {}),
      ...(gateway ? {gateway} : {}),
      ...(linkToken ? {link: linkToken} : {}),
      ...(guests.length && !visits.repeat && choices.services() === 1 ? {guests} : {}),
      ...visits,
      ...(utm ? {utm} : {}),
      ...(others.length ? {offers: others.map(o => o.start)} : {}),
      ...(hold ? {hold} : {}),
      ...(form.querySelector<HTMLInputElement>('input[name="news"]')?.checked ? {news: true} : {}),
      ...(startToken ? {started: startToken} : {}),
      successPath: '/thanks/',
      cancelPath: `/book/${encodeURIComponent(slug)}/`,
    };
    // One key per booking attempt: a double click, a retry or a reload gets the same booking, never a second.
    const attempt = [
      'booking',
      slug,
      chosen.start,
      priceKey ?? '',
      gateway ?? '',
      ...(payChoice ? [pay ?? ''] : []),
      ...(visit ? [`package-${visit}`] : []),
      as === 'guest' ? value('email') : '',
      linkToken ? 'link' : '',
      String(duration ?? ''),
      String(place),
      phone,
      guests.join(','),
      others.map(o => o.start).join(','),
      JSON.stringify({...choices.body(), ...visits}),
    ];
    const {res, data, result} = await post(framed, '', body, {'idempotency-key': attemptKey(attempt)});
    // A final answer (anything but "no answer" or a server error) ends this attempt.
    if (res && res.status < 500) forgetAttempt(attempt);
    if (res?.status === 201 && data) {
      // The time is theirs now: nothing is kept beside it.
      hold = null;
      window.clearTimeout(holdTimer);
      holdNote.hidden = true;
      if (held) forgetHeld(slug);
      // The link's use is spent: this tab forgets it.
      if (linkToken) forgetLinkToken(slug);
      const checkout = data.checkout as {redirectUrl?: unknown} | null;
      if (checkout && typeof checkout.redirectUrl === 'string' && checkout.redirectUrl.startsWith('/')) {
        return {ok: true, redirect: checkout.redirectUrl};
      }
      const started = providerCheckoutOf(checkout);
      if (started) {
        providerCheckout = {start: body.start, ...started};
        return payAtProvider(providerCheckout);
      }
      // Booked: what the link filled in was for this time. (Kept for a paid one until it is paid: they may come back.)
      forgetLinkValues(slug);
      forgetStart(slug);
      const booking = data.booking as ConfirmedBooking;
      confirmed(booking, as === 'guest' ? value('email') : '', typeof data.redirectUrl === 'string' ? data.redirectUrl : null);
      return {ok: true};
    }
    const code = typeof data?.error === 'string' ? data.error : '';
    // Signed in, the name and email fields aren't on the page: what is wrong with them is said above the button.
    if (!result.ok && result.fields && as === 'user') {
      const {firstName: _first, lastName: _last, email: _email, ...rest} = result.fields;
      result.fields = Object.keys(rest).length ? rest : undefined;
    }
    // Our own sentences; a field's can hold what somebody typed.
    if (!result.ok && result.message && !result.fields) result.message = say(result.message);
    // A guest's own error (`guests.2`) lands on the one guests field.
    if (!result.ok && result.fields) {
      for (const key of Object.keys(result.fields)) {
        if (!key.startsWith('guests.')) continue;
        result.fields.guests ??= result.fields[key]!;
        delete result.fields[key];
      }
    }
    if (code === 'choose_gateway' && Array.isArray(data?.gateways)) {
      showGateways(data.gateways as {slug: string; name: string}[]);
      return {ok: false, message: 'Choose how you would like to pay, then continue.'};
    }
    if (LINK_CODES.has(code)) {
      linkFailed(result.message ?? 'This single-use link does not work.');
      return result;
    }
    if (code === 'no_match' && !result.ok) {
      timeGone(result.message ?? 'Nobody fits your answer right now.');
      return {ok: false};
    }
    if (code === 'set_unavailable' && visits.repeat) {
      repeat.refresh();
      return result;
    }
    if (code === 'slot_unavailable' || code === 'set_unavailable') {
      timeGone(result.ok ? '' : (result.message ?? 'That time was just taken. Choose another.'));
      return {ok: false};
    }
    if (code === 'sign_in_required') {
      mode = null;
      form.hidden = true;
      if (signin) signin.hidden = false;
      return result;
    }
    return result;
  }

  /** `{checkout: {id: 'ppc_…', ref, embedded}}` from POST /site-api/bookings when the owner picked their own provider. */
  function providerCheckoutOf(checkout: unknown): {ref: string; thanks: string; result: CheckoutResult} | null {
    const c = checkout as {id?: unknown; ref?: unknown; mode?: unknown; embedded?: unknown} | null;
    if (!c || typeof c.id !== 'string' || !/^ppc_\d{1,9}$/.test(c.id) || !c.embedded || typeof c.embedded !== 'object') return null;
    const ref = String(c.ref ?? '');
    if (!/^\d{1,9}$/.test(ref)) return null;
    const result = {id: c.id, mode: c.mode === 'live' ? 'live' : 'test', embedded: c.embedded} as CheckoutResult;
    return {ref, thanks: `/thanks-provider/?ref=${ref}`, result};
  }

  /** Open the provider's payment (a payment window, or its popup); paid → the confirm page. */
  async function payAtProvider(c: {ref: string; thanks: string; result: CheckoutResult}): Promise<SubmitResult> {
    const status = form.querySelector<HTMLElement>('[data-form-status]');
    const say = (message: string) => {
      if (!status) return;
      status.textContent = message;
      status.hidden = false;
      status.className = 'notice notice-error';
      status.setAttribute('role', 'alert');
    };
    let outcome;
    try {
      outcome = await openCheckout(c.result, {
        getStatus: async () => {
          const res = await siteFetch(`/site-api/provider-checkout/${c.ref}/status`, {headers: {accept: 'application/json'}});
          if (!res.ok) return null;
          const body = (await res.json().catch(() => null)) as {status?: unknown} | null;
          return typeof body?.status === 'string' ? body.status : null;
        },
        onPaid: () => window.location.assign(c.thanks),
        onDismiss: reason => {
          if (reason === 'failed') {
            // The site released the time: book again from the start.
            providerCheckout = null;
            say('The payment did not go through, so the time was released. Choose a time and try again.');
          } else say('The payment window was closed before paying. Press the button to open it again.');
        },
      });
    } catch (error) {
      return {ok: false, message: error instanceof Error ? error.message : 'The payment window could not be opened. Try again.'};
    }
    if (outcome === 'element') {
      providerCheckout = null;
      return {ok: false, message: 'This way to pay can’t open on this page. Choose another way to pay, or try again later.'};
    }
    if (outcome === 'redirect') return {ok: true};
    return {ok: true, message: outcome === 'window' ? 'Finish paying in the payment window. This page goes on by itself.' : 'Finish paying in the payment window.'};
  }

  function showGateways(ways: {slug: string; name: string}[]) {
    const box = $('[data-gateways]', form);
    const list = $('[data-gateway-list]', box);
    list.replaceChildren(
      ...ways.slice(0, 10).map(way => {
        const label = document.createElement('label');
        label.className = 'bk-choice';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'gateway';
        input.value = way.slug;
        const text = document.createElement('span');
        text.textContent = way.name;
        label.append(input, text);
        return label;
      })
    );
    box.hidden = false;
    gatewaysShown = true;
  }

  type ConfirmedBooking = {status: BookingStatus; toPay?: string | null; fromPackage?: boolean; host?: string | null; startsAt: string; endsAt: string; appointment: {durationMin: number}; location: BookingLocation; calendar?: CalendarWords; set?: BookedSet};

  function confirmed(booking: ConfirmedBooking, email: string, redirect: string | null) {
    // The ticket stands beside the panel on the booking page, in it in an embed.
    if (root.contains(done)) for (const step of root.querySelectorAll<HTMLElement>('[data-step]')) step.hidden = true;
    else root.hidden = true;
    done.hidden = false;
    const request = booking.status === 'PENDING_APPROVAL';
    const lede = $('[data-confirm-lede]', done);
    if (request) {
      $('[data-confirm-title]', done).textContent = 'Request sent.';
      $('[data-confirm-add]', done).hidden = true;
      $('[data-confirm-note]', done).textContent = 'Changed your mind? Take the request back with the link in the email we sent you.';
      const offered = $('[data-confirm-offers]', done);
      offered.hidden = !others.length;
      offered.textContent = others.map(o => `or ${whenText(o.start, o.end, zone)}`).join(', ');
    }
    // In full: a typing mistake is seen here, while the page is still open.
    lede.textContent = request
      ? say(`It is not booked yet: the host ${others.length ? 'picks one of your times and ' : ''}answers by email`) + `${email ? ` at ${email}` : ''}.`
      : email ? `A confirmation is on its way to ${email}. Not right? Tell us and we’ll correct it.` : 'A confirmation is on its way to your email.';
    if (booking.fromPackage) for (const el of done.querySelectorAll('[data-price-text]')) el.textContent = 'Paid with your package';
    if (booking.toPay) for (const el of done.querySelectorAll('[data-price-text]')) el.textContent = `${booking.toPay}, to pay at the location`;
    // Whose turn it was, on a service several people share.
    if (booking.host) {
      $('[data-confirm-host-name]', done).textContent = booking.host;
      $('[data-confirm-host]', done).hidden = false;
    }
    const ticket = ticketParts(booking.startsAt, booking.endsAt, zone);
    $('[data-confirm-when]', done).textContent = `${ticket.weekday} ${ticket.day} ${ticket.month} · ${ticket.time}`;
    $('[data-confirm-tz]', done).textContent = zone.replaceAll('_', ' ');
    if (booking.set) showSet(booking.set);
    drawBarcode($<SVGSVGElement>('[data-barcode]', done), `${slug}|${booking.startsAt}`);
    if (!request) celebrate($('[data-confetti]', done));
    $('[data-confirm-duration]', done).textContent = durationText(booking.appointment.durationMin);
    // Where: the one chosen (the host's link once confirmed; the invitee's own number masked).
    const place = booking.location;
    const where = $('[data-confirm-where]', done);
    const meeting = place.kind === 'LINK' && place.value && /^https:\/\//.test(place.value) ? place.value : null;
    if (meeting) {
      const link = document.createElement('a');
      link.href = meeting;
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      link.textContent = 'Join online';
      where.replaceChildren(link);
    } else {
      where.textContent =
        place.kind === 'IN_PERSON'
          ? place.value || 'In person'
          : place.kind === 'PHONE_HOST'
            ? `${say('Phone call: call the host on')} ${place.value ?? 'the number in your confirmation email'}`
            : place.kind === 'PHONE_INVITEE'
              ? `${say('Phone call: the host calls you')}${place.value ? ` on ${place.value}` : ''}`
              : request
                ? 'Online: you get the joining link once it is booked'
                : 'Online: the joining link is in your confirmation email';
    }
    const links = calendarLinks({
      title: booking.calendar?.title ?? root.dataset.title ?? 'Booking',
      start: booking.startsAt,
      end: booking.endsAt,
      location:
        meeting ??
        (place.kind === 'IN_PERSON'
          ? (place.value ?? 'In person')
          : place.kind === 'PHONE_HOST'
            ? `Phone: ${place.value ?? ''}`
            : place.kind === 'PHONE_INVITEE'
              ? 'Phone call'
              : 'Online'),
      details: [booking.calendar?.text, booking.host ? `With ${booking.host}` : ''].filter(Boolean).join('\n\n'),
    });
    $<HTMLAnchorElement>('[data-cal-google]', done).href = links.google;
    $<HTMLAnchorElement>('[data-cal-outlook]', done).href = links.outlook;
    $<HTMLAnchorElement>('[data-cal-ics]', done).href = links.ics;
    $('[data-confirm]', done).focus();
    if (redirect) startRedirect($('[data-redirect]', done), redirect, framed ? {wait: false, target: '_top'} : {});
  }

  /** Booked in one go: every one of them on the ticket. Their calendar file is in the email, all in one. */
  function showSet({kind, visits}: BookedSet) {
    $('[data-confirm-title]', done).textContent = kind === 'SERIES' ? `You’re booked, ${visits.length} times.` : 'You’re booked.';
    const list = $('[data-confirm-visits]', done);
    list.replaceChildren(
      ...visits.map(visit => {
        const item = document.createElement('li');
        item.textContent = `${kind === 'CHAIN' ? `${visit.title}: ` : ''}${whenText(visit.start, visit.end, zone)}`;
        return item;
      })
    );
    list.hidden = false;
    $('[data-confirm-add]', done).hidden = true;
  }

  /** Decorative bars, the same for the same booking (seeded from its slug + start). */
  function drawBarcode(svg: SVGSVGElement, value: string) {
    let seed = 0;
    for (const ch of value) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) | 0;
    const rand = (i: number) => {
      const x = Math.sin(seed + i) * 10000;
      return x - Math.floor(x);
    };
    const widths = Array.from({length: 56}, (_, i) => (rand(i) > 0.7 ? 2.5 : 1.5));
    const gap = 1.5;
    let x = (250 - widths.reduce((sum, w) => sum + w + gap, -gap)) / 2;
    svg.replaceChildren(
      ...widths.map(w => {
        const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        bar.setAttribute('x', x.toFixed(2));
        bar.setAttribute('width', String(w));
        bar.setAttribute('height', '48');
        x += w + gap;
        return bar;
      })
    );
  }

  /** One burst of confetti (CSS only: `.bk-confetti.is-on`), cleared after it falls. */
  function celebrate(box: HTMLElement) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    box.classList.add('is-on');
    window.setTimeout(() => box.classList.remove('is-on'), 6000);
  }
}
