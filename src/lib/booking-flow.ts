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
import {offerNextPage} from './after-booking';
import {startChoices} from './booking-choices';
import {startRepeat} from './booking-repeat';
import type {BookedSet} from './series';
import {type ApprovalRule, needsApproval} from './approval';
import {calendarLinks} from './booking-calendar';
import {isAsked, type RoleWords, sayWith} from './booking-page';
import {forgetLinkValues, prefillForm, takeLinkValues, utmOfValues} from './booking-prefill';
import {type CheckoutResult, openCheckout} from './checkout-session';
import {ticketParts, timeOf, whenText} from './booking-picker';
import {openPicker} from './booking-picker-views';
import {bindMatch} from './booking-ask';
import {bindSteps, forgetStep, keptStep} from './booking-step';
import {offerReminder, openAgain} from './booking-unfinished';
import {couponCode} from './coupons';
import {joinPath, type MyMembership} from './members';
import {bindForm, postJson, type SubmitResult} from './form';
import {attemptKey, forgetAttempt} from './idempotency';
import {type HeldTime, forgetHeld, takeHeld} from './held-time';
import {SLOT, t} from './i18n/page';
import {forgetLinkToken, LINK_CODES, takeLinkToken} from './one-off-link';
import {setPlaceMap} from './place-map';
import {type LengthCost, payLabel} from './prices';
import {rules, type Rule} from './rules';
import {keptAnswer} from './kept-answer';
import {formatDate} from './format';
import {dateTag} from './i18n/dates';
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
export async function me(): Promise<{name: string | null; email: string | null; emailVerified?: boolean} | null> {
  try {
    const res = await siteFetch('/site-api/me', {headers: {accept: 'application/json'}});
    const body = (await res.json()) as {viewer?: {state?: string; name?: string | null; email?: string | null; emailVerified?: boolean}};
    return body.viewer?.state === 'user' ? {name: body.viewer.name ?? null, email: body.viewer.email ?? null, emailVerified: body.viewer.emailVerified === true} : null;
  } catch {
    return null;
  }
}

/**
 * BROWSER: a page that shows no calendar yet (for members, and they aren't one): what its address carries is kept for this tab,
 * so it is still there when they come back.
 */
