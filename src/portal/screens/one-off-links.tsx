import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {ANSWER_EMAIL_RE, BOOKING_LIMITS as L, type AppointmentSummary, type OneOffLink} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {bookingUrl, copyText, formatWhen} from '../booking-shared';
import {oneOffLinksQuery} from '../queries';
import {EmailTimes} from './email-times';
import {Badge, Button, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Notice, ReadOnlyBadge, Select, useConfirm, useToast} from '../ui';

/**
 * "Link for one client", opened from an appointment's ⋯ menu on the Appointments screen
 * (`/site-api/one-off-links`, holders of `manageAppointments` or `manageOwnAppointments` for the ones
 * they host; the server checks again). Make a link with the client's name and email filled in and the campaign it
 * belongs to, which books this appointment once (or any number of times: the normal link, no row kept; or up to the
 * bookings chosen) before it expires, even an unlisted one; copy it (its address is shown ONCE: only
 * a hash is kept); see the active ones; revoke one. A booking spends a use for good: cancelling it
 * doesn't give it back. `readOnly` (only `seeSetup`, the store demo): the active links, nothing to make or revoke.
 */

const USES = [1, 2, 3, 5, 10, 25, 50, 100].filter(n => n >= L.linkUses.min && n <= L.linkUses.max);
/** No limit: the service's own link, only filled in. */
const ANY = 'any';
const DAYS = [1, 7, 14, 30, 60, 90].filter(n => n >= L.linkDays.min && n <= L.linkDays.max);

const usesLabel = (n: number) => (n === 1 ? 'Once' : `${n} bookings`);
const daysLabel = (n: number) => (n === 1 ? '1 day' : `${n} days`);

function LinkRow({link, onRevoke, busy}: {link: OneOffLink; onRevoke: ((link: OneOffLink) => void) | null; busy: boolean}) {
  return (
    <li className="one-off-row">
      <div className="one-off-main">
        <p className="one-off-title">
          <span className="num">
            {link.uses} of {link.maxUses}
          </span>{' '}
          {link.maxUses === 1 ? 'booking' : 'bookings'} used
        </p>
        <p className="muted">
          Made {formatWhen(link.createdAt)} · expires {formatWhen(link.expiresAt)}
        </p>
      </div>
      {onRevoke && (
        <Button size="sm" variant="secondary" icon="x" onClick={() => onRevoke(link)} disabled={busy}>
          Revoke
        </Button>
      )}
    </li>
  );
}

/** `/book/intro/?link#token` with what it fills in, before the token. */
export function filledLink(path: string, values: Record<string, string>): string {
  const [page = '', token] = path.split('#');
  const query = new URLSearchParams(Object.entries(values).flatMap(([k, v]) => (v.trim() ? [[k, v.trim()]] : []))).toString();
  return `${page}${query ? `${page.includes('?') ? '&' : '?'}${query}` : ''}${token ? `#${token}` : ''}`;
}

const NOBODY = {name: '', email: '', utm_source: '', utm_campaign: ''};

