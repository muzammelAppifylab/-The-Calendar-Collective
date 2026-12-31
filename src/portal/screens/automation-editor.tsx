import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {
  answersIn,
  answerTag,
  AUTOMATION_LIMITS as L,
  type AutomationRule,
  bringsBack,
  type Condition,
  describeConditions,
  describeWhen,
  isReadyText,
  OFFSET_LABELS,
  OFFSET_UNITS,
  offsetUnit,
  parseConditions,
  readyText,
  type Recipient,
  standardText,
  templateProblem,
  type Trigger,
  TRIGGER_LABELS,
  TRIGGERS,
  VARIABLES,
} from '../../lib/automations';
import {type BuiltInSwitch, secondEmail} from '../../lib/built-in-emails';
import {type Lang, languageOf, offered} from '../../lib/i18n/languages';
import {englishName, type OwnTexts} from '../../lib/own-texts';
import {ApiError} from '../api';
import {type AutomationDraft, type AutomationPayload, bookingApi, type ContactAutomationPayload} from '../booking-api';
import {bookingSettingsQuery} from '../queries';
import {type Choices, namesFrom, OnlyIf} from './automation-conditions';
import {ContactActionFields, draftOf, readDraft} from './automation-contact';
import {ItemForm} from './contact-setup';
import {InsertTag, useInsertTag} from './insert-tag';
import {AddressPicker} from './notice-addresses';
import {OtherLanguages} from './other-languages';
import {PreviewAndTest} from './preview-and-test';
import {Button, Drawer, ErrorNote, Field, Notice, RadioCards, ReadOnlyBadge, ReadOnlyFields, rules, Select, Switch, useConfirm, useForm, useToast} from '../ui';

const RECIPIENT_LABELS: Record<Recipient, string> = {guest: 'The client', host: 'The host (every host of a group meeting)', address: 'A shared address, like the front desk'};

/** `offsetMin` is typed in the unit beside it (`unit`: its minutes). */
type Values = {trigger: string; offsetMin: string; unit: string; recipient: string; subject: string; body: string; answerFallback: string};

/** An hour before or after a visit; at once for the rest. */
const usualOffset = (trigger: Trigger) => (trigger === 'before_start' || trigger === 'ended' ? 60 : 0);
const offsetOf = (minutes: number) => ({offsetMin: String(minutes / offsetUnit(minutes)), unit: String(offsetUnit(minutes))});
const startFrom = (trigger: Trigger, recipient: Recipient, minutes = usualOffset(trigger)): Values => ({trigger, recipient, ...offsetOf(minutes), ...readyText(trigger, recipient), answerFallback: ''});
const EMPTY = startFrom('before_start', 'guest');

/** Under a text of ours that nobody rewrote. */
const OURS = 'Empty: our own words, already in their language.';

// Answers are checked against the service's questions on saving (`questionProblem`).
const tags = (value: string) => templateProblem(value, new Set(answersIn(value)));

/** An email that is saved, for "Send me a test" of the list. */
export const savedDraft = ({subject, body, recipient, answerFallback, askAttending, askRating, conditions, texts}: AutomationRule): AutomationDraft => ({subject, body, recipient, answerFallback, askAttending, askRating, conditions, ...(texts ? {texts} : {})});

/** What a new email starts from: nothing, or the reminder it follows up. */
export type Start = Pick<AutomationRule, 'trigger' | 'offsetMin' | 'recipient' | 'conditions'> | null;

/** The second reminder of two: to who hasn't said they are coming. */
export const followUp = (rule: AutomationRule): Start =>
  rule.trigger === 'before_start' ? {trigger: 'before_start', offsetMin: Math.max(L.beforeStartMin, Math.min(180, Math.floor(rule.offsetMin / 2))), recipient: 'guest', conditions: [{kind: 'not_coming'}]} : null;

const RULES = {
  subject: [rules.required('Write a subject.'), rules.maxLength(L.subject, `At most ${L.subject} characters.`), tags],
  body: [rules.required('Write the email.'), rules.maxLength(L.body, `At most ${L.body} characters.`), tags],
  offsetMin: [rules.wholeNumber('Give a whole number, like 2.')],
};

