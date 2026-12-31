import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {normalizePhone} from '../../lib/booking';
import {cleanFieldValue, cleanLine, CONTACT_LIMITS as L, type ContactCard, type ContactFieldDef, type ContactRow} from '../../lib/contacts';
import {ApiError} from '../api';
import {type CardPatch, contactApi, ContactExists, contactSetupQuery} from '../contact-api';
import {ItemForm} from './contact-setup';
import {Button, Checkbox, Drawer, ErrorNote, Field, rules, Select, useForm, useToast} from '../ui';

const PHONE_WRONG = 'Enter the phone number with its country code, like +44 20 7946 0000.';
const phoneRule = (v: string) => (!v.trim() || normalizePhone(v) ? null : PHONE_WRONG);

/** "Add contact": somebody who hasn't booked. */
export function AddContact({onClose, onAdded}: {onClose: () => void; onAdded: (id: string) => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm(
    {firstName: '', lastName: '', email: '', phone: '', company: ''},
    {firstName: [rules.required('Enter their first name.')], email: [v => (/^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/.test(v.trim()) ? null : 'Enter an email address like name@example.com.')], phone: [phoneRule]}
  );
  const add = useMutation({
    mutationFn: contactApi.add,
    onSuccess: ({id}, body) => {
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      toast.success(`Added ${body.firstName.trim()}.`);
      onAdded(id);
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  // Until another address is typed.
  const there = add.error instanceof ContactExists && form.error('email') ? add.error.contact : null;
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!add.isPending}
      title="Add contact"
      description="Somebody who hasn’t booked yet. When they do, their bookings show here too."
      onSubmit={form.submit(values => add.mutate(values))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={add.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={add.isPending} pendingLabel="Adding…">
            Add contact
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-firstName" label="First name" error={form.error('firstName')}>
          <input {...form.field('firstName')} type="text" autoComplete="off" maxLength={L.name} />
        </Field>
        <Field id="f-lastName" label="Last name" optional error={form.error('lastName')}>
          <input {...form.field('lastName')} type="text" autoComplete="off" maxLength={L.name} />
        </Field>
        <Field id="f-email" label="Email" error={form.error('email')} hint="Their bookings are matched by it. Adding them is not a yes to news emails.">
          <input {...form.field('email')} type="email" autoComplete="off" maxLength={254} />
        </Field>
        {there && (
          <div>
            <Button variant="secondary" size="sm" icon="contact" onClick={() => onAdded(there)}>
              Open their contact
            </Button>
          </div>
        )}
        <Field id="f-phone" label="Phone" optional error={form.error('phone')} hint="With its country code, like +44 20 7946 0000.">
          <input {...form.field('phone')} type="tel" autoComplete="off" maxLength={32} />
        </Field>
        <Field id="f-company" label="Company" optional error={form.error('company')}>
          <input {...form.field('company')} type="text" autoComplete="off" maxLength={L.company} />
        </Field>
        {add.error && !(add.error instanceof ApiError && Object.keys(add.error.fields).length) && <ErrorNote error={add.error} />}
      </div>
    </Drawer>
  );
}

const own = (id: number) => `own${id}`;

/** The control of one of the owner's fields. */
function OwnInput({def, field}: {def: ContactFieldDef; field: ReturnType<ReturnType<typeof useForm<Record<string, string>>>['field']>}) {
  // A choice removed since stays pickable where it was picked.
  if (def.kind === 'choice') {
    const options = field.value && !def.options.includes(field.value) ? [field.value, ...def.options] : def.options;
    return <Select {...field} options={[{value: '', label: 'Not set'}, ...options.map(value => ({value, label: value}))]} />;
  }
  if (def.kind === 'date') return <input {...field} type="date" />;
  return <input {...field} type="text" inputMode={def.kind === 'number' ? 'decimal' : undefined} autoComplete="off" maxLength={L.fieldValue} />;
}

/** "Edit details": what staff wrote over what they booked with. Only what changed is sent, so two people editing don't undo each other. */
export function EditContact({contact, card, hidden, canSetUp, onClose}: {contact: ContactRow; card: ContactCard; hidden: boolean; canSetUp: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const setup = useQuery(contactSetupQuery);
  const defs = setup.data?.fields ?? [];
  // As it was when this opened: a reload meanwhile must not make somebody else's change look like ours.
  const [initial] = useState<Record<string, string>>(() => ({
    firstName: card.firstName ?? '',
    lastName: card.lastName ?? '',
    // Partly hidden from this person: typed again, or left as it is.
    phone: hidden ? '' : (card.phone ?? ''),
    company: card.company ?? '',
    ...Object.fromEntries(defs.map(d => [own(d.id), card.values[d.id] ?? ''])),
  }));
  // Nobody booked under a name to fall back on.
  const needsName = contact.kind === 'saved' && Boolean(initial.firstName);
  const [dropPhone, setDropPhone] = useState(false);
  const form = useForm<Record<string, string>>(initial, {
    ...(needsName ? {firstName: [rules.required('Enter their first name.')]} : {}),
    phone: [phoneRule],
    ...Object.fromEntries(
      defs.map(d => [
        own(d.id),
        [
          (v: string) => {
            const clean = v === (initial[own(d.id)] ?? '') ? null : cleanFieldValue(d, v);
            return clean && 'error' in clean ? clean.error : null;
          },
        ],
      ])
    ),
  });
  const save = useMutation({
    mutationFn: (body: CardPatch) => contactApi.edit(contact.id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      toast.success('Saved.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(Object.fromEntries(Object.entries(error.fields).map(([key, words]) => [key.replace(/^values\./, 'own'), words]))),
  });
  const changed = (key: string) => cleanLine(form.values[key] ?? '') !== cleanLine(initial[key] ?? '');
  const dirty = ['firstName', 'lastName', 'phone', 'company', ...defs.map(d => own(d.id))].some(changed) || dropPhone;
  const submit = form.submit(values => {
    const body: CardPatch = {};
    for (const key of ['firstName', 'lastName', 'phone', 'company'] as const) if (changed(key)) body[key] = values[key]!;
    if (dropPhone) body.phone = '';
    const fields = defs.filter(d => changed(own(d.id)));
    if (fields.length) body.values = Object.fromEntries(fields.map(d => [String(d.id), values[own(d.id)]!]));
    if (Object.keys(body).length) save.mutate(body);
  });
  const booked = contact.bookings > 0;
  const [adding, setAdding] = useState(false);
  return (
    <>
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title="Edit details"
      description={contact.name}
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" disabled={!dirty} pending={save.isPending} pendingLabel="Saving…">
            Save
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-firstName" label="First name" optional={!needsName} error={form.error('firstName')} hint={booked ? 'Empty: the name they booked with.' : undefined}>
          <input {...form.field('firstName')} type="text" autoComplete="off" maxLength={L.name} />
        </Field>
        <Field id="f-lastName" label="Last name" optional error={form.error('lastName')}>
          <input {...form.field('lastName')} type="text" autoComplete="off" maxLength={L.name} />
        </Field>
        <Field
          id="f-phone"
          label="Phone"
          optional
          error={form.error('phone')}
          hint={hidden && contact.phone ? `Now ${contact.phone}. Leave this empty to keep it.` : 'With its country code, like +44 20 7946 0000.'}>
          <input {...form.field('phone')} type="tel" autoComplete="off" maxLength={32} disabled={dropPhone} />
        </Field>
        {/* Who sees the number whole empties the field instead. One from a booking stays with the booking. */}
        {hidden && card.phone && (
          <Checkbox
            label="Remove the number"
            description={booked ? 'A number they booked with still shows.' : undefined}
            checked={dropPhone}
            onChange={on => {
              setDropPhone(on);
              if (on) form.set('phone', '');
            }}
          />
        )}
        <Field id="f-company" label="Company" optional error={form.error('company')}>
          <input {...form.field('company')} type="text" autoComplete="off" maxLength={L.company} />
        </Field>
        {defs.map(d => (
          <Field key={d.id} id={`f-${own(d.id)}`} label={d.name} optional error={form.error(own(d.id))}>
            <OwnInput def={d} field={form.field(own(d.id))} />
          </Field>
        ))}
        {canSetUp && setup.data && defs.length < L.fields && (
          <div>
            <Button variant="secondary" size="sm" icon="plus" onClick={() => setAdding(true)}>
              New field
            </Button>
          </div>
        )}
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} />}
      </div>
    </Drawer>
    {/* Beside the drawer, not in it: its form is not part of this one. */}
    {adding && <ItemForm part="fields" item={null} onClose={() => setAdding(false)} />}
    </>
  );
}