export function OneOffLinksDrawer({
  appointment,
  onClose,
  readOnly = false,
}: {
  appointment: AppointmentSummary | null;
  onClose: () => void;
  readOnly?: boolean;
}) {
  const open = appointment !== null;
  const id = appointment?.id ?? 0;
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const links = useQuery({...oneOffLinksQuery(id), enabled: open});
  const [maxUses, setMaxUses] = useState(String(L.linkUses.default));
  const [days, setDays] = useState(String(L.linkDays.default));
  const [fill, setFill] = useState(NOBODY);
  const [emailError, setEmailError] = useState<string>();
  const set = (key: keyof typeof NOBODY) => (event: React.ChangeEvent<HTMLInputElement>) => setFill(current => ({...current, [key]: event.target.value}));
  /** A meeting made for one client opens only through a link of its own. */
  const anyTimes = maxUses === ANY && !appointment?.oneOff;
  // The new link's address: shown once (only its hash is kept), gone when the drawer closes.
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) return;
    setMade(null);
    setCopied(false);
    setMaxUses(String(L.linkUses.default));
    setDays(String(L.linkDays.default));
    setFill(NOBODY);
    setEmailError(undefined);
  }, [open]);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['one-off-links', id]});
  const create = useMutation({
    mutationFn: () => bookingApi.createOneOffLink({appointmentId: id, maxUses: Number(maxUses), expiresInDays: Number(days)}),
    onSuccess: data => {
      setMade(`${window.location.origin}${filledLink(data.path, fill)}`);
      setCopied(false);
      toast.success('Link made. Copy it now: it is shown only once.');
      return refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (link: OneOffLink) => bookingApi.revokeOneOffLink(link.id),
    onSuccess: refresh,
  });

  const copy = async () => {
    if (!made) return;
    if (await copyText(made)) {
      setCopied(true);
      toast.success('Link copied.');
    } else toast.danger('Copy did not work. Select the link and copy it.');
  };

  const askRevoke = (link: OneOffLink) =>
    void confirm({
      title: 'Revoke this link?',
      body: 'It stops working at once: nobody can book through it any more. Bookings already made through it stay as they are.',
      confirmLabel: 'Revoke link',
      pendingLabel: 'Revoking…',
      action: () => revoke.mutateAsync(link),
    }).then(ok => ok && toast.success('Link revoked.'));

  const close = () => {
    if (create.isPending) return;
    create.reset();
    onClose();
  };
  const items = links.data?.items ?? [];
  const full = items.length >= L.linksPerAppointment;
  const fieldErrors = create.error instanceof ApiError ? create.error.fields : undefined;

  const wrongEmail = () => (fill.email.trim() && !ANSWER_EMAIL_RE.test(fill.email.trim()) ? 'Enter an email address like name@example.com, or leave it empty.' : undefined);

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!create.isPending}
      unsaved={false}
      title="Link for one client"
      description={
        appointment
          ? `A link to “${appointment.title}” with the client’s name filled in. It books once, then stops working${appointment.oneOff ? '' : ', or as often as you allow'}.`
          : undefined
      }
      onSubmit={event => {
        event.preventDefault();
        if (readOnly || create.isPending || !appointment) return;
        const wrong = wrongEmail();
        setEmailError(wrong);
        if (wrong) return document.getElementById('f-link-email')?.focus();
        if (anyTimes) {
          setMade(filledLink(bookingUrl(appointment.slug), fill));
          setCopied(false);
        } else if (!full) create.mutate();
      }}
      footer={
        <>
          {readOnly && <ReadOnlyBadge />}
          <Button variant="secondary" onClick={close} disabled={create.isPending}>
            Close
          </Button>
          {!readOnly && (
            <Button type="submit" icon="link" pending={create.isPending} pendingLabel="Making link…" disabled={!anyTimes && (full || links.isPending)}>
              Make a link
            </Button>
          )}
        </>
      }>
      <div className="form-stack">
        {appointment?.status === 'DRAFT' && (
          <p className="muted">This appointment is a draft: its links book once it is live.</p>
        )}
        {appointment?.paused && (
          <Notice tone="warning" title="Bookings are paused">
            A link can be made, but nobody can book with it until bookings resume. A link’s time to expire runs on meanwhile.
          </Notice>
        )}
        {!readOnly && (
          <>
            <div className="form-grid">
              <Field id="f-link-name" label="Client’s name" optional>
                <input id="f-link-name" value={fill.name} onChange={set('name')} maxLength={120} autoComplete="off" />
              </Field>
              <Field id="f-link-email" label="Client’s email" optional error={emailError}>
                <input id="f-link-email" type="email" value={fill.email} onChange={set('email')} onBlur={() => setEmailError(wrongEmail())} maxLength={254} autoComplete="off" aria-invalid={emailError ? true : undefined} aria-describedby={emailError ? 'f-link-email-error' : undefined} />
              </Field>
            </div>
            <details className="email-times-more">
              <summary>Where you share it (optional)</summary>
              <div className="form-grid">
                <Field id="f-link-source" label="Source" hint="Like newsletter or instagram.">
                  <input id="f-link-source" value={fill.utm_source} onChange={set('utm_source')} maxLength={L.utmValue} autoComplete="off" aria-describedby="f-link-source-hint" />
                </Field>
                <Field id="f-link-campaign" label="Campaign" hint="Like summer-sale. Analytics counts its bookings.">
                  <input id="f-link-campaign" value={fill.utm_campaign} onChange={set('utm_campaign')} maxLength={L.utmValue} autoComplete="off" aria-describedby="f-link-campaign-hint" />
                </Field>
              </div>
            </details>
          </>
        )}
        {!readOnly && (
          <div className="form-grid">
            {/* Made for one meeting: its link books once, and there is nothing to choose. */}
            {!appointment?.oneOff && (
              <Field id="f-link-uses" label="Bookings allowed" error={fieldErrors?.maxUses}>
                <Select id="f-link-uses" value={maxUses} onChange={event => setMaxUses(event.target.value)} options={[...USES.map(n => ({value: String(n), label: usesLabel(n)})), {value: ANY, label: 'No limit'}]} disabled={create.isPending} />
              </Field>
            )}
            {!anyTimes && <Field id="f-link-days" label="Expires after" error={fieldErrors?.expiresInDays}>
              <Select id="f-link-days" value={days} onChange={event => setDays(event.target.value)} options={DAYS.map(n => ({value: String(n), label: daysLabel(n)}))} disabled={create.isPending} />
            </Field>}
          </div>
        )}
        {!readOnly && !anyTimes && <p className="muted">If the client cancels, the use is not given back: make them a new link.</p>}
        {full && !readOnly && !anyTimes && <p className="muted">This appointment has {L.linksPerAppointment} active links, the most it keeps. Revoke one to make another.</p>}
        {create.error && !fieldErrors?.maxUses && !fieldErrors?.expiresInDays && <ErrorNote error={create.error} title="No link made" />}

        {made && (
          <div className="one-off-made" role="status">
            <Field id="f-link-made" label="Your new link" hint={made.includes('#') ? 'Copy it now: for your security it is shown only once. Anyone with it can book.' : 'Anyone with it can book.'}>
              <input id="f-link-made" value={made} readOnly onFocus={event => event.currentTarget.select()} aria-describedby="f-link-made-hint" />
            </Field>
            <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
        )}
        {made?.includes('#') && appointment?.status === 'LIVE' && (
          <details className="email-times-more">
            <summary>Copy times for an email</summary>
            <EmailTimes key={made} service={appointment} token={made.split('#')[1] ?? null} />
          </details>
        )}

        <section aria-labelledby="one-off-active-title">
          <h3 id="one-off-active-title" className="one-off-heading">
            Active links{' '}
            {links.data && (
              <Badge tone="neutral">
                <span className="num">{items.length}</span>
              </Badge>
            )}
          </h3>
          {links.error ? (
            <ErrorNote error={links.error} title="The links could not load" />
          ) : links.isPending ? (
            <LoadingBlock rows={2} />
          ) : !items.length ? (
            <EmptyState icon="link" title="No active links">
              {readOnly ? 'This appointment has no links for one client right now.' : 'Make one above, then send it to the person who should book.'}
            </EmptyState>
          ) : (
            <ul className="one-off-list" aria-label="Active links">
              {items.map(link => (
                <LinkRow key={link.id} link={link} onRevoke={readOnly ? null : askRevoke} busy={revoke.isPending && revoke.variables?.id === link.id} />
              ))}
            </ul>
          )}
          {revoke.error && <ErrorNote error={revoke.error} title="Not revoked" />}
        </section>
      </div>
    </Drawer>
  );
}
