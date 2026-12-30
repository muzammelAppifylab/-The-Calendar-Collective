import {useMutation, useQuery} from '@tanstack/react-query';
import {useState} from 'react';

import {type AppointmentAdmin, type AppointmentSummary, BOOKING_LIMITS as L} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {localDateKey} from '../booking-shared';
import {addDays} from '../calendar-dates';
import {appointmentQuery} from '../queries';
import {Button, ErrorNote, Field, LoadingBlock, Modal} from '../ui';

/** "Paused", or "Paused until 3 Jun": the day it takes bookings again. */
export const pausedWords = (until: string | null): string =>
  until ? `Paused until ${new Date(`${until}T00:00:00Z`).toLocaleDateString(undefined, {day: 'numeric', month: 'short', timeZone: 'UTC'})}` : 'Paused';

export const RESUME_HINT = 'Clients can book again from the start of this day. Empty: paused until you resume it.';
export const tomorrow = () => localDateKey(addDays(new Date(), 1));

/**
 * "Pause bookings" from a service's ⋯ menu: the words clients read, as saved from last time, and the day it resumes. Whoever
 * opens it reads its record again first, so old words never go back on the page unseen.
 */
export function PauseDialog({service, onClose, onPaused}: {service: AppointmentSummary | null; onClose: () => void; onPaused: (title: string) => void}) {
  const saved = useQuery({...appointmentQuery(service?.id ?? 0), enabled: service !== null});
  const a = saved.data?.appointment;
  if (!service) return null;
  return a ? (
    <PauseForm key={a.id} a={a} onClose={onClose} onPaused={onPaused} />
  ) : (
    <Modal open onClose={onClose} title={`Pause bookings of “${service.title}”?`} footer={<Button variant="secondary" onClick={onClose}>Cancel</Button>}>
      {saved.error ? <ErrorNote error={saved.error} /> : <LoadingBlock rows={3} />}
    </Modal>
  );
}

function PauseForm({a, onClose, onPaused}: {a: AppointmentAdmin; onClose: () => void; onPaused: (title: string) => void}) {
  const [text, setText] = useState(a.pausedText);
  const [until, setUntil] = useState('');
  const words = text.trim();
  // Written for the old words: it would say something else now.
  const stale = words !== a.pausedText && Boolean(a.texts?.pausedText);
  const pause = useMutation({
    mutationFn: () => bookingApi.updateAppointment(a.id, {paused: true, pausedText: words, pausedUntil: until || null, ...(stale ? {texts: {pausedText: {}}} : {})}),
    onSuccess: () => onPaused(a.title),
  });
  const fields = pause.error instanceof ApiError ? pause.error.fields : {};
  // About something this dialog has no field for: said under the form.
  const elsewhere = pause.error && !fields.pausedText && !fields.pausedUntil;
  const long = words.length > L.pausedText ? `Use at most ${L.pausedText} characters.` : fields.pausedText;
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!pause.isPending}
      title={`Pause bookings of “${a.title}”?`}
      description="Its page stays up and says you are not taking bookings right now. Bookings already made stay, and you can still book for a client."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pause.isPending}>
            Cancel
          </Button>
          <Button pending={pause.isPending} pendingLabel="Pausing…" disabled={words.length > L.pausedText} onClick={() => pause.mutate()}>
            Pause bookings
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="pause-until" label="Resume on" optional error={fields.pausedUntil} hint={RESUME_HINT}>
          <input id="pause-until" type="date" min={tomorrow()} value={until} onChange={event => setUntil(event.target.value)} aria-invalid={fields.pausedUntil ? true : undefined} aria-describedby={fields.pausedUntil ? 'pause-until-error' : 'pause-until-hint'} />
        </Field>
        <Field id="pause-text" label="What clients read while it is paused" optional error={long} hint={a.pausedText && words === a.pausedText ? 'From last time: check that it is still true.' : 'Shown under “Not taking bookings right now”.'}>
          <textarea id="pause-text" rows={3} value={text} placeholder="Call us if it is urgent." onChange={event => setText(event.target.value)} aria-invalid={long ? true : undefined} aria-describedby={long ? 'pause-text-error' : 'pause-text-hint'} />
        </Field>
        {stale && <p className="muted">What you wrote for this in other languages is taken out, as it no longer says the same.</p>}
        {elsewhere && <ErrorNote error={pause.error} title="Not paused" />}
      </div>
    </Modal>
  );
}