export function keepForLater(root: HTMLElement): void {
  const slug = root.dataset.slug ?? '';
  if (root.dataset.link === '1') takeLinkToken(slug);
  takeHeld(slug);
  takeLinkValues(slug);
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
  // English takes the owner's words into its sentences; every other language's texts have a place for them (i18n/translate.ts).
  const say = sayWith(root.dataset.words && t.lang === 'en' ? (JSON.parse(root.dataset.words) as RoleWords) : null);
  /** Our sentence with something somebody typed in it: only the sentence takes the owner's words. `text` has `SLOT` in it. */
  const sayWithValue = (text: string, value: string) => say(text).replace(SLOT, () => value);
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
  /** Only for members, in place of the form for whoever isn't one; not in a frame. */
  const join = root.querySelector<HTMLElement>('[data-join]');
  const submit = $<HTMLButtonElement>('button[type="submit"]', form);
  const pickStatus = $('[data-pick-status]', pick);
  const when = $('[data-when]', root);
  let chosen: Slot | null = null;
  let zone = 'UTC';
  let mode: 'guest' | 'user' | null = null;
  let account: {name: string | null; email: string | null; emailVerified?: boolean} | null = null;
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
  // Reloaded, or come back to, at the details step: what was chosen (`booking-step.ts`).
  const kept = new URLSearchParams(framed ? '' : (keptStep() ?? ''));
  // From the waiting list: a time kept for this person already (its email's link). It outlives this page.
  const held: HeldTime | null = framed ? null : takeHeld(slug, kept.get('start'));
  let hold: string | null = held?.token ?? null;
  let holdTimer = 0;
  /** Until when, while it is said on the page. */
  let keptUntil: string | null = null;
  /** The time zone was changed at the details step: the calendar is read again on the way back. */
  let rezoned = false;
  let holding: Promise<void> = Promise.resolve();
  let gatewaysShown = false;
  // A booking paid at the owner's own provider (picked on Settings): its started checkout, kept so pressing
  // the button again re-opens the SAME checkout (the time is held for it) instead of booking again.
  let providerCheckout: {start: string; code: string; ref: string; thanks: string; result: CheckoutResult} | null = null;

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
  if (viaLink && !linkToken) linkFailed(t('link.openAgain'));
  else if (linkToken) {
    void postJson(siteFetch, '/site-api/one-off-links/status', {appointment: slug, token: linkToken}).then(({data}) => {
      const code = typeof data?.error === 'string' ? data.error : '';
      if (LINK_CODES.has(code)) linkFailed(typeof data?.message === 'string' ? say(data.message) : t('link.broken'));
    });
  }

  // The email about a booking they didn't finish: its names and address again.
  if (!framed) void openAgain(form);

  // What the link fills in, and its campaign: read (and taken out of the address) before anything rewrites it.
  const linked = takeLinkValues(slug);

  // `?start=` (and `?duration=`) after signing in: bring the chosen time back, then drop them from the address.
  const params = new URLSearchParams(window.location.search);
  // The sign-in is being refreshed and the page reloads by itself (Base.astro): the chosen time stays where it is until then.
  const refreshing = document.body.dataset.viewer === 'returning';
  /** Reloaded at the details step: it is opened again once its time is read (`onInitial`), in the same place of the history. */
  const returned = kept.has('start') && !params.has('start') && !params.has('time');
  if (!framed && !refreshing && !returned) forgetStep();
  if (returned) {
    for (const [key, value] of kept) if (key !== 'link') params.set(key, value);
  }
  // `?time=`: a time copied into an email. Free, it goes straight to the details; gone, the calendar says so.
  const emailed = params.get('time');
  const initialStart = isoTime(params.get('start') ?? emailed);
  const initialDuration = params.get('duration');
  // What else is ticked above the calendar: other times (a chosen time is let go: it may not fit).
  const choices = startChoices(root, new URLSearchParams(params), () => otherTimes());
  if (!refreshing && (params.has('start') || emailed !== null || initialDuration)) {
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
  const usualCost = () => costs.find(c => c.minutes === chosenDuration()) ?? costs[0];
  // "I have a code" (a service with coupons): the price it opens, as the server said it for that length.
  const codeBox = form.querySelector<HTMLElement>('[data-coupon]');
  const codeInput = codeBox?.querySelector('input') ?? null;
  let coupon: {code: string; minutes: number; price: string} | null = null;
  let codeAsked = 0;
  const cost = () => {
    const now = usualCost();
    return now && coupon?.minutes === now.minutes ? {minutes: now.minutes, text: coupon.price, keys: ['coupon']} : now;
  };
  const priceChoice = form.querySelector<HTMLElement>('[data-price-choice]');
  // Paid at the visit: always, or as the client ticks. Null: nothing to pay for this length.
  const payChoice = form.querySelector<HTMLElement>('[data-pay-choice]');
  const payNote = form.querySelector<HTMLElement>('[data-pay-note]');
  // Slots the signed-in client can use for this (`GET /site-api/packages/mine`); one is ticked to start with.
  const packageBox = form.querySelector<HTMLElement>('[data-packages]');
  const packageTitle = packageBox?.querySelector('[data-package-title]');
  const packageWords = packageTitle?.textContent ?? '';
  let packages: {id: number; name: string; left: number; expiresAt: string | null}[] = [];
  /** The one they used up, when none of them can be used. */
  let usedUp: {name: string; nextAt: string | null} | null = null;
  const usedNote = form.querySelector<HTMLElement>('[data-packages-used]');
  /** What they have is known, so the button can say that a payment follows. */
  let slotsRead = false;
  /** What they have is being read for the first time: the button names no payment yet. */
  let reading = false;
  /** Their slots couldn't be read as they booked: they check again, or say they pay. */
  let unread = false;
  /** Subscriptions that end before a time they chose (`package_ends`): from which time on their slots aren't offered. */
  const endsBy = new Map<number, string>();
  // What their membership includes here (`GET /site-api/member-booking/mine`): ticked before any package. Null: nothing.
  let included: {left: number | null} | null = null;
  const memberOffer = () => (cost()?.keys.length && included && included.left !== 0 ? included : null);
  const usesMember = () => Boolean(memberOffer()) && packageBox?.querySelector<HTMLInputElement>('input:checked')?.value === 'member';
  // A month's slots are used in that month, for a time on any later day too.
  const monthOver = (p: (typeof packages)[number]) => p.expiresAt !== null && Date.parse(p.expiresAt) <= Date.now();
  const usable = () => (cost()?.keys.length ? packages.filter(p => !monthOver(p) && !(chosen && endsBy.has(p.id) && Date.parse(chosen.start) >= Date.parse(endsBy.get(p.id)!))) : []);
  const usedPackage = (): number | null => {
    const id = Number(packageBox?.querySelector<HTMLInputElement>('input:checked')?.value);
    return usable().some(p => p.id === id) ? id : null;
  };
  const payAt = (): 'ONLINE' | 'LOCATION' | null => {
    if (!cost()?.keys.length || usedPackage() || usesMember()) return null;
    if (form.dataset.pay === 'CHOICE') return payChoice?.querySelector<HTMLInputElement>('input:checked')?.value === 'LOCATION' ? 'LOCATION' : 'ONLINE';
    return form.dataset.pay === 'LOCATION' ? 'LOCATION' : 'ONLINE';
  };
  const showCost = () => {
    const now = cost();
    if (!now) return;
    // Until a length is chosen by hand the page keeps "From …".
    if (durationInputs.length || codeAsked) for (const el of document.querySelectorAll('[data-price-text]')) el.textContent = now.text;
    showPay();
  };
  /** The button, and the ways to pay online, follow where they pay. */
  const showPay = () => {
    const now = cost();
    const visit = usedPackage() !== null || usesMember();
    if (priceChoice) priceChoice.hidden = visit || (now?.keys.length ?? 0) < 2;
    for (const el of [payChoice, payNote, codeBox]) if (el) el.hidden = visit || !now?.keys.length;
    if (now && !submit.disabled) submit.textContent = packageBox?.querySelector<HTMLInputElement>('input:checked')?.value === 'check' ? t('package.check') : paid && approval === 'ALWAYS' ? t('book.request') : payLabel(now, reading || payAt() !== 'ONLINE', t);
    $('[data-gateways]', form).hidden = !gatewaysShown || payAt() !== 'ONLINE';
    // With a slot or a membership it is only asked for: no link to pay follows.
    const note = form.querySelector<HTMLElement>('[data-request-note]');
    if (note && paid && approval === 'ALWAYS') note.textContent = (visit ? note.dataset.covered : note.dataset.pays) ?? '';
  };
  payChoice?.addEventListener('change', showPay);
  packageBox?.addEventListener('change', showPay);
  /** The slots they can use for the chosen time, the first ones ticked, and paying as usual after them. */
  const showPackages = () => {
    if (!packageBox) return;
    const before = packageBox.querySelector<HTMLInputElement>('input:checked')?.value;
    const list = usable();
    const member = memberOffer();
    const asks = unread && !list.length && !member;
    packageBox.hidden = !list.length && !member && !asks;
    packageTitle!.textContent = member ? t('member.title') : asks ? t('package.unread') : packageWords;
    if (usedNote) {
      usedNote.hidden = !usedUp || !cost()?.keys.length || !packageBox.hidden;
      usedNote.textContent = !usedUp ? '' : usedUp.nextAt ? t('package.usedNext', {name: usedUp.name, date: formatDate(usedUp.nextAt, dateTag(t))}) : t('package.used', {name: usedUp.name});
    }
    const options = [
      ...(member ? [{value: 'member', text: member.left === null ? t('member.use') : t('member.useLeft', {count: member.left})}] : []),
      ...(asks ? [{value: 'check', text: t('package.check')}] : []),
      ...list.map(p => ({value: String(p.id), text: t('package.use', {name: p.name, count: p.left})})),
    ];
    packageBox.querySelector('[data-package-list]')!.replaceChildren(
      ...(options.length ? [...options, {value: '', text: t('package.pay')}] : []).map((o, i, all) => {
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
  /** What they typed in the open field; '' = no code. */
  const typedCode = () => (codeBox && !codeBox.hidden && codeInput && !codeInput.closest<HTMLElement>('.field')!.hidden ? couponCode(codeInput.value) : '');
  const sayCode = (message: string, wrong = false) => {
    const note = $('[data-coupon-note]', codeBox!);
    note.textContent = message;
    note.hidden = !message;
    note.className = wrong ? 'field-error' : 'field-hint';
    if (wrong) codeInput!.setAttribute('aria-invalid', 'true');
    else codeInput!.removeAttribute('aria-invalid');
  };
  /** Asks what the typed code costs at the chosen length; true = that price is on the page now (or there is no code). */
  const useCode = async (): Promise<boolean> => {
    const turn = ++codeAsked;
    const code = typedCode();
    const minutes = usualCost()?.minutes;
    coupon = null;
    showCost();
    sayCode('');
    if (!code || !minutes) return true;
    const {data, result} = await postJson(siteFetch, '/site-api/coupons/check', {appointment: slug, duration: minutes, code});
    if (turn !== codeAsked) return false;
    if (typeof data?.price !== 'string') {
      sayCode((!result.ok && (result.fields?.coupon ?? result.message)) || '', true);
      return false;
    }
    coupon = {code, minutes, price: data.price};
    sayCode(t('coupon.on', {price: data.price}));
    showCost();
    return true;
  };
  codeBox?.querySelector('[data-coupon-open]')?.addEventListener('click', event => {
    const button = event.currentTarget as HTMLButtonElement;
    codeInput!.closest<HTMLElement>('.field')!.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.hidden = true;
    codeInput!.focus();
  });
  codeBox?.querySelector('[data-coupon-use]')?.addEventListener('click', () => void useCode());
  codeInput?.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    // Their code, not the whole form.
    event.preventDefault();
    void useCode();
  });
  codeInput?.addEventListener('input', () => {
    // Another code than the one the price is for: the usual price again until it is checked.
    codeAsked++;
    coupon = null;
    sayCode('');
    showCost();
  });
  /** What this account has, read in good time; null = no answer. Signed out meanwhile: they have nothing, and booking says so. */
  const readMine = async <T extends object>(path: string): Promise<Partial<T> | null> => {
    const res = await siteFetch(`${path}?appointment=${encodeURIComponent(slug)}`, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(10_000)}).catch(() => null);
    return res?.status === 401 ? {} : res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
  };
  const covers = keptAnswer(async () => {
    const [slots, member] = await Promise.all([
      readMine<{usable: typeof packages; used: typeof usedUp}>('/site-api/packages/mine'),
      root.dataset.memberFree ? readMine<MyMembership>('/site-api/member-booking/mine') : {included: null},
    ]);
    // Not known isn't none: what was read before stays.
    slotsRead = Boolean(slots && member);
    if (slots) [packages, usedUp] = [slots.usable ?? [], slots.used ?? null];
    if (member) included = member.included ?? null;
    return Boolean(slots && member);
  });
  /** `again`: they changed meanwhile. */
  const askPackages = async (again = packages.some(monthOver)) => {
    if (!packageBox) return;
    reading = !slotsRead;
    if (reading) showPay();
    // No answer: said at once, where there is something to pay.
    unread = !(await covers.ask(again)) && Boolean(cost()?.keys.length);
    reading = false;
    showPackages();
  };
  /** Before they are sent to pay: true = what they have is known (asked again when it wasn't), or they said they pay; 'look' = they only asked to see it. */
  const slotsKnown = async (): Promise<boolean | 'look'> => {
    if (!packageBox || !cost()?.keys.length || packageBox.querySelector<HTMLInputElement>('input:checked')?.value === '') return true;
    const looking = packageBox.querySelector<HTMLInputElement>('input:checked')?.value === 'check';
    // Left open into a new month: that one has slots of its own.
    if (packages.some(monthOver)) await covers.ask(true);
    unread = !(await covers.sure());
    showPackages();
    return !unread && (looking ? 'look' : true);
  };
  // Several locations: the one ticked; the only one otherwise. "The host calls you" shows the number field.
  const placeCount = Number(root.dataset.places) || 1;
  const phoneField = root.querySelector<HTMLElement>('[data-phone-field]');
  const chosenPlace = (): HTMLInputElement | null => form.querySelector<HTMLInputElement>('input[name="location"]:checked');
  const phoneNeeded = () => Boolean(phoneField && (placeCount === 1 || chosenPlace()?.dataset.kind === 'PHONE_INVITEE'));
  // "Text me a reminder": to the number they are called on, else to one they give for it.
  const textMe = form.querySelector<HTMLInputElement>('input[name="textMe"]');
  const textField = form.querySelector<HTMLElement>('[data-text-field]');
  const showTextField = () => {
    if (textField) textField.hidden = !textMe?.checked || phoneNeeded();
  };
  textMe?.addEventListener('change', showTextField);
  for (const input of form.querySelectorAll<HTMLInputElement>('input[name="location"]')) {
    input.addEventListener('change', () => {
      if (phoneField) phoneField.hidden = !phoneNeeded();
      showTextField();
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
  showQuestions();
  form.addEventListener('change', showQuestions);

  // The question that picks who they can meet, above the calendar.
  const picking = bindMatch(root, inForm => {
    others = [];
    if (inForm && !details.hidden) return timeGone(t('match.changed'));
    letGo();
    picker?.reload();
  });
  picking.sync(true);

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
    for (const a of root.querySelectorAll<HTMLAnchorElement>('[data-join-link]')) a.href = joinPath((root.dataset.plans ?? '').split(',').filter(Boolean), returnPath());
  };

  const showStep = (step: HTMLElement) => {
    for (const s of [pick, details]) s.hidden = s !== step;
    if (step === details) {
      pickStatus.hidden = true;
      steps?.enter(new URL(returnPath(), window.location.href).search);
    } else steps?.leave();
  };

  const showWhen = (slot: Slot) => {
    $('[data-when-text]', when).textContent = whenText(slot.start, slot.end, zone);
    $('[data-when-tz]', when).textContent = zone.replaceAll('_', ' ');
  };

  function onSelect(slot: Slot | null, tz: string) {
    zone = tz;
    // The time zone was changed beside the form: the time stays theirs, and everything says it in the new one.
    if (!details.hidden && chosen) {
      rezoned = true;
      showWhen(chosen);
      showOffers();
      if (keptUntil) holdNote.textContent = t('hold.until', {time: timeOf(keptUntil, zone)});
      repeat.show(chosen.start, zone, durationInputs.length ? chosenDuration() : null);
      return;
    }
    if (slot) pickStatus.hidden = true;
    // Another time to offer: the one chosen first stays.
    if (adding) return;
    chosen = slot;
    when.hidden = !slot;
    if (slot) showWhen(slot);
    setLinks();
  }

  const picker = openPicker({
    root,
    slug,
    capacity: Number(root.dataset.capacity) || 1,
    layout: root.dataset.layout,
    weekStartsOn: Number(root.dataset.weekStart ?? 1),
    windowDays: Number(root.dataset.window) || 60,
    weekdaysIn: root.dataset.weekdays,
    firstDay: root.dataset.from,
    lastDay: root.dataset.until,
    fixedZone: root.dataset.zone,
    initialStart: held ? null : initialStart,
    linkToken: () => linkToken,
    match: picking.place,
    onInitial(slot) {
      if (returned && !refreshing) {
        if (slot && (!viaLink || linkToken) && !picking.missing()) return void openDetails();
        forgetStep();
      }
      if (emailed === null) {
        if (!slot) timeNote(t('cal.gone'));
      } else if (slot) void openDetails();
      else timeNote(t('time.gone'));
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
  // Inside another website the history is that page's.
  const steps = framed
    ? null
    : bindSteps({
        inDetails: () => !details.hidden && !root.hidden,
        toCalendar,
        toDetails() {
          if (!chosen || root.hidden) return false;
          setAdding(false);
          void openDetails();
          return true;
        },
      });
  // Their kept time isn't in the calendar (it is taken, by them): straight to the details.
  if (held && initialStart) {
    onSelect({start: initialStart, end: new Date(Date.parse(initialStart) + (Number(initialDuration) || Number(root.dataset.minutes)) * 60_000).toISOString()} as Slot, zone);
    void openDetails();
  }
  // Another duration: other times (a chosen time is let go: it may not fit).
  for (const input of durationInputs) {
    input.addEventListener('change', () => {
      $('[data-confirm-duration]', done).textContent = durationText(chosenDuration() ?? 0, t);
      showCost();
      if (typedCode()) void useCode();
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
  const repeat = startRepeat(root, slug, () => {
    showLabel();
    showPolicy();
  }, {match: picking.place});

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
        remove.textContent = t('offer.remove');
        remove.setAttribute('aria-label', t('offer.removeOne', {when: text.textContent}));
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

  /** What the page promises about changing it: nothing once the time chosen (of several visits, the last one) is inside the cutoff. */
  function showPolicy() {
    const policy = form.querySelector<HTMLElement>('[data-change-policy]');
    if (!policy || !chosen) return;
    const last = (repeat.body().repeat as {starts: string[]} | undefined)?.starts.at(-1) ?? chosen.start;
    const late = Date.parse(last) - Number(policy.dataset.cutoff) * 60_000 <= Date.now();
    for (const el of [policy, $('#bk-email-hint', form)]) el.textContent = (late ? el.dataset.late : el.dataset.early) ?? '';
  }

  /** "Send request" when the host answers first (the server decides; this only says so in time). */
  function showLabel() {
    // Paid online but approved first: the page says so as `ALWAYS`; any other priced service is `OFF`.
    if ((paid && approval !== 'ALWAYS') || !chosen || submit.disabled) return;
    const email = mode === 'user' ? (account?.email ?? null) : $<HTMLInputElement>('#bk-email', form).value.trim().toLowerCase();
    // Until an address is typed, nothing says it is a free one.
    const visits = (repeat.body().repeat as {starts: string[]} | undefined)?.starts.length;
    const asks = needsApproval({approval, approvalNoticeMin, paid, approveThenPay: paid}, {start: new Date(chosen.start), now: new Date(), email: email || 'someone@work.example', offers: others.length + 1});
    submit.textContent = asks ? t('book.request') : visits ? t('book.visits', {count: visits}) : choices.services() > 1 ? t('book.services', {count: choices.services()}) : t('book.confirm');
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
      keptUntil = new Date(held.until).toISOString();
      holdNote.textContent = t('hold.until', {time: timeOf(keptUntil, zone)});
      holdNote.hidden = false;
      return;
    }
    // Another time than the one kept from the waiting list: that one stays theirs meanwhile.
    if (hold === held?.token) hold = null;
    if (!holdMin || !mode) return;
    void queueHold(async () => {
      const {data} = await post(framed, '/hold', {appointment: slug, start: slot.start, duration: durationInputs.length ? chosenDuration() : null, match: picking.place(), ...choices.body(), hold, ...(linkToken ? {link: linkToken} : {})});
      if (data?.error === 'slot_unavailable' || data?.error === 'no_match' || data?.error === 'membership_ends') {
        hold = null;
        // Chosen another meanwhile, or booked already: nothing to say.
        if (chosen === slot && !details.hidden) timeGone(data.error === 'slot_unavailable' ? t('time.taken') : String(data.message));
        return;
      }
      if (typeof data?.hold !== 'string' || typeof data.until !== 'string') return;
      hold = data.hold;
      const until = data.until;
      keptUntil = until;
      window.clearTimeout(holdTimer);
      holdNote.textContent = t('hold.until', {time: timeOf(until, zone)});
      holdNote.hidden = false;
      // `hold` stays: this clock may be ahead of the server's, which ignores a hold that ran out.
      holdTimer = window.setTimeout(() => {
        keptUntil = null;
        holdNote.textContent = t('hold.over');
      }, Math.max(0, new Date(until).getTime() - Date.now()));
    });
  }
  function letGo() {
    window.clearTimeout(holdTimer);
    keptUntil = null;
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

  /** Signed in with no membership for a service only members book; asked again until they are one. Not known: the server says so when they book. */
  let isMember = false;
  async function isOutside(): Promise<boolean> {
    if (!join || mode !== 'user' || isMember) return false;
    const res = await siteFetch(`/site-api/member-booking/mine?appointment=${encodeURIComponent(slug)}`, {headers: {accept: 'application/json'}}).catch(() => null);
    const mine = res?.ok ? ((await res.json().catch(() => null)) as MyMembership | null) : null;
    isMember = mine?.member === true;
    return mine?.member === false;
  }

  async function openDetails() {
    if (!mode) {
      const viewer = framed ? null : ((await me()) ?? (root.dataset.signedIn === '1' ? {name: null, email: null} : null));
      if (viewer) {
        account = viewer;
        mode = 'user';
        $('[data-user-name]', root).textContent = viewer.name || t('form.yourAccount');
      } else if (guestAllowed) mode = 'guest';
    }
    const outside = await isOutside();
    // What was wrong was said about the time before.
    const said = form.querySelector<HTMLElement>('[data-form-status]');
    if (said) said.hidden = true;
    showStep(details);
    form.hidden = !mode || outside;
    if (join) join.hidden = !outside;
    if (signin) signin.hidden = Boolean(mode);
    if (outside) {
      setLinks();
      $('#details-title', root).focus();
      return;
    }
    if (mode && !bound) bind(mode);
    showOffers();
    showLabel();
    if (mode === 'user') void askPackages();
    if (chosen) {
      keepTime(chosen);
      showAlone(choices.services() > 1);
      repeat.show(chosen.start, zone, durationInputs.length ? chosenDuration() : null);
      showPolicy();
    }
    $('#details-title', root).focus();
  }

  function toCalendar() {
    letGo();
    showStep(pick);
    picker?.focusSelected();
    if (!rezoned) return;
    // Once their own time is let go, so it is in the list.
    rezoned = false;
    void holding.then(() => picker?.refresh());
  }
  $('[data-back]', root).addEventListener('click', toCalendar);

  function checkboxRule(input: HTMLInputElement, required: boolean): Rule {
    return () => (required && !input.checked ? t('form.tick') : null);
  }

  function bind(as: 'guest' | 'user') {
    bound = true;
    for (const el of root.querySelectorAll<HTMLElement>('[data-bk-guest]')) el.hidden = as !== 'guest';
    $('[data-bk-user]', root).hidden = as !== 'user';
    // Only an address its owner confirmed is written to (routes/unfinished.ts): no tick that does nothing.
    if (as === 'user' && account?.emailVerified) offerReminder(form, slug);
    const max = (n: number) => rules.maxLength(n, t('form.max', {max: n}));
    const fieldRules: Record<string, Rule[]> = {};
    if (as === 'guest') {
      fieldRules.firstName = [rules.required(t('form.firstName')), max(80)];
      fieldRules.lastName = [rules.required(t('form.lastName')), max(80)];
      fieldRules.email = [rules.required(t('form.emailNeeded')), rules.email(t('form.email')), max(254)];
    }
    if (placeCount > 1) fieldRules.location = [rules.required(t('form.place'))];
    if (guestsField) {
      fieldRules.guests = [
        value => {
          const list = guestList(value);
          if (list.length > L.guests) return say(t('form.guestsMax', {max: L.guests}));
          const bad = list.find(g => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(g) || g.length > L.email);
          return bad ? t('form.guestEmail', {email: bad.slice(0, 60)}) : null;
        },
      ];
    }
    if (phoneField) {
      fieldRules.phone = [
        value =>
          !phoneNeeded()
            ? null
            : !value.trim()
              ? t('form.phoneNeeded')
              : normalizePhone(value)
                ? null
                : t('form.phone'),
      ];
    }
    if (textField) {
      // Kept by the browser over a reload: the field follows the tick.
      showTextField();
      fieldRules.textPhone = [value => (textField.hidden ? null : !value.trim() ? t('form.phoneNeeded') : normalizePhone(value) ? null : t('form.phone'))];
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
            t(kind === 'checkboxes' ? 'form.chooseSome' : kind === 'select' || kind === 'radio' ? 'form.chooseOne' : 'form.answer'),
          ),
        );
      }
      if (kind === 'checkboxes' || kind === 'radio' || kind === 'select') {
        fieldRules[name] = list.map(asked);
        continue;
      }
      list.push(max(kind === 'long_text' ? L.answer : kind === 'url' ? L.url : kind === 'email' ? L.email : ANSWER_LINE_MAX));
      if (kind === 'phone') list.push(rules.pattern(PHONE_RE, t('form.anyPhone')));
      if (kind === 'email') list.push(rules.pattern(ANSWER_EMAIL_RE, t('form.anyEmail')));
      if (kind === 'number') list.push(rules.pattern(ANSWER_NUMBER_RE, t('form.number')));
      if (kind === 'date') list.push(rules.pattern(DATE_RE, t('form.date')));
      if (kind === 'url') list.push(rules.pattern(ANSWER_URL_RE, t('form.link')));
      fieldRules[name] = list.map(asked);
    }

    bindForm(form, {
      rules: fieldRules,
      pendingLabel: () => (t(as === 'user' && packageBox?.querySelector<HTMLInputElement>('input:checked')?.value === 'check' ? 'package.checking' : payAt() === 'ONLINE' && approval !== 'ALWAYS' && (as === 'guest' || !packageBox || slotsRead) ? 'book.opening' : approval === 'ALWAYS' ? 'find.sending' : 'book.sending')),
      // The button says the price as it is after the try (a code may have changed it).
      submit: () => book(as).finally(() => window.setTimeout(showPay)),
    });
  }

  async function book(as: 'guest' | 'user'): Promise<SubmitResult> {
    // Its own kept time must be known before it books, or it would stand in its own way.
    await holding;
    const known = as === 'guest' || (await slotsKnown());
    if (!known) return {ok: false, message: t('package.unreadText')};
    // "Check my slots again": shown now; booking is the next press.
    if (known === 'look') return {ok: false};
    // They went back to the calendar while it was asked.
    if (details.hidden) return {ok: false};
    if (!chosen) {
      showStep(pick);
      return {ok: false, message: t('book.timeFirst')};
    }
    const code = usedPackage() || usesMember() ? '' : typedCode();
    if (code && (coupon?.code !== code || coupon.minutes !== usualCost()?.minutes) && !(await useCode())) {
      codeInput!.focus();
      return {ok: false};
    }
    if (providerCheckout && providerCheckout.start === chosen.start && providerCheckout.code === code && !usedPackage() && !usesMember()) return payAtProvider(providerCheckout);
    providerCheckout = null;
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value.trim() ?? '';
    const answers: Record<string, string | boolean | string[]> = {};
    for (const field of questions) if (!field.hidden) answers[field.dataset.question!] = answerOf(field);
    const utm = utmOfValues(linked);
    const duration = durationInputs.length ? chosenDuration() : null;
    const guests = guestsField && !guestsField.hidden ? guestList(value('guests')) : [];
    const place = placeCount > 1 ? Number(chosenPlace()?.value ?? NaN) : 0;
    const phone = phoneNeeded() ? value('phone') : '';
    const texts = textMe?.checked ? {textMe: true, ...(textField!.hidden ? {} : {textPhone: value('textPhone')})} : null;
    const priceKey = priceChoice && !priceChoice.hidden ? form.querySelector<HTMLInputElement>('input[name="priceKey"]:checked')?.value : undefined;
    const pay = payAt();
    const visit = usedPackage();
    const member = usesMember();
    const gateway = pay === 'ONLINE' ? form.querySelector<HTMLInputElement>('input[name="gateway"]:checked')?.value : undefined;
    if (gatewaysShown && pay === 'ONLINE' && !gateway) return {ok: false, message: t('pay.choose')};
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
      ...texts,
      ...(duration ? {duration} : {}),
      ...choices.body(),
      ...(priceKey ? {priceKey} : {}),
      ...(code ? {coupon: code} : {}),
      ...(pay && payChoice ? {payAt: pay} : {}),
      ...(visit ? {package: visit} : {}),
      ...(member ? {member: true} : {}),
      ...(gateway ? {gateway} : {}),
      ...(linkToken ? {link: linkToken} : {}),
      ...(guests.length && !visits.repeat && choices.services() === 1 ? {guests} : {}),
      ...visits,
      ...(utm ? {utm} : {}),
      ...(others.length ? {offers: others.map(o => o.start)} : {}),
      ...(hold ? {hold} : {}),
      ...(form.querySelector<HTMLInputElement>('input[name="news"]')?.checked ? {news: true} : {}),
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
      ...(member ? ['member'] : []),
      ...(code ? [`code-${code}`] : []),
      as === 'guest' ? value('email') : '',
      linkToken ? 'link' : '',
      String(duration ?? ''),
      String(place),
      phone,
      ...(texts ? [`text-${texts.textPhone ?? ''}`] : []),
      guests.join(','),
      others.map(o => o.start).join(','),
      JSON.stringify({...choices.body(), ...visits}),
    ];
    const {res, data, result} = await post(framed, '', body, {'idempotency-key': attemptKey(attempt)});
    // A final answer (anything but "no answer" or a server error) ends this attempt.
    if (res && res.status < 500) forgetAttempt(attempt);
    if (res?.status === 201 && data) {
      // The time is theirs now: nothing is kept beside it, here or for a reload.
      forgetStep();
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
        providerCheckout = {start: body.start, code, ...started};
        return payAtProvider(providerCheckout);
      }
      // Booked: what the link filled in was for this time. (Kept for a paid one until it is paid: they may come back.)
      forgetLinkValues(slug);
      const booking = data.booking as ConfirmedBooking;
      confirmed(booking, as === 'guest' ? value('email') : '', typeof data.redirectUrl === 'string' ? data.redirectUrl : null);
      return {ok: true};
    }
    const refused = typeof data?.error === 'string' ? data.error : '';
    // The code stopped working meanwhile: said under it, with the usual price again.
    if (!result.ok && result.fields?.coupon && codeInput) {
      coupon = null;
      showCost();
      sayCode(result.fields.coupon, true);
      codeInput.focus();
      return {ok: false};
    }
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
    if (refused === 'choose_gateway' && Array.isArray(data?.gateways)) {
      showGateways(data.gateways as {slug: string; name: string}[]);
      return {ok: false, message: t('pay.chooseThen')};
    }
    if (LINK_CODES.has(refused)) {
      linkFailed(result.message ?? t('link.broken'));
      return result;
    }
    if (refused === 'no_match' && !result.ok) {
      timeGone(result.message ?? t('match.nobody'));
      return {ok: false};
    }
    if (refused === 'set_unavailable' && visits.repeat) {
      repeat.refresh();
      return result;
    }
    if (refused === 'slot_unavailable' || refused === 'set_unavailable') {
      timeGone(result.ok ? '' : (result.message ?? t('time.taken')));
      return {ok: false};
    }
    if (refused === 'members_only') {
      // Their membership ended meanwhile: the way to join in place of the form, or the normal price.
      if (join) {
        isMember = false;
        setLinks();
        letGo();
        form.hidden = true;
        join.hidden = false;
        $('#details-title', root).focus();
      } else {
        included = null;
        showPackages();
      }
      return result;
    }
    if (refused === 'package_unavailable' || refused === 'package_ends' || refused === 'membership_unavailable') {
      // Used up, a month that is over, a subscription that ended: what they can still use, or paying as usual.
      if (visit && refused === 'package_ends') endsBy.set(visit, chosen.start);
      await askPackages(true);
      return result;
    }
    if (refused === 'sign_in_required') {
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

  /** Stops watching the payment window opened before. */
  let stopWaiting: (() => void) | null = null;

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
    stopWaiting?.();
    stopWaiting = null;
    try {
      outcome = await openCheckout(c.result, {
        onWindow: (_win, stop) => (stopWaiting = stop),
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
            say(t('pay.failed'));
          } else say(t('pay.closed'));
        },
      });
    } catch (error) {
      return {ok: false, message: error instanceof Error && t.lang === 'en' ? error.message : t('pay.notOpened')};
    }
    if (outcome === 'element') {
      providerCheckout = null;
      return {ok: false, message: t('pay.notHere')};
    }
    if (outcome === 'redirect') return {ok: true};
    return {ok: true, message: t(outcome === 'window' ? 'pay.finishWindow' : 'pay.finish')};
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

  type ConfirmedBooking = {status: BookingStatus; toPay?: string | null; paysAfter?: boolean; fromPackage?: boolean; fromMembership?: boolean; host?: string | null; startsAt: string; endsAt: string; appointment: {durationMin: number}; location: BookingLocation; calendar?: CalendarWords; set?: BookedSet};

  function confirmed(booking: ConfirmedBooking, email: string, redirect: string | null) {
    // The ticket stands beside the panel on the booking page, in it in an embed.
    if (root.contains(done)) for (const step of root.querySelectorAll<HTMLElement>('[data-step]')) step.hidden = true;
    else root.hidden = true;
    done.hidden = false;
    const request = booking.status === 'PENDING_APPROVAL';
    const lede = $('[data-confirm-lede]', done);
    if (request) {
      $('[data-confirm-title]', done).textContent = t('done.requestSent');
      $('[data-confirm-add]', done).hidden = true;
      $('[data-confirm-note]', done).textContent = t('done.requestNote');
      const offered = $('[data-confirm-offers]', done);
      offered.hidden = !others.length;
      offered.textContent = others.map(o => t('done.or', {when: whenText(o.start, o.end, zone)})).join(t('comma'));
    }
    // Booked after its cutoff (of several, the last one's): the link in the email changes nothing any more.
    const note = $('[data-confirm-note]', done);
    if (!request && note.dataset.cutoff && note.dataset.late && Date.parse(booking.set?.visits.at(-1)?.start ?? booking.startsAt) - Number(note.dataset.cutoff) * 60_000 <= Date.now()) note.textContent = note.dataset.late;
    // In full: a typing mistake is seen here, while the page is still open.
    lede.textContent = request
      ? `${sayWithValue(t(others.length ? 'done.requestPick' : 'done.requestLede', {at: SLOT}), email ? t('done.at', {email}) : '')}${booking.paysAfter ? ` ${t('done.requestPay')}` : ''}`
      : email ? `${t('done.sentTo', {email})}${root.dataset.contact ? ` ${t('done.notRight')}` : ''}` : t('done.sent');
    if (booking.fromPackage) for (const el of done.querySelectorAll('[data-price-text]')) el.textContent = t('package.paid');
    if (booking.fromMembership) for (const el of done.querySelectorAll('[data-price-text]')) el.textContent = t('member.included');
    if (booking.toPay) for (const el of done.querySelectorAll('[data-price-text]')) el.textContent = t('pay.atLocation', {amount: booking.toPay});
    // Whose turn it was, on a service several people share.
    if (booking.host) {
      $('[data-confirm-host-name]', done).textContent = booking.host;
      $('[data-confirm-host]', done).hidden = false;
    }
    const ticket = ticketParts(booking.startsAt, booking.endsAt, zone);
    $('[data-confirm-when]', done).textContent = t('when.ticket', ticket);
    $('[data-confirm-tz]', done).textContent = zone.replaceAll('_', ' ');
    if (booking.set) showSet(booking.set);
    drawBarcode($<SVGSVGElement>('[data-barcode]', done), `${slug}|${booking.startsAt}`);
    if (!request) celebrate($('[data-confetti]', done));
    $('[data-confirm-duration]', done).textContent = durationText(booking.appointment.durationMin, t);
    // Where: the one chosen (the host's link once confirmed; the invitee's own number masked).
    const place = booking.location;
    const where = $('[data-confirm-where]', done);
    const meeting = place.kind === 'LINK' && place.value && /^https:\/\//.test(place.value) ? place.value : null;
    if (meeting) {
      const link = document.createElement('a');
      link.href = meeting;
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      link.textContent = t('where.join');
      where.replaceChildren(link);
    } else {
      where.textContent =
        place.kind === 'IN_PERSON'
          ? place.value || t('where.inPerson')
          : place.kind === 'PHONE_HOST'
            ? place.value || !request
              ? sayWithValue(t('where.callHost', {number: SLOT}), place.value ?? t('where.numberInEmail'))
              : t('where.phoneCall')
            : place.kind === 'PHONE_INVITEE'
              ? place.value
                ? sayWithValue(t('where.hostCallsOn', {number: SLOT}), place.value)
                : say(t('where.hostCalls'))
              : request
                ? t('where.linkLater')
                : t('where.linkInEmail');
    }
    setPlaceMap(done.querySelector('[data-place-map]'), place);
    const links = calendarLinks({
      title: booking.calendar?.title ?? root.dataset.title ?? t('cal.fileTitle'),
      start: booking.startsAt,
      end: booking.endsAt,
      location:
        meeting ??
        (place.kind === 'IN_PERSON'
          ? (place.value ?? t('where.inPerson'))
          : place.kind === 'PHONE_HOST'
            ? t('where.phone', {number: place.value ?? ''})
            : place.kind === 'PHONE_INVITEE'
              ? t('where.phoneCall')
              : t('where.online')),
      details: [booking.calendar?.text, booking.host ? t('done.with', {host: booking.host}) : ''].filter(Boolean).join('\n\n'),
    }, booking.set?.kind === 'SERIES' ? booking.set.visits : undefined);
    $<HTMLAnchorElement>('[data-cal-google]', done).href = links.google;
    $<HTMLAnchorElement>('[data-cal-outlook]', done).href = links.outlook;
    $<HTMLAnchorElement>('[data-cal-ics]', done).href = links.ics;
    $('[data-confirm]', done).focus();
    if (redirect) offerNextPage($('[data-redirect]', done), redirect, framed ? '_top' : undefined);
  }

  /** Booked in one go: every one of them on the ticket, once. A repeat's calendar file has them all; Google and Outlook take one at a time. */
  function showSet({kind, visits}: BookedSet) {
    $('[data-confirm-title]', done).textContent = kind === 'SERIES' ? t('done.bookedTimes', {count: visits.length}) : t('done.booked');
    const list = $('[data-confirm-visits]', done);
    list.replaceChildren(
      ...visits.map(visit => {
        const item = document.createElement('li');
        item.textContent = kind === 'CHAIN' ? t('done.visit', {title: visit.title, when: whenText(visit.start, visit.end, zone)}) : whenText(visit.start, visit.end, zone);
        return item;
      })
    );
    list.hidden = false;
    $('[data-confirm-when]', done).hidden = true;
    if (kind === 'CHAIN') $('[data-confirm-add]', done).hidden = true;
    for (const one of done.querySelectorAll<HTMLElement>('[data-cal-google], [data-cal-outlook]')) one.hidden = true;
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