/** The offset's own check (it depends on the trigger); `minutes`: NaN when it is no number. */
function offsetError(trigger: Trigger, minutes: number): string | undefined {
  if (trigger === 'at_start') return undefined;
  if (Number.isNaN(minutes)) return 'Give a whole number, like 2.';
  if (minutes > L.offsetMin.max) return 'At most 30 days.';
  if (trigger === 'before_start' && minutes < L.beforeStartMin) return `Send it at least ${L.beforeStartMin} minutes before the start.`;
  return undefined;
}

/** One email of the owner's: when, to whom, only if, and what. */
export function RuleDrawer({
  open,
  editing,
  start,
  appointmentId,
  choices,
  switches,
  mayUseAddress,
  mayChangeContacts,
  onClose,
  readOnly,
}: {
  open: boolean;
  editing: AutomationRule | null;
  start: Start;
  appointmentId: number | null;
  choices: Choices;
  /** Which built-in emails with a switch are on, to say when this would be a second one. */
  switches: Record<BuiltInSwitch, boolean>;
  /** A fixed address: only somebody who manages every service. */
  mayUseAddress: boolean;
  /** A change to the client's contact instead of an email: only somebody who manages those contacts. */
  mayChangeContacts: boolean;
  onClose: () => void;
  /** Shown, never saved or previewed (`seeSetup` only). */
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const form = useForm<Values>(EMPTY, RULES);
  const [active, setActive] = useState(true);
  const [ask, setAsk] = useState(false);
  // In other languages; undefined = none, and nothing about them is sent.
  const [texts, setTexts] = useState<OwnTexts | undefined>(undefined);
  const [tried, setTried] = useState(false);
  const [conditions, setConditions] = useState<Condition[]>([]);
  const [addressId, setAddressId] = useState<number | null>(null);
  const [acts, setActs] = useState(false);
  const [draft, setDraft] = useState(() => draftOf());
  const [addingList, setAddingList] = useState(false);
  // Which of the languages clients read is previewed and tested: their first until another is picked.
  const langs = offered(useQuery(bookingSettingsQuery).data?.settings);
  const [language, setLanguage] = useState<Lang | null>(null);
  const v = form.values;
  const trigger = v.trigger as Trigger;

  useEffect(() => {
    if (!open) return;
    setTried(false);
    save.reset();
    setAddingList(false);
    setLanguage(null);
    forget();
    setActs(Boolean(editing?.action));
    setDraft(draftOf(editing?.action));
    if (editing) {
      form.reset({trigger: editing.trigger, ...offsetOf(editing.offsetMin), recipient: editing.recipient, subject: editing.subject, body: editing.body, answerFallback: editing.answerFallback});
      setActive(editing.active);
      setAsk(editing.askAttending);
      setTexts(editing.texts);
      setConditions(editing.conditions);
      setAddressId(editing.addressId);
    } else {
      form.reset(start ? startFrom(start.trigger, start.recipient, start.offsetMin) : EMPTY);
      setConditions(start?.conditions ?? []);
      setAddressId(null);
      setActive(true);
      setAsk(false);
      setTexts(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  const parsed = parseConditions(conditions, appointmentId !== null);
  const conditionError = form.error('conditions' as never) ?? (tried && 'error' in parsed ? parsed.error : undefined);
  const toAddress = v.recipient === 'address';
  const addressError = form.error('addressId' as never) ?? (tried && toAddress && addressId === null ? 'Choose an address.' : undefined);
  const change = readDraft(draft);
  const asked = answersIn([v.subject, v.body, ...Object.values(texts ?? {}).flatMap(by => Object.values(by))].join('\n'));
  const {insert, used, forget} = useInsertTag(form);
  const recipient = v.recipient as Recipient;
  const minutes = trigger === 'at_start' ? 0 : /^\d+$/.test(v.offsetMin.trim()) ? Number(v.offsetMin) * Number(v.unit) : NaN;
  /** Our words, and our time, change with the moment and the reader; what somebody typed stays. */
  const pick = (next: {trigger?: Trigger; recipient?: Recipient}) => {
    const [ours, theirs] = [startFrom(trigger, recipient), startFrom(next.trigger ?? trigger, next.recipient ?? recipient)];
    for (const key of ['subject', 'body'] as const) if (!v[key].trim() || v[key] === ours[key]) form.set(key, theirs[key]);
    if (next.trigger) {
      form.set('trigger', next.trigger);
      if (next.trigger === 'at_start' || (v.offsetMin === ours.offsetMin && v.unit === ours.unit)) {
        form.set('offsetMin', theirs.offsetMin);
        form.set('unit', theirs.unit);
      }
    }
    if (next.recipient) form.set('recipient', next.recipient);
  };
  const isOurs = (key: 'subject' | 'body') => isReadyText(key, v[key]);
  const standard = editing && standardText({...editing, recipient, subject: v.subject, body: v.body});
  /** Asks first when words go that Cancel wouldn't bring back in this form: typed since it was saved, or in other languages. */
  const backToStandard = async () => {
    if (!editing || !standard) return;
    const parts = ['subject', 'body'] as const;
    const translated = parts.some(key => Object.values(texts?.[key] ?? {}).some(Boolean));
    const typedNow = parts.some(key => v[key].trim() && v[key] !== editing[key] && v[key] !== standard[key]);
    if (
      (translated || typedNow) &&
      !(await confirm({
        title: 'Go back to the standard text?',
        body: `The subject and the email you wrote are replaced${translated ? ', in other languages too' : ''}. Nothing changes for clients until you save.`,
        confirmLabel: 'Use the standard text',
      }))
    )
      return;
    for (const key of parts) form.set(key, standard[key]);
    // Sent empty, they are taken out: clients read ours in their own language again.
    if (translated) setTexts({...texts, subject: {}, body: {}});
  };
  const second = secondEmail({trigger, recipient, offsetMin: minutes || 0}, switches);

  /** Only a client's email before the start can ask. */
  const canAsk = trigger === 'before_start' && v.recipient === 'guest';
  const offsetMessage = form.error('offsetMin') ?? (tried ? offsetError(trigger, minutes) : undefined);

  const save = useMutation({
    mutationFn: (body: AutomationPayload | ContactAutomationPayload) =>
      editing ? bookingApi.updateAutomation(editing.id, body) : bookingApi.createAutomation({...body, appointmentId, trigger}),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['automations']});
      toast.success(acts ? (editing ? 'Automation saved.' : 'Automation added. It applies to bookings made or changed from now on.') : editing ? 'Email saved.' : 'Email added. It applies to bookings made or changed from now on.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  const asks = (canAsk && ask) || Boolean(editing?.askRating);
  const typed: AutomationDraft = {
    subject: v.subject.trim(),
    body: v.body.trim(),
    recipient,
    answerFallback: v.answerFallback.trim(),
    askAttending: canAsk && ask,
    askRating: Boolean(editing?.askRating),
    conditions,
    ...(texts ? {texts} : {}),
    ...(recipient === 'guest' && language && langs.includes(language) ? {language} : {}),
  };

  const submit = form.submit(values => {
    setTried(true);
    if (offsetError(trigger, minutes) || 'error' in parsed || (toAddress && addressId === null)) return;
    save.mutate({
      offsetMin: minutes,
      recipient: values.recipient as Recipient,
      subject: values.subject.trim(),
      body: values.body.trim(),
      active,
      askAttending: canAsk && ask,
      addressId: toAddress ? addressId : null,
      conditions: parsed.conditions,
      answerFallback: values.answerFallback.trim(),
      ...(texts ? {texts} : {}),
    });
  });

  /** Nothing of the email is checked or sent. */
  const submitChange = () => {
    if (offsetError(trigger, minutes) || 'error' in parsed || 'fields' in change) return;
    save.mutate({offsetMin: minutes, active, conditions: parsed.conditions, action: change.action});
  };
  const changeErrors = {...(save.error instanceof ApiError ? save.error.fields : {}), ...(tried && 'fields' in change ? change.fields : {})};
  const one = acts ? 'automation' : 'email';

  const close = () => {
    if (!save.isPending) onClose();
  };
  const otherError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);
  const offsetLabel = OFFSET_LABELS[trigger];

  return (
    <>
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title={readOnly ? (acts ? 'Automation' : 'Booking email') : editing ? `Edit ${one}` : `New ${one}`}
      description={
        readOnly
          ? `You can see this ${one} but not change it.`
          : acts
          ? 'A change each booking makes to its client in Contacts, at the moment you choose. Bookings made or changed from now on follow it.'
          : 'An email each booking sends at the moment you choose. Bookings made or changed from now on follow it.'
      }
      onSubmit={event => {
        if (readOnly) return event.preventDefault();
        setTried(true);
        if (!acts) return submit(event);
        event.preventDefault();
        submitChange();
      }}
      footer={
        readOnly ? (
          <>
            <ReadOnlyBadge />
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
              {editing ? `Save ${one}` : `Add ${one}`}
            </Button>
          </>
        )
      }>
      <ReadOnlyFields readOnly={readOnly}>
        <div className="form-stack">
          {!editing && !start && mayChangeContacts && (
            <RadioCards
              legend="What it does"
              name="automation-does"
              value={acts ? 'contact' : 'message'}
              onChange={next => {
                setActs(next === 'contact');
                setTried(false);
                save.reset();
              }}
              options={[
                {value: 'message', title: 'Send a message', description: 'An email to the client or the host.'},
                {value: 'contact', title: 'Change the contact', description: 'A list, a reminder for the host, or a deal.'},
              ]}
            />
          )}
          <Field id="f-trigger" label="When" hint={[trigger === 'approved' && 'Where the client pays after your yes, this runs once they have paid.', editing && `Fixed once made: add a new ${one} for another moment.`].filter(Boolean).join(' ') || undefined}>
            <Select
              {...form.field('trigger')}
              onChange={event => pick({trigger: event.target.value as Trigger})}
              disabled={Boolean(editing)}
              options={TRIGGERS.map(t => ({value: t, label: TRIGGER_LABELS[t]}))}
            />
          </Field>
          {offsetLabel && (
            <Field id="f-offsetMin" label={offsetLabel} error={offsetMessage} hint={trigger === 'before_start' ? undefined : 'Write 0 for right away.'}>
              <span className="input-with-unit">
                <input {...form.field('offsetMin')} inputMode="numeric" autoComplete="off" maxLength={5} />
                <Select {...form.field('unit')} aria-label="Minutes, hours or days" options={OFFSET_UNITS.map(u => ({value: String(u.minutes), label: u.label}))} />
              </span>
            </Field>
          )}
          {acts ? (
            <>
              <OnlyIf acts value={conditions} onChange={setConditions} choices={choices} error={conditionError} />
              <ContactActionFields value={draft} onChange={setDraft} errors={changeErrors} onNewList={() => setAddingList(true)} />
              <Switch label="On" description="Off: it changes nothing more, for bookings it was waiting for too." checked={active} onChange={setActive} />
            </>
          ) : (
            <>
          <Field id="f-recipient" label="To" hint={editing?.askRating ? 'Always the client: it has a “Rate your appointment” button. Turn ratings on or off in Booking settings.' : undefined}>
            <Select
              {...form.field('recipient')}
              onChange={event => pick({recipient: event.target.value as Recipient})}
              disabled={editing?.askRating}
              options={(['guest', 'host', ...(mayUseAddress || toAddress ? (['address'] as const) : [])] as const).map(r => ({value: r, label: RECIPIENT_LABELS[r]}))}
            />
          </Field>
          {toAddress && <AddressPicker value={addressId} onChange={setAddressId} error={addressError} readOnly={readOnly} />}
          <p className="field-hint automation-sentence">
            Sent {(offsetError(trigger, minutes) ? TRIGGER_LABELS[trigger] : describeWhen({trigger, offsetMin: minutes})).replace(/^./, ch => ch.toLowerCase())}
            {'error' in parsed || !parsed.conditions.length ? '' : `, ${describeConditions(parsed.conditions, namesFrom(choices))}`}.
          </p>
          {second && !readOnly && (
            <Notice tone="warning" title="They would get two emails">
              The built-in {second} goes to {recipient === 'guest' ? 'the client' : 'the host'} at the same moment. Keep this one for what ours doesn’t say, or send it later.
            </Notice>
          )}
          <OnlyIf value={conditions} onChange={setConditions} choices={choices} error={conditionError} />
          {bringsBack({recipient: v.recipient, conditions}) && (
            <Notice tone="info" title="Only to clients who said yes to your news">
              An email that brings people back counts as news. Clients say yes on the booking form: see Emails › News.
            </Notice>
          )}
          {!readOnly && <InsertTag tags={[...VARIABLES, ...choices.questions.map(q => ({name: answerTag(q.id), label: `Answer: ${q.label}`}))]} onInsert={insert} />}
          <Field id="f-subject" label="Subject" error={form.error('subject')}>
            <input {...form.field('subject')} {...used('subject')} autoComplete="off" />
          </Field>
          <Field id="f-body" label="Email" error={form.error('body')} hint="Plain text: a blank line starts a new paragraph.">
            <textarea {...form.field('body')} {...used('body')} rows={8} />
          </Field>
          {standard && !readOnly && (
            <div>
              <Button size="sm" variant="secondary" onClick={() => void backToStandard()}>
                Back to the standard text
              </Button>
            </div>
          )}
          {canAsk && (
            <Switch
              label="Ask if they are coming"
              description="Adds a “Yes, I’m coming” button. You see on the booking who pressed it."
              checked={ask}
              onChange={setAsk}
            />
          )}
          {asked.length > 0 && (
            <Field id="f-answerFallback" label="When they didn’t answer" optional error={form.error('answerFallback')} hint="Written in place of the missing answer. Empty: nothing.">
              <input {...form.field('answerFallback')} maxLength={L.answerFallback} placeholder="not given" autoComplete="off" />
            </Field>
          )}
          {v.recipient === 'guest' && (
            <OtherLanguages
              alone
              readOnly={readOnly}
              errors={save.error instanceof ApiError ? save.error.fields : undefined}
              parts={[
                {
                  texts,
                  onChange: setTexts,
                  fields: [
                    {field: 'subject', label: 'Subject', typed: v.subject, max: L.subject, hint: isOurs('subject') ? OURS : undefined},
                    {field: 'body', label: 'Email', typed: v.body, max: L.body, long: true, hint: isOurs('body') ? OURS : undefined},
                    ...(asked.length ? [{field: 'answerFallback', label: 'When they didn’t answer', typed: v.answerFallback, max: L.answerFallback}] : []),
                  ],
                },
              ]}
            />
          )}
          <Switch label="On" description="Off: nothing more is sent for it, and emails it had planned are cancelled." checked={active} onChange={setActive} />
          {!readOnly && (
            <>
              {recipient === 'guest' && langs.length > 1 && (
                <Field id="f-test-language" label="Language of the preview and the test" hint="Each client reads it in their own.">
                  <Select
                    id="f-test-language"
                    data-view-only
                    aria-describedby="f-test-language-hint"
                    value={language && langs.includes(language) ? language : langs[0]}
                    onChange={event => setLanguage(event.target.value as Lang)}
                    options={langs.map(l => ({value: l, label: `${englishName(l)} (${languageOf(l).name})`}))}
                  />
                </Field>
              )}
              <PreviewAndTest
                draft={typed}
                onPreview={bookingApi.previewAutomation}
                onTest={bookingApi.testAutomation}
                label="Preview with sample values"
                note={asks ? 'Its button opens your site’s home page: a test has no booking to answer about.' : undefined}
              />
            </>
          )}
            </>
          )}
          {otherError && <ErrorNote error={save.error!} title="Not saved" />}
        </div>
      </ReadOnlyFields>
    </Drawer>
    {/* Beside the drawer, not in its form: saving a list never saves the automation. */}
    {addingList && <ItemForm part="lists" item={null} onAdded={id => setDraft(now => ({...now, listId: String(id)}))} onClose={() => setAddingList(false)} />}
    </>
  );
}
